import {
  readPairingAppLink,
  resolveRemotePairingTarget,
  type ResolvedRemotePairingTarget,
} from "@t3tools/shared/remote";
import { assistantInbox } from "@t3tools/shared/assistantInbox";
import type { LiveProvider, LivePreferences } from "@t3tools/client-runtime/voice-input";
import * as Schema from "effect/Schema";

import { liteEnvironmentId } from "./lite";

const request = Schema.Struct({
  operation: Schema.Literal("handoff"),
  environmentId: Schema.Literal(liteEnvironmentId),
});
const provider = Schema.Literals(["gemini", "openai"]);
const personal = {
  environmentId: Schema.Literal(assistantInbox.environmentId),
  threadId: Schema.Literal(assistantInbox.threadId),
  projectId: Schema.Literal(assistantInbox.projectId),
};
const voiceRequest = Schema.Struct({
  operation: Schema.Literal("assistant-preferences-v1"),
  ...personal,
  select: Schema.optionalKey(provider),
});
export const decodeLiteRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Union([request, voiceRequest])),
);
export const liteVoiceRequest = (select?: LiveProvider) =>
  JSON.stringify({
    operation: "assistant-preferences-v1",
    ...assistantInbox,
    select,
  });

const voiceSettings = Schema.Struct({
  ...personal,
  provider,
  captions: Schema.Boolean,
  interruptible: Schema.Boolean,
  patience: Schema.Literals(["quick", "balanced", "patient"]),
  language: Schema.String.check(
    Schema.isPattern(/^(?:[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*)?$/),
    Schema.isMaxLength(32),
  ),
  voice: Schema.String.check(Schema.isPattern(/^[a-zA-Z]{1,32}$/)),
});
const decodeVoiceSettings = Schema.decodeUnknownSync(Schema.fromJsonString(voiceSettings));

// The signed Android bridge also handles pairing. Never spread the notebook or a pipeline onto it.
export function sharedVoiceSettings(selected: LiveProvider, prefs: LivePreferences) {
  const { captions, interruptible, patience, language, voice } = prefs;
  return Schema.decodeSync(voiceSettings)({
    ...assistantInbox,
    provider: selected,
    captions,
    interruptible,
    patience,
    language,
    voice,
  });
}

export function applyVoiceSettings(
  book: {
    preferences: (provider: LiveProvider) => LivePreferences;
    savePreferences: (prefs: LivePreferences, provider: LiveProvider) => void;
    selectProvider: (provider: LiveProvider) => void;
  },
  raw: string,
) {
  const { provider, captions, interruptible, patience, voice, language } = decodeVoiceSettings(raw);
  book.savePreferences(
    { ...book.preferences(provider), captions, interruptible, patience, voice, language },
    provider,
  );
  book.selectProvider(provider);
}
/** Keep a delayed read or a retry from overwriting a more recent tap. */
export function createLiteVoiceSync(request: (raw: string) => Promise<string>) {
  let pending: { session: string; provider: LiveProvider } | undefined;
  let syncing = Promise.resolve();
  return (
    session: string,
    active: () => boolean,
    book: Parameters<typeof applyVoiceSettings>[0],
    select?: LiveProvider,
  ) => {
    if (!active()) return Promise.resolve();
    if (pending?.session !== session) pending = undefined;
    if (select) pending = { session, provider: select };
    const change = pending;
    syncing = syncing
      .then(async () => {
        if (pending !== change || !active()) return;
        const raw = await request(liteVoiceRequest(change?.provider));
        if (pending !== change || !active()) return;
        applyVoiceSettings(book, raw);
        pending = undefined;
      })
      .catch(() => {
        // Older or sleeping Plus: keep the local choice and retry on foreground.
      });
    return syncing;
  };
}

export const liteHandoffRequest = Schema.encodeSync(Schema.fromJsonString(request))({
  operation: "handoff",
  environmentId: liteEnvironmentId,
});
const grant = Schema.Struct({
  environmentId: Schema.Literal(liteEnvironmentId),
  httpBaseUrl: Schema.NonEmptyString,
  credential: Schema.NonEmptyString,
});
export const decodeLiteGrant = Schema.decodeUnknownSync(Schema.fromJsonString(grant));

const errorCode = Schema.Literals(["plus_missing", "not_connected", "denied", "timeout", "failed"]);
export type LiteConnectionErrorKey = typeof errorCode.Type;
export class LiteConnectionError extends Schema.TaggedError<LiteConnectionError>()(
  "LiteConnectionError",
  { code: errorCode },
) {}

export function liteConnectionErrorKey(error: unknown): LiteConnectionErrorKey {
  const reason =
    error && typeof error === "object" && "code" in error
      ? error.code
      : error instanceof Error
        ? error.message
        : null;
  return Schema.is(errorCode)(reason) ? reason : "failed";
}

/** Reads a `t3code-lite://pair?...` deep link or raw pairing URL for standalone Lite setup. */
export function parseLitePairingInput(input: string): ResolvedRemotePairingTarget | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const pairingUrl = readPairingAppLink(trimmed) ?? trimmed;
  try {
    return resolveRemotePairingTarget({ pairingUrl });
  } catch {
    return null;
  }
}

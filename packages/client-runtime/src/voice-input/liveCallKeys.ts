import {
  CloudSpeechApiKey,
  EnvironmentScopeRequiredError,
  isSecretReference,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import type { PreparedConnection } from "../connection/model.ts";
import { mintGeminiLiveToken } from "./environment.ts";
import type { LiveProvider } from "./geminiLiveHistory.ts";
import { liveCallFailure } from "./liveCallFailure.ts";

/** What one machine can do with a provider's Live voice. */
export type LiveKeyState =
  | "checking"
  | "offline"
  | "ready"
  /** A ChatGPT Live call works, but cannot look up earlier messages without a Gemini key. */
  | "ready-no-search"
  | "missing-key"
  | "rejected-key"
  | "unreadable-key"
  | "rate-limit"
  | "not-answering"
  | "no-access";

const isScopeRequired = Schema.is(EnvironmentScopeRequiredError);
const isApiKey = Schema.is(CloudSpeechApiKey);

function liveKeyFailureState(error: unknown): LiveKeyState {
  if (isScopeRequired(error)) return "no-access";
  const failure = liveCallFailure(error);
  switch (failure) {
    case "missing-key":
    case "rejected-key":
    case "unreadable-key":
    case "rate-limit":
      return failure;
    default:
      return "not-answering";
  }
}

/** Asks a machine for a call token with its saved key. No call starts. */
export const checkLiveKey = (prepared: PreparedConnection, provider: LiveProvider) =>
  mintGeminiLiveToken(prepared, false, true, provider).pipe(
    Effect.match({
      onFailure: liveKeyFailureState,
      onSuccess: (answer): LiveKeyState =>
        provider === "openai" && answer.threadSearch !== true ? "ready-no-search" : "ready",
    }),
  );

function liveKeyStateText(state: LiveKeyState, resolve: M): string {
  switch (state) {
    case "checking":
      return resolve(msg`Checking…`);
    case "offline":
      return resolve(msg`Offline`);
    case "ready":
      return resolve(msg`Ready`);
    case "ready-no-search":
      return resolve(msg`Ready. Add a Gemini key to look up earlier messages.`);
    case "missing-key":
      return resolve(msg`No key`);
    case "rejected-key":
      return resolve(msg`Key rejected`);
    case "unreadable-key":
      return resolve(msg`Key can't be read`);
    case "rate-limit":
      return resolve(msg`Limited by the provider`);
    case "not-answering":
      return resolve(msg`Not answering`);
    case "no-access":
      return resolve(msg`No access`);
  }
}

/** What a machine's row says about its key, and who else decides about it. */
export function liveKeyDetail(
  key: {
    readonly state: LiveKeyState;
    readonly saved: SavedLiveKey;
    readonly managedBy: string | undefined;
  },
  resolve: M = mSource,
): string {
  const works = key.state === "ready" || key.state === "ready-no-search";
  return [
    liveKeyStateText(key.state, resolve),
    key.saved === "secret-provider" && resolve(msg`Key from a secret provider`),
    // Without this, a key that was just removed here seems to be saved still.
    key.saved === "none" && works && resolve(msg`Key from the server's environment`),
    key.managedBy !== undefined && resolve(msg`Managed by ${{ organization: key.managedBy }}.`),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The company whose key a provider's calls use. */
export const liveKeyServiceNames: Record<LiveProvider, string> = {
  gemini: "Gemini",
  openai: "OpenAI",
};

/** The setting an administrator's policy can lock. */
export const liveKeySettingPath = (provider: LiveProvider) =>
  provider === "openai" ? "cloudSpeechCredentials.openai" : "decisionEngine.geminiKey";

export type SavedLiveKey = "none" | "saved" | "secret-provider";

export function savedLiveKey(
  settings: ServerSettings | null | undefined,
  provider: LiveProvider,
): SavedLiveKey {
  const value =
    provider === "openai"
      ? settings?.cloudSpeechCredentials.openai
      : settings?.decisionEngine.geminiKey;
  if (isSecretReference(value)) return "secret-provider";
  return value ? "saved" : "none";
}

/** Saves a key, or removes it with `""`, without choosing a provider for dictation or read aloud. */
export function liveKeyPatch(provider: LiveProvider, key: string): ServerSettingsPatch {
  return provider === "openai"
    ? { cloudSpeechCredentials: { openai: key.trim() } }
    : { decisionEngine: { geminiKey: key.trim() } };
}

/** A pasted URL or a masked value is not a key. */
export const isLiveKeyText = (text: string) => isApiKey(text.trim());

/**
 * Which machines a save for all of them writes to, which keep their secret-provider key, and which
 * can't be written now.
 */
export function liveKeyRecipients<
  T extends { readonly saved: SavedLiveKey; readonly canChange: boolean },
>(machines: readonly T[]) {
  return {
    recipients: machines.filter((m) => m.canChange && m.saved !== "secret-provider"),
    kept: machines.filter((m) => m.canChange && m.saved === "secret-provider"),
    skipped: machines.filter((m) => !m.canChange),
  };
}

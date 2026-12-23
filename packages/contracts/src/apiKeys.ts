import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import type { ServerSettings } from "./settings.ts";
import { SettingsSecretValue } from "./settingsSecretValue.ts";

/**
 * Hosted services T3 Code calls for its own features. An environment has one key per service, and
 * every feature that needs the service reads that key instead of adding a key setting of its own.
 */
export const ApiKeyService = Schema.Literals([
  "gemini",
  "openai",
  "xai",
  "openrouter",
  "elevenlabs",
  "jev",
]);
export type ApiKeyService = typeof ApiKeyService.Type;

/** What the user calls a key no feature reads, such as one for an experiment. The secret store names a file after it. */
export const OtherApiKeyName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(40),
  Schema.isPattern(/^[\p{L}\p{N}][^\p{Cc}]*$/u),
);

export const OtherApiKeys = Schema.Record(OtherApiKeyName, SettingsSecretValue);

export const ApiKeyTarget = Schema.Union([
  Schema.Struct({ service: ApiKeyService }),
  Schema.Struct({ name: OtherApiKeyName }),
]);
export type ApiKeyTarget = typeof ApiKeyTarget.Type;

/** What the service said about its saved key. */
export const ApiKeyState = Schema.Literals([
  "ready",
  "missing-key",
  "unreadable-key",
  "rejected-key",
  "rate-limit",
  "not-answering",
]);
export type ApiKeyState = typeof ApiKeyState.Type;

/**
 * By service, without those whose answer said nothing about the key. Keyed by plain strings so a
 * service one side does not know is ignored.
 */
export const ApiKeyStates = Schema.Record(Schema.String, ApiKeyState);
export type ApiKeyStates = typeof ApiKeyStates.Type;

export type ApiKeySettings = Pick<
  ServerSettings,
  "decisionEngine" | "cloudSpeechCredentials" | "otherApiKeys"
>;

/** Where each service's key is saved, or `""` when it has none. */
export function savedApiKey(settings: ApiKeySettings, target: ApiKeyTarget): SettingsSecretValue {
  if ("name" in target) {
    return Object.hasOwn(settings.otherApiKeys, target.name)
      ? (settings.otherApiKeys[target.name] ?? "")
      : "";
  }
  switch (target.service) {
    case "gemini":
      return settings.decisionEngine.geminiKey;
    case "jev":
      return settings.decisionEngine.jevKey;
    default:
      return settings.cloudSpeechCredentials[target.service];
  }
}

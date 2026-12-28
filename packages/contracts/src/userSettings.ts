import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import { CAMERA_AGENT_STEPS } from "./cameraTakes.ts";

/**
 * When the user last changed each of their settings, by the key `@t3tools/shared/userSettings`
 * gives it. A time that is not text is dropped alone, so a hand edit cannot reset the settings.
 */
export const UserSettingsChangedAt = Schema.Record(Schema.String, Schema.Unknown).pipe(
  Schema.decodeTo(
    Schema.Record(Schema.String, Schema.String),
    SchemaTransformation.transform<
      Readonly<Record<string, string>>,
      Readonly<Record<string, unknown>>
    >({
      decode: (times) =>
        Object.fromEntries(
          Object.entries(times).flatMap(([key, time]) =>
            typeof time === "string" ? [[key, time]] : [],
          ),
        ),
      encode: (times) => times,
    }),
  ),
);
export type UserSettingsChangedAt = typeof UserSettingsChangedAt.Type;

/**
 * One user setting as another of the user's machines has it. The server checks the value against
 * its setting and ignores an entry it does not know or whose value does not fit.
 */
export const UserSettingEntry = Schema.Struct({
  key: Schema.String.check(Schema.isMaxLength(512)),
  /** Absent for a value set before changes were timed. */
  changedAt: Schema.optionalKey(Schema.String),
  /** Absent: back to not set. */
  value: Schema.optionalKey(Schema.Unknown),
});
export type UserSettingEntry = typeof UserSettingEntry.Type;

export const UserSettingEntries = Schema.Array(UserSettingEntry).check(Schema.isMaxLength(4096));

const startsWork = (rule: unknown): boolean =>
  Predicate.isObject(rule) &&
  (rule.action === "decision" ||
    rule.decision !== undefined ||
    rule.script !== undefined ||
    rule.agents !== undefined ||
    rule.workflow !== undefined ||
    (Array.isArray(rule.next) && rule.next.some(startsWork)));

const CAMERA_AGENT_KEYS: ReadonlySet<string> = new Set(
  CAMERA_AGENT_STEPS.map((step) => `cameraTakes.${step}`),
);

/** What comes before the id of a hook rule in its key. */
export const USER_HOOK_RULE_KEY = "lifecycleHooks.rules";

/** Per entry, the authority the same change needs by hand. */
export function userSettingEntriesAuthority(entries: ReadonlyArray<UserSettingEntry>) {
  let settings = false;
  let providers = false;
  let operate = false;
  for (const { key, value } of entries) {
    // A server is a command T3 runs for every agent; switching a project's inherited one is a setting.
    if (key.startsWith("mcpServers.")) providers = true;
    else settings = true;
    if (CAMERA_AGENT_KEYS.has(key) && value !== undefined && value !== null) operate = true;
    if (key.startsWith(`${USER_HOOK_RULE_KEY}.`) && startsWork(value)) operate = true;
    // Actions of all projects or of one. Their order decides too which of them runs by itself.
    if (key.startsWith("defaultProjectScripts") || key.includes(".projectScripts")) operate = true;
  }
  return { settings, providers, operate };
}

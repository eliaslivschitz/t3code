import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, ThreadId } from "./baseSchemas.ts";

export const StallWatchdogTrigger = Schema.Literals([
  "cut_by_restart",
  "failed_run",
  "unanswered_message",
  "promised_next_step",
  "cut_mid_sentence",
  "silent_run",
  "wait_cycle",
  "turn_ended",
]);
export type StallWatchdogTrigger = typeof StallWatchdogTrigger.Type;

const intBetween = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));
const numberBetween = (minimum: number, maximum: number) =>
  Schema.Number.check(Schema.isBetween({ minimum, maximum }));

const StallWatchdogTickMinutes = intBetween(1, 60);
const StallWatchdogRecentHours = intBetween(1, 72);
const StallWatchdogQuietMinutes = intBetween(2, 120);
const StallWatchdogSilentRunMinutes = intBetween(5, 240);
const StallWatchdogStalledThreshold = numberBetween(0.5, 0.95);
const StallWatchdogActionConfidence = numberBetween(0.3, 0.95);
const StallWatchdogMaxNudges = intBetween(1, 5);
const StallWatchdogNudgeCooldownMinutes = intBetween(5, 240);
const StallWatchdogNudgeWindowHours = intBetween(1, 24);
const StallWatchdogHistoryKept = intBetween(50, 5000);

const STALL_WATCHDOG_MAX_NUDGE_LENGTH = 2_000;
const StallWatchdogNudgeText = Schema.String.check(
  Schema.isMaxLength(STALL_WATCHDOG_MAX_NUDGE_LENGTH),
);
/** What a stuck thread gets: a nudge and then a bead, only nudges, or a bead at once. */
export const StallWatchdogResponse = Schema.Literals(["nudge_then_owner", "nudge", "owner"]);
export type StallWatchdogResponse = typeof StallWatchdogResponse.Type;

const enabledByDefault = Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true)));

export const StallWatchdogTriggerSettings = Schema.Struct({
  cut_by_restart: enabledByDefault,
  failed_run: enabledByDefault,
  unanswered_message: enabledByDefault,
  promised_next_step: enabledByDefault,
  cut_mid_sentence: enabledByDefault,
  silent_run: enabledByDefault,
  wait_cycle: enabledByDefault,
  turn_ended: enabledByDefault,
});
export type StallWatchdogTriggerSettings = typeof StallWatchdogTriggerSettings.Type;

const DEFAULT_STALL_WATCHDOG_TRIGGERS: StallWatchdogTriggerSettings = {
  cut_by_restart: true,
  failed_run: true,
  unanswered_message: true,
  promised_next_step: true,
  cut_mid_sentence: true,
  silent_run: true,
  wait_cycle: true,
  turn_ended: true,
};

/** Tunables of the stall watchdog. `nudgeStalledThreads` stays its master switch. */
export const StallWatchdogSettings = Schema.Struct({
  tickMinutes: StallWatchdogTickMinutes.pipe(Schema.withDecodingDefault(Effect.succeed(5))),
  recentHours: StallWatchdogRecentHours.pipe(Schema.withDecodingDefault(Effect.succeed(6))),
  quietMinutes: StallWatchdogQuietMinutes.pipe(Schema.withDecodingDefault(Effect.succeed(10))),
  /** With background work the wait is at least 45 minutes. */
  silentRunMinutes: StallWatchdogSilentRunMinutes.pipe(
    Schema.withDecodingDefault(Effect.succeed(20)),
  ),
  /** Off: only the restart cut can nudge; nothing asks the Decision Engine. */
  useJudge: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Off: a settled turn is judged only when the cheap gate flags it. */
  judgeEveryTurn: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  stalledThreshold: StallWatchdogStalledThreshold.pipe(
    Schema.withDecodingDefault(Effect.succeed(0.7)),
  ),
  actionConfidence: StallWatchdogActionConfidence.pipe(
    Schema.withDecodingDefault(Effect.succeed(0.6)),
  ),
  maxNudges: StallWatchdogMaxNudges.pipe(Schema.withDecodingDefault(Effect.succeed(2))),
  nudgeCooldownMinutes: StallWatchdogNudgeCooldownMinutes.pipe(
    Schema.withDecodingDefault(Effect.succeed(30)),
  ),
  nudgeWindowHours: StallWatchdogNudgeWindowHours.pipe(
    Schema.withDecodingDefault(Effect.succeed(3)),
  ),
  historyKept: StallWatchdogHistoryKept.pipe(Schema.withDecodingDefault(Effect.succeed(500))),
  response: StallWatchdogResponse.pipe(
    Schema.withDecodingDefault(Effect.succeed("nudge_then_owner" as const)),
  ),
  /** What the nudge asks for, between its own warnings. Empty means the watchdog's own words. */
  nudgeText: StallWatchdogNudgeText.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  triggers: StallWatchdogTriggerSettings.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_STALL_WATCHDOG_TRIGGERS)),
  ),
});
export type StallWatchdogSettings = typeof StallWatchdogSettings.Type;

export const DEFAULT_STALL_WATCHDOG_SETTINGS: StallWatchdogSettings = {
  tickMinutes: 5,
  recentHours: 6,
  quietMinutes: 10,
  silentRunMinutes: 20,
  useJudge: true,
  judgeEveryTurn: false,
  stalledThreshold: 0.7,
  actionConfidence: 0.6,
  maxNudges: 2,
  nudgeCooldownMinutes: 30,
  nudgeWindowHours: 3,
  historyKept: 500,
  response: "nudge_then_owner",
  nudgeText: "",
  triggers: DEFAULT_STALL_WATCHDOG_TRIGGERS,
};

export const StallWatchdogSettingsPatch = Schema.Struct({
  tickMinutes: Schema.optionalKey(StallWatchdogTickMinutes),
  recentHours: Schema.optionalKey(StallWatchdogRecentHours),
  quietMinutes: Schema.optionalKey(StallWatchdogQuietMinutes),
  silentRunMinutes: Schema.optionalKey(StallWatchdogSilentRunMinutes),
  useJudge: Schema.optionalKey(Schema.Boolean),
  judgeEveryTurn: Schema.optionalKey(Schema.Boolean),
  stalledThreshold: Schema.optionalKey(StallWatchdogStalledThreshold),
  actionConfidence: Schema.optionalKey(StallWatchdogActionConfidence),
  maxNudges: Schema.optionalKey(StallWatchdogMaxNudges),
  nudgeCooldownMinutes: Schema.optionalKey(StallWatchdogNudgeCooldownMinutes),
  nudgeWindowHours: Schema.optionalKey(StallWatchdogNudgeWindowHours),
  historyKept: Schema.optionalKey(StallWatchdogHistoryKept),
  response: Schema.optionalKey(StallWatchdogResponse),
  nudgeText: Schema.optionalKey(StallWatchdogNudgeText),
  triggers: Schema.optionalKey(
    Schema.Struct({
      cut_by_restart: Schema.optionalKey(Schema.Boolean),
      failed_run: Schema.optionalKey(Schema.Boolean),
      unanswered_message: Schema.optionalKey(Schema.Boolean),
      promised_next_step: Schema.optionalKey(Schema.Boolean),
      cut_mid_sentence: Schema.optionalKey(Schema.Boolean),
      silent_run: Schema.optionalKey(Schema.Boolean),
      wait_cycle: Schema.optionalKey(Schema.Boolean),
      turn_ended: Schema.optionalKey(Schema.Boolean),
    }),
  ),
});
export type StallWatchdogSettingsPatch = typeof StallWatchdogSettingsPatch.Type;

export const StallWatchdogCounts = Schema.Struct({
  judgeCalls: NonNegativeInt,
  nudges: NonNegativeInt,
  beadsFiled: NonNegativeInt,
  skipped: NonNegativeInt,
  errors: NonNegativeInt,
});
export type StallWatchdogCounts = typeof StallWatchdogCounts.Type;

export const StallWatchdogSuspect = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  trigger: StallWatchdogTrigger,
  stage: Schema.Literals(["suspect", "cleared"]),
  itemCount: NonNegativeInt,
  sinceAt: IsoDateTime,
});
export type StallWatchdogSuspect = typeof StallWatchdogSuspect.Type;

export const StallWatchdogNudgedThread = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  count: NonNegativeInt,
  lastAt: IsoDateTime,
  givenUp: Schema.Boolean,
});
export type StallWatchdogNudgedThread = typeof StallWatchdogNudgedThread.Type;

/** "stale": enabled, but no pass finished within two ticks. */
export const StallWatchdogHealth = Schema.Literals(["off", "ok", "stale", "error"]);
export type StallWatchdogHealth = typeof StallWatchdogHealth.Type;

export const STALL_WATCHDOG_STATUS_LIST_MAX = 50;

export const StallWatchdogStatus = Schema.Struct({
  health: StallWatchdogHealth,
  startedAt: IsoDateTime,
  lastPassAt: Schema.NullOr(IsoDateTime),
  lastPassMs: Schema.NullOr(NonNegativeInt),
  nextPassAt: Schema.NullOr(IsoDateTime),
  passCount: NonNegativeInt,
  lastError: Schema.NullOr(Schema.String.check(Schema.isMaxLength(300))),
  /** Since this server started. */
  counts: StallWatchdogCounts,
  /** From the stored history. */
  counts24h: StallWatchdogCounts,
  suspects: Schema.Array(StallWatchdogSuspect).check(
    Schema.isMaxLength(STALL_WATCHDOG_STATUS_LIST_MAX),
  ),
  nudged: Schema.Array(StallWatchdogNudgedThread).check(
    Schema.isMaxLength(STALL_WATCHDOG_STATUS_LIST_MAX),
  ),
});
export type StallWatchdogStatus = typeof StallWatchdogStatus.Type;

export const StallWatchdogHistoryKind = Schema.Literals([
  "judge",
  "nudge",
  "bead",
  "skip",
  "error",
]);
export type StallWatchdogHistoryKind = typeof StallWatchdogHistoryKind.Type;

/** An opaque keyset cursor; larger is newer. */
export const StallWatchdogHistoryCursor = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(64),
);
export type StallWatchdogHistoryCursor = typeof StallWatchdogHistoryCursor.Type;

/** Thread fields are null for an error that belongs to the whole pass. */
export const StallWatchdogHistoryEntry = Schema.Struct({
  id: StallWatchdogHistoryCursor,
  at: IsoDateTime,
  kind: StallWatchdogHistoryKind,
  threadId: Schema.NullOr(ThreadId),
  threadTitle: Schema.NullOr(Schema.String.check(Schema.isMaxLength(160))),
  trigger: Schema.NullOr(StallWatchdogTrigger),
  stalled: Schema.NullOr(Schema.Number),
  action: Schema.NullOr(Schema.String),
  confidence: Schema.NullOr(Schema.Number),
  outcome: Schema.String.check(Schema.isMaxLength(80)),
  detail: Schema.String.check(Schema.isMaxLength(400)),
});
export type StallWatchdogHistoryEntry = typeof StallWatchdogHistoryEntry.Type;

export const STALL_WATCHDOG_HISTORY_DEFAULT_LIMIT = 50;

export const StallWatchdogHistoryInput = Schema.Struct({
  /** Defaults to `STALL_WATCHDOG_HISTORY_DEFAULT_LIMIT`. */
  limit: Schema.optionalKey(intBetween(1, 200)),
  /** Entries older than this cursor. */
  before: Schema.optionalKey(StallWatchdogHistoryCursor),
  kind: Schema.optionalKey(StallWatchdogHistoryKind),
  threadId: Schema.optionalKey(ThreadId),
});
export type StallWatchdogHistoryInput = typeof StallWatchdogHistoryInput.Type;

/** Newest first; `nextBefore` is null on the last page. */
export const StallWatchdogHistoryResult = Schema.Struct({
  entries: Schema.Array(StallWatchdogHistoryEntry),
  nextBefore: Schema.NullOr(StallWatchdogHistoryCursor),
});
export type StallWatchdogHistoryResult = typeof StallWatchdogHistoryResult.Type;

export class StallWatchdogError extends Schema.TaggedError<StallWatchdogError>()(
  "StallWatchdogError",
  { message: Schema.String },
) {}

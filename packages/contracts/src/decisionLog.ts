import * as Schema from "effect/Schema";

import { IsoDateTime, RunId, ThreadId } from "./baseSchemas.ts";
import { DecisionEngineAnswer, DecisionEngineQuestion } from "./decisionEngine.ts";

/** Who asked the Decision Engine about a thread. A later server can add one, so readers allow any. */
export const DecisionAsker = Schema.Literals([
  "stall_watchdog",
  "beads_judge",
  "hook_judge",
  "hook_decision",
  "agent",
]);
export type DecisionAsker = typeof DecisionAsker.Type;

/** One time that the Decision Engine was asked about a thread, and what came of it. */
export const DecisionLogEntry = Schema.Struct({
  id: Schema.String,
  at: IsoDateTime,
  asker: Schema.String,
  /** The hook rule that asked, when one did. */
  ruleId: Schema.NullOr(Schema.String),
  /** What made it ask, in the asker's own word for it. */
  trigger: Schema.String,
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
  /** What the engine was told, cut to a limit. A list leaves it and the questions out. */
  state: Schema.String,
  questions: Schema.Record(Schema.String, DecisionEngineQuestion),
  answers: Schema.Record(Schema.String, DecisionEngineAnswer),
  engine: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  /** What followed, as a short code. */
  outcome: Schema.String,
  detail: Schema.String,
});
export type DecisionLogEntry = typeof DecisionLogEntry.Type;

export const DECISION_LOG_DEFAULT_LIMIT = 30;

export const DecisionLogInput = Schema.Struct({
  threadId: ThreadId,
  /** Only this entry, with what it was told and asked. */
  id: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});
export type DecisionLogInput = typeof DecisionLogInput.Type;

/** Newest first. */
export const DecisionLogResult = Schema.Struct({ entries: Schema.Array(DecisionLogEntry) });
export type DecisionLogResult = typeof DecisionLogResult.Type;

export class DecisionLogError extends Schema.TaggedError<DecisionLogError>()("DecisionLogError", {
  message: Schema.String,
}) {}

import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, PositiveInt, RunId, ThreadId } from "./baseSchemas.ts";

/** Shorter responses are only counted; one this long is listed and can be checked. */
export const LONG_RESPONSE_MS = 10 * 60_000;

/** What a stretch of a response was spent on. Every moment of it has exactly one. */
export const ResponseTimeActivity = Schema.Literals([
  "agent",
  "commands",
  "tools",
  "subagents",
  "user",
  "compaction",
  "provider",
  "idle",
]);
export type ResponseTimeActivity = typeof ResponseTimeActivity.Type;

export const ResponseTimeVerdict = Schema.Literals(["justified", "partly", "unjustified"]);
export type ResponseTimeVerdict = typeof ResponseTimeVerdict.Type;

/** Where a response's time went: measured from the recorded steps, then judged by a model. */
export const ResponseTimeCheck = Schema.Struct({
  checkedAt: IsoDateTime,
  /** How long the response had taken when it was checked. */
  durationMs: NonNegativeInt,
  /** Longest first; adds up to `durationMs`. */
  activities: Schema.Array(Schema.Struct({ activity: ResponseTimeActivity, ms: NonNegativeInt })),
  /** The steps that took the longest, repeats of one step added together. */
  steps: Schema.Array(
    Schema.Struct({
      activity: ResponseTimeActivity,
      label: Schema.String,
      count: PositiveInt,
      ms: NonNegativeInt,
    }),
  ),
  /** In the language of the thread; null when no model could write it. */
  explanation: Schema.NullOr(
    Schema.Struct({
      verdict: ResponseTimeVerdict,
      why: Schema.String,
      /** What would have made it shorter. */
      faster: Schema.NullOr(Schema.String),
    }),
  ),
});
export type ResponseTimeCheck = typeof ResponseTimeCheck.Type;

/**
 * Everything the thread did about one message: the run it started and the runs that its background
 * work woke.
 */
export const ThreadResponse = Schema.Struct({
  /** The run the message started. */
  runId: RunId,
  /** The start of the message, with attachments and references by name. */
  prompt: Schema.String,
  startedAt: IsoDateTime,
  /** Null while the thread is still at it. */
  endedAt: Schema.NullOr(IsoDateTime),
  /** How the last run ended; null while the thread is still at it. */
  outcome: Schema.NullOr(Schema.Literals(["completed", "failed", "stopped"])),
  check: Schema.NullOr(ResponseTimeCheck),
});
export type ThreadResponse = typeof ThreadResponse.Type;

export const ThreadResponseTimesInput = Schema.Struct({ threadId: ThreadId });
export type ThreadResponseTimesInput = typeof ThreadResponseTimesInput.Type;

export const ThreadResponseTimes = Schema.Struct({
  latest: Schema.NullOr(ThreadResponse),
  /** How long the middle one of the completed responses took; null while there are too few. */
  typicalMs: Schema.NullOr(NonNegativeInt),
  /** The latest responses of at least `LONG_RESPONSE_MS`, newest first. */
  long: Schema.Array(ThreadResponse),
});
export type ThreadResponseTimes = typeof ThreadResponseTimes.Type;

export const CheckResponseTimeInput = Schema.Struct({ threadId: ThreadId, runId: RunId });
export type CheckResponseTimeInput = typeof CheckResponseTimeInput.Type;

export class ResponseTimesError extends Schema.TaggedError<ResponseTimesError>()(
  "ResponseTimesError",
  { reason: Schema.Literals(["not-found", "storage", "unexplained"]) },
) {
  override get message(): string {
    switch (this.reason) {
      case "not-found":
        return "This response is no longer in the thread.";
      case "storage":
        return "The thread's response times could not be read.";
      case "unexplained":
        return "No model explained the response again, so its earlier check stays.";
    }
  }
}

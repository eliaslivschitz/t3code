import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProjectDashboardUsage } from "./projectDashboard.ts";

export const ThreadStatisticsInput = Schema.Struct({
  threadId: ThreadId,
  timeZone: TrimmedNonEmptyString,
  /** Leaves out `usage`, which can take seconds to read. */
  withoutUsage: Schema.optional(Schema.Literal(true)),
});
export type ThreadStatisticsInput = typeof ThreadStatisticsInput.Type;

/** What a thread took so far. Its helpers are the agents it started that ran on their own. */
export const ThreadStatistics = Schema.Struct({
  startedAt: IsoDateTime,
  /** The agent's turns, without the time they waited for the person. */
  workedMs: NonNegativeInt,
  /** The server's time at `workedMs`, while the agent is still working. */
  workingAt: Schema.NullOr(IsoDateTime),
  /** The person's messages, and the development time they show: see `calculateDevHours`. */
  messageCount: NonNegativeInt,
  dailySpanMs: NonNegativeInt,
  sessionMs: NonNegativeInt,
  helpers: Schema.Struct({ count: NonNegativeInt, workedMs: NonNegativeInt }),
  /**
   * Finished turns only, so nothing before the first one ends. Null when it was not asked for or
   * this session may not see it.
   */
  usage: Schema.NullOr(
    Schema.Struct({ thread: ProjectDashboardUsage, helpers: ProjectDashboardUsage }),
  ),
});
export type ThreadStatistics = typeof ThreadStatistics.Type;

import * as Schema from "effect/Schema";
import { NonNegativeInt, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const ProjectDashboardInput = Schema.Struct({
  projectId: ProjectId,
  timeZone: TrimmedNonEmptyString,
});
export type ProjectDashboardInput = typeof ProjectDashboardInput.Type;

export const ProjectDashboardUsage = Schema.Struct({
  totalTokens: NonNegativeInt,
  inputTokens: Schema.NullOr(NonNegativeInt),
  outputTokens: Schema.NullOr(NonNegativeInt),
  cachedInputTokens: Schema.NullOr(NonNegativeInt),
  cacheCreationTokens: Schema.NullOr(NonNegativeInt),
  reasoningTokens: Schema.NullOr(NonNegativeInt),
  totalTurns: NonNegativeInt,
  measuredTurns: NonNegativeInt,
  completeTurns: NonNegativeInt,
  pricedTurns: NonNegativeInt,
  costUsd: Schema.NullOr(Schema.Number),
  reportedCostUsd: Schema.NullOr(Schema.Number),
  estimatedCostUsd: Schema.NullOr(Schema.Number),
});
export type ProjectDashboardUsage = typeof ProjectDashboardUsage.Type;

const Hours = Schema.Struct({
  dailySpanMs: NonNegativeInt,
  threadUnionMs: NonNegativeInt,
  sessionMs: NonNegativeInt,
  messageCount: NonNegativeInt,
});

export const BbHistoryStatus = Schema.Literals([
  "included",
  "notFound",
  "unmatched",
  "unavailable",
  "ambiguous",
  "restricted",
]);
export type BbHistoryStatus = typeof BbHistoryStatus.Type;

const AndroidReleaseFlavor = Schema.Struct({
  lastVersionCode: Schema.NullOr(NonNegativeInt),
  installedVersionCode: Schema.NullOr(NonNegativeInt),
  installed: Schema.NullOr(Schema.Boolean),
});

const AndroidReleaseSigning = Schema.Struct({
  present: Schema.Boolean,
  storeFile: Schema.NullOr(Schema.String),
  certSha256: Schema.NullOr(Schema.String),
});

export const ProjectAndroidRelease = Schema.Struct({
  title: Schema.String,
  home: Schema.String,
  updatedAt: Schema.NullOr(Schema.String),
  status: Schema.Literals(["idle", "building", "failed"]),
  watcherRunning: Schema.Boolean,
  lastCompletedSha: Schema.NullOr(Schema.String),
  lastAttemptedSha: Schema.NullOr(Schema.String),
  plus: AndroidReleaseFlavor,
  lite: AndroidReleaseFlavor,
  failure: Schema.NullOr(Schema.Struct({ stage: Schema.String, message: Schema.String })),
  signing: Schema.Struct({
    plus: Schema.NullOr(AndroidReleaseSigning),
    lite: Schema.NullOr(AndroidReleaseSigning),
  }),
});
export type ProjectAndroidRelease = typeof ProjectAndroidRelease.Type;

export const ProjectDashboard = Schema.Struct({
  /** Present only for an owner diagnostics session on the host that runs the personal Android watcher. */
  androidRelease: Schema.optional(ProjectAndroidRelease),
  history: Schema.optional(
    Schema.Struct({
      bbStatus: BbHistoryStatus,
      bbThreads: NonNegativeInt,
      firstActivityAt: Schema.NullOr(Schema.String),
      lastActivityAt: Schema.NullOr(Schema.String),
    }),
  ),
  days: Schema.optional(Schema.Array(Schema.Struct({ day: Schema.String, ...Hours.fields }))),
  usage: ProjectDashboardUsage,
  hours: Hours,
  threads: Schema.Array(
    Schema.Struct({
      threadId: ThreadId,
      /** Sent only by older servers, which list the imported history as `bb` rows. */
      source: Schema.optional(Schema.Literals(["bb", "t3"])),
      title: Schema.String,
      topic: Schema.optional(Schema.NullOr(Schema.String)),
      updatedAt: Schema.String,
      archivedAt: Schema.NullOr(Schema.String),
      /** Live snapshots omit older settled threads, so the dashboard carries the flag itself. */
      settled: Schema.optional(Schema.Boolean),
      usage: ProjectDashboardUsage,
      hours: Hours,
    }),
  ),
});
export type ProjectDashboard = typeof ProjectDashboard.Type;

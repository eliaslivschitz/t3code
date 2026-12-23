import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { UsageProviderKind } from "./usage.ts";

/** How far back the breakdown reaches, and how long quota readings are kept. */
export const USAGE_ATTRIBUTION_MAX_DAYS = 35;

export const UsageAttributionInput = Schema.Struct({
  provider: UsageProviderKind,
  sinceTime: IsoDateTime,
  bucketMinutes: PositiveInt,
});
export type UsageAttributionInput = typeof UsageAttributionInput.Type;

/** A transcript session, with the thread that ran it when this server knows one. */
export const UsageAttributionSession = Schema.Struct({
  /** Empty when the transcript names no session. */
  sessionId: Schema.String,
  threadId: Schema.optionalKey(ThreadId),
  instanceId: Schema.optionalKey(ProviderInstanceId),
});
export type UsageAttributionSession = typeof UsageAttributionSession.Type;

export const UsageAttributionSlice = Schema.Struct({
  /** Index into `sessions`. */
  session: NonNegativeInt,
  /** Whole buckets after `sinceTime`. */
  bucket: NonNegativeInt,
  model: TrimmedNonEmptyString,
  costUsd: Schema.Number,
  totalTokens: NonNegativeInt,
});
export type UsageAttributionSlice = typeof UsageAttributionSlice.Type;

export const UsageAttributionThread = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  projectId: ProjectId,
  /** For a subagent or fork, the thread at the top of its tree. */
  rootThreadId: Schema.optionalKey(ThreadId),
  subagent: Schema.optionalKey(Schema.Boolean),
});
export type UsageAttributionThread = typeof UsageAttributionThread.Type;

export const UsageAttributionProject = Schema.Struct({
  projectId: ProjectId,
  title: Schema.String,
});
export type UsageAttributionProject = typeof UsageAttributionProject.Type;

/** One reading of a subscription window, saved when the percentage moved. */
export const UsageLimitSample = Schema.Struct({
  at: IsoDateTime,
  instanceId: ProviderInstanceId,
  windowId: TrimmedNonEmptyString,
  usedPercent: Schema.Number,
  resetsAt: Schema.optionalKey(IsoDateTime),
});
export type UsageLimitSample = typeof UsageLimitSample.Type;

export const UsageAttribution = Schema.Struct({
  sessions: Schema.Array(UsageAttributionSession),
  slices: Schema.Array(UsageAttributionSlice),
  threads: Schema.Array(UsageAttributionThread),
  projects: Schema.Array(UsageAttributionProject),
  samples: Schema.Array(UsageLimitSample),
});
export type UsageAttribution = typeof UsageAttribution.Type;

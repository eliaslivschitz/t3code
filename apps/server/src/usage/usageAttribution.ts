import {
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  USAGE_ATTRIBUTION_MAX_DAYS,
  UsageReadError,
  type UsageAttribution,
  type UsageAttributionInput,
  type UsageAttributionSession,
  type UsageAttributionSlice,
  type UsageAttributionThread,
  type UsageCostSource,
  type UsageLimitSample,
} from "@t3tools/contracts";
import { totalTokens, type UsageRecord } from "@t3tools/provider-core/server/usage";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { selectTurns, turnOwners, usageProvider } from "./projectDashboard.ts";
import type { UsageContribution } from "./usageAggregation.ts";

const DAY_MS = 86_400_000;
const MAX_BUCKETS = 10_000;
const encodeSessionIds = (ids: readonly string[]) => JSON.stringify(ids);

/** Who used the tokens, in time buckets, so a client can split a quota percentage by thread. */
export const readUsageAttribution = Effect.fn("UsageService.readUsageAttribution")(function* (
  input: UsageAttributionInput,
  sources: {
    readonly scan: (
      sinceMs: number,
      nowMs: number,
      visit: UsageContribution,
    ) => Effect.Effect<void, UsageReadError>;
    readonly samples: (sinceMs: number) => Effect.Effect<ReadonlyArray<UsageLimitSample>>;
  },
) {
  const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
  const sinceMs = Date.parse(input.sinceTime);
  const bucketMs = input.bucketMinutes * 60_000;
  if (
    !Number.isFinite(sinceMs) ||
    sinceMs >= nowMs ||
    nowMs - sinceMs > (USAGE_ATTRIBUTION_MAX_DAYS + 1) * DAY_MS ||
    (nowMs - sinceMs) / bucketMs > MAX_BUCKETS
  ) {
    return yield* new UsageReadError({
      reason: "invalidWindow",
      detail: `The breakdown covers the last ${USAGE_ATTRIBUTION_MAX_DAYS} days`,
    });
  }

  const read: Array<readonly [UsageRecord, number, UsageCostSource]> = [];
  yield* sources.scan(sinceMs, nowMs, (record, price) => {
    if (record.provider !== input.provider || record.timestampMs < sinceMs) return;
    read.push([record, price.costUsd, price.costSource]);
  });

  const sql = yield* SqlClient.SqlClient;
  const sessionIds = [...new Set(read.map(([record]) => record.sessionId))];
  // Without the thread tables the usage is still listed, only not by thread.
  const turns =
    sessionIds.length === 0
      ? []
      : yield* selectTurns(
          sql,
          sql`nativeSessionId IN (SELECT value FROM json_each(${encodeSessionIds(sessionIds)}))`,
        ).pipe(Effect.orElseSucceed(() => []));
  const owners = turnOwners(turns);
  const rows = yield* sql<{
    sessionId: string;
    threadId: string;
    instanceId: string | null;
    driver: string;
  }>`
    SELECT json_extract(payload_json, '$.nativeThreadRef.nativeId') AS "sessionId",
      thread_id AS "threadId", provider_instance_id AS "instanceId", driver
    FROM orchestration_v2_projection_provider_threads
    WHERE json_extract(payload_json, '$.nativeThreadRef.nativeId') IS NOT NULL
    UNION ALL
    SELECT json_extract(payload_json, '$.nativeThreadId'), thread_id, provider_instance_id, provider
    FROM orchestration_v2_projection_run_attempts
    WHERE json_extract(payload_json, '$.nativeThreadId') IS NOT NULL`.pipe(
    Effect.orElseSucceed(() => []),
  );
  const known = new Map<string, { threadIds: Set<string>; instanceId: string | null }>();
  for (const row of rows) {
    if (usageProvider(row.driver) !== input.provider) continue;
    const session = known.get(row.sessionId) ?? { threadIds: new Set(), instanceId: null };
    session.threadIds.add(row.threadId);
    session.instanceId ??= row.instanceId;
    known.set(row.sessionId, session);
  }

  const sessions: UsageAttributionSession[] = [];
  const sessionIndexes = new Map<string, number>();
  type Slice = { -readonly [K in keyof UsageAttributionSlice]: UsageAttributionSlice[K] };
  const slices = new Map<string, Slice>();
  for (const [record, costUsd, costSource] of read) {
    const turn = owners.ownerOf(record);
    const session = known.get(record.sessionId);
    // With no turn on record, a session only one thread ran is still that thread's.
    const threadId =
      turn?.threadId ??
      (!owners.ran(record) && session?.threadIds.size === 1
        ? session.threadIds.values().next().value
        : undefined);
    const instanceId = turn?.instanceId ?? session?.instanceId;
    const sessionPart = `${record.sessionId}\0${threadId ?? ""}\0${instanceId ?? ""}`;
    let index = sessionIndexes.get(sessionPart);
    if (index === undefined) {
      index = sessions.length;
      sessionIndexes.set(sessionPart, index);
      sessions.push({
        sessionId: record.sessionId,
        ...(threadId ? { threadId: ThreadId.make(threadId) } : {}),
        ...(instanceId ? { instanceId: ProviderInstanceId.make(instanceId) } : {}),
      });
    }
    const bucket = Math.floor((record.timestampMs - sinceMs) / bucketMs);
    const key = `${index}:${bucket}:${record.model}`;
    let slice = slices.get(key);
    if (!slice) {
      slice = { session: index, bucket, model: record.model, costUsd: 0, totalTokens: 0 };
      slices.set(key, slice);
    }
    const tokens = totalTokens(record.totals);
    slice.costUsd += costUsd;
    slice.totalTokens += tokens;
    if (costSource === "modelPriced") {
      slice.estimatedCostUsd = (slice.estimatedCostUsd ?? 0) + costUsd;
    } else if (costSource === "unpriced" && tokens > 0) {
      slice.unpricedTokens = (slice.unpricedTokens ?? 0) + tokens;
    }
  }

  const threadRows = yield* sql<{
    threadId: string;
    projectId: string;
    title: string;
    rootThreadId: string | null;
    relationship: string | null;
  }>`
    SELECT thread_id AS "threadId", project_id AS "projectId", title,
      json_extract(payload_json, '$.lineage.rootThreadId') AS "rootThreadId",
      json_extract(payload_json, '$.lineage.relationshipToParent') AS relationship
    FROM orchestration_v2_projection_threads`.pipe(Effect.orElseSucceed(() => []));
  const threadById = new Map(threadRows.map((row) => [row.threadId, row]));
  const threads = new Map<string, UsageAttributionThread>();
  const addThread = (threadId: string) => {
    const row = threadById.get(threadId);
    if (!row || threads.has(threadId)) return;
    const root = row.rootThreadId && row.rootThreadId !== threadId ? row.rootThreadId : null;
    threads.set(threadId, {
      threadId: ThreadId.make(row.threadId),
      projectId: ProjectId.make(row.projectId),
      title: row.title,
      ...(root ? { rootThreadId: ThreadId.make(root) } : {}),
      ...(row.relationship === "subagent" ? { subagent: true } : {}),
    });
    if (root) addThread(root);
  };
  for (const session of sessions) if (session.threadId) addThread(session.threadId);

  const projectRows = yield* sql<{ projectId: string; title: string }>`
    SELECT project_id AS "projectId", title FROM projection_projects`.pipe(
    Effect.orElseSucceed(() => []),
  );
  const projectIds = new Set<string>([...threads.values()].map((thread) => thread.projectId));

  return {
    sessions,
    slices: [...slices.values()],
    threads: [...threads.values()],
    projects: projectRows
      .filter((row) => projectIds.has(row.projectId))
      .map((row) => ({ projectId: ProjectId.make(row.projectId), title: row.title })),
    samples: yield* sources.samples(sinceMs),
  } satisfies UsageAttribution;
});

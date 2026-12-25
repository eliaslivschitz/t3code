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
  type UsageLimitSample,
} from "@t3tools/contracts";
import { totalTokens } from "@t3tools/provider-core/server/usage";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { usageProvider } from "./projectDashboard.ts";
import type { UsageContribution } from "./usageAggregation.ts";

const DAY_MS = 86_400_000;
const MAX_BUCKETS = 10_000;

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

  const sql = yield* SqlClient.SqlClient;
  // Without the thread tables the usage is still listed, only not by thread.
  const owners = yield* sql<{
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
  const ownerBySession = new Map<string, (typeof owners)[number]>();
  for (const owner of owners) {
    if (usageProvider(owner.driver) !== input.provider) continue;
    if (!ownerBySession.has(owner.sessionId)) ownerBySession.set(owner.sessionId, owner);
  }

  const sessions: UsageAttributionSession[] = [];
  const sessionIndexes = new Map<string, number>();
  const slices = new Map<
    string,
    { -readonly [K in keyof UsageAttributionSlice]: UsageAttributionSlice[K] }
  >();
  yield* sources.scan(sinceMs, nowMs, (record, price) => {
    if (record.provider !== input.provider || record.timestampMs < sinceMs) return;
    let session = sessionIndexes.get(record.sessionId);
    if (session === undefined) {
      const owner = ownerBySession.get(record.sessionId);
      session = sessions.length;
      sessionIndexes.set(record.sessionId, session);
      sessions.push({
        sessionId: record.sessionId,
        ...(owner ? { threadId: ThreadId.make(owner.threadId) } : {}),
        ...(owner?.instanceId ? { instanceId: ProviderInstanceId.make(owner.instanceId) } : {}),
      });
    }
    const bucket = Math.floor((record.timestampMs - sinceMs) / bucketMs);
    const key = `${session}:${bucket}:${record.model}`;
    const slice = slices.get(key);
    if (slice) {
      slice.costUsd += price.costUsd;
      slice.totalTokens += totalTokens(record.totals);
    } else {
      slices.set(key, {
        session,
        bucket,
        model: record.model,
        costUsd: price.costUsd,
        totalTokens: totalTokens(record.totals),
      });
    }
  });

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

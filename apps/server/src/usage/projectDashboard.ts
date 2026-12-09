import {
  ThreadId,
  threadTopicFromTags,
  UsageReadError,
  type ProjectDashboardInput,
} from "@t3tools/contracts";
import { calculateDevHours } from "@t3tools/shared/devHours";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { emptyBbHistory } from "./bbHistory.ts";
import { readImportedProjectHistory } from "./bbProjectImport.ts";
import { listedThread, topicTagColumn } from "../project/threadTopicSql.ts";

import type { UsageContribution } from "./usageAggregation.ts";
import { totalTokens } from "@t3tools/provider-core/server/usage";

const encodeSessionIds = (ids: readonly string[]) => JSON.stringify(ids);

const isoDate = (millis: number) => DateTime.formatIso(DateTime.makeUnsafe(millis));

const emptyUsage = () => ({
  totalTokens: 0,
  inputTokens: null as number | null,
  outputTokens: null as number | null,
  cachedInputTokens: null as number | null,
  cacheCreationTokens: null as number | null,
  reasoningTokens: null as number | null,
  totalTurns: 0,
  measuredTurns: 0,
  completeTurns: 0,
  pricedTurns: 0,
  costUsd: null as number | null,
  reportedCostUsd: null as number | null,
  estimatedCostUsd: null as number | null,
});

interface Turn {
  startedAt?: string | null | undefined;
  completedAt?: string | null | undefined;
  nativeSessionId?: string | null;
  nativeTurnId?: string | null;
  providerId?: string | null;
  runId?: string | null;
  threadId: string;
}
const tupleKey = (...parts: readonly (string | null | undefined)[]) => JSON.stringify(parts);

function usageProvider(driver: string) {
  return driver
    .replace(/^acp-/, "")
    .replace(/^claudeAgent$|^claude-code$/, "claude")
    .replace(/^antigravity-cli$/, "antigravity");
}

function nativeTurnKey(turn: Pick<Turn, "providerId" | "nativeSessionId" | "nativeTurnId">) {
  if (!turn.providerId || !turn.nativeSessionId || !turn.nativeTurnId) return null;
  return tupleKey(usageProvider(turn.providerId), turn.nativeSessionId, turn.nativeTurnId);
}

type ScanUsage = (
  start: number,
  end: number,
  visit: UsageContribution,
) => Effect.Effect<void, UsageReadError>;

interface TurnSpan {
  start: number;
  end: number;
  latestEnd: number;
  turn: Turn;
}

function ownerAt(spans: readonly TurnSpan[], time: number): Turn | undefined {
  let lo = 0;
  let hi = spans.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (spans[mid]!.start <= time) lo = mid + 1;
    else hi = mid;
  }
  let owner: Turn | undefined;
  for (let i = lo - 1; i >= 0 && spans[i]!.latestEnd >= time; i--) {
    if (spans[i]!.end < time) continue;
    if (owner) return undefined;
    owner = spans[i]!.turn;
  }
  return owner;
}

const projectTranscriptTotals = Effect.fn("UsageService.projectTranscriptTotals")(function* (
  turns: readonly Turn[],
  messages: readonly {
    nativeSessionId: string | null;
    nativeTurnId: string | null;
    threadId: string;
    timestampMs: number;
  }[],
  scan: ScanUsage | undefined,
  foreignTurns: readonly Turn[],
) {
  const project = emptyUsage();
  const threads = new Map<string, ReturnType<typeof emptyUsage>>();
  const ranges = new Map<string, { start: number; end: number }>();
  for (const message of messages) {
    const key = tupleKey(message.threadId, message.nativeSessionId, message.nativeTurnId);
    const range = ranges.get(key);
    ranges.set(key, {
      start: Math.min(message.timestampMs, range?.start ?? Infinity),
      end: Math.max(message.timestampMs, range?.end ?? -Infinity),
    });
  }
  const sessions = new Map<string, TurnSpan[]>();
  let first = Infinity;
  let last = -Infinity;
  for (const turn of turns) {
    const thread = threads.get(turn.threadId) ?? emptyUsage();
    threads.set(turn.threadId, thread);
    thread.totalTurns++;
    project.totalTurns++;
  }
  if (!scan) return { project, threads };
  for (const turn of [...turns, ...foreignTurns]) {
    if (!turn.nativeSessionId || !turn.providerId) continue;
    const archive = ranges.get(
      tupleKey(turn.threadId.replace(/^bb-history:/, ""), turn.nativeSessionId, turn.nativeTurnId),
    );
    const start = turn.startedAt ? Date.parse(turn.startedAt) : archive?.start;
    const end = turn.completedAt ? Date.parse(turn.completedAt) : archive?.end;
    if (
      start === undefined ||
      end === undefined ||
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start > end
    )
      continue;
    const key = tupleKey(usageProvider(turn.providerId), turn.nativeSessionId);
    const group = sessions.get(key) ?? [];
    group.push({ start, end, latestEnd: end, turn });
    sessions.set(key, group);
    if (threads.has(turn.threadId)) {
      first = Math.min(first, start);
      last = Math.max(last, end);
    }
  }
  for (const spans of sessions.values()) {
    spans.sort((a, b) => a.start - b.start);
    let latest = -Infinity;
    for (const span of spans) {
      latest = Math.max(latest, span.end);
      span.latestEnd = latest;
    }
  }
  const seen = new Set<Turn>();
  const unpriced = new Set<Turn>();
  if (first <= last)
    yield* scan(first, last, (record, price) => {
      const spans = sessions.get(tupleKey(record.provider, record.sessionId));
      const turn = spans && ownerAt(spans, record.timestampMs);
      if (!turn || !threads.has(turn.threadId)) return;
      const t = record.totals;
      for (const dest of [project, threads.get(turn.threadId)!]) {
        dest.totalTokens += totalTokens(t);
        dest.inputTokens =
          (dest.inputTokens ?? 0) +
          t.uncachedInputTokens +
          t.cachedInputTokens +
          t.cacheCreationTokens;
        dest.outputTokens = (dest.outputTokens ?? 0) + t.outputTokens;
        dest.cachedInputTokens = (dest.cachedInputTokens ?? 0) + t.cachedInputTokens;
        dest.cacheCreationTokens = (dest.cacheCreationTokens ?? 0) + t.cacheCreationTokens;
        dest.reasoningTokens = (dest.reasoningTokens ?? 0) + t.reasoningTokens;
        if (price.costSource !== "unpriced") {
          dest.costUsd = (dest.costUsd ?? 0) + price.costUsd;
          const field =
            price.costSource === "providerReported" ? "reportedCostUsd" : "estimatedCostUsd";
          dest[field] = (dest[field] ?? 0) + price.costUsd;
        }
      }
      seen.add(turn);
      if (price.costSource === "unpriced") unpriced.add(turn);
    });
  for (const turn of seen) {
    for (const dest of [project, threads.get(turn.threadId)!]) {
      dest.measuredTurns++;
      dest.completeTurns++;
      if (!unpriced.has(turn)) dest.pricedTurns++;
    }
  }
  return { project, threads };
});

export const readProjectDashboard = Effect.fn("UsageService.readProjectDashboard")(function* (
  input: ProjectDashboardInput,
  allowImportedHistory = false,
  scanUsage?: ScanUsage,
) {
  const sql = yield* SqlClient.SqlClient;
  const selected = sql`t.project_id = ${input.projectId} AND t.deleted_at IS NULL`;
  const read = Effect.gen(function* () {
    const projects =
      yield* sql`SELECT 1 FROM projection_projects WHERE project_id = ${input.projectId} AND deleted_at IS NULL`;
    if (!projects.length)
      return yield* new UsageReadError({ reason: "scanFailed", detail: "Project is unavailable." });
    const threads = yield* sql<{
      threadId: string;
      title: string;
      topicTag: string | null;
      updatedAt: string;
      archivedAt: string | null;
      settled: number | null;
    }>`
      SELECT t.thread_id AS threadId, t.title, ${topicTagColumn(sql)} AS topicTag,
        t.updated_at AS updatedAt, t.archived_at AS archivedAt,
        json_extract(t.payload_json,'$.settledOverride') = 'settled' AS settled
      FROM orchestration_v2_projection_threads t WHERE ${selected} AND ${listedThread(sql)}
      ORDER BY t.updated_at DESC, t.thread_id`;
    // Rolled-back and archived work still incurred usage. A fork's inherited history is
    // referenced by the UI, while each provider turn has exactly one owning thread here.
    const turns = yield* sql<Turn>`
      SELECT p.started_at AS startedAt, p.completed_at AS completedAt, t.thread_id AS threadId, a.run_id AS runId,
        coalesce(json_extract(p.payload_json,'$.nativeTurnRef.driver'),pt.provider) AS providerId,
        coalesce(json_extract(p.payload_json,'$.nativeThreadRef.nativeId'),
          json_extract(pt.payload_json,'$.nativeThreadRef.nativeId')) AS nativeSessionId,
        json_extract(p.payload_json,'$.nativeTurnRef.nativeId') AS nativeTurnId
      FROM orchestration_v2_projection_threads t
      JOIN orchestration_v2_projection_provider_turns p ON p.thread_id = t.thread_id
      LEFT JOIN orchestration_v2_projection_provider_threads pt ON pt.provider_thread_id = p.provider_thread_id
      LEFT JOIN orchestration_v2_projection_run_attempts a ON a.attempt_id = p.run_attempt_id
      WHERE ${selected} AND p.status NOT IN ('running','pending')
        AND json_extract(p.payload_json,'$.turnTokenUsage.localCommand') IS NOT 1
        AND json_extract(p.payload_json,'$.promptDropped') IS NOT 1`;
    const messages = yield* sql<{
      threadId: string;
      role: "user" | "assistant";
      timestamp: string;
      runId: string | null;
    }>`
      SELECT t.thread_id AS threadId, m.role, m.run_id AS runId,
        CASE m.role WHEN 'assistant' THEN m.updated_at ELSE m.created_at END AS timestamp
      FROM orchestration_v2_projection_threads t
      JOIN orchestration_v2_projection_messages m ON m.thread_id = t.thread_id
      LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = m.run_id
      LEFT JOIN orchestration_v2_projection_messages origin ON origin.message_id = json_extract(r.payload_json,'$.userMessageId')
      WHERE ${selected} AND m.streaming = 0 AND m.role IN ('user','assistant')
        AND json_extract(m.payload_json,'$.notification') IS NULL
        AND json_extract(m.payload_json,'$.scheduledTaskId') IS NULL
        AND json_extract(m.payload_json,'$.idleCompaction') IS NULL
        AND json_extract(m.payload_json,'$.delegatedCompletion') IS NULL
        AND (m.role <> 'user' OR coalesce(json_extract(m.payload_json,'$.createdBy'),'user') = 'user')
        AND (m.role = 'user' OR (
          coalesce(json_extract(origin.payload_json,'$.createdBy'),'user') = 'user'
          AND json_extract(origin.payload_json,'$.scheduledTaskId') IS NULL
          AND json_extract(origin.payload_json,'$.notification') IS NULL
        ))`;
    return { threads, turns, messages };
  });
  const data = yield* sql.withTransaction(read).pipe(
    Effect.mapError((error) =>
      error._tag === "UsageReadError"
        ? error
        : new UsageReadError({
            reason: "scanFailed",
            detail: "Project activity could not be read.",
            cause: error,
          }),
    ),
  );
  const archive = allowImportedHistory
    ? yield* readImportedProjectHistory(input.projectId).pipe(
        Effect.mapError(
          (cause) =>
            new UsageReadError({
              reason: "scanFailed",
              detail: "Imported project history could not be read.",
              cause,
            }),
        ),
      )
    : emptyBbHistory("restricted");
  const turns = [...data.turns];
  const byNativeTurn = new Map<string, number>();
  for (const [index, turn] of turns.entries()) {
    const key = nativeTurnKey(turn);
    if (key) byNativeTurn.set(key, index);
  }
  const bbId = (id: string) => "bb-history:" + id;
  const rows = archive.threads.map((row) => ({
    threadId: bbId(row.id),
    source: "bb" as const,
    title: row.title,
    updatedAt: isoDate(row.updated),
    archivedAt: row.archived === null ? null : isoDate(row.archived),
  }));
  // Only fold proven identical provider turns. A resumed native session can contain
  // additional BB turns, even when T3 holds another turn in that session.
  for (const row of archive.turns) {
    const turn = {
      ...row,
      threadId: bbId(row.threadId),
    };
    const key = nativeTurnKey(turn);
    const existing = key ? byNativeTurn.get(key) : undefined;
    if (existing === undefined) {
      if (key) byNativeTurn.set(key, turns.length);
      turns.push(turn);
    }
  }
  // A native session can be resumed in another project. Its overlapping turns cannot own the same usage twice.
  const sessionIds = [
    ...new Set(turns.flatMap((turn) => (turn.nativeSessionId ? [turn.nativeSessionId] : []))),
  ];
  const foreignTurns =
    scanUsage && sessionIds.length
      ? yield* sql<Turn>`
    SELECT p.thread_id AS threadId, p.started_at AS startedAt, p.completed_at AS completedAt,
      coalesce(json_extract(p.payload_json,'$.nativeTurnRef.driver'),pt.provider) AS providerId,
      coalesce(json_extract(p.payload_json,'$.nativeThreadRef.nativeId'),json_extract(pt.payload_json,'$.nativeThreadRef.nativeId')) AS nativeSessionId
    FROM orchestration_v2_projection_provider_turns p
    JOIN orchestration_v2_projection_threads t ON t.thread_id=p.thread_id
    LEFT JOIN orchestration_v2_projection_provider_threads pt ON pt.provider_thread_id=p.provider_thread_id
    WHERE t.project_id <> ${input.projectId} AND nativeSessionId IN (SELECT value FROM json_each(${encodeSessionIds(sessionIds)}))
    AND p.started_at IS NOT NULL AND p.completed_at IS NOT NULL`.pipe(
          Effect.mapError(
            (cause) =>
              new UsageReadError({
                reason: "scanFailed",
                detail: "Project usage ownership could not be read.",
                cause,
              }),
          ),
        )
      : [];
  const usage = yield* projectTranscriptTotals(turns, archive.messages, scanUsage, foreignTurns);
  const activities = data.messages.map(({ threadId, role, timestamp }) => ({
    threadId,
    role,
    timestampMs: Date.parse(timestamp),
  }));
  const t3Roles = new Set(data.messages.filter((m) => m.runId).map((m) => m.runId + "/" + m.role));
  const providers = new Map(archive.threads.map((t) => [t.id, t.provider]));
  for (const msg of archive.messages) {
    const key = nativeTurnKey({ ...msg, providerId: providers.get(msg.threadId) ?? null });
    const index = key ? byNativeTurn.get(key) : undefined;
    const owner = index === undefined ? undefined : data.turns[index];
    if (owner?.runId && t3Roles.has(owner.runId + "/" + msg.role)) continue;
    activities.push({ threadId: bbId(msg.threadId), role: msg.role, timestampMs: msg.timestampMs });
  }
  const hours = yield* Effect.try({
    try: () => calculateDevHours(activities, input.timeZone),
    catch: (cause) =>
      new UsageReadError({
        reason: "invalidWindow",
        detail: "Invalid project activity date or time zone.",
        cause,
      }),
  });
  return {
    history: {
      bbStatus: archive.status,
      bbThreads: archive.threads.length,
      firstActivityAt: activities.length
        ? isoDate(activities.reduce((at, x) => Math.min(at, x.timestampMs), Infinity))
        : null,
      lastActivityAt: activities.length
        ? isoDate(activities.reduce((at, x) => Math.max(at, x.timestampMs), -Infinity))
        : null,
    },
    days: hours.days,
    usage: usage.project,
    hours: hours.project,
    threads: [
      ...data.threads.map(({ topicTag, settled, ...t }) => ({
        ...t,
        source: "t3" as const,
        settled: settled === 1,
        topic: threadTopicFromTags(topicTag === null ? [] : [topicTag]),
      })),
      ...rows,
    ]
      .sort(
        (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.threadId.localeCompare(b.threadId),
      )
      .map((t) => ({
        ...t,
        threadId: ThreadId.make(t.threadId),
        usage: usage.threads.get(t.threadId) ?? emptyUsage(),
        hours: hours.threads.get(t.threadId) ?? {
          dailySpanMs: 0,
          threadUnionMs: 0,
          sessionMs: 0,
          messageCount: 0,
        },
      })),
  };
});

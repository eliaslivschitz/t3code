import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProjectDashboardInput } from "@t3tools/contracts/projectDashboard";
import { threadTopicFromTags } from "@t3tools/contracts/threadTags";
import { UsageReadError } from "@t3tools/contracts/usage";
import { calculateDevHours } from "@t3tools/shared/devHours";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";
import { emptyBbHistory } from "./bbHistory.ts";
import { readImportedProjectHistory } from "./bbProjectImport.ts";
import { listedThread, topicTagColumn } from "../project/threadTopicSql.ts";

import type { OwnedUsage } from "./usageAggregation.ts";
import { totalTokens, type UsageRecord } from "@t3tools/provider-core/server/usage";

const encodeSessionIds = (ids: readonly string[]) => JSON.stringify(ids);

const isoDate = (millis: number) => DateTime.formatIso(DateTime.makeUnsafe(millis));

export const emptyUsage = () => ({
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

export interface Turn {
  startedAt?: string | null | undefined;
  completedAt?: string | null | undefined;
  /** 1 while it works. Its usage is its own already and counts once it ends. */
  running?: number;
  turnId?: string;
  nativeSessionId?: string | null;
  /** The session the turn's run attempt named, kept after the thread moves on to a new one. */
  attemptSessionId?: string | null;
  nativeTurnId?: string | null;
  providerId?: string | null;
  runId?: string | null;
  instanceId?: string | null;
  threadId: string;
}
const tupleKey = (...parts: readonly (string | null | undefined)[]) => JSON.stringify(parts);

export function usageProvider(driver: string) {
  return driver
    .replace(/^acp-/, "")
    .replace(/^claudeAgent$|^claude-code$/, "claude")
    .replace(/^antigravity-cli$/, "antigravity");
}

function nativeTurnKey(turn: Pick<Turn, "providerId" | "nativeSessionId" | "nativeTurnId">) {
  if (!turn.providerId || !turn.nativeSessionId || !turn.nativeTurnId) return null;
  return tupleKey(usageProvider(turn.providerId), turn.nativeSessionId, turn.nativeTurnId);
}

/** Reads the usage since `sinceMs`. Files read after `freshSinceMs` are not looked at again. */
export type ScanUsage = (
  sinceMs: number,
  owned: OwnedUsage,
  freshSinceMs?: number,
) => Effect.Effect<void, UsageReadError>;

interface TurnSpan {
  start: number;
  end: number;
  latestEnd: number;
  turn: Turn;
}

/**
 * The turn at work then, or else the last one to have started: a turn's final request and the
 * helpers it left in the background are recorded after it ended. Undefined while two were at
 * work, because nothing tells their usage apart.
 */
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
    // A turn left open is over once its session went on to another.
    if (owner && spans[i]!.end === Infinity) continue;
    if (owner) return undefined;
    owner = spans[i]!.turn;
  }
  return owner ?? spans[lo - 1]?.turn;
}

const sessionKey = (provider: string, sessionId: string) => `${provider}\0${sessionId}`;

const sessionIdsOf = ({ nativeSessionId, attemptSessionId }: Turn) =>
  [...new Set([nativeSessionId, attemptSessionId])].flatMap((sessionId) => sessionId || []);

const sessionsOf = (turn: Turn) => {
  const { providerId } = turn;
  return providerId
    ? sessionIdsOf(turn).map((sessionId) => sessionKey(usageProvider(providerId), sessionId))
    : [];
};

/**
 * Which turn each record of a native session belongs to. A session can move between threads, so
 * every screen that names a thread for usage asks here. `archived` times turns that carry none.
 */
export function turnOwners(
  turns: Iterable<Turn>,
  archived?: (turn: Turn) => { start: number; end: number } | undefined,
) {
  const sessions = new Map<string, TurnSpan[]>();
  for (const turn of turns) {
    const keys = sessionsOf(turn);
    if (keys.length === 0) continue;
    const archive = archived?.(turn);
    const start = turn.startedAt ? Date.parse(turn.startedAt) : archive?.start;
    const ended = turn.completedAt ? Date.parse(turn.completedAt) : archive?.end;
    const end = turn.running ? Infinity : ended;
    if (
      start === undefined ||
      end === undefined ||
      Number.isNaN(start) ||
      Number.isNaN(end) ||
      start > end
    )
      continue;
    for (const session of keys) {
      const group = sessions.get(session) ?? [];
      group.push({ start, end, latestEnd: end, turn });
      sessions.set(session, group);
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
  const spansOf = (record: Pick<UsageRecord, "provider" | "sessionId">) =>
    sessions.get(sessionKey(record.provider, record.sessionId));
  return {
    sessions,
    ownerOf: (record: Pick<UsageRecord, "provider" | "sessionId" | "timestampMs">) => {
      const spans = spansOf(record);
      return spans && ownerAt(spans, record.timestampMs);
    },
    /** Whether any turn here ran the record's session. */
    ran: (record: Pick<UsageRecord, "provider" | "sessionId">) => spansOf(record) !== undefined,
  };
}

export const transcriptTotals = Effect.fn("UsageService.transcriptTotals")(function* (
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
  const counted = new Set(turns.filter((turn) => !turn.running));
  for (const turn of counted) {
    const thread = threads.get(turn.threadId) ?? emptyUsage();
    threads.set(turn.threadId, thread);
    thread.totalTurns++;
    project.totalTurns++;
  }
  if (!scan) return { project, threads };
  const owners = turnOwners([...turns, ...foreignTurns], (turn) =>
    ranges.get(
      tupleKey(turn.threadId.replace(/^bb-history:/, ""), turn.nativeSessionId, turn.nativeTurnId),
    ),
  );
  let first = Infinity;
  for (const spans of owners.sessions.values()) {
    for (const span of spans) if (counted.has(span.turn)) first = Math.min(first, span.start);
  }
  const ownerOf = (record: UsageRecord) => {
    const turn = owners.ownerOf(record);
    return turn && counted.has(turn) ? turn : undefined;
  };
  const measured = new Set<string>();
  const unpriced = new Set<Turn>();
  if (first < Infinity) {
    const sessionIds = new Set([...counted].flatMap(sessionIdsOf));
    const accepts = (record: UsageRecord) => ownerOf(record) !== undefined;
    const visit: OwnedUsage["visit"] = (record, price) => {
      const turn = ownerOf(record);
      if (!turn) return;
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
      measured.add(sessionKey(record.provider, record.sessionId));
      if (price.costSource === "unpriced") unpriced.add(turn);
    };
    yield* scan(first, { sessionIds, accepts, visit });
  }
  for (const turn of counted) {
    // Beside turns with usage, one without any stopped before its first request.
    if (!sessionsOf(turn).some((session) => measured.has(session))) continue;
    for (const dest of [project, threads.get(turn.threadId)!]) {
      dest.measuredTurns++;
      dest.completeTurns++;
      if (!unpriced.has(turn)) dest.pricedTurns++;
    }
  }
  return { project, threads };
});

/**
 * The turns of the threads `where` picks as `t`. Rolled-back and archived work still incurred
 * usage. A fork's inherited history is referenced by the UI, while each provider turn has exactly
 * one owning thread here. A turn that a crash left open ended with its run.
 */
export const selectTurns = (sql: SqlClient.SqlClient, where: Statement.Fragment) => sql<Turn>`
  SELECT t.thread_id AS threadId, a.run_id AS runId, p.provider_turn_id AS turnId,
    p.started_at AS startedAt, coalesce(p.completed_at, r.completed_at) AS completedAt,
    p.status = 'running' AND r.completed_at IS NULL AS running,
    coalesce(json_extract(p.payload_json,'$.nativeTurnRef.driver'),pt.provider) AS providerId,
    coalesce(pt.provider_instance_id, a.provider_instance_id) AS instanceId,
    coalesce(json_extract(p.payload_json,'$.nativeThreadRef.nativeId'),
      json_extract(pt.payload_json,'$.nativeThreadRef.nativeId')) AS nativeSessionId,
    json_extract(a.payload_json,'$.nativeThreadId') AS attemptSessionId,
    json_extract(p.payload_json,'$.nativeTurnRef.nativeId') AS nativeTurnId
  FROM orchestration_v2_projection_threads t
  JOIN orchestration_v2_projection_provider_turns p ON p.thread_id = t.thread_id
  LEFT JOIN orchestration_v2_projection_provider_threads pt ON pt.provider_thread_id = p.provider_thread_id
  LEFT JOIN orchestration_v2_projection_run_attempts a ON a.attempt_id = p.run_attempt_id
  LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = a.run_id
  WHERE ${where} AND p.status <> 'pending'
    AND json_extract(p.payload_json,'$.turnTokenUsage.localCommand') IS NOT 1
    AND json_extract(p.payload_json,'$.promptDropped') IS NOT 1`;

/** Picks the turns of `selectTurns` that ran in any of these native sessions. */
export const ranIn = (sql: SqlClient.SqlClient, sessionIds: readonly string[]) => {
  const ids = encodeSessionIds(sessionIds);
  return sql`(nativeSessionId IN (SELECT value FROM json_each(${ids}))
    OR attemptSessionId IN (SELECT value FROM json_each(${ids})))`;
};

/** A native session can be resumed in another thread, whose turns then own their part of its usage. */
export const selectForeignTurns = Effect.fn("UsageService.selectForeignTurns")(function* (
  sql: SqlClient.SqlClient,
  where: Statement.Fragment,
  turns: readonly Turn[],
) {
  const sessionIds = new Set(turns.flatMap(sessionIdsOf));
  if (sessionIds.size === 0) return [];
  // Checked first, because it spares most other turns from having their JSON read.
  const first = turns.map((turn) => turn.startedAt ?? "").toSorted()[0];
  return yield* selectTurns(
    sql,
    sql`NOT (${where}) AND (p.completed_at IS NULL OR p.completed_at >= ${first})
      AND ${ranIn(sql, [...sessionIds])}`,
  );
});

/** What the person wrote in the threads `where` picks as `t`, and the replies to it. */
export const selectMessages = (sql: SqlClient.SqlClient, where: Statement.Fragment) => sql<{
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
  WHERE ${where} AND m.streaming = 0 AND m.role IN ('user','assistant')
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
    const turns = yield* selectTurns(sql, selected);
    const messages = yield* selectMessages(sql, selected);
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
  // The import counts toward the project's usage and hours. Its threads are never listed.
  const bbId = (id: string) => "bb-history:" + id;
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
  const foreignTurns = scanUsage
    ? yield* selectForeignTurns(sql, selected, turns).pipe(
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
  const usage = yield* transcriptTotals(turns, archive.messages, scanUsage, foreignTurns);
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
    threads: data.threads.map(({ topicTag, settled, ...t }) => ({
      ...t,
      threadId: ThreadId.make(t.threadId),
      settled: settled === 1,
      topic: threadTopicFromTags(topicTag === null ? [] : [topicTag]),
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

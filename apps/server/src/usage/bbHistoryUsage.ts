import type * as NodeSqlite from "node:sqlite";

import * as DateTime from "effect/DateTime";

interface Counts {
  totalTokens: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
  cacheCreationTokens: number | null;
  reasoningTokens: number | null;
}
interface BbUsageTurn extends Counts {
  startedAt?: string;
  completedAt?: string;
  threadId: string;
  providerId: string;
  providerThreadId: string;
  nativeSessionId: string | null;
  nativeTurnId: string;
  model: string | null;
  complete: number;
  reportedUsd: null;
}

const emptyCounts = (): Counts => ({
  totalTokens: null,
  inputTokens: null,
  outputTokens: null,
  cachedInputTokens: null,
  cacheCreationTokens: null,
  reasoningTokens: null,
});
const categories = Object.keys(emptyCounts()) as (keyof Counts)[];

function counter(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function readCounts(encoded: unknown, provider: string): Counts | null {
  if (typeof encoded !== "string") return null;
  const parsed: unknown = JSON.parse(encoded);
  if (parsed === null || typeof parsed !== "object") return null;
  const raw = parsed as Record<string, unknown>;
  const output = counter(raw.outputTokens);
  const total = counter(raw.totalTokens);
  let input = counter(raw.inputTokens);
  const cached = counter(raw.cachedInputTokens);
  const writes = counter(raw.cacheWriteInputTokens);
  // Claude and Pi report uncached input separately. Codex input already includes cache.
  if ((provider === "claude-code" || provider === "pi") && input !== null && cached !== null) {
    input += cached;
  }
  let reads = counter(raw.cacheReadInputTokens);
  if (reads === null && cached !== null) {
    if (writes !== null && cached >= writes) reads = cached - writes;
    else if (provider === "codex" || cached === 0) reads = cached;
  }
  return {
    inputTokens: input,
    outputTokens: output,
    totalTokens: total ?? (input !== null && output !== null ? input + output : null),
    cachedInputTokens: reads,
    cacheCreationTokens: writes,
    reasoningTokens: counter(raw.reasoningOutputTokens),
  };
}

export async function readBbUsageTurns(
  db: NodeSqlite.DatabaseSync,
  threadIds: readonly string[],
): Promise<BbUsageTurn[]> {
  if (!threadIds.length) return [];
  const turns = new Map<string, BbUsageTurn>();
  const previous = new Map<string, Counts>();
  const models = new Map<string, string>();
  // Context-window occupancy and quota percentages are gauges, not billed tokens.
  const scan = db.prepare(`
    SELECT e.thread_id AS threadId,t.provider_id AS providerId,e.provider_thread_id AS sessionId,
      e.turn_id AS turnId,e.type,e.created_at AS recordedAt,e.sequence,
      CASE e.type WHEN 'client/turn/requested' THEN json_extract(e.data,'$.execution.model')
        WHEN 'thread/contextWindowUsage/updated' THEN json_extract(e.data,'$.contextWindowUsage.snapshot.model')
      END AS model,
      CASE e.type WHEN 'thread/tokenUsage/updated' THEN json_extract(e.data,'$.tokenUsage.total') END AS total,
      CASE e.type WHEN 'thread/tokenUsage/updated' THEN json_extract(e.data,'$.tokenUsage.last') END AS last
    FROM threads t JOIN events e ON e.thread_id=t.id
    WHERE t.id IN (SELECT value FROM json_each(?))
      AND e.type IN ('client/turn/requested','turn/started','turn/completed','thread/tokenUsage/updated','thread/contextWindowUsage/updated')
  `);
  const events: Record<string, NodeSqlite.SQLOutputValue>[] = [];
  for (let start = 0; start < threadIds.length; start += 8) {
    for (const event of scan.iterate(JSON.stringify(threadIds.slice(start, start + 8))))
      events.push(event);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  events.sort(
    (a, b) =>
      Number(a.recordedAt) - Number(b.recordedAt) ||
      String(a.threadId).localeCompare(String(b.threadId)) ||
      Number(a.sequence) - Number(b.sequence),
  );
  for (const row of events) {
    if (typeof row.threadId !== "string" || typeof row.providerId !== "string") continue;
    const { threadId, providerId } = row;
    if (row.type === "client/turn/requested") {
      if (typeof row.model === "string") models.set(threadId, row.model);
      else models.delete(threadId);
      continue;
    }
    if (typeof row.turnId !== "string") continue;
    const nativeSessionId = typeof row.sessionId === "string" ? row.sessionId : null;
    const sessionKey = JSON.stringify([providerId, nativeSessionId ?? threadId]);
    const key = JSON.stringify([sessionKey, row.turnId]);
    const turn: BbUsageTurn = turns.get(key) ?? {
      threadId,
      providerId,
      providerThreadId: nativeSessionId ?? threadId,
      nativeSessionId,
      nativeTurnId: row.turnId,
      model: models.get(threadId) ?? null,
      ...emptyCounts(),
      reportedUsd: null,
      complete: 0,
    };
    if (turn.threadId !== threadId) continue;
    turns.set(key, turn);
    if (typeof row.recordedAt === "number" && Number.isFinite(row.recordedAt)) {
      if (row.type === "turn/started")
        turn.startedAt = DateTime.formatIso(DateTime.makeUnsafe(row.recordedAt));
      if (row.type === "turn/completed")
        turn.completedAt = DateTime.formatIso(DateTime.makeUnsafe(row.recordedAt));
    }
    if (row.type === "thread/contextWindowUsage/updated" && typeof row.model === "string")
      turn.model = row.model;
    if (row.type !== "thread/tokenUsage/updated") continue;
    const total = readCounts(row.total, providerId);
    const last = readCounts(row.last, providerId);
    if (total?.totalTokens == null) continue;
    const prev = previous.get(sessionKey);
    previous.set(sessionKey, total);
    // Resumed or forked sessions may already contain previous work. Until a baseline
    // is known, only the last provider request can be attributed to this archive.
    const reset =
      prev?.totalTokens == null ||
      total.totalTokens < prev.totalTokens ||
      (last?.totalTokens === total.totalTokens && total.totalTokens !== prev.totalTokens);
    const delta = emptyCounts();
    for (const category of categories) {
      const current = total[category];
      const before = prev?.[category];
      delta[category] = reset
        ? (last?.[category] ?? null)
        : current == null || before == null || current < before
          ? null
          : current - before;
    }
    if (delta.totalTokens === null || (delta.totalTokens === 0 && turn.totalTokens !== null))
      continue;
    for (const category of categories) {
      const amount = delta[category];
      if (amount !== null) turn[category] = (turn[category] ?? 0) + amount;
    }
    turn.complete = Number(
      turn.inputTokens !== null &&
        turn.outputTokens !== null &&
        turn.totalTokens === turn.inputTokens + turn.outputTokens,
    );
  }
  return [...turns.values()];
}

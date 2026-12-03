import { ThreadId, UsageReadError, type ProjectDashboardInput } from "@t3tools/contracts";
import { calculateDevHours } from "@t3tools/shared/devHours";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { emptyBbHistory } from "./bbHistory.ts";
import { readImportedProjectHistory } from "./bbProjectImport.ts";
import { priceUsage, type RateTable } from "./usagePricing.ts";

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
  totalTokens?: number | null;
  nativeSessionId?: string | null;
  nativeTurnId?: string | null;
  providerId?: string | null;
  runId?: string | null;
  threadId: string;
  providerThreadId: string;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
  cacheCreationTokens: number | null;
  reasoningTokens: number | null;
  complete: number;
  reportedUsd: number | null;
}

function aggregateProjectTurns(
  turns: readonly Turn[],
  rates: RateTable,
  overrides: RateTable,
  aliases: ReadonlyMap<string, string>,
) {
  const project = emptyUsage();
  const threads = new Map<string, ReturnType<typeof emptyUsage>>();
  const countedSessionCosts = new Set<string>();
  for (const turn of turns) {
    const input = turn.inputTokens ?? 0;
    const output = turn.outputTokens ?? 0;
    const reads = turn.cachedInputTokens ?? 0;
    const writes = turn.cacheCreationTokens ?? 0;
    const measured =
      turn.totalTokens != null || turn.inputTokens !== null || turn.outputTokens !== null;
    let cost: number | null = null;
    if (turn.reportedUsd !== null) {
      cost = countedSessionCosts.has(turn.providerThreadId) ? 0 : turn.reportedUsd;
      countedSessionCosts.add(turn.providerThreadId);
    } else if (turn.complete && turn.model !== null) {
      const priced = priceUsage(
        rates,
        {
          model: aliases.get(turn.model) ?? turn.model,
          reportedCostUsd: null,
          speed: "standard",
          totals: {
            uncachedInputTokens: Math.max(0, input - reads - writes),
            cachedInputTokens: reads,
            cacheCreationTokens: writes,
            outputTokens: output,
            reasoningTokens: turn.reasoningTokens ?? 0,
          },
        },
        overrides,
      );
      if (priced.costSource !== "unpriced") cost = priced.costUsd;
    }
    const thread = threads.get(turn.threadId) ?? emptyUsage();
    threads.set(turn.threadId, thread);
    for (const totals of [thread, project]) {
      totals.totalTurns++;
      totals.measuredTurns += Number(measured);
      totals.completeTurns += Number(Boolean(turn.complete));
      totals.totalTokens += turn.totalTokens ?? input + output;
      for (const category of [
        "inputTokens",
        "outputTokens",
        "cachedInputTokens",
        "cacheCreationTokens",
        "reasoningTokens",
      ] as const) {
        const amount = turn[category];
        if (amount !== null) totals[category] = (totals[category] ?? 0) + amount;
      }
      if (cost !== null) {
        totals.costUsd = (totals.costUsd ?? 0) + cost;
        if (turn.reportedUsd === null)
          totals.estimatedCostUsd = (totals.estimatedCostUsd ?? 0) + cost;
        else totals.reportedCostUsd = (totals.reportedCostUsd ?? 0) + cost;
        totals.pricedTurns++;
      }
    }
  }
  return { project, threads };
}

function nativeTurnKey(turn: Pick<Turn, "providerId" | "nativeSessionId" | "nativeTurnId">) {
  if (!turn.providerId || !turn.nativeSessionId || !turn.nativeTurnId) return null;
  const driver = turn.providerId
    .replace(/^acp-/, "")
    .replace(/^claude-code$/, "claude")
    .replace(/^antigravity-cli$/, "antigravity");
  return JSON.stringify([driver, turn.nativeSessionId, turn.nativeTurnId]);
}

export const readProjectDashboard = Effect.fn("UsageService.readProjectDashboard")(function* (
  input: ProjectDashboardInput,
  rates: RateTable,
  overrides: RateTable,
  aliases: ReadonlyMap<string, string>,
  allowImportedHistory = false,
) {
  const sql = yield* SqlClient.SqlClient;
  const selected = sql`t.project_id = ${input.projectId} AND t.deleted_at IS NULL`;
  const read = Effect.gen(function* () {
    const projects = yield* sql`SELECT 1 FROM projection_projects WHERE project_id = ${input.projectId} AND deleted_at IS NULL`;
    if (!projects.length)
      return yield* new UsageReadError({ reason: "scanFailed", detail: "Project is unavailable." });
    const threads = yield* sql<{
      threadId: string;
      title: string;
      updatedAt: string;
      archivedAt: string | null;
    }>`
      SELECT t.thread_id AS threadId, t.title, t.updated_at AS updatedAt, t.archived_at AS archivedAt
      FROM orchestration_v2_projection_threads t WHERE ${selected}
      ORDER BY t.updated_at DESC, t.thread_id`;
    // Rolled-back and archived work still incurred usage. A fork's inherited history is
    // referenced by the UI, while each provider turn has exactly one owning thread here.
    const turns = yield* sql<Turn>`
      WITH reported AS MATERIALIZED (
        SELECT pt.provider_thread_id, json_extract(pt.payload_json,'$.contextUsage.cost.amount') AS usd
        FROM orchestration_v2_projection_threads t
        JOIN orchestration_v2_projection_provider_threads pt ON pt.thread_id = t.thread_id
        WHERE ${selected}
          AND json_extract(pt.payload_json,'$.contextUsage.cost.currency') = 'USD' COLLATE NOCASE
          AND json_extract(pt.payload_json,'$.contextUsage.cost.amount') >= 0
          AND json_extract(pt.payload_json,'$.forkedFrom') IS NULL
          AND json_extract(t.payload_json,'$.historyOrigin') IS NOT 'v1_import'
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_provider_threads sibling
            WHERE sibling.provider_session_id = pt.provider_session_id
              AND sibling.provider_thread_id <> pt.provider_thread_id
              AND json_extract(sibling.payload_json,'$.nativeThreadRef.nativeId')
                IS json_extract(pt.payload_json,'$.nativeThreadRef.nativeId'))
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_provider_turns shared
            WHERE shared.provider_thread_id = pt.provider_thread_id AND shared.thread_id <> t.thread_id)
      )
      SELECT t.thread_id AS threadId, p.provider_thread_id AS providerThreadId, a.run_id AS runId,
        coalesce(json_extract(p.payload_json,'$.nativeTurnRef.driver'),pt.provider) AS providerId,
        coalesce(json_extract(p.payload_json,'$.nativeThreadRef.nativeId'),
          json_extract(pt.payload_json,'$.nativeThreadRef.nativeId')) AS nativeSessionId,
        json_extract(p.payload_json,'$.nativeTurnRef.nativeId') AS nativeTurnId,
        CASE WHEN json_array_length(p.payload_json,'$.turnTokenUsage.models') > 1 THEN NULL
          ELSE coalesce(json_extract(p.payload_json,'$.turnTokenUsage.models[0]'),
            json_extract(p.payload_json,'$.model'), json_extract(r.payload_json,'$.modelSelection.model')) END AS model,
        json_extract(p.payload_json,'$.turnTokenUsage.inputTokens') AS inputTokens,
        json_extract(p.payload_json,'$.turnTokenUsage.outputTokens') AS outputTokens,
        json_extract(p.payload_json,'$.turnTokenUsage.cachedInputTokens') AS cachedInputTokens,
        json_extract(p.payload_json,'$.turnTokenUsage.cacheCreationTokens') AS cacheCreationTokens,
        json_extract(p.payload_json,'$.turnTokenUsage.reasoningTokens') AS reasoningTokens,
        json_extract(p.payload_json,'$.turnTokenUsage.usageStatus') IS 'complete' AS complete,
        reported.usd AS reportedUsd
      FROM orchestration_v2_projection_threads t
      JOIN orchestration_v2_projection_provider_turns p ON p.thread_id = t.thread_id
      LEFT JOIN orchestration_v2_projection_provider_threads pt ON pt.provider_thread_id = p.provider_thread_id
      LEFT JOIN reported ON reported.provider_thread_id = p.provider_thread_id
      LEFT JOIN orchestration_v2_projection_run_attempts a ON a.attempt_id = p.run_attempt_id
      LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = a.run_id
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
      providerThreadId: bbId(row.providerThreadId),
    };
    const key = nativeTurnKey(turn);
    const existing = key ? byNativeTurn.get(key) : undefined;
    if (existing === undefined) {
      if (key) byNativeTurn.set(key, turns.length);
      turns.push(turn);
    } else {
      const previous = turns[existing]!;
      if (
        !previous.complete &&
        (turn.complete || (previous.inputTokens === null && previous.outputTokens === null))
      ) {
        turns[existing] = {
          ...turn,
          threadId: previous.threadId,
          providerThreadId: previous.providerThreadId,
          reportedUsd: previous.reportedUsd ?? turn.reportedUsd,
          runId: previous.runId ?? null,
        };
      }
    }
  }
  const usage = aggregateProjectTurns(turns, rates, overrides, aliases);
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
    threads: [...data.threads.map((t) => ({ ...t, source: "t3" as const })), ...rows]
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

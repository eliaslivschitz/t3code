import type { ThreadStatistics, ThreadStatisticsInput } from "@t3tools/contracts/threadStatistics";
import { UsageReadError } from "@t3tools/contracts/usage";
import { calculateDevHours } from "@t3tools/shared/devHours";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { INTERACTIVE_REQUEST_TYPES } from "@t3tools/shared/turnFoldReplies";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  emptyUsage,
  type ScanUsage,
  selectForeignTurns,
  selectMessages,
  selectTurns,
  transcriptTotals,
  type Turn,
} from "./projectDashboard.ts";

/** Covers a turn's last lines, written after it ended, and a scan that was already reading then. */
const SETTLE_MS = 30_000;

/** The usage of every helper adds up under this name. */
const HELPERS = "helpers";

interface Span {
  readonly start: number;
  readonly end: number;
}

/** What can arrive while the agent still waits, so it does not show that it went on. */
const NOT_A_STEP = ["user_message", "notification", ...INTERACTIVE_REQUEST_TYPES];

/** How long a turn took, without the time it waited for the person. */
function workedMs(turn: Span, waits: readonly Span[]): number {
  let worked = turn.end - turn.start;
  let waitedUntil = turn.start;
  for (const wait of waits.toSorted((a, b) => a.start - b.start)) {
    const from = Math.max(waitedUntil, wait.start);
    const until = Math.min(turn.end, wait.end);
    if (until > from) {
      worked -= until - from;
      waitedUntil = until;
    }
  }
  return worked;
}

export const readThreadStatistics = Effect.fn("UsageService.readThreadStatistics")(function* (
  { threadId, timeZone }: ThreadStatisticsInput,
  scanUsage?: ScanUsage,
) {
  const sql = yield* SqlClient.SqlClient;
  // The thread, the agents it started, and the ones those started.
  const family = sql`(
    WITH RECURSIVE family(id) AS (
      SELECT ${threadId}
      UNION
      SELECT s.child_thread_id FROM family
      JOIN orchestration_v2_projection_subagents s ON s.thread_id = family.id
      WHERE s.child_thread_id IS NOT NULL
    )
    SELECT id FROM family)`;
  const selected = sql`t.thread_id IN ${family} AND t.deleted_at IS NULL`;
  const read = Effect.gen(function* () {
    const [thread] = yield* sql<{ createdAt: string }>`
      SELECT created_at AS createdAt FROM orchestration_v2_projection_threads
      WHERE thread_id = ${threadId} AND deleted_at IS NULL`;
    if (thread === undefined)
      return yield* new UsageReadError({ reason: "scanFailed", detail: "Thread is unavailable." });
    const turns = yield* selectTurns(sql, selected);
    // A helper on another machine: each message to it is a turn whose usage is not known here.
    const remote = yield* sql<Turn>`
      SELECT coalesce(json_extract(payload_json,'$.remoteChild.threadId'), subagent_id) AS threadId,
        started_at AS startedAt, completed_at AS completedAt, completed_at IS NULL AS running
      FROM orchestration_v2_projection_subagents
      WHERE thread_id IN ${family} AND driver = 'remote' AND status <> 'pending'`;
    // The agent waits until the answer or its own next step: some go on while a question is open,
    // and a card may never be answered.
    const waits = yield* sql<{
      turnId: string | null;
      startedAt: string;
      answeredAt: string | null;
      steppedAt: string | null;
    }>`
      SELECT i.provider_turn_id AS turnId, json_extract(i.payload_json,'$.startedAt') AS startedAt,
        json_extract(i.payload_json,'$.completedAt') AS answeredAt,
        (SELECT json_extract(step.payload_json,'$.startedAt')
          FROM orchestration_v2_projection_turn_items step
          WHERE step.run_id = i.run_id AND step.ordinal > i.ordinal
            AND step.type NOT IN ${sql.in(NOT_A_STEP)}
            AND json_extract(step.payload_json,'$.startedAt') > json_extract(i.payload_json,'$.startedAt')
          ORDER BY step.ordinal LIMIT 1) AS steppedAt
      FROM orchestration_v2_projection_threads t
      JOIN orchestration_v2_projection_turn_items i ON i.thread_id = t.thread_id
      WHERE ${selected} AND i.type IN ${sql.in([...INTERACTIVE_REQUEST_TYPES])}`;
    const messages = yield* selectMessages(sql, sql`t.thread_id = ${threadId}`);
    const foreignTurns =
      scanUsage === undefined ? [] : yield* selectForeignTurns(sql, selected, turns);
    return { thread, turns, remote, waits, messages, foreignTurns };
  });
  const { thread, turns, remote, waits, messages, foreignTurns } = yield* sql
    .withTransaction(read)
    .pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((error) =>
        error._tag === "UsageReadError"
          ? error
          : new UsageReadError({
              reason: "scanFailed",
              detail: "Thread activity could not be read.",
              cause: error,
            }),
      ),
    );
  const now = yield* Clock.currentTimeMillis;

  const spanOf = ({ startedAt, completedAt, running }: Turn): Span | undefined => {
    const start = Date.parse(startedAt ?? "");
    const end = running ? now : Date.parse(completedAt ?? "");
    return start <= end ? { start, end } : undefined;
  };
  const waitsByTurn = Map.groupBy(waits, (wait) => wait.turnId);
  /** Without an end while the agent still waits. */
  const waitsIn = (turn: Turn): Span[] =>
    (waitsByTurn.get(turn.turnId ?? null) ?? []).map(({ startedAt, answeredAt, steppedAt }) => {
      const ends = [answeredAt, steppedAt].flatMap((at) => (at === null ? [] : Date.parse(at)));
      return { start: Date.parse(startedAt), end: Math.min(...ends) };
    });
  const worked = (rows: readonly Turn[]) =>
    rows.reduce((sum, turn) => {
      const span = spanOf(turn);
      return span === undefined ? sum : sum + workedMs(span, waitsIn(turn));
    }, 0);
  const own = turns.filter((turn) => turn.threadId === threadId);
  const helpers = [...turns.filter((turn) => turn.threadId !== threadId), ...remote];

  const { project: hours } = yield* Effect.try({
    try: () =>
      calculateDevHours(
        messages.map(({ role, timestamp }) => ({
          threadId,
          role,
          timestampMs: Date.parse(timestamp),
        })),
        timeZone,
      ),
    catch: (cause) =>
      new UsageReadError({ reason: "invalidWindow", detail: "Invalid time zone.", cause }),
  });

  const statistics = {
    startedAt: thread.createdAt,
    workedMs: worked(own),
    workingAt: own.some(
      (turn) => turn.running && !waitsIn(turn).some((wait) => wait.end === Infinity),
    )
      ? DateTime.formatIso(DateTime.makeUnsafe(now))
      : null,
    messageCount: hours.messageCount,
    dailySpanMs: hours.dailySpanMs,
    sessionMs: hours.sessionMs,
    helpers: {
      count: new Set(helpers.map((turn) => turn.threadId)).size,
      workedMs: worked(helpers),
    },
    usage: null,
  } satisfies ThreadStatistics;
  const finished = [...own, ...helpers].filter((turn) => !turn.running);
  if (finished.length === 0)
    return { ...statistics, usage: { thread: emptyUsage(), helpers: emptyUsage() } };
  if (scanUsage === undefined) return statistics;

  const lastEnd = Math.max(...finished.map((turn) => spanOf(turn)?.end ?? 0));
  // While the next turn runs, the last one's final lines can wait for its end.
  const settleMs = own.some((turn) => turn.running) ? 0 : SETTLE_MS;
  const usage = yield* transcriptTotals(
    [...own, ...helpers.map((turn) => ({ ...turn, threadId: HELPERS }))],
    [],
    (sinceMs, owned) => scanUsage(sinceMs, owned, lastEnd + settleMs),
    foreignTurns,
  );
  return {
    ...statistics,
    usage: {
      thread: usage.threads.get(threadId) ?? emptyUsage(),
      helpers: usage.threads.get(HELPERS) ?? emptyUsage(),
    },
  } satisfies ThreadStatistics;
});

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  StallWatchdogHistoryEntry,
  StallWatchdogHistoryKind,
  type StallWatchdogCounts,
} from "@t3tools/contracts/stallWatchdog";

import { PersistenceDecodeError, PersistenceSqlError } from "./Errors.ts";

type StallWatchdogHistoryRepositoryError = PersistenceSqlError | PersistenceDecodeError;

const HistoryRow = Schema.Struct({ ...StallWatchdogHistoryEntry.fields, id: Schema.Number });

const KindCountRow = Schema.Struct({ kind: StallWatchdogHistoryKind, count: Schema.Number });

const HistoryQuery = Schema.Struct({
  limit: Schema.Number,
  before: Schema.NullOr(Schema.Number),
  kind: Schema.NullOr(StallWatchdogHistoryKind),
  threadId: Schema.NullOr(ThreadId),
});

/** What the stall watchdog decided and did, pruned to the owner's limit. */
export class StallWatchdogHistoryRepository extends Context.Service<
  StallWatchdogHistoryRepository,
  {
    /** Appends a row, then keeps only the newest `keep` rows. */
    readonly append: (
      entry: Omit<StallWatchdogHistoryEntry, "id">,
      keep: number,
    ) => Effect.Effect<void, StallWatchdogHistoryRepositoryError>;
    /** Newest first; `before` is an exclusive id cursor. */
    readonly list: (
      query: typeof HistoryQuery.Type,
    ) => Effect.Effect<
      ReadonlyArray<StallWatchdogHistoryEntry>,
      StallWatchdogHistoryRepositoryError
    >;
    readonly countsSince: (
      at: string,
    ) => Effect.Effect<StallWatchdogCounts, StallWatchdogHistoryRepositoryError>;
    readonly clear: Effect.Effect<void, StallWatchdogHistoryRepositoryError>;
  }
>()("t3/persistence/StallWatchdogHistory/StallWatchdogHistoryRepository") {}

const toSqlOrDecodeError =
  (sqlOperation: string, decodeOperation: string) =>
  (cause: unknown): StallWatchdogHistoryRepositoryError =>
    Schema.isSchemaError(cause)
      ? PersistenceDecodeError.fromSchemaError(decodeOperation, cause)
      : new PersistenceSqlError({ operation: sqlOperation, cause });

const COUNT_FIELD = {
  judge: "judgeCalls",
  nudge: "nudges",
  bead: "beadsFiled",
  skip: "skipped",
  error: "errors",
} as const satisfies Record<StallWatchdogHistoryKind, keyof StallWatchdogCounts>;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const listRows = SqlSchema.findAll({
    Request: HistoryQuery,
    Result: HistoryRow,
    execute: ({ limit, before, kind, threadId }) => sql`
      SELECT id, at, kind, thread_id AS "threadId", thread_title AS "threadTitle",
        trigger, stalled, action, confidence, outcome, detail
      FROM stall_watchdog_history
      WHERE (${before} IS NULL OR id < ${before})
        AND (${kind} IS NULL OR kind = ${kind})
        AND (${threadId} IS NULL OR thread_id = ${threadId})
      ORDER BY id DESC
      LIMIT ${limit}
    `,
  });

  const countRows = SqlSchema.findAll({
    Request: Schema.String,
    Result: KindCountRow,
    execute: (at) => sql`
      SELECT kind, COUNT(*) AS count FROM stall_watchdog_history WHERE at >= ${at} GROUP BY kind
    `,
  });

  const appendRow = (entry: Omit<StallWatchdogHistoryEntry, "id">, keep: number) =>
    sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`
          INSERT INTO stall_watchdog_history
            (at, kind, thread_id, thread_title, trigger, stalled, action, confidence, outcome, detail)
          VALUES (
            ${entry.at}, ${entry.kind}, ${entry.threadId}, ${entry.threadTitle}, ${entry.trigger},
            ${entry.stalled}, ${entry.action}, ${entry.confidence}, ${entry.outcome}, ${entry.detail}
          )
        `;
        yield* sql`
          DELETE FROM stall_watchdog_history
          WHERE id <= (SELECT id FROM stall_watchdog_history ORDER BY id DESC LIMIT 1 OFFSET ${keep})
        `;
      }),
    );

  return StallWatchdogHistoryRepository.of({
    append: Effect.fn("StallWatchdogHistoryRepository.append")((entry, keep) =>
      appendRow(entry, keep).pipe(
        Effect.mapError(
          (cause) => new PersistenceSqlError({ operation: "appendStallWatchdogHistory", cause }),
        ),
      ),
    ),
    list: Effect.fn("StallWatchdogHistoryRepository.list")((query) =>
      listRows(query).pipe(
        Effect.map((rows) => rows.map((row) => ({ ...row, id: String(row.id) }))),
        Effect.mapError(toSqlOrDecodeError("listStallWatchdogHistory", "StallWatchdogHistoryRow")),
      ),
    ),
    countsSince: Effect.fn("StallWatchdogHistoryRepository.countsSince")((at) =>
      countRows(at).pipe(
        Effect.map((rows) => {
          const counts = { judgeCalls: 0, nudges: 0, beadsFiled: 0, skipped: 0, errors: 0 };
          for (const row of rows) counts[COUNT_FIELD[row.kind]] = row.count;
          return counts;
        }),
        Effect.mapError(toSqlOrDecodeError("countStallWatchdogHistory", "KindCountRow")),
      ),
    ),
    clear: sql`DELETE FROM stall_watchdog_history`.pipe(
      Effect.asVoid,
      Effect.mapError(
        (cause) => new PersistenceSqlError({ operation: "clearStallWatchdogHistory", cause }),
      ),
      Effect.withSpan("StallWatchdogHistoryRepository.clear"),
    ),
  });
});

export const layer = Layer.effect(StallWatchdogHistoryRepository, make);

import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // AUTOINCREMENT keeps ids rising after a clear, so a client's paging cursor never matches a new row.
  yield* sql`
    CREATE TABLE IF NOT EXISTS stall_watchdog_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      kind TEXT NOT NULL,
      thread_id TEXT,
      thread_title TEXT,
      trigger TEXT,
      stalled REAL,
      action TEXT,
      confidence REAL,
      outcome TEXT NOT NULL,
      detail TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_stall_watchdog_history_at ON stall_watchdog_history (at)
  `;
});

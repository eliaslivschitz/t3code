import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS response_time_checks (
      run_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      checked_at TEXT NOT NULL,
      check_json TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_response_time_checks_thread ON response_time_checks (thread_id)
  `;
});

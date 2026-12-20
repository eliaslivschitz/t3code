import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS lifecycle_hook_runs (
      hook_run_id TEXT PRIMARY KEY,
      rule_id TEXT NOT NULL,
      rule_name TEXT NOT NULL,
      rule_version TEXT NOT NULL,
      action TEXT NOT NULL,
      event TEXT NOT NULL,
      outcome TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      status TEXT NOT NULL,
      reason TEXT,
      result_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_lifecycle_hook_runs_thread
    ON lifecycle_hook_runs(thread_id, created_at, hook_run_id)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_lifecycle_hook_runs_created
    ON lifecycle_hook_runs(created_at, hook_run_id)
  `;
  // Queries that read only active rows repeat this predicate verbatim, which is how SQLite knows
  // the partial index holds every row they need.
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_lifecycle_hook_runs_active
    ON lifecycle_hook_runs(thread_id, rule_id, created_at, hook_run_id)
    WHERE status IN ('queued', 'running')
  `;
});

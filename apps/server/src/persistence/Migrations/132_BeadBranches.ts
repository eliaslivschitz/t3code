import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Which branches each Beads issue was worked on, by branch name, so a link outlives the
  // thread and the worktree that made it.
  yield* sql`
    CREATE TABLE IF NOT EXISTS bead_branches (
      project_id TEXT NOT NULL,
      bead_id TEXT NOT NULL,
      branch TEXT NOT NULL,
      linked_at TEXT NOT NULL,
      linked_by_thread_id TEXT,
      tip_at_link TEXT,
      merged_tip_sha TEXT,
      abandoned_at TEXT,
      abandon_reason TEXT,
      PRIMARY KEY (project_id, bead_id, branch)
    ) WITHOUT ROWID
  `;
});

import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS beads_thread_sync_cursor (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      last_sequence INTEGER NOT NULL
    )
  `;
  // The beads the sync closed when their thread settled: only these reopen with the thread.
  // wake_noted: an automatic wake already left its note, so another one does not repeat it.
  yield* sql`
    CREATE TABLE IF NOT EXISTS beads_thread_sync_closed (
      thread_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      bead_id TEXT NOT NULL,
      wake_noted INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (thread_id, project_id, bead_id)
    )
  `;
});

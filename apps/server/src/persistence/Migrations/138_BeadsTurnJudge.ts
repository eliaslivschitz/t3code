import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS beads_turn_judge (
      thread_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL
    ) WITHOUT ROWID
  `;
});

import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Set once a merge of the branch did what the owner chose, so a bead reopened later stays open.
  yield* sql`ALTER TABLE bead_branches ADD COLUMN merge_handled_at TEXT`;
  // What a scheduled task does after its run ends, and how long its gate script may take. NULL is
  // what every task did before there was a choice.
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN after_run_json TEXT`;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN gate_timeout_seconds INTEGER`;
});

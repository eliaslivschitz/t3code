import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    DELETE FROM orchestration_v2_effect_outbox
    WHERE effect_type = 'work-items.detach'
  `;
  yield* sql`DROP TABLE IF EXISTS work_item_verifications`;
  yield* sql`DROP TABLE IF EXISTS work_items`;
});

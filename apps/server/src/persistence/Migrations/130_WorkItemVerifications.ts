import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE work_items ADD COLUMN active_thread_id TEXT`;
  // Latest verification is denormalized so streamed summaries never join the history table.
  yield* sql`
    ALTER TABLE work_items ADD COLUMN review_verdict TEXT
    CHECK (review_verdict IS NULL OR review_verdict IN ('accepted', 'rejected', 'needs_owner'))
  `;
  yield* sql`
    ALTER TABLE work_items ADD COLUMN review_gap TEXT
    CHECK (review_gap IS NULL OR review_gap IN ('partial', 'no_evidence', 'unrelated'))
  `;
  yield* sql`ALTER TABLE work_items ADD COLUMN review_at TEXT`;

  yield* sql`
    CREATE TABLE work_item_verifications (
      id TEXT PRIMARY KEY,
      work_item_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
      verdict TEXT NOT NULL CHECK (verdict IN ('accepted', 'rejected', 'needs_owner')),
      gap TEXT CHECK (gap IS NULL OR gap IN ('partial', 'no_evidence', 'unrelated')),
      claim TEXT NOT NULL,
      probability REAL,
      engine TEXT,
      model TEXT,
      thread_id TEXT,
      created_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX work_item_verifications_item_created_idx
    ON work_item_verifications (work_item_id, created_at DESC)
  `;
});

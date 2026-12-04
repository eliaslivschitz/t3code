import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE memory_items (
      id TEXT PRIMARY KEY NOT NULL,
      source_ref TEXT NOT NULL,
      version INTEGER NOT NULL CHECK (version >= 1),
      supersedes_id TEXT REFERENCES memory_items(id),
      kind TEXT NOT NULL CHECK (kind IN ('preference', 'decision', 'note')),
      text TEXT NOT NULL,
      text_key TEXT NOT NULL,
      origin_ref TEXT NOT NULL,
      project_id TEXT,
      status TEXT NOT NULL CHECK (status IN ('active', 'superseded', 'forgotten')),
      created_at TEXT NOT NULL,
      UNIQUE (source_ref, version),
      CHECK ((version = 1) = (supersedes_id IS NULL))
    )
  `;

  yield* sql`
    CREATE UNIQUE INDEX memory_items_one_active
      ON memory_items (source_ref)
      WHERE status = 'active'
  `;

  yield* sql`
    CREATE UNIQUE INDEX memory_items_origin_text
      ON memory_items (origin_ref, text_key)
      WHERE origin_ref LIKE 't3:message:%'
  `;

  yield* sql`
    CREATE INDEX memory_items_active_recent
      ON memory_items (status, kind, created_at DESC)
      WHERE status = 'active'
  `;

  yield* sql`
    CREATE TABLE memory_sync (
      item_id TEXT NOT NULL REFERENCES memory_items(id) ON DELETE CASCADE,
      backend TEXT NOT NULL CHECK (backend IN ('honcho', 'lobu')),
      op TEXT NOT NULL CHECK (op IN ('upsert', 'forget')),
      state TEXT NOT NULL CHECK (state IN ('pending', 'done', 'failed')),
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      remote_id TEXT,
      last_error TEXT,
      next_attempt_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (item_id, backend, op)
    )
  `;

  yield* sql`
    CREATE INDEX memory_sync_due
      ON memory_sync (next_attempt_at)
      WHERE state = 'pending'
  `;

  yield* sql`
    CREATE INDEX effect_outbox_memory_inflight
      ON orchestration_v2_effect_outbox (effect_type, status)
      WHERE effect_type = 'memory.extract' AND status IN ('pending', 'running')
  `;
});

import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // SQLite CHECK guards ASCII whitespace; the contract schema trims full Unicode whitespace.
  yield* sql`
    CREATE TABLE work_items (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL CHECK (length(trim(title, ' ' || char(9, 10, 13))) > 0),
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('todo', 'in_progress', 'done', 'canceled')),
      home_kind TEXT NOT NULL CHECK (home_kind IN ('environment', 'project', 'thread')),
      home_project_id TEXT,
      home_thread_id TEXT,
      parent_id TEXT REFERENCES work_items(id) ON DELETE CASCADE,
      sort_key TEXT NOT NULL CHECK (length(sort_key) > 0),
      origin_created_by TEXT NOT NULL CHECK (origin_created_by IN ('user', 'agent', 'system')),
      origin_creation_source TEXT NOT NULL CHECK (
        origin_creation_source IN ('web', 'mobile', 'mcp', 'provider', 'server')
      ),
      origin_thread_id TEXT,
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_seq INTEGER NOT NULL DEFAULT 0,
      completed_at TEXT,
      CHECK (
        (home_kind = 'environment' AND home_project_id IS NULL AND home_thread_id IS NULL) OR
        (home_kind = 'project' AND home_project_id IS NOT NULL AND home_thread_id IS NULL) OR
        (home_kind = 'thread' AND home_project_id IS NULL AND home_thread_id IS NOT NULL)
      ),
      CHECK (parent_id IS NULL OR parent_id != id),
      CHECK (
        (status IN ('done', 'canceled') AND completed_at IS NOT NULL) OR
        (status IN ('todo', 'in_progress') AND completed_at IS NULL)
      )
    )
  `;

  yield* sql`
    CREATE INDEX work_items_home_project_status_idx
    ON work_items (home_kind, home_project_id, status)
  `;

  yield* sql`
    CREATE INDEX work_items_home_thread_idx
    ON work_items (home_thread_id)
  `;

  yield* sql`
    CREATE INDEX work_items_origin_thread_idx
    ON work_items (origin_thread_id)
  `;

  yield* sql`
    CREATE INDEX work_items_parent_sort_idx
    ON work_items (parent_id, sort_key)
  `;

  yield* sql`
    CREATE INDEX work_items_root_home_sort_idx
    ON work_items (home_kind, home_project_id, home_thread_id, sort_key)
    WHERE parent_id IS NULL
  `;

  yield* sql`
    CREATE INDEX work_items_status_updated_idx
    ON work_items (status, updated_at DESC, updated_seq DESC, id DESC)
  `;

  yield* sql`
    CREATE INDEX work_items_open_updated_idx
    ON work_items (
      (CASE WHEN status IN ('todo', 'in_progress') THEN 0 ELSE 1 END) ASC,
      updated_at DESC,
      updated_seq DESC,
      id DESC
    )
  `;
});

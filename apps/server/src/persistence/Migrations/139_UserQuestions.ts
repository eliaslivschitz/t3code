import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS user_questions (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      project_id TEXT,
      thread_title TEXT NOT NULL,
      message_id TEXT NOT NULL,
      run_id TEXT,
      short_question TEXT NOT NULL,
      original_text TEXT NOT NULL,
      short_answer TEXT NOT NULL DEFAULT '',
      topic TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open',
      source TEXT NOT NULL DEFAULT 'turnEnd',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      answered_at TEXT,
      UNIQUE (thread_id, message_id)
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_user_questions_status_updated
    ON user_questions (status, updated_at DESC)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_user_questions_thread
    ON user_questions (thread_id, created_at DESC)
  `;
});

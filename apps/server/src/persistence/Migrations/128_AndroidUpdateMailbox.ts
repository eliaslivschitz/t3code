import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS android_update_mailbox_enrollments (
      enrollment_id TEXT PRIMARY KEY,
      client_id TEXT NOT NULL,
      device_name TEXT NOT NULL,
      app_variant TEXT NOT NULL,
      app_version TEXT NOT NULL,
      mailbox_proof_key_thumbprint TEXT NOT NULL,
      connect_proof_key_thumbprint TEXT NOT NULL,
      owner_session_id TEXT NOT NULL,
      owner_subject TEXT NOT NULL,
      cloud_linked_user_id TEXT,
      token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      last_seen_at TEXT,
      expires_at TEXT NOT NULL,
      revoked_at TEXT
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_android_mailbox_enrollments_client
    ON android_update_mailbox_enrollments (client_id, revoked_at, expires_at)
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_android_mailbox_enrollments_connect_key
    ON android_update_mailbox_enrollments (connect_proof_key_thumbprint, revoked_at)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS android_update_mailbox_jobs (
      job_id TEXT PRIMARY KEY,
      enrollment_id TEXT NOT NULL,
      client_id TEXT NOT NULL,
      artifact_kind TEXT NOT NULL,
      update_target TEXT NOT NULL,
      file_name TEXT NOT NULL,
      spool_rel_path TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      state TEXT NOT NULL,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 5,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      terminal_at TEXT,
      last_receipt_json TEXT,
      revoked_at TEXT
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_android_mailbox_jobs_enrollment_state
    ON android_update_mailbox_jobs (enrollment_id, state, expires_at)
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_android_mailbox_jobs_expires
    ON android_update_mailbox_jobs (expires_at)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS android_update_mailbox_receipts (
      job_id TEXT NOT NULL,
      receipt_id TEXT NOT NULL,
      status TEXT NOT NULL,
      detail_json TEXT,
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (job_id, receipt_id)
    )
  `;
});

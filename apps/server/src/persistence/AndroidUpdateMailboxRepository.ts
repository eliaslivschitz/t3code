import {
  AndroidUpdateArtifactKind,
  AndroidUpdateJobState,
  AndroidUpdateTarget,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { PersistenceSqlError } from "./Errors.ts";

export interface MailboxEnrollmentRow {
  readonly enrollmentId: string;
  readonly clientId: string;
  readonly deviceName: string;
  readonly appVariant: "plus";
  readonly appVersion: string;
  readonly mailboxProofKeyThumbprint: string;
  readonly connectProofKeyThumbprint: string;
  readonly ownerSessionId: string;
  readonly ownerSubject: string;
  readonly cloudLinkedUserId: string | null;
  readonly tokenHash: string;
  readonly createdAt: string;
  readonly lastSeenAt: string | null;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
}

export interface MailboxJobRow {
  readonly jobId: string;
  readonly enrollmentId: string;
  readonly clientId: string;
  readonly artifactKind: AndroidUpdateArtifactKind;
  readonly updateTarget: AndroidUpdateTarget;
  readonly fileName: string;
  readonly spoolRelPath: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly state: AndroidUpdateJobState;
  readonly attemptCount: number;
  readonly maxAttempts: number;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly updatedAt: string;
  readonly terminalAt: string | null;
  readonly lastReceiptJson: string | null;
  readonly revokedAt: string | null;
}

const NON_TERMINAL_MAILBOX_JOB_STATES = [
  "queued",
  "downloaded",
  "notifications_disabled",
] as const satisfies ReadonlyArray<AndroidUpdateJobState>;

const isNonTerminalSet = new Set<string>(NON_TERMINAL_MAILBOX_JOB_STATES);

export const isNonTerminalMailboxJobState = (state: AndroidUpdateJobState): boolean =>
  isNonTerminalSet.has(state);

const isArtifactKind = Schema.is(AndroidUpdateArtifactKind);
const isUpdateTarget = Schema.is(AndroidUpdateTarget);
const isJobState = Schema.is(AndroidUpdateJobState);

interface RawEnrollmentRow {
  readonly enrollment_id: string;
  readonly client_id: string;
  readonly device_name: string;
  readonly app_variant: string;
  readonly app_version: string;
  readonly mailbox_proof_key_thumbprint: string;
  readonly connect_proof_key_thumbprint: string;
  readonly owner_session_id: string;
  readonly owner_subject: string;
  readonly cloud_linked_user_id: string | null;
  readonly token_hash: string;
  readonly created_at: string;
  readonly last_seen_at: string | null;
  readonly expires_at: string;
  readonly revoked_at: string | null;
}

interface RawJobRow {
  readonly job_id: string;
  readonly enrollment_id: string;
  readonly client_id: string;
  readonly artifact_kind: string;
  readonly update_target: string;
  readonly file_name: string;
  readonly spool_rel_path: string;
  readonly size_bytes: number;
  readonly sha256: string;
  readonly state: string;
  readonly attempt_count: number;
  readonly max_attempts: number;
  readonly created_at: string;
  readonly expires_at: string;
  readonly updated_at: string;
  readonly terminal_at: string | null;
  readonly last_receipt_json: string | null;
  readonly revoked_at: string | null;
}

function mapEnrollment(row: RawEnrollmentRow): MailboxEnrollmentRow {
  return {
    enrollmentId: row.enrollment_id,
    clientId: row.client_id,
    deviceName: row.device_name,
    appVariant: "plus",
    appVersion: row.app_version,
    mailboxProofKeyThumbprint: row.mailbox_proof_key_thumbprint,
    connectProofKeyThumbprint: row.connect_proof_key_thumbprint,
    ownerSessionId: row.owner_session_id,
    ownerSubject: row.owner_subject,
    cloudLinkedUserId: row.cloud_linked_user_id,
    tokenHash: row.token_hash,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
  };
}

function mapJob(row: RawJobRow): MailboxJobRow {
  return {
    jobId: row.job_id,
    enrollmentId: row.enrollment_id,
    clientId: row.client_id,
    artifactKind: isArtifactKind(row.artifact_kind) ? row.artifact_kind : "apk",
    updateTarget: isUpdateTarget(row.update_target) ? row.update_target : "plus",
    fileName: row.file_name,
    spoolRelPath: row.spool_rel_path,
    sizeBytes: Number(row.size_bytes),
    sha256: row.sha256,
    state: isJobState(row.state) ? row.state : "failed",
    attemptCount: Number(row.attempt_count),
    maxAttempts: Number(row.max_attempts),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    updatedAt: row.updated_at,
    terminalAt: row.terminal_at,
    lastReceiptJson: row.last_receipt_json,
    revokedAt: row.revoked_at,
  };
}

const sqlError = (operation: string) => (cause: unknown) =>
  new PersistenceSqlError({ operation, cause });

export class AndroidUpdateMailboxRepository extends Context.Service<
  AndroidUpdateMailboxRepository,
  {
    readonly insertEnrollment: (
      row: MailboxEnrollmentRow,
    ) => Effect.Effect<void, PersistenceSqlError>;
    readonly updateEnrollmentInPlace: (input: {
      readonly enrollmentId: string;
      readonly deviceName: string;
      readonly appVersion: string;
      readonly ownerSessionId: string;
      readonly ownerSubject: string;
      readonly cloudLinkedUserId: string | null;
      readonly tokenHash?: string;
      readonly expiresAt: string;
    }) => Effect.Effect<void, PersistenceSqlError>;
    readonly replaceEnrollmentAtomically: (input: {
      readonly enrollment: MailboxEnrollmentRow;
      readonly migrateFromEnrollmentIds: ReadonlyArray<string>;
      readonly nowIso: string;
    }) => Effect.Effect<void, PersistenceSqlError>;
    readonly findEnrollmentByTokenHash: (
      tokenHash: string,
    ) => Effect.Effect<Option.Option<MailboxEnrollmentRow>, PersistenceSqlError>;
    readonly findEnrollmentById: (
      enrollmentId: string,
    ) => Effect.Effect<Option.Option<MailboxEnrollmentRow>, PersistenceSqlError>;
    readonly listActiveEnrollmentsByClientId: (
      clientId: string,
      nowIso: string,
    ) => Effect.Effect<ReadonlyArray<MailboxEnrollmentRow>, PersistenceSqlError>;
    readonly listAllEnrollments: () => Effect.Effect<
      ReadonlyArray<MailboxEnrollmentRow>,
      PersistenceSqlError
    >;
    readonly listActiveEnrollments: (
      nowIso: string,
    ) => Effect.Effect<ReadonlyArray<MailboxEnrollmentRow>, PersistenceSqlError>;
    readonly touchEnrollmentLastSeen: (
      enrollmentId: string,
      lastSeenAt: string,
    ) => Effect.Effect<void, PersistenceSqlError>;
    readonly revokeEnrollmentById: (
      enrollmentId: string,
      revokedAt: string,
    ) => Effect.Effect<boolean, PersistenceSqlError>;
    readonly revokeEnrollmentsByClientId: (
      clientId: string,
      revokedAt: string,
    ) => Effect.Effect<number, PersistenceSqlError>;
    readonly revokeEnrollmentsByConnectProofKey: (
      connectProofKeyThumbprint: string,
      revokedAt: string,
    ) => Effect.Effect<number, PersistenceSqlError>;
    readonly revokeEnrollmentsExceptConnectProofKey: (
      keepConnectProofKeyThumbprint: string | null,
      revokedAt: string,
    ) => Effect.Effect<number, PersistenceSqlError>;
    readonly revokeEnrollmentsByOwnerSubject: (
      ownerSubject: string,
      revokedAt: string,
    ) => Effect.Effect<number, PersistenceSqlError>;
    readonly hasActiveSessionForProofKey: (
      proofKeyThumbprint: string,
      nowIso: string,
    ) => Effect.Effect<boolean, PersistenceSqlError>;
    readonly migratePendingJobs: (
      fromEnrollmentId: string,
      toEnrollmentId: string,
      updatedAt: string,
    ) => Effect.Effect<number, PersistenceSqlError>;
    readonly insertJob: (job: MailboxJobRow) => Effect.Effect<void, PersistenceSqlError>;
    readonly findJobById: (
      jobId: string,
    ) => Effect.Effect<Option.Option<MailboxJobRow>, PersistenceSqlError>;
    readonly listPendingJobsForEnrollment: (
      enrollmentId: string,
      nowIso: string,
    ) => Effect.Effect<ReadonlyArray<MailboxJobRow>, PersistenceSqlError>;
    readonly listAllNonTerminalJobs: () => Effect.Effect<
      ReadonlyArray<MailboxJobRow>,
      PersistenceSqlError
    >;
    readonly listRecentJobs: (
      limit: number,
    ) => Effect.Effect<ReadonlyArray<MailboxJobRow>, PersistenceSqlError>;
    readonly findMatchingPendingJob: (input: {
      readonly enrollmentId: string;
      readonly artifactKind: AndroidUpdateArtifactKind;
      readonly updateTarget: AndroidUpdateTarget;
      readonly sha256: string;
      readonly nowIso: string;
    }) => Effect.Effect<Option.Option<MailboxJobRow>, PersistenceSqlError>;
    readonly revokePendingJobsForTargetExcept: (input: {
      readonly enrollmentId: string;
      readonly artifactKind: AndroidUpdateArtifactKind;
      readonly updateTarget: AndroidUpdateTarget;
      readonly keepJobId?: string;
      readonly revokedAt: string;
    }) => Effect.Effect<ReadonlyArray<MailboxJobRow>, PersistenceSqlError>;
    readonly revokePendingJobsForInactiveEnrollments: (
      nowIso: string,
    ) => Effect.Effect<ReadonlyArray<MailboxJobRow>, PersistenceSqlError>;
    readonly revokePendingJobsForEnrollmentIds: (
      enrollmentIds: ReadonlyArray<string>,
      revokedAt: string,
    ) => Effect.Effect<ReadonlyArray<MailboxJobRow>, PersistenceSqlError>;
    readonly pruneOldHistory: (cutoffIso: string) => Effect.Effect<void, PersistenceSqlError>;
    readonly expirePastDueJobs: (
      nowIso: string,
    ) => Effect.Effect<ReadonlyArray<MailboxJobRow>, PersistenceSqlError>;
    readonly revokeJobById: (
      jobId: string,
      revokedAt: string,
    ) => Effect.Effect<Option.Option<MailboxJobRow>, PersistenceSqlError>;
    readonly hasReceipt: (
      jobId: string,
      receiptId: string,
    ) => Effect.Effect<boolean, PersistenceSqlError>;
    readonly recordReceiptAndUpdateJob: (input: {
      readonly jobId: string;
      readonly receiptId: string;
      readonly receiptStatus: string;
      readonly detailJson: string | null;
      readonly nextState: AndroidUpdateJobState;
      readonly attemptCount: number;
      readonly nowIso: string;
      readonly terminalAt: string | null;
    }) => Effect.Effect<void, PersistenceSqlError>;
  }
>()("t3/persistence/AndroidUpdateMailboxRepository") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const insertEnrollment: AndroidUpdateMailboxRepository["Service"]["insertEnrollment"] = (row) =>
    sql`
      INSERT INTO android_update_mailbox_enrollments (
        enrollment_id,
        client_id,
        device_name,
        app_variant,
        app_version,
        mailbox_proof_key_thumbprint,
        connect_proof_key_thumbprint,
        owner_session_id,
        owner_subject,
        cloud_linked_user_id,
        token_hash,
        created_at,
        last_seen_at,
        expires_at,
        revoked_at
      )
      VALUES (
        ${row.enrollmentId},
        ${row.clientId},
        ${row.deviceName},
        ${row.appVariant},
        ${row.appVersion},
        ${row.mailboxProofKeyThumbprint},
        ${row.connectProofKeyThumbprint},
        ${row.ownerSessionId},
        ${row.ownerSubject},
        ${row.cloudLinkedUserId},
        ${row.tokenHash},
        ${row.createdAt},
        ${row.lastSeenAt},
        ${row.expiresAt},
        ${row.revokedAt}
      )
    `.pipe(
      Effect.asVoid,
      Effect.mapError(sqlError("AndroidUpdateMailboxRepository.insertEnrollment")),
    );

  const updateEnrollmentInPlace: AndroidUpdateMailboxRepository["Service"]["updateEnrollmentInPlace"] =
    (input) =>
      (input.tokenHash !== undefined
        ? sql`
            UPDATE android_update_mailbox_enrollments
            SET
              device_name = ${input.deviceName},
              app_version = ${input.appVersion},
              owner_session_id = ${input.ownerSessionId},
              owner_subject = ${input.ownerSubject},
              cloud_linked_user_id = ${input.cloudLinkedUserId},
              token_hash = ${input.tokenHash},
              expires_at = ${input.expiresAt}
            WHERE enrollment_id = ${input.enrollmentId}
              AND revoked_at IS NULL
          `
        : sql`
            UPDATE android_update_mailbox_enrollments
            SET
              device_name = ${input.deviceName},
              app_version = ${input.appVersion},
              owner_session_id = ${input.ownerSessionId},
              owner_subject = ${input.ownerSubject},
              cloud_linked_user_id = ${input.cloudLinkedUserId},
              expires_at = ${input.expiresAt}
            WHERE enrollment_id = ${input.enrollmentId}
              AND revoked_at IS NULL
          `
      ).pipe(
        Effect.asVoid,
        Effect.mapError(sqlError("AndroidUpdateMailboxRepository.updateEnrollmentInPlace")),
      );

  const replaceEnrollmentAtomically: AndroidUpdateMailboxRepository["Service"]["replaceEnrollmentAtomically"] =
    (input) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* insertEnrollment(input.enrollment);
            for (const prevId of input.migrateFromEnrollmentIds) {
              yield* migratePendingJobs(prevId, input.enrollment.enrollmentId, input.nowIso);
              yield* revokeEnrollmentById(prevId, input.nowIso);
            }
          }),
        )
        .pipe(
          Effect.asVoid,
          Effect.mapError(sqlError("AndroidUpdateMailboxRepository.replaceEnrollmentAtomically")),
        );

  const findEnrollmentByTokenHash: AndroidUpdateMailboxRepository["Service"]["findEnrollmentByTokenHash"] =
    (tokenHash) =>
      sql<RawEnrollmentRow>`
        SELECT *
        FROM android_update_mailbox_enrollments
        WHERE token_hash = ${tokenHash}
        LIMIT 1
      `.pipe(
        Effect.map((rows) => Option.fromUndefinedOr(rows[0]).pipe(Option.map(mapEnrollment))),
        Effect.mapError(sqlError("AndroidUpdateMailboxRepository.findEnrollmentByTokenHash")),
      );

  const findEnrollmentById: AndroidUpdateMailboxRepository["Service"]["findEnrollmentById"] = (
    enrollmentId,
  ) =>
    sql<RawEnrollmentRow>`
      SELECT *
      FROM android_update_mailbox_enrollments
      WHERE enrollment_id = ${enrollmentId}
      LIMIT 1
    `.pipe(
      Effect.map((rows) => Option.fromUndefinedOr(rows[0]).pipe(Option.map(mapEnrollment))),
      Effect.mapError(sqlError("AndroidUpdateMailboxRepository.findEnrollmentById")),
    );

  const listActiveEnrollmentsByClientId: AndroidUpdateMailboxRepository["Service"]["listActiveEnrollmentsByClientId"] =
    (clientId, nowIso) =>
      sql<RawEnrollmentRow>`
        SELECT *
        FROM android_update_mailbox_enrollments
        WHERE client_id = ${clientId}
          AND revoked_at IS NULL
          AND expires_at > ${nowIso}
        ORDER BY created_at DESC
      `.pipe(
        Effect.map((rows) => rows.map(mapEnrollment)),
        Effect.mapError(sqlError("AndroidUpdateMailboxRepository.listActiveEnrollmentsByClientId")),
      );

  const listAllEnrollments: AndroidUpdateMailboxRepository["Service"]["listAllEnrollments"] = () =>
    sql<RawEnrollmentRow>`
      SELECT *
      FROM android_update_mailbox_enrollments
      ORDER BY created_at DESC
      LIMIT 64
    `.pipe(
      Effect.map((rows) => rows.map(mapEnrollment)),
      Effect.mapError(sqlError("AndroidUpdateMailboxRepository.listAllEnrollments")),
    );

  const listActiveEnrollments: AndroidUpdateMailboxRepository["Service"]["listActiveEnrollments"] =
    (nowIso) =>
      sql<RawEnrollmentRow>`
        SELECT *
        FROM android_update_mailbox_enrollments
        WHERE revoked_at IS NULL
          AND expires_at > ${nowIso}
        ORDER BY created_at DESC
      `.pipe(
        Effect.map((rows) => rows.map(mapEnrollment)),
        Effect.mapError(sqlError("AndroidUpdateMailboxRepository.listActiveEnrollments")),
      );

  const touchEnrollmentLastSeen: AndroidUpdateMailboxRepository["Service"]["touchEnrollmentLastSeen"] =
    (enrollmentId, lastSeenAt) =>
      sql`
        UPDATE android_update_mailbox_enrollments
        SET last_seen_at = ${lastSeenAt}
        WHERE enrollment_id = ${enrollmentId}
      `.pipe(
        Effect.asVoid,
        Effect.mapError(sqlError("AndroidUpdateMailboxRepository.touchEnrollmentLastSeen")),
      );

  const revokeEnrollmentById: AndroidUpdateMailboxRepository["Service"]["revokeEnrollmentById"] = (
    enrollmentId,
    revokedAt,
  ) =>
    sql<{ readonly enrollment_id: string }>`
      UPDATE android_update_mailbox_enrollments
      SET revoked_at = ${revokedAt}
      WHERE enrollment_id = ${enrollmentId}
        AND revoked_at IS NULL
      RETURNING enrollment_id
    `.pipe(
      Effect.map((rows) => rows.length > 0),
      Effect.mapError(sqlError("AndroidUpdateMailboxRepository.revokeEnrollmentById")),
    );

  const revokeEnrollmentsByClientId: AndroidUpdateMailboxRepository["Service"]["revokeEnrollmentsByClientId"] =
    (clientId, revokedAt) =>
      sql<{ readonly enrollment_id: string }>`
        UPDATE android_update_mailbox_enrollments
        SET revoked_at = ${revokedAt}
        WHERE client_id = ${clientId}
          AND revoked_at IS NULL
        RETURNING enrollment_id
      `.pipe(
        Effect.map((rows) => rows.length),
        Effect.mapError(sqlError("AndroidUpdateMailboxRepository.revokeEnrollmentsByClientId")),
      );

  const revokeEnrollmentsByConnectProofKey: AndroidUpdateMailboxRepository["Service"]["revokeEnrollmentsByConnectProofKey"] =
    (connectProofKeyThumbprint, revokedAt) =>
      sql<{ readonly enrollment_id: string }>`
        UPDATE android_update_mailbox_enrollments
        SET revoked_at = ${revokedAt}
        WHERE connect_proof_key_thumbprint = ${connectProofKeyThumbprint}
          AND revoked_at IS NULL
        RETURNING enrollment_id
      `.pipe(
        Effect.map((rows) => rows.length),
        Effect.mapError(
          sqlError("AndroidUpdateMailboxRepository.revokeEnrollmentsByConnectProofKey"),
        ),
      );

  const revokeEnrollmentsExceptConnectProofKey: AndroidUpdateMailboxRepository["Service"]["revokeEnrollmentsExceptConnectProofKey"] =
    (keepConnectProofKeyThumbprint, revokedAt) =>
      sql<{ readonly enrollment_id: string }>`
        UPDATE android_update_mailbox_enrollments
        SET revoked_at = ${revokedAt}
        WHERE connect_proof_key_thumbprint IS NOT ${keepConnectProofKeyThumbprint}
          AND revoked_at IS NULL
        RETURNING enrollment_id
      `.pipe(
        Effect.map((rows) => rows.length),
        Effect.mapError(
          sqlError("AndroidUpdateMailboxRepository.revokeEnrollmentsExceptConnectProofKey"),
        ),
      );

  const revokeEnrollmentsByOwnerSubject: AndroidUpdateMailboxRepository["Service"]["revokeEnrollmentsByOwnerSubject"] =
    (ownerSubject, revokedAt) =>
      sql<{ readonly enrollment_id: string }>`
        UPDATE android_update_mailbox_enrollments
        SET revoked_at = ${revokedAt}
        WHERE owner_subject = ${ownerSubject}
          AND revoked_at IS NULL
        RETURNING enrollment_id
      `.pipe(
        Effect.map((rows) => rows.length),
        Effect.mapError(sqlError("AndroidUpdateMailboxRepository.revokeEnrollmentsByOwnerSubject")),
      );

  const hasActiveSessionForProofKey: AndroidUpdateMailboxRepository["Service"]["hasActiveSessionForProofKey"] =
    (proofKeyThumbprint, nowIso) =>
      sql<{ readonly session_id: string }>`
        SELECT session_id
        FROM auth_sessions
        WHERE proof_key_thumbprint = ${proofKeyThumbprint}
          AND revoked_at IS NULL
          AND expires_at > ${nowIso}
        LIMIT 1
      `.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.mapError(sqlError("AndroidUpdateMailboxRepository.hasActiveSessionForProofKey")),
      );

  const migratePendingJobs: AndroidUpdateMailboxRepository["Service"]["migratePendingJobs"] = (
    fromEnrollmentId,
    toEnrollmentId,
    updatedAt,
  ) =>
    sql<{ readonly job_id: string }>`
      UPDATE android_update_mailbox_jobs
      SET enrollment_id = ${toEnrollmentId},
          updated_at = ${updatedAt}
      WHERE enrollment_id = ${fromEnrollmentId}
        AND state IN ('queued', 'downloaded', 'notifications_disabled', 'staged_notified')
        AND revoked_at IS NULL
      RETURNING job_id
    `.pipe(
      Effect.map((rows) => rows.length),
      Effect.mapError(sqlError("AndroidUpdateMailboxRepository.migratePendingJobs")),
    );

  const insertJob: AndroidUpdateMailboxRepository["Service"]["insertJob"] = (job) =>
    sql`
      INSERT INTO android_update_mailbox_jobs (
        job_id,
        enrollment_id,
        client_id,
        artifact_kind,
        update_target,
        file_name,
        spool_rel_path,
        size_bytes,
        sha256,
        state,
        attempt_count,
        max_attempts,
        created_at,
        expires_at,
        updated_at,
        terminal_at,
        last_receipt_json,
        revoked_at
      )
      VALUES (
        ${job.jobId},
        ${job.enrollmentId},
        ${job.clientId},
        ${job.artifactKind},
        ${job.updateTarget},
        ${job.fileName},
        ${job.spoolRelPath},
        ${job.sizeBytes},
        ${job.sha256},
        ${job.state},
        ${job.attemptCount},
        ${job.maxAttempts},
        ${job.createdAt},
        ${job.expiresAt},
        ${job.updatedAt},
        ${job.terminalAt},
        ${job.lastReceiptJson},
        ${job.revokedAt}
      )
    `.pipe(Effect.asVoid, Effect.mapError(sqlError("AndroidUpdateMailboxRepository.insertJob")));

  const findJobById: AndroidUpdateMailboxRepository["Service"]["findJobById"] = (jobId) =>
    sql<RawJobRow>`
      SELECT *
      FROM android_update_mailbox_jobs
      WHERE job_id = ${jobId}
      LIMIT 1
    `.pipe(
      Effect.map((rows) => Option.fromUndefinedOr(rows[0]).pipe(Option.map(mapJob))),
      Effect.mapError(sqlError("AndroidUpdateMailboxRepository.findJobById")),
    );

  const listPendingJobsForEnrollment: AndroidUpdateMailboxRepository["Service"]["listPendingJobsForEnrollment"] =
    (enrollmentId, nowIso) =>
      sql<RawJobRow>`
        SELECT *
        FROM android_update_mailbox_jobs
        WHERE enrollment_id = ${enrollmentId}
          AND state IN ('queued', 'downloaded', 'notifications_disabled')
          AND revoked_at IS NULL
          AND expires_at > ${nowIso}
        ORDER BY created_at ASC, job_id ASC
      `.pipe(
        Effect.map((rows) => rows.map(mapJob)),
        Effect.mapError(sqlError("AndroidUpdateMailboxRepository.listPendingJobsForEnrollment")),
      );

  const listAllNonTerminalJobs: AndroidUpdateMailboxRepository["Service"]["listAllNonTerminalJobs"] =
    () =>
      sql<RawJobRow>`
        SELECT *
        FROM android_update_mailbox_jobs
        WHERE state IN ('queued', 'downloaded', 'notifications_disabled')
          AND revoked_at IS NULL
        ORDER BY created_at ASC
      `.pipe(
        Effect.map((rows) => rows.map(mapJob)),
        Effect.mapError(sqlError("AndroidUpdateMailboxRepository.listAllNonTerminalJobs")),
      );

  const listRecentJobs: AndroidUpdateMailboxRepository["Service"]["listRecentJobs"] = (limit) =>
    sql<RawJobRow>`
      SELECT *
      FROM android_update_mailbox_jobs
      ORDER BY created_at DESC
      LIMIT ${limit}
    `.pipe(
      Effect.map((rows) => rows.map(mapJob)),
      Effect.mapError(sqlError("AndroidUpdateMailboxRepository.listRecentJobs")),
    );

  const findMatchingPendingJob: AndroidUpdateMailboxRepository["Service"]["findMatchingPendingJob"] =
    (input) =>
      sql<RawJobRow>`
        SELECT *
        FROM android_update_mailbox_jobs
        WHERE enrollment_id = ${input.enrollmentId}
          AND artifact_kind = ${input.artifactKind}
          AND update_target = ${input.updateTarget}
          AND sha256 = ${input.sha256}
          AND state IN ('queued', 'downloaded', 'notifications_disabled')
          AND revoked_at IS NULL
          AND expires_at > ${input.nowIso}
        ORDER BY created_at DESC
        LIMIT 1
      `.pipe(
        Effect.map((rows) => Option.fromUndefinedOr(rows[0]).pipe(Option.map(mapJob))),
        Effect.mapError(sqlError("AndroidUpdateMailboxRepository.findMatchingPendingJob")),
      );

  const revokePendingJobsForTargetExcept: AndroidUpdateMailboxRepository["Service"]["revokePendingJobsForTargetExcept"] =
    (input) =>
      (input.keepJobId === undefined
        ? sql<RawJobRow>`
            UPDATE android_update_mailbox_jobs
            SET state = 'revoked',
                revoked_at = ${input.revokedAt},
                terminal_at = ${input.revokedAt},
                updated_at = ${input.revokedAt}
            WHERE enrollment_id = ${input.enrollmentId}
              AND artifact_kind = ${input.artifactKind}
              AND update_target = ${input.updateTarget}
              AND state IN ('queued', 'downloaded', 'notifications_disabled')
              AND revoked_at IS NULL
            RETURNING *
          `
        : sql<RawJobRow>`
            UPDATE android_update_mailbox_jobs
            SET state = 'revoked',
                revoked_at = ${input.revokedAt},
                terminal_at = ${input.revokedAt},
                updated_at = ${input.revokedAt}
            WHERE enrollment_id = ${input.enrollmentId}
              AND artifact_kind = ${input.artifactKind}
              AND update_target = ${input.updateTarget}
              AND job_id != ${input.keepJobId}
              AND state IN ('queued', 'downloaded', 'notifications_disabled')
              AND revoked_at IS NULL
            RETURNING *
          `
      ).pipe(
        Effect.map((rows) => rows.map(mapJob)),
        Effect.mapError(
          sqlError("AndroidUpdateMailboxRepository.revokePendingJobsForTargetExcept"),
        ),
      );

  const revokePendingJobsForInactiveEnrollments: AndroidUpdateMailboxRepository["Service"]["revokePendingJobsForInactiveEnrollments"] =
    (nowIso) =>
      sql<RawJobRow>`
        UPDATE android_update_mailbox_jobs
        SET state = 'revoked',
            revoked_at = ${nowIso},
            terminal_at = COALESCE(terminal_at, ${nowIso}),
            updated_at = ${nowIso}
        WHERE state IN ('queued', 'downloaded', 'notifications_disabled')
          AND revoked_at IS NULL
          AND enrollment_id IN (
            SELECT enrollment_id
            FROM android_update_mailbox_enrollments
            WHERE revoked_at IS NOT NULL
               OR expires_at <= ${nowIso}
          )
        RETURNING *
      `.pipe(
        Effect.map((rows) => rows.map(mapJob)),
        Effect.mapError(
          sqlError("AndroidUpdateMailboxRepository.revokePendingJobsForInactiveEnrollments"),
        ),
      );

  const revokePendingJobsForEnrollmentIds: AndroidUpdateMailboxRepository["Service"]["revokePendingJobsForEnrollmentIds"] =
    Effect.fn("AndroidUpdateMailboxRepository.revokePendingJobsForEnrollmentIds")(
      function* (enrollmentIds, revokedAt) {
        const revoked: Array<MailboxJobRow> = [];
        for (const enrollmentId of enrollmentIds) {
          const rows = yield* sql<RawJobRow>`
          UPDATE android_update_mailbox_jobs
          SET state = 'revoked',
              revoked_at = ${revokedAt},
              terminal_at = COALESCE(terminal_at, ${revokedAt}),
              updated_at = ${revokedAt}
          WHERE enrollment_id = ${enrollmentId}
            AND state IN ('queued', 'downloaded', 'notifications_disabled')
            AND revoked_at IS NULL
          RETURNING *
        `.pipe(
            Effect.mapError(
              sqlError("AndroidUpdateMailboxRepository.revokePendingJobsForEnrollmentIds"),
            ),
          );
          for (const row of rows) {
            revoked.push(mapJob(row));
          }
        }
        return revoked;
      },
    );

  const pruneOldHistory: AndroidUpdateMailboxRepository["Service"]["pruneOldHistory"] = (
    cutoffIso,
  ) =>
    sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            DELETE FROM android_update_mailbox_receipts
            WHERE recorded_at < ${cutoffIso}
          `;
          yield* sql`
            DELETE FROM android_update_mailbox_jobs
            WHERE state NOT IN ('queued', 'downloaded', 'notifications_disabled')
              AND COALESCE(terminal_at, updated_at) < ${cutoffIso}
          `;
          yield* sql`
            DELETE FROM android_update_mailbox_enrollments
            WHERE (revoked_at IS NOT NULL AND revoked_at < ${cutoffIso})
               OR (expires_at < ${cutoffIso})
          `;
        }),
      )
      .pipe(
        Effect.asVoid,
        Effect.mapError(sqlError("AndroidUpdateMailboxRepository.pruneOldHistory")),
      );

  const expirePastDueJobs: AndroidUpdateMailboxRepository["Service"]["expirePastDueJobs"] = (
    nowIso,
  ) =>
    sql<RawJobRow>`
      UPDATE android_update_mailbox_jobs
      SET state = 'expired',
          terminal_at = ${nowIso},
          updated_at = ${nowIso}
      WHERE state IN ('queued', 'downloaded', 'notifications_disabled')
        AND revoked_at IS NULL
        AND expires_at <= ${nowIso}
      RETURNING *
    `.pipe(
      Effect.map((rows) => rows.map(mapJob)),
      Effect.mapError(sqlError("AndroidUpdateMailboxRepository.expirePastDueJobs")),
    );

  const revokeJobById: AndroidUpdateMailboxRepository["Service"]["revokeJobById"] = (
    jobId,
    revokedAt,
  ) =>
    sql<RawJobRow>`
      UPDATE android_update_mailbox_jobs
      SET state = 'revoked',
          revoked_at = ${revokedAt},
          terminal_at = COALESCE(terminal_at, ${revokedAt}),
          updated_at = ${revokedAt}
      WHERE job_id = ${jobId}
        AND state IN ('queued', 'downloaded', 'notifications_disabled')
        AND revoked_at IS NULL
      RETURNING *
    `.pipe(
      Effect.map((rows) => Option.fromUndefinedOr(rows[0]).pipe(Option.map(mapJob))),
      Effect.mapError(sqlError("AndroidUpdateMailboxRepository.revokeJobById")),
    );

  const hasReceipt: AndroidUpdateMailboxRepository["Service"]["hasReceipt"] = (jobId, receiptId) =>
    sql<{ readonly receipt_id: string }>`
      SELECT receipt_id
      FROM android_update_mailbox_receipts
      WHERE job_id = ${jobId}
        AND receipt_id = ${receiptId}
      LIMIT 1
    `.pipe(
      Effect.map((rows) => rows.length > 0),
      Effect.mapError(sqlError("AndroidUpdateMailboxRepository.hasReceipt")),
    );

  const recordReceiptAndUpdateJob: AndroidUpdateMailboxRepository["Service"]["recordReceiptAndUpdateJob"] =
    (input) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`
              INSERT INTO android_update_mailbox_receipts (
                job_id,
                receipt_id,
                status,
                detail_json,
                recorded_at
              )
              VALUES (
                ${input.jobId},
                ${input.receiptId},
                ${input.receiptStatus},
                ${input.detailJson},
                ${input.nowIso}
              )
            `;
            yield* sql`
              UPDATE android_update_mailbox_jobs
              SET state = ${input.nextState},
                  attempt_count = ${input.attemptCount},
                  updated_at = ${input.nowIso},
                  terminal_at = COALESCE(terminal_at, ${input.terminalAt}),
                  last_receipt_json = ${input.detailJson}
              WHERE job_id = ${input.jobId}
            `;
          }),
        )
        .pipe(
          Effect.asVoid,
          Effect.mapError(sqlError("AndroidUpdateMailboxRepository.recordReceiptAndUpdateJob")),
        );

  return AndroidUpdateMailboxRepository.of({
    insertEnrollment,
    updateEnrollmentInPlace,
    replaceEnrollmentAtomically,
    findEnrollmentByTokenHash,
    findEnrollmentById,
    listActiveEnrollmentsByClientId,
    listAllEnrollments,
    listActiveEnrollments,
    touchEnrollmentLastSeen,
    revokeEnrollmentById,
    revokeEnrollmentsByClientId,
    revokeEnrollmentsByConnectProofKey,
    revokeEnrollmentsExceptConnectProofKey,
    revokeEnrollmentsByOwnerSubject,
    hasActiveSessionForProofKey,
    migratePendingJobs,
    insertJob,
    findJobById,
    listPendingJobsForEnrollment,
    listAllNonTerminalJobs,
    listRecentJobs,
    findMatchingPendingJob,
    revokePendingJobsForTargetExcept,
    revokePendingJobsForInactiveEnrollments,
    revokePendingJobsForEnrollmentIds,
    pruneOldHistory,
    expirePastDueJobs,
    revokeJobById,
    hasReceipt,
    recordReceiptAndUpdateJob,
  });
});

export const layer = Layer.effect(AndroidUpdateMailboxRepository, make);

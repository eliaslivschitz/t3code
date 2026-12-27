// oxlint-disable-next-line effecttsgo/node-builtin-import -- Streams artifact SHA-256 digests and random tokens.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Manages immutable spool files in stateDir with atomic temp+rename.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Resolves and validates spool paths inside stateDir.
import * as NodePath from "node:path";
import {
  AuthAccessWriteScope,
  type AndroidUpdateArtifactKind,
  type AndroidUpdateEnrollmentSummary,
  type AndroidUpdateJobState,
  type AndroidUpdateJobSummary,
  type AndroidUpdateTarget,
  type PhoneBridgeMailboxEnrollInput,
  type PhoneBridgeMailboxEnrollResult,
  PhoneBridgeError,
} from "@t3tools/contracts";
import { computeDpopJwkThumbprint, type DpopPublicJwk } from "@t3tools/shared/dpop";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import { CLOUD_CONNECT_SUBJECT, type AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import * as PairingGrantStore from "../auth/PairingGrantStore.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { verifyRequestDpopProof } from "../auth/dpop.ts";
import { CLOUD_LINK_REVOKED, CLOUD_LINKED_USER_ID } from "../cloud/config.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as AndroidUpdateMailboxRepository from "../persistence/AndroidUpdateMailboxRepository.ts";
import * as ManagedLimits from "../policy/managedLimits.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as PhoneBridgeBroker from "./PhoneBridgeBroker.ts";

const ANDROID_MAILBOX_BASE_ROUTE = "/api/android-updates/mailbox";
export const ANDROID_MAILBOX_PING_ROUTE = `${ANDROID_MAILBOX_BASE_ROUTE}/ping`;
export const ANDROID_MAILBOX_BUILD_STATUS_ROUTE = `${ANDROID_MAILBOX_BASE_ROUTE}/build-status`;
export const ANDROID_MAILBOX_JOBS_ROUTE = `${ANDROID_MAILBOX_BASE_ROUTE}/jobs`;
export const ANDROID_MAILBOX_JOB_ARTIFACT_ROUTE = `${ANDROID_MAILBOX_BASE_ROUTE}/jobs/:jobId/artifact`;
export const ANDROID_MAILBOX_JOB_RECEIPT_ROUTE = `${ANDROID_MAILBOX_BASE_ROUTE}/jobs/:jobId/receipt`;
export const ANDROID_MAILBOX_JOB_LITE_URL_ROUTE = `${ANDROID_MAILBOX_BASE_ROUTE}/jobs/:jobId/lite-transfer-url`;

const ENROLLMENT_TTL_MS = Duration.toMillis(Duration.days(14));
const ENROLLMENT_ROTATE_WITHIN_MS = Duration.toMillis(Duration.days(3));
const HISTORY_RETENTION_MS = Duration.toMillis(Duration.days(30));
const DEFAULT_JOB_TTL_MS = Duration.toMillis(Duration.hours(72));
const MAX_JOB_TTL_MS = Duration.toMillis(Duration.days(7));
const DEFAULT_MAX_ATTEMPTS = 5;
const LITE_TRANSFER_OFFER_TTL_MS = 5 * 60_000;
const LAST_SEEN_TOUCH_INTERVAL_MS = 60_000;

export interface AndroidUpdateMailboxQuotas {
  readonly maxArtifactBytes: number;
  readonly maxTotalSpoolBytes: number;
  readonly maxActiveJobsGlobal: number;
  readonly maxActiveJobsPerEnrollment: number;
}

const DEFAULT_MAILBOX_QUOTAS: AndroidUpdateMailboxQuotas = {
  maxArtifactBytes: 256 * 1024 * 1024,
  maxTotalSpoolBytes: 512 * 1024 * 1024,
  maxActiveJobsGlobal: 16,
  maxActiveJobsPerEnrollment: 8,
};

export interface MailboxAuthenticatedPrincipal {
  readonly enrollmentId: string;
  readonly clientId: string;
  readonly appVariant: "plus";
  readonly mailboxProofKeyThumbprint: string;
}

export interface MailboxAuthFailure {
  readonly _tag: "MailboxAuthFailure";
  readonly status: 401 | 403 | 503;
  readonly reason: string;
  readonly dpopFailureReason?: string;
}

export interface EnqueueAndroidUpdateInput {
  readonly releaseOffer?: {
    readonly jobId?: string;
    readonly beforePublish?: (jobId: string) => Effect.Effect<void, PhoneBridgeError>;
    readonly expectedSha256: string;
    readonly clientId: string;
    readonly connectProofKeyThumbprint: string;
  };
  readonly clientId?: string | undefined;
  readonly enrollmentId?: string | undefined;
  readonly localPath: string;
  readonly artifactKind: AndroidUpdateArtifactKind;
  readonly updateTarget: AndroidUpdateTarget;
  readonly ttlMs?: number | undefined;
  readonly maxAttempts?: number | undefined;
}

export interface MailboxJobArtifactHandle {
  readonly jobId: string;
  readonly fileName: string;
  readonly spoolPath: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly artifactKind: AndroidUpdateArtifactKind;
  readonly updateTarget: AndroidUpdateTarget;
}

export interface RecordMailboxReceiptInput {
  readonly receiptId: string;
  readonly status:
    | "downloaded"
    | "staged_notified"
    | "notifications_disabled"
    | "imported"
    | "already_imported"
    | "failed";
  readonly retryable?: boolean | undefined;
  readonly detail?: Record<string, unknown> | undefined;
}

export interface RecordMailboxReceiptResult {
  readonly ok: true;
  readonly idempotent: boolean;
  readonly jobId: string;
  readonly state: AndroidUpdateJobState;
  readonly attemptCount: number;
}

export class AndroidUpdateMailbox extends Context.Service<
  AndroidUpdateMailbox,
  {
    readonly enrollDevice: (input: {
      readonly session: AuthenticatedSession;
      readonly request: PhoneBridgeMailboxEnrollInput;
    }) => Effect.Effect<PhoneBridgeMailboxEnrollResult, PhoneBridgeError>;
    /** Revoking releases the enrolled clientId, so `caller` may revoke only its own device's enrollments without `access:write`. */
    readonly revokeEnrollments: (
      input: {
        readonly enrollmentId?: string | undefined;
        readonly clientId?: string | undefined;
      },
      caller: Pick<AuthenticatedSession, "scopes" | "proofKeyThumbprint">,
    ) => Effect.Effect<number, PhoneBridgeError>;
    readonly authenticateMailboxRequest: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<MailboxAuthenticatedPrincipal, MailboxAuthFailure>;
    readonly checkReleaseDestination: (
      clientId: string,
      thumbprint: string,
    ) => Effect.Effect<void, PhoneBridgeError>;
    readonly enqueueUpdate: (
      input: EnqueueAndroidUpdateInput,
    ) => Effect.Effect<
      { readonly job: AndroidUpdateJobSummary; readonly deduplicated: boolean },
      PhoneBridgeError
    >;
    readonly listPendingJobsForPrincipal: (
      principal: MailboxAuthenticatedPrincipal,
    ) => Effect.Effect<ReadonlyArray<AndroidUpdateJobSummary>, PhoneBridgeError>;
    readonly resolveArtifactForPrincipal: (
      principal: MailboxAuthenticatedPrincipal,
      jobId: string,
    ) => Effect.Effect<Option.Option<MailboxJobArtifactHandle>, PhoneBridgeError>;
    readonly recordReceiptForPrincipal: (
      principal: MailboxAuthenticatedPrincipal,
      jobId: string,
      input: RecordMailboxReceiptInput,
    ) => Effect.Effect<Option.Option<RecordMailboxReceiptResult>, PhoneBridgeError>;
    readonly mintLiteTransferUrlForPrincipal: (
      principal: MailboxAuthenticatedPrincipal,
      jobId: string,
    ) => Effect.Effect<
      Option.Option<{ readonly url: string; readonly sha256: string; readonly sizeBytes: number }>,
      PhoneBridgeError
    >;
    readonly revokeJob: (jobId: string) => Effect.Effect<boolean, PhoneBridgeError>;
    readonly listOverview: Effect.Effect<
      {
        readonly enrollments: ReadonlyArray<AndroidUpdateEnrollmentSummary>;
        readonly jobs: ReadonlyArray<AndroidUpdateJobSummary>;
      },
      PhoneBridgeError
    >;
    readonly listActiveEnrollmentsWithPendingCounts: Effect.Effect<
      ReadonlyArray<AndroidUpdateEnrollmentSummary>,
      PhoneBridgeError
    >;
    readonly sweepExpiredAndOrphans: Effect.Effect<void>;
  }
>()("t3/mcp/AndroidUpdateMailbox") {}

const SPOOL_FILE_NAME_PATTERN = /^[a-f0-9-]+\.bin$/i;

function sha256Hex(value: string): string {
  return NodeCrypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function validatePublicJwk(jwk: DpopPublicJwk): string | null {
  try {
    const x = Result.getOrThrow(Base64Url.decode(jwk.x));
    const y = Result.getOrThrow(Base64Url.decode(jwk.y));
    if (x.length !== 32 || y.length !== 32) return null;
    if (Base64Url.encode(x) !== jwk.x || Base64Url.encode(y) !== jwk.y) return null;
    return computeDpopJwkThumbprint(jwk);
  } catch {
    return null;
  }
}

function parseDpopAuthorizationToken(request: HttpServerRequest.HttpServerRequest): string | null {
  const auth = request.headers.authorization;
  if (typeof auth !== "string" || !/^DPoP /i.test(auth)) return null;
  const token = auth.slice(5).trim();
  return token.length > 0 ? token : null;
}

function safeUnlinkSync(filePath: string): void {
  try {
    NodeFS.unlinkSync(filePath);
  } catch {
    // Missing or temporarily locked on Windows; startup/sweep GC removes any residue.
  }
}

function stageArtifactToTempSpool(
  sourcePath: string,
  spoolDir: string,
  jobId: string,
  maxArtifactBytes: number,
): Promise<{
  readonly tmpPath: string;
  readonly spoolRelPath: string;
  readonly finalPath: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}> {
  return new Promise((resolve, reject) => {
    NodeFS.mkdirSync(spoolDir, { recursive: true });
    NodeFS.stat(sourcePath, (statErr, stats) => {
      if (statErr) {
        reject(statErr);
        return;
      }
      if (!stats.isFile()) {
        reject(new Error(`"${sourcePath}" is not a regular file.`));
        return;
      }
      if (stats.size <= 0) {
        reject(new Error(`"${sourcePath}" is empty.`));
        return;
      }
      if (stats.size > maxArtifactBytes) {
        reject(
          new Error(
            `Artifact exceeds maximum mailbox size (${Math.round(maxArtifactBytes / (1024 * 1024))} MiB).`,
          ),
        );
        return;
      }
      const spoolRelPath = `${jobId}.bin`;
      const finalPath = NodePath.join(spoolDir, spoolRelPath);
      const tmpPath = NodePath.join(spoolDir, `.tmp-${jobId}-${NodeCrypto.randomUUID()}`);
      const hash = NodeCrypto.createHash("sha256");
      let written = 0;
      const input = NodeFS.createReadStream(sourcePath);
      const output = NodeFS.createWriteStream(tmpPath, { flags: "wx" });
      let failed = false;

      const fail = (err: Error) => {
        if (failed) return;
        failed = true;
        input.destroy();
        output.destroy();
        safeUnlinkSync(tmpPath);
        reject(err);
      };

      input.on("data", (chunk: Buffer | string) => {
        const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        written += buf.length;
        if (written > maxArtifactBytes) {
          fail(
            new Error(
              `Artifact exceeded maximum mailbox size (${Math.round(maxArtifactBytes / (1024 * 1024))} MiB).`,
            ),
          );
          return;
        }
        hash.update(buf);
      });
      input.on("error", fail);
      output.on("error", fail);
      output.on("finish", () => {
        if (failed) return;
        resolve({
          tmpPath,
          spoolRelPath,
          finalPath,
          sizeBytes: written,
          sha256: hash.digest("hex"),
        });
      });
      input.pipe(output);
    });
  });
}

function resolveSpoolFilePath(spoolDir: string, spoolRelPath: string): string | null {
  if (!SPOOL_FILE_NAME_PATTERN.test(spoolRelPath)) return null;
  const full = NodePath.resolve(spoolDir, spoolRelPath);
  const root = NodePath.resolve(spoolDir);
  if (!full.startsWith(`${root}${NodePath.sep}`)) return null;
  return full;
}

function parseReceiptJson(raw: string | null): unknown {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function toJobSummary(row: AndroidUpdateMailboxRepository.MailboxJobRow): AndroidUpdateJobSummary {
  const lastReceipt = parseReceiptJson(row.lastReceiptJson);
  return {
    jobId: row.jobId,
    enrollmentId: row.enrollmentId,
    clientId: row.clientId,
    artifactKind: row.artifactKind,
    updateTarget: row.updateTarget,
    fileName: row.fileName,
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    state: row.state,
    attemptCount: row.attemptCount,
    maxAttempts: row.maxAttempts,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    updatedAt: row.updatedAt,
    terminalAt: row.terminalAt,
    revokedAt: row.revokedAt,
    ...(lastReceipt !== undefined ? { lastReceipt } : {}),
  };
}

function toEnrollmentSummary(
  row: AndroidUpdateMailboxRepository.MailboxEnrollmentRow,
  pendingJobCount: number,
): AndroidUpdateEnrollmentSummary {
  return {
    enrollmentId: row.enrollmentId,
    clientId: row.clientId,
    deviceName: row.deviceName,
    appVariant: row.appVariant,
    appVersion: row.appVersion,
    ownerSubject: row.ownerSubject,
    createdAt: row.createdAt,
    lastSeenAt: row.lastSeenAt,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    pendingJobCount,
  };
}

function mapRepoError(cause: unknown): PhoneBridgeError {
  return new PhoneBridgeError({
    code: "bridge_error",
    message: cause instanceof Error ? cause.message : String(cause),
  });
}

function isTerminalMailboxJobState(state: AndroidUpdateJobState): boolean {
  return !AndroidUpdateMailboxRepository.isNonTerminalMailboxJobState(state);
}

const checkReleasePublication = (offer: EnqueueAndroidUpdateInput["releaseOffer"], jobId: string) =>
  offer?.beforePublish
    ? offer.beforePublish(jobId).pipe(
        Effect.timeoutOrElse({
          duration: "1 second",
          orElse: () =>
            Effect.fail(
              new PhoneBridgeError({
                code: "bridge_error",
                message: "Release publication check timed out",
              }),
            ),
        }),
      )
    : Effect.void;

const encodeUnknownJson = Schema.encodeOption(Schema.fromJsonString(Schema.Unknown));

function encodeReceiptDetailJson(detail: Record<string, unknown> | undefined): string | null {
  if (detail === undefined) return null;
  const encoded = encodeUnknownJson(detail);
  if (Option.isNone(encoded)) return null;
  if (encoded.value.length <= 8192) return encoded.value;
  const error = typeof detail.error === "string" ? detail.error.slice(0, 1000) : undefined;
  const bounded = encodeUnknownJson({
    error,
    observedVersionCode:
      typeof detail.observedVersionCode === "number" ? detail.observedVersionCode : undefined,
    installedLocally:
      typeof detail.installedLocally === "boolean" ? detail.installedLocally : undefined,
  });
  return Option.isSome(bounded) && bounded.value.length <= 8192 ? bounded.value : "{}";
}

const makeWithQuotas = Effect.fn("AndroidUpdateMailbox.makeWithQuotas")(function* (
  quotas: AndroidUpdateMailboxQuotas,
) {
  const repo = yield* AndroidUpdateMailboxRepository.AndroidUpdateMailboxRepository;
  const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const secretStore = yield* ServerSecretStore.ServerSecretStore;
  const pairingGrants = yield* PairingGrantStore.PairingGrantStore;
  const managedPolicy = yield* ManagedPolicy.ManagedPolicy;
  const digest = yield* Digest.Digest;

  const spoolDir = NodePath.join(serverConfig.stateDir, "android-update-mailbox", "spool");
  const writeLock = yield* Semaphore.make(1);
  const lastSeenTouchByEnrollment = new Map<string, number>();

  const unlinkSpoolRelPath = (spoolRelPath: string) => {
    const full = resolveSpoolFilePath(spoolDir, spoolRelPath);
    if (full) safeUnlinkSync(full);
  };

  const sweepExpiredAndOrphansUnlocked = Effect.fn(
    "AndroidUpdateMailbox.sweepExpiredAndOrphansUnlocked",
  )(function* () {
    const now = yield* DateTime.now;
    const nowIso = DateTime.formatIso(now);
    const expired = yield* repo.expirePastDueJobs(nowIso).pipe(Effect.orElseSucceed(() => []));
    for (const job of expired) {
      unlinkSpoolRelPath(job.spoolRelPath);
    }
    const revokedInactive = yield* repo
      .revokePendingJobsForInactiveEnrollments(nowIso)
      .pipe(Effect.orElseSucceed(() => []));
    for (const job of revokedInactive) {
      unlinkSpoolRelPath(job.spoolRelPath);
    }
    const cutoffIso = DateTime.formatIso(
      DateTime.subtract(now, { milliseconds: HISTORY_RETENTION_MS }),
    );
    yield* repo.pruneOldHistory(cutoffIso).pipe(Effect.ignore);

    // If listing active jobs fails, skip orphan deletion so a transient DB error never wipes valid spool files.
    const activeJobsResult = yield* repo.listAllNonTerminalJobs().pipe(Effect.result);
    if (activeJobsResult._tag === "Failure") {
      return;
    }
    const activeFiles = new Set(activeJobsResult.success.map((j) => j.spoolRelPath));
    const nowMs = yield* Clock.currentTimeMillis;
    yield* Effect.sync(() => {
      if (!NodeFS.existsSync(spoolDir)) return;
      for (const entry of NodeFS.readdirSync(spoolDir)) {
        if (activeFiles.has(entry)) continue;
        const full = NodePath.join(spoolDir, entry);
        try {
          const stat = NodeFS.statSync(full);
          // Leave freshly created temp files (<5 minutes) alone in case a copy is in progress.
          if (entry.startsWith(".tmp-") && nowMs - stat.mtimeMs < 5 * 60_000) {
            continue;
          }
          if (stat.isFile()) safeUnlinkSync(full);
        } catch {
          // Ignore race with concurrent deletion.
        }
      }
    });
  });

  const sweepExpiredAndOrphans: AndroidUpdateMailbox["Service"]["sweepExpiredAndOrphans"] =
    writeLock.withPermits(1)(sweepExpiredAndOrphansUnlocked());

  const enrollDevice: AndroidUpdateMailbox["Service"]["enrollDevice"] = Effect.fn(
    "AndroidUpdateMailbox.enrollDevice",
  )(function* ({ session, request }) {
    if (!ManagedLimits.allowsRemoteClients(managedPolicy)) {
      return yield* new PhoneBridgeError({
        code: "bridge_error",
        message: "Managed policy does not allow remote clients to enroll background updates.",
      });
    }
    if (session.subject === CLOUD_CONNECT_SUBJECT && !ManagedLimits.allowsConnect(managedPolicy)) {
      return yield* new PhoneBridgeError({
        code: "bridge_error",
        message: "Managed policy does not allow T3 Connect background update enrollment.",
      });
    }
    if (!session.proofKeyThumbprint) {
      return yield* new PhoneBridgeError({
        code: "bridge_error",
        message: "Background update enrollment requires a DPoP-authenticated device session.",
      });
    }
    const mailboxThumbprint = validatePublicJwk(request.publicJwk);
    if (mailboxThumbprint === null) {
      return yield* new PhoneBridgeError({
        code: "bridge_error",
        message: "Invalid P-256 public JWK for background update mailbox enrollment.",
      });
    }
    const baseUrlOpt = yield* broker.resolveReachableBaseUrl;
    if (Option.isNone(baseUrlOpt)) {
      return yield* new PhoneBridgeError({
        code: "bridge_error",
        message:
          "No reachable T3 Connect tunnel or direct URL is available for background update enrollment.",
      });
    }
    const environmentId = yield* serverEnvironment.getEnvironmentId;
    const cloudLinkedUserId =
      session.subject === CLOUD_CONNECT_SUBJECT
        ? Option.match(
            yield* secretStore
              .get(CLOUD_LINKED_USER_ID)
              .pipe(Effect.orElseSucceed(() => Option.none())),
            {
              onNone: () => null,
              onSome: (bytes) => new TextDecoder().decode(bytes).trim() || null,
            },
          )
        : null;
    if (session.subject === CLOUD_CONNECT_SUBJECT && cloudLinkedUserId === null) {
      return yield* new PhoneBridgeError({
        code: "bridge_error",
        message: "T3 Connect account link is missing on this host.",
      });
    }

    return yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        const nowIso = DateTime.formatIso(now);
        const expiresAtIso = DateTime.formatIso(
          DateTime.add(now, { milliseconds: ENROLLMENT_TTL_MS }),
        );
        const mailboxToken = NodeCrypto.randomBytes(32).toString("base64url");
        const tokenHash = sha256Hex(mailboxToken);
        const connectThumbprint = session.proofKeyThumbprint!;
        const deviceName = request.deviceName.trim() || "Android phone";

        const existing = yield* repo
          .listActiveEnrollmentsByClientId(request.clientId, nowIso)
          .pipe(Effect.mapError(mapRepoError));
        if (!PhoneBridgeBroker.enrollmentBindingAdmits(existing, connectThumbprint)) {
          return yield* PhoneBridgeBroker.boundToAnotherDeviceError(request.clientId);
        }

        // Same device connect key + same mailbox key -> extend TTL in place; keep token stable
        // when the client already holds this enrollment and it is not near expiry to avoid racing in-flight workers.
        const exactMatch = existing.find(
          (row) =>
            row.connectProofKeyThumbprint === connectThumbprint &&
            row.mailboxProofKeyThumbprint === mailboxThumbprint,
        );
        if (exactMatch) {
          const existingExpiresMs = Date.parse(exactMatch.expiresAt);
          const nearExpiry =
            !Number.isFinite(existingExpiresMs) ||
            existingExpiresMs - now.epochMilliseconds <= ENROLLMENT_ROTATE_WITHIN_MS;
          const keepExistingToken =
            request.currentEnrollmentId === exactMatch.enrollmentId && !nearExpiry;
          yield* repo
            .updateEnrollmentInPlace({
              enrollmentId: exactMatch.enrollmentId,
              deviceName,
              appVersion: request.appVersion,
              ownerSessionId: session.sessionId,
              ownerSubject: session.subject,
              cloudLinkedUserId,
              ...(keepExistingToken ? {} : { tokenHash }),
              expiresAt: expiresAtIso,
            })
            .pipe(Effect.mapError(mapRepoError));
          return {
            enrollmentId: exactMatch.enrollmentId,
            ...(keepExistingToken ? {} : { mailboxToken }),
            baseUrl: baseUrlOpt.value,
            environmentId,
            clientId: request.clientId,
            expiresAt: expiresAtIso,
          } satisfies PhoneBridgeMailboxEnrollResult;
        }

        const newEnrollmentId = NodeCrypto.randomUUID();
        // Only migrate pending jobs from prior enrollments that share the same device connect key.
        // A different connect key cannot hijack another device's queued jobs by asserting its clientId.
        const migrateFromEnrollmentIds = existing
          .filter((previous) => previous.connectProofKeyThumbprint === connectThumbprint)
          .map((previous) => previous.enrollmentId);
        yield* repo
          .replaceEnrollmentAtomically({
            enrollment: {
              enrollmentId: newEnrollmentId,
              clientId: request.clientId,
              deviceName,
              appVariant: "plus",
              appVersion: request.appVersion,
              mailboxProofKeyThumbprint: mailboxThumbprint,
              connectProofKeyThumbprint: connectThumbprint,
              ownerSessionId: session.sessionId,
              ownerSubject: session.subject,
              cloudLinkedUserId,
              tokenHash,
              createdAt: nowIso,
              lastSeenAt: null,
              expiresAt: expiresAtIso,
              revokedAt: null,
            },
            migrateFromEnrollmentIds,
            nowIso,
          })
          .pipe(Effect.mapError(mapRepoError));

        return {
          enrollmentId: newEnrollmentId,
          mailboxToken,
          baseUrl: baseUrlOpt.value,
          environmentId,
          clientId: request.clientId,
          expiresAt: expiresAtIso,
        } satisfies PhoneBridgeMailboxEnrollResult;
      }),
    );
  });

  const revokeEnrollments: AndroidUpdateMailbox["Service"]["revokeEnrollments"] = Effect.fn(
    "AndroidUpdateMailbox.revokeEnrollments",
  )(function* (input, caller) {
    const managesAccess = caller.scopes.includes(AuthAccessWriteScope);
    const mayRevoke = (row: AndroidUpdateMailboxRepository.MailboxEnrollmentRow) =>
      managesAccess || row.connectProofKeyThumbprint === caller.proofKeyThumbprint;
    return yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        let revokedCount = 0;
        if (input.enrollmentId) {
          const found = yield* repo
            .findEnrollmentById(input.enrollmentId)
            .pipe(Effect.mapError(mapRepoError));
          if (Option.isSome(found) && mayRevoke(found.value)) {
            const revoked = yield* repo
              .revokeEnrollmentById(input.enrollmentId, nowIso)
              .pipe(Effect.mapError(mapRepoError));
            revokedCount = revoked ? 1 : 0;
          }
        } else if (input.clientId && managesAccess) {
          revokedCount = yield* repo
            .revokeEnrollmentsByClientId(input.clientId, nowIso)
            .pipe(Effect.mapError(mapRepoError));
        } else if (input.clientId) {
          const own = yield* repo
            .listActiveEnrollmentsByClientId(input.clientId, nowIso)
            .pipe(Effect.mapError(mapRepoError));
          for (const row of own.filter(mayRevoke)) {
            const revoked = yield* repo
              .revokeEnrollmentById(row.enrollmentId, nowIso)
              .pipe(Effect.mapError(mapRepoError));
            if (revoked) revokedCount += 1;
          }
        }
        const revokedJobs = yield* repo
          .revokePendingJobsForInactiveEnrollments(nowIso)
          .pipe(Effect.orElseSucceed(() => []));
        for (const job of revokedJobs) {
          unlinkSpoolRelPath(job.spoolRelPath);
        }
        return revokedCount;
      }),
    );
  });

  const authenticateMailboxRequest: AndroidUpdateMailbox["Service"]["authenticateMailboxRequest"] =
    Effect.fn("AndroidUpdateMailbox.authenticateMailboxRequest")(function* (request) {
      const token = parseDpopAuthorizationToken(request);
      if (token === null) {
        return yield* Effect.fail<MailboxAuthFailure>({
          _tag: "MailboxAuthFailure",
          status: 401,
          reason: "missing_dpop_token",
        });
      }
      const enrollmentOpt = yield* repo.findEnrollmentByTokenHash(sha256Hex(token)).pipe(
        Effect.mapError((): MailboxAuthFailure => ({
          _tag: "MailboxAuthFailure",
          status: 503,
          reason: "lookup_failed",
        })),
      );
      if (Option.isNone(enrollmentOpt)) {
        return yield* Effect.fail<MailboxAuthFailure>({
          _tag: "MailboxAuthFailure",
          status: 401,
          reason: "unknown_token",
        });
      }
      const enrollment = enrollmentOpt.value;
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      if (enrollment.revokedAt !== null || enrollment.expiresAt <= nowIso) {
        return yield* Effect.fail<MailboxAuthFailure>({
          _tag: "MailboxAuthFailure",
          status: 401,
          reason: "revoked_or_expired",
        });
      }
      if (!ManagedLimits.allowsRemoteClients(managedPolicy)) {
        return yield* Effect.fail<MailboxAuthFailure>({
          _tag: "MailboxAuthFailure",
          status: 403,
          reason: "policy_disallowed",
        });
      }

      // Crash-safe live trust check independent of revocation hooks.
      // Transient store/SQL errors fail closed with 503 without revoking the enrollment.
      if (enrollment.ownerSubject === CLOUD_CONNECT_SUBJECT) {
        if (!ManagedLimits.allowsConnect(managedPolicy)) {
          return yield* Effect.fail<MailboxAuthFailure>({
            _tag: "MailboxAuthFailure",
            status: 403,
            reason: "connect_policy_disallowed",
          });
        }
        const [linkedUserOpt, revokedFlagOpt, deviceTrusted] = yield* Effect.all([
          secretStore.get(CLOUD_LINKED_USER_ID),
          secretStore.get(CLOUD_LINK_REVOKED),
          pairingGrants.isConnectDeviceTrusted(enrollment.connectProofKeyThumbprint),
        ]).pipe(
          Effect.mapError((): MailboxAuthFailure => ({
            _tag: "MailboxAuthFailure",
            status: 503,
            reason: "trust_check_unavailable",
          })),
        );
        const currentLinkedUser = Option.match(linkedUserOpt, {
          onNone: () => null,
          onSome: (bytes) => new TextDecoder().decode(bytes).trim() || null,
        });
        const cloudValid =
          Option.isNone(revokedFlagOpt) &&
          enrollment.cloudLinkedUserId !== null &&
          currentLinkedUser === enrollment.cloudLinkedUserId &&
          deviceTrusted;
        if (!cloudValid) {
          yield* repo.revokeEnrollmentById(enrollment.enrollmentId, nowIso).pipe(Effect.ignore);
          const revokedJobs = yield* repo
            .revokePendingJobsForEnrollmentIds([enrollment.enrollmentId], nowIso)
            .pipe(Effect.orElseSucceed(() => []));
          for (const job of revokedJobs) {
            unlinkSpoolRelPath(job.spoolRelPath);
          }
          return yield* Effect.fail<MailboxAuthFailure>({
            _tag: "MailboxAuthFailure",
            status: 401,
            reason: "connect_trust_revoked",
          });
        }
      } else {
        const activeSession = yield* repo
          .hasActiveSessionForProofKey(enrollment.connectProofKeyThumbprint, nowIso)
          .pipe(
            Effect.mapError((): MailboxAuthFailure => ({
              _tag: "MailboxAuthFailure",
              status: 503,
              reason: "trust_check_unavailable",
            })),
          );
        if (!activeSession) {
          yield* repo.revokeEnrollmentById(enrollment.enrollmentId, nowIso).pipe(Effect.ignore);
          const revokedJobs = yield* repo
            .revokePendingJobsForEnrollmentIds([enrollment.enrollmentId], nowIso)
            .pipe(Effect.orElseSucceed(() => []));
          for (const job of revokedJobs) {
            unlinkSpoolRelPath(job.spoolRelPath);
          }
          return yield* Effect.fail<MailboxAuthFailure>({
            _tag: "MailboxAuthFailure",
            status: 401,
            reason: "owner_session_revoked",
          });
        }
      }

      yield* verifyRequestDpopProof({
        request,
        expectedThumbprint: enrollment.mailboxProofKeyThumbprint,
        expectedAccessToken: token,
      }).pipe(
        Effect.provideService(ServerSecretStore.ServerSecretStore, secretStore),
        Effect.provideService(Digest.Digest, digest),
        Effect.mapError((error): MailboxAuthFailure => {
          if (error._tag !== "ServerAuthInvalidCredentialError") {
            return {
              _tag: "MailboxAuthFailure",
              status: 503,
              reason: "dpop_verification_unavailable",
            };
          }
          return {
            _tag: "MailboxAuthFailure",
            status: 401,
            reason: "invalid_dpop_proof",
            ...(error.dpopFailureReason !== undefined
              ? { dpopFailureReason: error.dpopFailureReason }
              : {}),
          };
        }),
      );

      const nowMs = yield* Clock.currentTimeMillis;
      const lastTouched = lastSeenTouchByEnrollment.get(enrollment.enrollmentId) ?? 0;
      if (nowMs - lastTouched >= LAST_SEEN_TOUCH_INTERVAL_MS) {
        lastSeenTouchByEnrollment.set(enrollment.enrollmentId, nowMs);
        yield* repo.touchEnrollmentLastSeen(enrollment.enrollmentId, nowIso).pipe(Effect.ignore);
      }

      return {
        enrollmentId: enrollment.enrollmentId,
        clientId: enrollment.clientId,
        appVariant: enrollment.appVariant,
        mailboxProofKeyThumbprint: enrollment.mailboxProofKeyThumbprint,
      } satisfies MailboxAuthenticatedPrincipal;
    });

  const enqueueUpdate: AndroidUpdateMailbox["Service"]["enqueueUpdate"] = Effect.fn(
    "AndroidUpdateMailbox.enqueueUpdate",
  )(function* (input) {
    const resolvedPath = NodePath.resolve(input.localPath);
    const lower = resolvedPath.toLowerCase();
    if (input.artifactKind === "apk" && !lower.endsWith(".apk")) {
      return yield* new PhoneBridgeError({
        code: "bridge_error",
        message: "APK update jobs require a .apk file.",
      });
    }
    if (input.artifactKind === "t3update" && !lower.endsWith(".t3update")) {
      return yield* new PhoneBridgeError({
        code: "bridge_error",
        message: "OTA update jobs require a .t3update archive.",
      });
    }
    const ttlMs = Math.min(Math.max(input.ttlMs ?? DEFAULT_JOB_TTL_MS, 60_000), MAX_JOB_TTL_MS);
    const maxAttempts = Math.min(Math.max(input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS, 1), 20);

    // Stream-copy and hash outside writeLock so large APK copies never block mailbox reads or receipts.
    const jobId = input.releaseOffer?.jobId ?? NodeCrypto.randomUUID();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(jobId)) {
      return yield* new PhoneBridgeError({
        code: "bridge_error",
        message: "Invalid release offer id.",
      });
    }
    const staged = yield* Effect.tryPromise({
      try: () => stageArtifactToTempSpool(resolvedPath, spoolDir, jobId, quotas.maxArtifactBytes),
      catch: (cause) =>
        new PhoneBridgeError({
          code: "bridge_error",
          message: cause instanceof Error ? cause.message : String(cause),
        }),
    });

    return yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        yield* sweepExpiredAndOrphansUnlocked();
        const now = yield* DateTime.now;
        const nowIso = DateTime.formatIso(now);

        let enrollment: AndroidUpdateMailboxRepository.MailboxEnrollmentRow | undefined;
        if (input.enrollmentId) {
          const found = yield* repo
            .findEnrollmentById(input.enrollmentId)
            .pipe(Effect.mapError(mapRepoError));
          if (
            Option.isSome(found) &&
            found.value.revokedAt === null &&
            found.value.expiresAt > nowIso
          ) {
            enrollment = found.value;
          }
        } else if (input.clientId) {
          const activeForClient = yield* repo
            .listActiveEnrollmentsByClientId(input.clientId, nowIso)
            .pipe(Effect.mapError(mapRepoError));
          const matches = input.releaseOffer
            ? activeForClient.filter(
                (row) =>
                  row.connectProofKeyThumbprint === input.releaseOffer?.connectProofKeyThumbprint,
              )
            : activeForClient;
          if (matches.length > 1) {
            safeUnlinkSync(staged.tmpPath);
            return yield* new PhoneBridgeError({
              code: "device_not_found",
              message:
                "Multiple active enrollments share this clientId. Specify enrollmentId or revoke stale enrollments.",
            });
          }
          enrollment = matches[0];
        } else {
          const active = yield* repo
            .listActiveEnrollments(nowIso)
            .pipe(Effect.mapError(mapRepoError));
          if (active.length === 1) {
            enrollment = active[0];
          } else if (active.length > 1) {
            safeUnlinkSync(staged.tmpPath);
            return yield* new PhoneBridgeError({
              code: "device_not_found",
              message:
                "Multiple Android devices are enrolled for background updates. Specify clientId.",
            });
          }
        }
        if (!enrollment) {
          safeUnlinkSync(staged.tmpPath);
          return yield* new PhoneBridgeError({
            code: "device_not_found",
            message:
              "No active T3Code+ background update enrollment was found for this device. Open T3Code+ once on the phone to enroll it.",
          });
        }

        if (input.releaseOffer) {
          const expected = input.releaseOffer;
          if (
            staged.sha256 !== expected.expectedSha256 ||
            enrollment.clientId !== expected.clientId ||
            enrollment.connectProofKeyThumbprint !== expected.connectProofKeyThumbprint
          ) {
            safeUnlinkSync(staged.tmpPath);
            return yield* new PhoneBridgeError({
              code: "bridge_error",
              message: "Release artifact digest or enrolled device identity changed.",
            });
          }
          if (
            !ManagedLimits.allowsRemoteClients(managedPolicy) ||
            (enrollment.ownerSubject === CLOUD_CONNECT_SUBJECT &&
              !ManagedLimits.allowsConnect(managedPolicy))
          ) {
            safeUnlinkSync(staged.tmpPath);
            return yield* new PhoneBridgeError({
              code: "bridge_error",
              message: "Managed policy disallows this device offer.",
            });
          }
          if (Option.isNone(yield* broker.resolveReachableBaseUrl)) {
            safeUnlinkSync(staged.tmpPath);
            return yield* new PhoneBridgeError({
              code: "bridge_error",
              message: "No reachable base URL for mailbox delivery.",
            });
          }
          const jobs = yield* repo.listAllNonTerminalJobs().pipe(Effect.mapError(mapRepoError));
          if (
            jobs.some(
              (job) =>
                job.enrollmentId === enrollment.enrollmentId &&
                job.updateTarget === input.updateTarget &&
                (job.artifactKind !== input.artifactKind || job.sha256 !== staged.sha256),
            )
          ) {
            safeUnlinkSync(staged.tmpPath);
            return yield* new PhoneBridgeError({
              code: "bridge_error",
              message: "Another mailbox job is active for this release target.",
            });
          }
        }

        // Deduplicate on (enrollment, kind, target, sha256) before touching quotas.
        const existingSame = yield* repo
          .findMatchingPendingJob({
            enrollmentId: enrollment.enrollmentId,
            artifactKind: input.artifactKind,
            updateTarget: input.updateTarget,
            sha256: staged.sha256,
            nowIso,
          })
          .pipe(Effect.mapError(mapRepoError));
        if (Option.isSome(existingSame)) {
          safeUnlinkSync(staged.tmpPath);
          yield* checkReleasePublication(input.releaseOffer, existingSame.value.jobId);
          return { job: toJobSummary(existingSame.value), deduplicated: true };
        }

        // Check quotas after accounting for older same-target jobs that will be superseded.
        const allActive = yield* repo.listAllNonTerminalJobs().pipe(Effect.mapError(mapRepoError));
        const remainingActive = allActive.filter(
          (job) =>
            !(
              job.enrollmentId === enrollment.enrollmentId &&
              job.artifactKind === input.artifactKind &&
              job.updateTarget === input.updateTarget
            ),
        );
        const remainingForEnrollment = remainingActive.filter(
          (job) => job.enrollmentId === enrollment.enrollmentId,
        );
        const remainingSpoolBytes = remainingActive.reduce((sum, j) => sum + j.sizeBytes, 0);
        if (
          remainingActive.length >= quotas.maxActiveJobsGlobal ||
          remainingForEnrollment.length >= quotas.maxActiveJobsPerEnrollment ||
          remainingSpoolBytes + staged.sizeBytes > quotas.maxTotalSpoolBytes
        ) {
          safeUnlinkSync(staged.tmpPath);
          return yield* new PhoneBridgeError({
            code: "bridge_error",
            message:
              "Android background update spool quota exceeded. Revoke or wait for pending jobs to complete.",
          });
        }

        yield* Effect.try({
          try: () => NodeFS.renameSync(staged.tmpPath, staged.finalPath),
          catch: (cause) => {
            safeUnlinkSync(staged.tmpPath);
            return new PhoneBridgeError({
              code: "bridge_error",
              message: cause instanceof Error ? cause.message : String(cause),
            });
          },
        });

        const expiresAtIso = DateTime.formatIso(DateTime.add(now, { milliseconds: ttlMs }));
        const jobRow: AndroidUpdateMailboxRepository.MailboxJobRow = {
          jobId,
          enrollmentId: enrollment.enrollmentId,
          clientId: enrollment.clientId,
          artifactKind: input.artifactKind,
          updateTarget: input.updateTarget,
          fileName: NodePath.basename(resolvedPath),
          spoolRelPath: staged.spoolRelPath,
          sizeBytes: staged.sizeBytes,
          sha256: staged.sha256,
          state: "queued",
          attemptCount: 0,
          maxAttempts,
          createdAt: nowIso,
          expiresAt: expiresAtIso,
          updatedAt: nowIso,
          terminalAt: null,
          lastReceiptJson: null,
          revokedAt: null,
        };

        yield* checkReleasePublication(input.releaseOffer, jobId).pipe(
          Effect.onError(() => Effect.sync(() => safeUnlinkSync(staged.finalPath))),
        );
        yield* repo.insertJob(jobRow).pipe(
          Effect.tapError(() => Effect.sync(() => safeUnlinkSync(staged.finalPath))),
          Effect.mapError(mapRepoError),
        );

        // Supersede older pending jobs for the same (enrollment, kind, target) after committing the new job.
        const superseded = yield* repo
          .revokePendingJobsForTargetExcept({
            enrollmentId: enrollment.enrollmentId,
            artifactKind: input.artifactKind,
            updateTarget: input.updateTarget,
            keepJobId: jobId,
            revokedAt: nowIso,
          })
          .pipe(Effect.orElseSucceed(() => []));
        for (const old of superseded) {
          unlinkSpoolRelPath(old.spoolRelPath);
        }

        return { job: toJobSummary(jobRow), deduplicated: false };
      }),
    );
  });

  const listPendingJobsForPrincipal: AndroidUpdateMailbox["Service"]["listPendingJobsForPrincipal"] =
    Effect.fn("AndroidUpdateMailbox.listPendingJobsForPrincipal")(function* (principal) {
      yield* sweepExpiredAndOrphans;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const rows = yield* repo
        .listPendingJobsForEnrollment(principal.enrollmentId, nowIso)
        .pipe(Effect.mapError(mapRepoError));
      return rows.map(toJobSummary);
    });

  const resolveArtifactForPrincipal: AndroidUpdateMailbox["Service"]["resolveArtifactForPrincipal"] =
    Effect.fn("AndroidUpdateMailbox.resolveArtifactForPrincipal")(function* (principal, jobId) {
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const jobOpt = yield* repo.findJobById(jobId).pipe(Effect.mapError(mapRepoError));
      if (Option.isNone(jobOpt)) return Option.none();
      const job = jobOpt.value;
      if (
        job.enrollmentId !== principal.enrollmentId ||
        job.revokedAt !== null ||
        job.expiresAt <= nowIso ||
        isTerminalMailboxJobState(job.state)
      ) {
        return Option.none();
      }
      const spoolPath = resolveSpoolFilePath(spoolDir, job.spoolRelPath);
      if (!spoolPath || !NodeFS.existsSync(spoolPath)) {
        return Option.none();
      }
      return Option.some({
        jobId: job.jobId,
        fileName: job.fileName,
        spoolPath,
        sizeBytes: job.sizeBytes,
        sha256: job.sha256,
        artifactKind: job.artifactKind,
        updateTarget: job.updateTarget,
      } satisfies MailboxJobArtifactHandle);
    });

  const recordReceiptForPrincipal: AndroidUpdateMailbox["Service"]["recordReceiptForPrincipal"] =
    Effect.fn("AndroidUpdateMailbox.recordReceiptForPrincipal")(
      function* (principal, jobId, input) {
        return yield* writeLock.withPermits(1)(
          Effect.gen(function* () {
            const jobOpt = yield* repo.findJobById(jobId).pipe(Effect.mapError(mapRepoError));
            if (Option.isNone(jobOpt)) return Option.none();
            const job = jobOpt.value;
            if (job.enrollmentId !== principal.enrollmentId) {
              return Option.none();
            }
            const alreadyRecorded = yield* repo
              .hasReceipt(jobId, input.receiptId)
              .pipe(Effect.mapError(mapRepoError));
            if (alreadyRecorded) {
              return Option.some({
                ok: true as const,
                idempotent: true,
                jobId: job.jobId,
                state: job.state,
                attemptCount: job.attemptCount,
              });
            }
            const installedAfterStaging =
              job.state === "staged_notified" &&
              job.artifactKind === "apk" &&
              input.status === "imported" &&
              input.detail?.installedLocally === true &&
              input.detail.packageName ===
                (job.updateTarget === "lite" ? "local.t3.lite" : "com.t3tools.t3code") &&
              input.detail.observedVersionCode === input.detail.versionCode &&
              Number.isSafeInteger(input.detail.versionCode) &&
              Number(input.detail.versionCode) > 0;
            if (
              (isTerminalMailboxJobState(job.state) && !installedAfterStaging) ||
              job.revokedAt !== null
            ) {
              return Option.some({
                ok: true as const,
                idempotent: true,
                jobId: job.jobId,
                state: job.state,
                attemptCount: job.attemptCount,
              });
            }

            const nowIso = DateTime.formatIso(yield* DateTime.now);
            let nextState: AndroidUpdateJobState;
            let nextAttemptCount = job.attemptCount;
            let terminalAt: string | null = null;
            let deleteSpool = false;

            if (input.status === "failed") {
              nextAttemptCount = job.attemptCount + 1;
              if (input.retryable === true && nextAttemptCount < job.maxAttempts) {
                nextState = "queued";
              } else {
                nextState = "failed";
                terminalAt = nowIso;
                deleteSpool = true;
              }
            } else if (input.status === "downloaded") {
              nextState =
                job.state === "notifications_disabled" ? "notifications_disabled" : "downloaded";
            } else if (input.status === "notifications_disabled") {
              // Non-terminal: keep staged on phone and surface on next open.
              nextState = "notifications_disabled";
            } else {
              // staged_notified | imported | already_imported
              nextState = input.status;
              terminalAt = nowIso;
              deleteSpool = true;
            }

            const detailJson = encodeReceiptDetailJson(input.detail);

            yield* repo
              .recordReceiptAndUpdateJob({
                jobId: job.jobId,
                receiptId: input.receiptId,
                receiptStatus: input.status,
                detailJson,
                nextState,
                attemptCount: nextAttemptCount,
                nowIso,
                terminalAt,
              })
              .pipe(Effect.mapError(mapRepoError));

            if (deleteSpool) {
              unlinkSpoolRelPath(job.spoolRelPath);
            }

            return Option.some({
              ok: true as const,
              idempotent: false,
              jobId: job.jobId,
              state: nextState,
              attemptCount: nextAttemptCount,
            });
          }),
        );
      },
    );

  const mintLiteTransferUrlForPrincipal: AndroidUpdateMailbox["Service"]["mintLiteTransferUrlForPrincipal"] =
    Effect.fn("AndroidUpdateMailbox.mintLiteTransferUrlForPrincipal")(function* (principal, jobId) {
      const artifactOpt = yield* resolveArtifactForPrincipal(principal, jobId);
      if (Option.isNone(artifactOpt)) return Option.none();
      const artifact = artifactOpt.value;
      if (artifact.artifactKind !== "t3update" || artifact.updateTarget !== "lite") {
        return Option.none();
      }
      const baseUrlOpt = yield* broker.resolveReachableBaseUrl;
      if (Option.isNone(baseUrlOpt)) {
        return yield* new PhoneBridgeError({
          code: "bridge_error",
          message: "No reachable server URL is available for Lite update handoff.",
        });
      }
      const offer = yield* broker.offerFile(artifact.spoolPath, {
        ttlMs: LITE_TRANSFER_OFFER_TTL_MS,
        fileName: artifact.fileName,
      });
      return Option.some({
        url: `${baseUrlOpt.value}${PhoneBridgeBroker.PHONE_BRIDGE_FILE_ROUTE}?t=${encodeURIComponent(offer.token)}`,
        sha256: artifact.sha256,
        sizeBytes: artifact.sizeBytes,
      });
    });

  const revokeJob: AndroidUpdateMailbox["Service"]["revokeJob"] = Effect.fn(
    "AndroidUpdateMailbox.revokeJob",
  )(function* (jobId) {
    return yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const revoked = yield* repo
          .revokeJobById(jobId, nowIso)
          .pipe(Effect.mapError(mapRepoError));
        if (Option.isSome(revoked)) {
          unlinkSpoolRelPath(revoked.value.spoolRelPath);
          return true;
        }
        return false;
      }),
    );
  });

  const listOverview: AndroidUpdateMailbox["Service"]["listOverview"] = Effect.gen(function* () {
    yield* sweepExpiredAndOrphans;
    const [enrollments, jobs, activeJobs] = yield* Effect.all([
      repo.listAllEnrollments().pipe(Effect.mapError(mapRepoError)),
      repo.listRecentJobs(64).pipe(Effect.mapError(mapRepoError)),
      repo.listAllNonTerminalJobs().pipe(Effect.mapError(mapRepoError)),
    ]);
    const counts = new Map<string, number>();
    for (const job of activeJobs) {
      counts.set(job.enrollmentId, (counts.get(job.enrollmentId) ?? 0) + 1);
    }
    return {
      enrollments: enrollments.map((row) =>
        toEnrollmentSummary(row, counts.get(row.enrollmentId) ?? 0),
      ),
      jobs: jobs.map(toJobSummary),
    };
  }).pipe(Effect.withSpan("AndroidUpdateMailbox.listOverview"));

  const listActiveEnrollmentsWithPendingCounts: AndroidUpdateMailbox["Service"]["listActiveEnrollmentsWithPendingCounts"] =
    Effect.gen(function* () {
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const [enrollments, activeJobs] = yield* Effect.all([
        repo.listActiveEnrollments(nowIso).pipe(Effect.mapError(mapRepoError)),
        repo.listAllNonTerminalJobs().pipe(Effect.mapError(mapRepoError)),
      ]);
      const counts = new Map<string, number>();
      for (const job of activeJobs) {
        if (job.expiresAt > nowIso) {
          counts.set(job.enrollmentId, (counts.get(job.enrollmentId) ?? 0) + 1);
        }
      }
      return enrollments.map((row) => toEnrollmentSummary(row, counts.get(row.enrollmentId) ?? 0));
    }).pipe(Effect.withSpan("AndroidUpdateMailbox.listActiveEnrollmentsWithPendingCounts"));

  return AndroidUpdateMailbox.of({
    enrollDevice,
    revokeEnrollments,
    authenticateMailboxRequest,
    checkReleaseDestination: Effect.fn("AndroidUpdateMailbox.checkReleaseDestination")(
      function* (clientId, thumbprint) {
        const active = yield* repo
          .listActiveEnrollmentsByClientId(clientId, DateTime.formatIso(yield* DateTime.now))
          .pipe(Effect.mapError(mapRepoError));
        if (active.filter((row) => row.connectProofKeyThumbprint === thumbprint).length !== 1)
          return yield* new PhoneBridgeError({
            code: "device_not_found",
            message: "Release enrollment is unavailable",
          });
        if (Option.isNone(yield* broker.resolveReachableBaseUrl))
          return yield* new PhoneBridgeError({
            code: "bridge_error",
            message: "No reachable base URL for mailbox delivery.",
          });
      },
    ),
    enqueueUpdate,
    listPendingJobsForPrincipal,
    resolveArtifactForPrincipal,
    recordReceiptForPrincipal,
    mintLiteTransferUrlForPrincipal,
    revokeJob,
    listOverview,
    listActiveEnrollmentsWithPendingCounts,
    sweepExpiredAndOrphans,
  });
});

export const layer = Layer.effect(AndroidUpdateMailbox, makeWithQuotas(DEFAULT_MAILBOX_QUOTAS));

export const layerWithQuotas = (quotas: Partial<AndroidUpdateMailboxQuotas>) =>
  Layer.effect(AndroidUpdateMailbox, makeWithQuotas({ ...DEFAULT_MAILBOX_QUOTAS, ...quotas }));

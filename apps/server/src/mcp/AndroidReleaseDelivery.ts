// @effect-diagnostics-next-line nodeBuiltinImport:off -- Inspect directory entries without following symlinks in the local outbox.
import * as NodeFSP from "node:fs/promises";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Validate absolute native tool and custody paths.
import * as NodePath from "node:path";
import { CommandId, MessageId, PhoneBridgeError, ThreadId } from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerConfig } from "../config.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { AndroidUpdateMailbox as Mailbox } from "./AndroidUpdateMailbox.ts";
import {
  InboxItem,
  decodeInbox,
  DeliveryError,
  deliveryError,
  inspectRelease,
  invalidArtifact,
  isDeliveryError,
  snapshot,
} from "./androidReleaseArtifact.ts";

// desktop-only: host service, no client surface
const settings = Schema.Struct({
  releaseDir: Schema.NonEmptyString,
  clientId: Schema.NonEmptyString,
  connectProofKeyThumbprint: Schema.NonEmptyString,
  java: Schema.NonEmptyString,
  apksignerJar: Schema.NonEmptyString,
  ownerThread: Schema.NonEmptyString,
  repairThread: Schema.optional(Schema.NonEmptyString),
  alertHours: Schema.Number.check(Schema.isGreaterThan(0)),
});
const disposition = Schema.Struct({
  id: Schema.NonEmptyString,
  target: Schema.NonEmptyString,
  text: Schema.NonEmptyString,
});
const floor = Schema.Struct({
  sourceSha: Schema.optional(Schema.String),
  artifactSha256: Schema.optional(Schema.String),
  installed: Schema.Boolean,
  runtime: Schema.String,
  versionCode: Schema.optional(Schema.Int),
});
const floors = Schema.Struct({ plus: Schema.optional(floor), lite: Schema.optional(floor) });
const receiptDetail = Schema.Struct({
  error: Schema.optional(Schema.String),
  observedVersionCode: Schema.optional(Schema.Int),
  installedLocally: Schema.optional(Schema.Boolean),
});
const decodeInboxItem = Schema.decodeEffect(Schema.fromJsonString(InboxItem));
const decodeDisposition = Schema.decodeEffect(Schema.fromJsonString(disposition));
const decodeSettings = Schema.decodeEffect(Schema.fromJsonString(settings));
const decodeFloors = Schema.decodeEffect(Schema.fromJsonString(floors));
const decodeReceiptDetail = Schema.decodeEffect(Schema.fromJsonString(receiptDetail));
const io = <A>(f: () => Promise<A>) => Effect.tryPromise({ try: f, catch: deliveryError });
const removeSnapshot = (path: string) =>
  io(() => NodeFSP.unlink(path)).pipe(
    Effect.catchCause((cause) => Effect.logWarning("Release snapshot cleanup failed", { cause })),
  );
const readText = (path: string) => io(() => NodeFSP.readFile(path, "utf8"));
const parse = <A, E>(decode: (s: string) => Effect.Effect<A, E>, path: string) =>
  readText(path).pipe(Effect.flatMap(decode));
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeRecord = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
interface Intent {
  digest: string;
  target: string;
  version: number | null;
  job: string | null;
  state: string;
  since: number;
  item: string;
  reason: string | null;
  winner: number;
}

export function selectWinner(
  rows: readonly InboxItem[],
  versions: ReadonlyMap<string, number>,
  installed: typeof floor.Type | undefined,
  history: ReadonlyMap<string, { state: string }>,
  produced: ReadonlyMap<string, number> = new Map(),
) {
  let apkIndex = -1;
  let highest = installed?.installed ? (installed.versionCode ?? 0) : 0;
  for (const [index, row] of rows.entries()) {
    const version = versions.get(row.artifactSha256);
    if (row.kind === "apk" && version !== undefined && version >= highest) {
      highest = version;
      apkIndex = index;
    }
  }
  const apk = rows[apkIndex];
  const apkState = apk && history.get(apk.artifactSha256)?.state;
  const observed = apkState === "installed";
  const seeded =
    apk &&
    installed?.installed &&
    installed.versionCode === highest &&
    installed.runtime === apk.runtimeVersion &&
    installed.artifactSha256 === apk.artifactSha256 &&
    apkState !== "offered" &&
    apkState !== "staged";
  if (apk && !observed && !seeded) return apk;
  if (!apk && !installed?.installed) return undefined;
  const runtime = apk?.runtimeVersion ?? installed?.runtime;
  let newest: InboxItem | undefined;
  for (const row of rows.slice(apkIndex + 1)) {
    if (row.kind !== "ota" || row.runtimeVersion !== runtime) continue;
    if (
      !newest ||
      (produced.get(row.artifactSha256) ?? 0) >= (produced.get(newest.artifactSha256) ?? 0)
    )
      newest = row;
  }
  return newest ?? apk;
}

export class AndroidReleaseDelivery extends Context.Service<
  AndroidReleaseDelivery,
  { readonly drain: () => Effect.Effect<void, DeliveryError> }
>()("t3/mcp/AndroidReleaseDelivery") {}
export const layerWithConfig = (config: typeof settings.Type) =>
  Layer.effect(
    AndroidReleaseDelivery,
    Effect.gen(function* () {
      const mailbox = yield* Mailbox,
        threads = yield* ThreadManagementService,
        sql = yield* SqlClient.SqlClient;
      const dir = NodePath.join((yield* ServerConfig).stateDir, "android-release-delivery");
      const retryAfter = new Map<string, number>();
      const snapshots = NodePath.join(dir, "snapshots");
      if (
        ![config.releaseDir, config.java, config.apksignerJar].every((v) => NodePath.isAbsolute(v))
      )
        return yield* Effect.die("Android release paths must be absolute");
      yield* io(() => NodeFSP.mkdir(snapshots, { recursive: true, mode: 0o700 }));
      // Only files named by this service can be abandoned between verification and enqueue.
      for (const name of yield* io(() => NodeFSP.readdir(snapshots)))
        if (/^[a-f0-9-]{36}\.(apk|t3update)$/.test(name))
          yield* removeSnapshot(NodePath.join(snapshots, name));
      yield* sql`CREATE TABLE IF NOT EXISTS android_release_intent(digest TEXT PRIMARY KEY,target TEXT NOT NULL,version INTEGER,job TEXT,state TEXT NOT NULL,since INTEGER NOT NULL,item TEXT NOT NULL,reason TEXT,winner INTEGER NOT NULL DEFAULT 0)`;
      yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS android_release_winner ON android_release_intent(target) WHERE winner=1`;
      yield* sql`CREATE TABLE IF NOT EXISTS android_release_alert(id TEXT PRIMARY KEY,attempt INTEGER NOT NULL DEFAULT 0,acked INTEGER NOT NULL DEFAULT 0)`;
      yield* sql`CREATE TABLE IF NOT EXISTS android_release_observation(target TEXT PRIMARY KEY, proof TEXT NOT NULL)`;
      yield* sql`CREATE TABLE IF NOT EXISTS android_release_apk_winner(target TEXT PRIMARY KEY,version INTEGER NOT NULL,digest TEXT NOT NULL)`;
      yield* sql`CREATE TABLE IF NOT EXISTS android_release_order(seq INTEGER PRIMARY KEY, target TEXT NOT NULL,digest TEXT UNIQUE NOT NULL)`;
      yield* sql`CREATE TABLE IF NOT EXISTS android_release_baseline(target TEXT PRIMARY KEY, identity TEXT NOT NULL, version INTEGER NOT NULL, seq INTEGER NOT NULL)`;
      yield* sql`CREATE TABLE IF NOT EXISTS android_release_reoffered(digest TEXT PRIMARY KEY, prior_job TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0)`;
      yield* sql`CREATE TABLE IF NOT EXISTS android_release_delay(target TEXT PRIMARY KEY,since INTEGER NOT NULL)`;
      yield* sql`CREATE TABLE IF NOT EXISTS android_release_producer_time(digest TEXT PRIMARY KEY, produced INTEGER NOT NULL)`;
      const missingThreads = new Set<string>();
      const alert = Effect.fn("AndroidReleaseDelivery.alert")(
        function* (id: string, target: string, text: string) {
          if (target !== config.ownerThread && target !== config.repairThread)
            return yield* Effect.logWarning("Release alert target outside host configuration", {
              id,
              target,
            });
          yield* sql`INSERT OR IGNORE INTO android_release_alert(id) VALUES (${id})`;
          const [row] = yield* sql<{
            acked: number;
            attempt: number;
          }>`SELECT * FROM android_release_alert WHERE id=${id}`;
          if (!row || row.acked) return;
          const threadId = ThreadId.make(target),
            key = row.attempt ? id + ":attempt:" + row.attempt : id;
          const shell = yield* threads.getThreadShell(threadId);
          if (!shell) {
            if (!missingThreads.has(target))
              yield* Effect.logWarning("Android release alert thread is missing", { target });
            missingThreads.add(target);
            return;
          }
          missingThreads.delete(target);
          const result = yield* threads
            .sendToThread({
              threadId,
              projectId: shell.projectId,
              commandId: CommandId.make(key),
              messageId: MessageId.make(key),
              text,
              attachments: [],
              mode: "queue",
              createdBy: "system",
              creationSource: "server",
            })
            .pipe(
              Effect.tapError((e) =>
                e._tag === "OrchestratorCommandPreviouslyRejectedError"
                  ? sql`UPDATE android_release_alert SET attempt=attempt+1 WHERE id=${id}`
                  : Effect.void,
              ),
            );
          if (result.message.id === key && result.run.threadId === threadId)
            yield* sql`UPDATE android_release_alert SET acked=1 WHERE id=${id}`;
        },
        Effect.catchCause((cause) =>
          Effect.logWarning("Android release alert deferred", { cause }),
        ),
      );
      const delayed = Effect.fn("AndroidReleaseDelivery.delayed")(function* (
        target: string,
        reason: string,
      ) {
        const now = yield* Clock.currentTimeMillis;
        yield* sql`INSERT OR IGNORE INTO android_release_delay VALUES(${target},${now})`;
        const [row] = yield* sql<{
          since: number;
        }>`SELECT since FROM android_release_delay WHERE target=${target}`;
        if (row && now - row.since >= config.alertHours * 3_600_000)
          yield* alert(
            "server:android-release-alert:delay:" + target + ":" + row.since,
            config.ownerThread,
            target + " undelivered: " + reason,
          );
      });
      const acknowledgedFiles = new Set<string>();
      const alerts = Effect.fn("AndroidReleaseDelivery.readAlerts")(function* () {
        const folder = NodePath.join(config.releaseDir, "alerts");
        const entries = yield* io(() =>
          NodeFSP.readdir(folder, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
            if (e.code === "ENOENT") return [];
            throw e;
          }),
        );
        const names = new Set(entries.map((entry) => entry.name));
        for (const name of acknowledgedFiles) if (!names.has(name)) acknowledgedFiles.delete(name);
        for (const entry of entries)
          if (
            entry.isFile() &&
            entry.name.endsWith(".json") &&
            !acknowledgedFiles.has(entry.name)
          ) {
            yield* Effect.gen(function* () {
              const envelope = yield* parse(decodeDisposition, NodePath.join(folder, entry.name));
              const key = "server:android-release-alert:build:" + envelope.id;
              yield* alert(key, envelope.target, envelope.text);
              const [ack] =
                yield* sql`SELECT id FROM android_release_alert WHERE id=${key} AND acked=1`;
              if (ack) acknowledgedFiles.add(entry.name);
            }).pipe(Effect.catch((e) => Effect.logWarning(String(e))));
          }
        const ackPath = NodePath.join(dir, "acknowledged-alerts.json");
        const body = yield* encode([...acknowledgedFiles].sort());
        if ((yield* readText(ackPath).pipe(Effect.orElseSucceed(() => "[]"))) !== body) {
          yield* io(() => NodeFSP.writeFile(ackPath + ".tmp", body, { mode: 0o600 }));
          yield* io(() => NodeFSP.rename(ackPath + ".tmp", ackPath));
        }
      });
      const verify = Effect.fn("AndroidReleaseDelivery.verify")(function* (item: InboxItem) {
        if (item.kind === "apk") {
          for (const tool of [config.java, config.apksignerJar]) {
            const stat = yield* io(() => NodeFSP.stat(tool)).pipe(
              Effect.mapError(() => deliveryError("Android verifier is unavailable")),
            );
            if (!stat.isFile()) return yield* deliveryError("Android verifier is unavailable");
          }
        }
        yield* mailbox.checkReleaseDestination(config.clientId, config.connectProofKeyThumbprint);
        const reportPath = NodePath.join(
          config.releaseDir,
          "releases",
          item.sourceSha + "-" + item.variant + ".json",
        );
        const report = yield* parse(decodeRecord, reportPath);
        if (
          report.sourceSha !== item.sourceSha ||
          report.variant !== item.variant ||
          report.package !== item.package ||
          report.action !== item.kind ||
          report.artifactSha256 !== item.artifactSha256 ||
          report.artifactPath !== item.artifactPath ||
          report.runtimeVersion !== item.runtimeVersion ||
          report.updateCertificate !== item.updateCertificate ||
          report.updateId !== item.updateId
        )
          return yield* invalidArtifact("Release metadata does not match the producer record");
        const path = yield* Effect.acquireRelease(
          io(() => snapshot(NodePath.join(config.releaseDir, "artifacts"), snapshots, item)),
          removeSnapshot,
        );
        if (
          typeof report.sizeBytes === "number" &&
          (yield* io(() => NodeFSP.stat(path))).size !== report.sizeBytes
        )
          return yield* invalidArtifact("Release size mismatch");
        const version = yield* inspectRelease(path, item, config.java, config.apksignerJar);
        return { path, version };
      });
      const reconcile = Effect.fn("AndroidReleaseDelivery.reconcile")(function* (
        intent: Intent,
        item: InboxItem,
      ) {
        if (!intent.job) return;
        if (intent.state === "pending") {
          const [adopted] = yield* sql<{
            job_id: string;
          }>`SELECT j.job_id FROM android_update_mailbox_jobs j
            JOIN android_update_mailbox_enrollments e ON j.enrollment_id=e.enrollment_id
            WHERE e.client_id=${config.clientId} AND e.connect_proof_key_thumbprint=${config.connectProofKeyThumbprint}
            AND j.update_target=${item.variant} AND j.sha256=${intent.digest}
            AND j.artifact_kind=${item.kind === "apk" ? "apk" : "t3update"}
            AND NOT EXISTS(SELECT 1 FROM android_update_mailbox_jobs WHERE job_id=${intent.job})
            AND NOT EXISTS(SELECT 1 FROM android_release_reoffered WHERE digest=${intent.digest} AND prior_job=j.job_id)
            AND j.revoked_at IS NULL ORDER BY j.created_at DESC LIMIT 1`;
          if (adopted) {
            yield* sql`UPDATE android_release_intent SET job=${adopted.job_id} WHERE digest=${intent.digest}`;
            intent = { ...intent, job: adopted.job_id };
          }
        }
        const jobId = intent.job;
        if (!jobId) return;
        const [job] = yield* sql<{
          state: string;
          expires_at: string;
          sha256: string;
          last_receipt_json: string | null;
        }>`SELECT state,expires_at,sha256,last_receipt_json FROM android_update_mailbox_jobs WHERE job_id=${jobId}`;
        if (!job && intent.state === "pending") return;
        if (
          !job ||
          job.state === "expired" ||
          (["queued", "downloaded"].includes(job.state) &&
            Date.parse(job.expires_at) <= (yield* Clock.currentTimeMillis))
        ) {
          const [retry] =
            yield* sql`SELECT digest FROM android_release_reoffered WHERE digest=${intent.digest}`;
          if (retry || intent.state === "staged") {
            yield* sql`UPDATE android_release_intent SET state='staged',reason='awaiting installation confirmation' WHERE digest=${intent.digest}`;
            return;
          }
          if (job && job.state !== "expired") yield* mailbox.revokeJob(jobId);
          yield* sql`UPDATE android_release_intent SET job=NULL,state='pending',reason='offer expired' WHERE digest=${intent.digest}`;
          return;
        }
        if (job.sha256 !== intent.digest) {
          yield* mailbox.revokeJob(jobId);
          yield* sql`UPDATE android_release_intent SET state='held',reason='Mailbox digest changed' WHERE digest=${intent.digest}`;
          return;
        }
        const detail = job.last_receipt_json
          ? yield* decodeReceiptDetail(job.last_receipt_json)
          : {};
        const installed =
          item.kind === "apk" &&
          (job.state === "already_imported" ||
            (job.state === "imported" &&
              detail.installedLocally &&
              detail.observedVersionCode === intent.version));
        const imported =
          item.kind === "ota" && (job.state === "imported" || job.state === "already_imported");
        if (installed || imported)
          yield* sql`DELETE FROM android_release_delay WHERE target=${item.variant}`;
        if (imported) {
          yield* sql`UPDATE android_release_intent SET state='imported' WHERE digest=${intent.digest}`;
          return;
        }
        if (installed) {
          if (intent.version == null) return yield* deliveryError("Missing verified APK version");
          const proof = yield* encode({
            variant: item.variant,
            package: item.package,
            sourceSha: item.sourceSha,
            runtime: item.runtimeVersion,
            updateCertificate: item.updateCertificate,
            privateRouteVerified: true,
            installed: true,
            artifactSha256: intent.digest,
            versionCode: intent.version,
          });
          yield* sql.withTransaction(
            Effect.gen(function* () {
              yield* sql`INSERT OR REPLACE INTO android_release_observation(target,proof) VALUES(${item.variant},${proof})`;
              yield* sql`UPDATE android_release_intent SET state='installed' WHERE digest=${intent.digest}`;
            }),
          );
          return;
        }
        const ahead =
          (detail.observedVersionCode ?? 0) > (intent.version ?? Infinity) ||
          /must be newer than the installed version/i.test(detail.error ?? "");
        if (ahead)
          yield* alert(
            "server:android-release-alert:ahead:" + item.package + ":" + intent.digest,
            config.ownerThread,
            "Delivery superseded because the phone has a newer APK",
          );
        const state = ahead
          ? "superseded"
          : job.state === "revoked"
            ? "held"
            : job.state === "failed"
              ? "failed"
              : item.kind === "apk" &&
                  ["staged_notified", "notifications_disabled", "imported"].includes(job.state)
                ? "staged"
                : "offered";
        yield* sql`UPDATE android_release_intent SET since=CASE WHEN state!='staged' AND ${state}='staged' THEN ${yield* Clock.currentTimeMillis} ELSE since END,state=${state},reason=${detail.error ?? (job.state === "revoked" ? "offer revoked externally" : job.state)} WHERE digest=${intent.digest}`;
      });
      let cachedInbox:
        | { stamp: string; data: { readonly items: readonly InboxItem[] } }
        | undefined;
      const readInbox = Effect.fn("AndroidReleaseDelivery.readInbox")(function* (path: string) {
        const stat = yield* io(() => NodeFSP.stat(path, { bigint: true }));
        const stamp = [stat.ino, stat.size, stat.mtimeNs].join(":");
        if (cachedInbox?.stamp === stamp) return cachedInbox.data;
        const data = yield* parse(decodeInbox, path).pipe(
          Effect.catch(() => parse(decodeInbox, path)),
        );
        cachedInbox = { stamp, data };
        return data;
      });
      const readFloor = () =>
        io(() =>
          NodeFSP.readFile(NodePath.join(config.releaseDir, "installed.json"), "utf8").catch(
            (error: NodeJS.ErrnoException) => {
              if (error.code === "ENOENT") return "{}";
              throw error;
            },
          ),
        ).pipe(Effect.flatMap(decodeFloors));
      const revokeStale = Effect.fn("AndroidReleaseDelivery.revokeStale")(function* () {
        const stale = yield* sql<{
          job: string;
          digest: string;
        }>`SELECT job,digest FROM android_release_intent WHERE winner=0 AND state='superseded' AND job IS NOT NULL`;
        for (const row of stale) {
          yield* mailbox.revokeJob(row.job);
          yield* sql`UPDATE android_release_intent SET job=NULL WHERE digest=${row.digest}`;
        }
      });
      const drain = Effect.fn("AndroidReleaseDelivery.drain")(
        function* () {
          yield* revokeStale();
          const heartbeat = NodePath.join(dir, "alert-consumer.json");
          const consumer = yield* encode({
            at: yield* Clock.currentTimeMillis,
            targets: [config.ownerThread, ...(config.repairThread ? [config.repairThread] : [])],
          });
          yield* io(() => NodeFSP.writeFile(heartbeat + ".tmp", consumer, { mode: 0o600 }));
          yield* io(() => NodeFSP.rename(heartbeat + ".tmp", heartbeat));
          yield* alerts();
          const path = NodePath.join(config.releaseDir, "delivery-queue.json");
          const outstanding = yield* sql<{
            prior_job: string;
          }>`SELECT prior_job FROM android_release_reoffered WHERE revoked=0`;
          for (const retry of outstanding) {
            yield* mailbox.revokeJob(retry.prior_job);
            yield* sql`UPDATE android_release_reoffered SET revoked=1 WHERE prior_job=${retry.prior_job}`;
          }
          const inbox = yield* readInbox(path);
          const installed = yield* readFloor();
          const now = yield* Clock.currentTimeMillis;
          for (const variant of ["plus", "lite"] as const) {
            yield* Effect.gen(function* () {
              const batch = inbox.items.filter((i) => i.variant === variant);
              const order = yield* sql.withTransaction(
                Effect.gen(function* () {
                  for (const item of batch)
                    yield* sql`INSERT OR IGNORE INTO android_release_order(target,digest) VALUES(${variant},${item.artifactSha256})`;
                  return yield* sql<{
                    digest: string;
                    seq: number;
                  }>`SELECT digest,seq FROM android_release_order WHERE target=${variant} ORDER BY seq`;
                }),
              );
              const seq = new Map(order.map((r) => [r.digest, r.seq]));
              const rows = batch.sort(
                (a, b) => seq.get(a.artifactSha256)! - seq.get(b.artifactSha256)!,
              );
              const baseline = installed[variant];
              if (baseline?.installed) {
                const legacy = rows.find(
                  (r) =>
                    r.kind === "apk" &&
                    r.sourceSha === baseline.sourceSha &&
                    r.runtimeVersion === baseline.runtime,
                );
                const anchor =
                  seq.get(baseline.artifactSha256 ?? legacy?.artifactSha256 ?? "") ??
                  order.at(-1)?.seq ??
                  0;
                yield* sql`INSERT INTO android_release_baseline(target,identity,version,seq) VALUES(${variant},${baseline.artifactSha256 ?? baseline.sourceSha ?? baseline.runtime},${baseline.versionCode ?? 0},${anchor}) ON CONFLICT(target) DO UPDATE SET identity=excluded.identity,version=MAX(version,excluded.version),seq=MAX(seq,excluded.seq) WHERE excluded.version>version OR (excluded.version=0 AND identity!=excluded.identity)`;
              }
              const [previous] =
                yield* sql<Intent>`SELECT * FROM android_release_intent WHERE target=${variant} AND winner=1`;
              if (
                previous?.job &&
                !["held", "failed", "installed", "imported", "superseded"].includes(previous.state)
              )
                yield* reconcile(previous, yield* decodeInboxItem(previous.item));
              const known =
                yield* sql<Intent>`SELECT * FROM android_release_intent WHERE target=${variant}`;
              const byDigest = new Map(known.map((i) => [i.digest, i]));
              const versions = new Map<string, number>();
              let incompleteVerification = false;
              let verificationIssue: { item: InboxItem; reason: string; since: number } | undefined;
              for (const item of rows) {
                if (item.kind !== "apk") continue;
                const prior = byDigest.get(item.artifactSha256);
                if (prior?.state === "invalid-signer") {
                  yield* alert(
                    "server:android-release-alert:invalid:" +
                      item.package +
                      ":" +
                      item.artifactSha256,
                    config.ownerThread,
                    prior.reason ?? "Invalid APK",
                  );
                  continue;
                }
                if (prior?.version != null) {
                  if (prior.item !== (yield* encode(item))) {
                    yield* alert(
                      "server:android-release-alert:invalid:" +
                        item.package +
                        ":" +
                        item.artifactSha256,
                      config.ownerThread,
                      "Release metadata changed for a verified digest",
                    );
                    continue;
                  }
                  versions.set(item.artifactSha256, prior.version);
                  continue;
                }
                if ((retryAfter.get(item.artifactSha256) ?? 0) > now) {
                  incompleteVerification = true;
                  verificationIssue = {
                    item,
                    since: prior?.since ?? now,
                    reason: prior?.reason ?? "Verification deferred",
                  };
                  continue;
                }
                const result = yield* verify(item).pipe(Effect.scoped, Effect.result);
                if (result._tag === "Failure") {
                  const reason = String(result.failure);
                  retryAfter.set(item.artifactSha256, now + 900_000);
                  const invalid =
                    isDeliveryError(result.failure) && result.failure.invalid === true;
                  incompleteVerification ||= !invalid;
                  const state = invalid ? "invalid-signer" : "pending";
                  yield* sql`INSERT INTO android_release_intent(digest,target,state,since,item,reason) VALUES(${item.artifactSha256},${variant},${state},${now},${yield* encode(item)},${reason}) ON CONFLICT(digest) DO UPDATE SET state=excluded.state,reason=excluded.reason`;
                  if (invalid)
                    yield* alert(
                      "server:android-release-alert:invalid:" +
                        item.package +
                        ":" +
                        item.artifactSha256,
                      config.ownerThread,
                      reason,
                    );
                  else verificationIssue = { item, reason, since: prior?.since ?? now };
                  continue;
                }
                const version = result.success.version;
                if (version === null) continue;
                versions.set(item.artifactSha256, version);
                yield* sql`INSERT INTO android_release_intent(digest,target,version,state,since,item) VALUES(${item.artifactSha256},${variant},${version},'pending',${now},${yield* encode(item)}) ON CONFLICT(digest) DO UPDATE SET version=excluded.version,reason=NULL`;
              }
              if (verificationIssue) {
                yield* delayed(variant, verificationIssue.reason);
                // A temporary verifier failure cannot establish that a known older build is the winner.
                if (incompleteVerification || versions.size === 0) return;
              }
              const [floor] = yield* sql<{
                seq: number;
              }>`SELECT seq FROM android_release_baseline WHERE target=${variant}`;
              const [delivered] = yield* sql<{
                seq: number;
              }>`SELECT MAX(o.seq) AS seq FROM android_release_order o JOIN android_release_intent i ON i.digest=o.digest WHERE i.target=${variant} AND i.state='imported'`;
              const eligible: InboxItem[] = [];
              const dates = yield* sql<{
                digest: string;
                produced: number;
              }>`SELECT p.digest,p.produced FROM android_release_producer_time p JOIN android_release_order o ON o.digest=p.digest WHERE o.target=${variant}`;
              const produced = new Map(dates.map((row) => [row.digest, row.produced]));
              const [latestImport] = yield* sql<{
                produced: number | null;
              }>`SELECT MAX(p.produced) AS produced FROM android_release_producer_time p JOIN android_release_intent i ON i.digest=p.digest WHERE i.target=${variant} AND i.state='imported'`;
              for (const row of rows) {
                if (row.kind === "apk") {
                  eligible.push(row);
                  continue;
                }
                const position = seq.get(row.artifactSha256)!;
                if (position <= (delivered?.seq ?? 0)) continue;
                let reason =
                  position <= (floor?.seq ?? 0) ? "OTA held at the installed APK floor" : undefined;
                if (!reason && !produced.has(row.artifactSha256)) {
                  const report = yield* parse(
                    decodeRecord,
                    NodePath.join(
                      config.releaseDir,
                      "releases",
                      row.sourceSha + "-" + variant + ".json",
                    ),
                  ).pipe(Effect.option);
                  const recorded =
                    Option.isSome(report) && report.value.artifactSha256 === row.artifactSha256
                      ? report.value.recordedAt
                      : undefined;
                  const time = typeof recorded === "string" ? Date.parse(recorded) : NaN;
                  if (Number.isFinite(time)) {
                    produced.set(row.artifactSha256, time);
                    yield* sql`INSERT OR IGNORE INTO android_release_producer_time VALUES(${row.artifactSha256},${time})`;
                  }
                }
                if (
                  !reason &&
                  delivered?.seq &&
                  (latestImport?.produced == null ||
                    (produced.get(row.artifactSha256) ?? -Infinity) <= latestImport.produced)
                )
                  reason = "OTA cannot be proven newer than the imported update";
                if (!reason) {
                  eligible.push(row);
                  continue;
                }
                yield* sql`INSERT INTO android_release_intent(digest,target,state,since,item,reason) VALUES(${row.artifactSha256},${variant},'held',${now},${yield* encode(row)},${reason}) ON CONFLICT(digest) DO UPDATE SET reason=excluded.reason`;
                yield* alert(
                  "server:android-release-alert:floor:" + row.package + ":" + row.artifactSha256,
                  config.ownerThread,
                  reason,
                );
              }
              const legacyApk =
                baseline?.installed &&
                !baseline.versionCode &&
                rows.find(
                  (row) =>
                    row.kind === "apk" &&
                    row.runtimeVersion === baseline.runtime &&
                    (baseline.artifactSha256
                      ? row.artifactSha256 === baseline.artifactSha256
                      : row.sourceSha === baseline.sourceSha) &&
                    versions.has(row.artifactSha256),
                );
              const effectiveFloor = legacyApk
                ? {
                    ...baseline,
                    artifactSha256: legacyApk.artifactSha256,
                    versionCode: versions.get(legacyApk.artifactSha256)!,
                  }
                : baseline;
              const item = selectWinner(eligible, versions, effectiveFloor, byDigest, produced);
              if (
                previous &&
                item?.kind !== "apk" &&
                !["installed", "imported", "superseded", "failed"].includes(
                  byDigest.get(previous.digest)?.state ?? previous.state,
                ) &&
                !rows.some((r) => r.artifactSha256 === previous.digest) &&
                !(
                  item?.kind === "ota" &&
                  (yield* decodeInboxItem(previous.item)).sourceSha === item.sourceSha
                )
              ) {
                yield* sql`UPDATE android_release_intent SET reason='Previous winner disappeared from inbox' WHERE digest=${previous.digest}`;
                yield* alert(
                  "server:android-release-alert:held:" +
                    (yield* decodeInboxItem(previous.item)).package +
                    ":" +
                    previous.digest,
                  config.ownerThread,
                  "Previous undelivered winner disappeared from the release inbox",
                );
                return;
              }
              if (!item) return;
              const digest = item.artifactSha256;
              const highest = versions.get(digest) ?? installed[variant]?.versionCode ?? 0;
              const [apkFloor] = yield* sql<{
                version: number;
                digest: string;
              }>`SELECT version,digest FROM android_release_apk_winner WHERE target=${variant}`;
              if (
                apkFloor &&
                (item.kind === "apk"
                  ? highest < apkFloor.version
                  : seq.get(digest)! <= (seq.get(apkFloor.digest) ?? Infinity))
              ) {
                yield* alert(
                  "server:android-release-alert:floor:" + item.package + ":" + digest,
                  config.ownerThread,
                  "Release held behind verified APK winner",
                );
                return;
              }
              if (previous?.digest !== digest) {
                if (item.kind === "apk" && previous?.version && previous.version > highest) return;
                yield* sql.withTransaction(
                  Effect.gen(function* () {
                    yield* sql`INSERT OR IGNORE INTO android_release_intent(digest,target,version,state,since,item) VALUES(${digest},${variant},${item.kind === "apk" ? highest : null},'pending',${now},${yield* encode(item)})`;
                    yield* sql`UPDATE android_release_intent SET winner=0,state=CASE WHEN state IN ('installed','imported') THEN state ELSE 'superseded' END WHERE target=${variant} AND winner=1`;
                    yield* sql`UPDATE android_release_intent SET winner=1 WHERE digest=${digest}`;
                    if (item.kind === "apk")
                      yield* sql`INSERT OR REPLACE INTO android_release_apk_winner(target,version,digest) VALUES(${variant},${highest},${digest})`;
                    if (item.kind === "apk")
                      yield* sql`UPDATE android_release_intent SET state='superseded' WHERE target=${variant} AND winner=0 AND state='pending' AND version<=${highest}`;
                  }),
                );
              }
              yield* revokeStale();
              const [winner] =
                yield* sql<Intent>`SELECT * FROM android_release_intent WHERE winner=1 AND target=${variant}`;
              if (!winner || ["installed", "imported", "superseded"].includes(winner.state)) return;
              if (
                winner.state === "staged" &&
                winner.job &&
                now - winner.since >= config.alertHours * 3_600_000
              ) {
                const [retry] =
                  yield* sql`SELECT digest FROM android_release_reoffered WHERE digest=${digest}`;
                if (!retry) {
                  const priorJob = winner.job;
                  yield* sql.withTransaction(
                    Effect.gen(function* () {
                      yield* sql`INSERT INTO android_release_reoffered(digest,prior_job) VALUES(${digest},${priorJob})`;
                      yield* sql`UPDATE android_release_intent SET state='pending',job=NULL,since=${now} WHERE digest=${digest}`;
                    }),
                  );
                  return;
                }
              }
              if (winner.state === "pending" && (retryAfter.get(digest) ?? 0) <= now) {
                yield* Effect.gen(function* () {
                  const checked = yield* verify(item);
                  if ((yield* readInbox(path)) !== inbox) return;
                  if (checked.version !== winner.version)
                    return yield* deliveryError("Release version changed");
                  const jobId = winner.job ?? SecureRandom.uuidV4Unsafe();
                  yield* sql`UPDATE android_release_intent SET job=${jobId} WHERE digest=${digest}`;
                  const offered = yield* mailbox.enqueueUpdate({
                    localPath: checked.path,
                    artifactKind: item.kind === "apk" ? "apk" : "t3update",
                    updateTarget: variant,
                    clientId: config.clientId,
                    releaseOffer: {
                      jobId,
                      beforePublish: Effect.fn("AndroidReleaseDelivery.beforePublish")(
                        function* (actualId: string) {
                          if (
                            (yield* readInbox(path)) !== inbox ||
                            (yield* encode(yield* readFloor())) !== (yield* encode(installed))
                          )
                            return yield* deliveryError("Release inbox or installed floor changed");
                          yield* sql`UPDATE android_release_intent SET job=${actualId} WHERE digest=${digest} AND winner=1`;
                        },
                        Effect.mapError(
                          (error) =>
                            new PhoneBridgeError({ code: "bridge_error", message: String(error) }),
                        ),
                      ),
                      expectedSha256: digest,
                      clientId: config.clientId,
                      connectProofKeyThumbprint: config.connectProofKeyThumbprint,
                    },
                  });
                  if (offered.job.sha256 !== digest) {
                    yield* mailbox.revokeJob(offered.job.jobId);
                    return yield* deliveryError("Mailbox digest mismatch");
                  }
                  yield* sql`UPDATE android_release_intent SET job=${offered.job.jobId},state='offered',reason=NULL WHERE digest=${digest}`;
                }).pipe(
                  Effect.scoped,
                  Effect.catch((e) => {
                    retryAfter.set(digest, now + 900_000);
                    return sql`UPDATE android_release_intent SET reason=${String(e)} WHERE digest=${digest}`;
                  }),
                );
              }
              if (winner.state === "held") {
                yield* alert(
                  "server:android-release-alert:held:" + item.package + ":" + digest,
                  config.ownerThread,
                  winner.reason ?? "Release offer held",
                );
                return;
              }
              yield* delayed(variant, winner.reason ?? winner.state);
            }).pipe(Effect.catch((e) => Effect.logWarning(String(e))));
          }
          const observations = yield* sql<{
            target: string;
            proof: string;
          }>`SELECT target,proof FROM android_release_observation`;
          if (observations.length) {
            const path = NodePath.join(dir, "observations.json");
            const contents: Record<string, unknown> = {};
            for (const row of observations) contents[row.target] = yield* decodeRecord(row.proof);
            const body = yield* encode(contents);
            if ((yield* readText(path).pipe(Effect.orElseSucceed(() => ""))) !== body) {
              yield* io(() => NodeFSP.writeFile(path + ".tmp", body, { mode: 0o600 }));
              yield* io(() => NodeFSP.rename(path + ".tmp", path));
            }
          }
        },
        Effect.tap(() => sql`DELETE FROM android_release_delay WHERE target='release inbox'`),
        Effect.catchCause((cause) =>
          delayed("release inbox", String(cause)).pipe(
            Effect.andThen(Effect.logWarning("Release drain deferred", { cause })),
          ),
        ),
        Effect.mapError(deliveryError),
      );
      return { drain };
    }),
  );
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const path = yield* Config.option(Config.String("T3_ANDROID_RELEASE_DELIVERY_CONFIG"));
    if (Option.isNone(path)) return Layer.empty;
    const config = yield* parse(decodeSettings, path.value);
    return Layer.effectDiscard(
      Effect.gen(function* () {
        const delivery = yield* AndroidReleaseDelivery;
        yield* delivery.drain().pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Android release drain failed", { cause }),
          ),
          Effect.andThen(Effect.sleep("45 seconds")),
          Effect.forever,
          Effect.forkScoped,
        );
      }),
    ).pipe(Layer.provide(layerWithConfig(config)));
  }),
).pipe(
  Layer.catchCause((cause) =>
    Layer.effectDiscard(Effect.logWarning("Android release delivery disabled", { cause })),
  ),
);

// @effect-diagnostics-next-line nodeBuiltinImport:off -- Inspect directory entries without following symlinks in the local outbox.
import * as NodeFSP from "node:fs/promises";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Validate absolute native tool and custody paths.
import * as NodePath from "node:path";
import { CommandId, MessageId, ThreadId } from "@t3tools/contracts";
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
  if (!apk && (!installed?.installed || rows.some((row) => row.kind === "apk"))) return undefined;
  const runtime = apk?.runtimeVersion ?? installed?.runtime;
  return (
    rows
      .slice(apkIndex + 1)
      .findLast((row) => row.kind === "ota" && row.runtimeVersion === runtime) ?? apk
  );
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
      const snapshots = NodePath.join(dir, "snapshots");
      if (
        ![config.releaseDir, config.java, config.apksignerJar].every((v) => NodePath.isAbsolute(v))
      )
        return yield* Effect.die("Android release paths must be absolute");
      yield* io(() => NodeFSP.mkdir(snapshots, { recursive: true, mode: 0o700 }));
      // Only files named by this service can be abandoned between verification and enqueue.
      for (const name of yield* io(() => NodeFSP.readdir(snapshots)))
        if (/^[a-f0-9-]{36}\.(apk|t3update)$/.test(name))
          yield* io(() => NodeFSP.unlink(NodePath.join(snapshots, name)));
      yield* sql`CREATE TABLE IF NOT EXISTS android_release_intent(digest TEXT PRIMARY KEY,target TEXT NOT NULL,version INTEGER,job TEXT,state TEXT NOT NULL,since INTEGER NOT NULL,item TEXT NOT NULL,reason TEXT,winner INTEGER NOT NULL DEFAULT 0)`;
      yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS android_release_winner ON android_release_intent(target) WHERE winner=1`;
      yield* sql`CREATE TABLE IF NOT EXISTS android_release_alert(id TEXT PRIMARY KEY,attempt INTEGER NOT NULL DEFAULT 0,acked INTEGER NOT NULL DEFAULT 0)`;
      yield* sql`CREATE TABLE IF NOT EXISTS android_release_observation(target TEXT PRIMARY KEY, proof TEXT NOT NULL)`;
      yield* sql`CREATE TABLE IF NOT EXISTS android_release_apk_winner(target TEXT PRIMARY KEY,version INTEGER NOT NULL,digest TEXT NOT NULL)`;
      const alert = Effect.fn("AndroidReleaseDelivery.alert")(function* (
        id: string,
        target: string,
        text: string,
      ) {
        if (target !== config.ownerThread && target !== config.repairThread) return;
        yield* sql`INSERT OR IGNORE INTO android_release_alert(id) VALUES (${id})`;
        const [row] = yield* sql<{
          acked: number;
          attempt: number;
        }>`SELECT * FROM android_release_alert WHERE id=${id}`;
        if (!row || row.acked) return;
        const threadId = ThreadId.make(target),
          key = row.attempt ? id + ":attempt:" + row.attempt : id;
        const shell = yield* threads.getThreadShell(threadId);
        if (!shell) return;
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
      });
      const alerts = Effect.fn("AndroidReleaseDelivery.readAlerts")(function* () {
        const folder = NodePath.join(config.releaseDir, "alerts");
        const entries = yield* io(() =>
          NodeFSP.readdir(folder, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
            if (e.code === "ENOENT") return [];
            throw e;
          }),
        );
        for (const entry of entries)
          if (entry.isFile() && entry.name.endsWith(".json")) {
            yield* Effect.gen(function* () {
              const envelope = yield* parse(decodeDisposition, NodePath.join(folder, entry.name));
              yield* alert(
                "server:android-release-alert:build:" + envelope.id,
                envelope.target,
                envelope.text,
              );
            }).pipe(Effect.catch((e) => Effect.logWarning(String(e))));
          }
      });
      const verify = Effect.fn("AndroidReleaseDelivery.verify")(function* (item: InboxItem) {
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
          return yield* deliveryError("Release metadata does not match the producer record");
        const path = yield* Effect.acquireRelease(
          io(() => snapshot(NodePath.join(config.releaseDir, "artifacts"), snapshots, item)),
          (path) => io(() => NodeFSP.unlink(path)).pipe(Effect.orDie),
        );
        if (
          typeof report.sizeBytes === "number" &&
          (yield* io(() => NodeFSP.stat(path))).size !== report.sizeBytes
        )
          return yield* deliveryError("Release size mismatch");
        const version = yield* inspectRelease(path, item, config.java, config.apksignerJar);
        return { path, version };
      });
      const reconcile = Effect.fn("AndroidReleaseDelivery.reconcile")(function* (
        intent: Intent,
        item: InboxItem,
      ) {
        if (!intent.job) return;
        const [job] = yield* sql<{
          state: string;
          expires_at: string;
          sha256: string;
          last_receipt_json: string | null;
        }>`SELECT state,expires_at,sha256,last_receipt_json FROM android_update_mailbox_jobs WHERE job_id=${intent.job}`;
        if (!job && intent.state === "pending") return;
        if (
          !job ||
          job.state === "expired" ||
          (["queued", "downloaded", "notifications_disabled"].includes(job.state) &&
            Date.parse(job.expires_at) <= (yield* Clock.currentTimeMillis))
        ) {
          if (job && job.state !== "expired") yield* mailbox.revokeJob(intent.job);
          yield* sql`UPDATE android_release_intent SET job=NULL,state='pending',reason='offer expired' WHERE digest=${intent.digest}`;
          return;
        }
        if (job.sha256 !== intent.digest) {
          yield* mailbox.revokeJob(intent.job);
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
        if (installed || imported) {
          const [previous] = yield* sql<{
            proof: string;
          }>`SELECT proof FROM android_release_observation WHERE target=${item.variant}`;
          const prior = previous ? yield* decodeRecord(previous.proof) : undefined;
          const currentFloors = yield* parse(
            decodeFloors,
            NodePath.join(config.releaseDir, "installed.json"),
          );
          const proof = yield* encode({
            variant: item.variant,
            package: item.package,
            sourceSha: item.sourceSha,
            runtime: item.runtimeVersion,
            updateCertificate: item.updateCertificate,
            privateRouteVerified: true,
            installed: true,
            artifactSha256: intent.digest,
            versionCode:
              intent.version ?? prior?.versionCode ?? currentFloors[item.variant]?.versionCode,
            ...(imported ? { updateId: item.updateId } : {}),
          });
          yield* sql.withTransaction(
            Effect.gen(function* () {
              yield* sql`INSERT OR REPLACE INTO android_release_observation(target,proof) VALUES(${item.variant},${proof})`;
              yield* sql`UPDATE android_release_intent SET state=${installed ? "installed" : "imported"} WHERE digest=${intent.digest}`;
            }),
          );
          return;
        }
        const ahead =
          (detail.observedVersionCode ?? 0) > (intent.version ?? Infinity) ||
          /must be newer than the installed version/i.test(detail.error ?? "");
        const state = ahead
          ? "superseded"
          : job.state === "revoked"
            ? "held"
            : job.state === "failed"
              ? "failed"
              : job.state === "staged_notified"
                ? "staged"
                : "offered";
        yield* sql`UPDATE android_release_intent SET state=${state},reason=${detail.error ?? (job.state === "revoked" ? "offer revoked externally" : job.state)} WHERE digest=${intent.digest}`;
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
      const drain = Effect.fn("AndroidReleaseDelivery.drain")(function* () {
        yield* alerts();
        const path = NodePath.join(config.releaseDir, "delivery-queue.json");
        const inbox = yield* readInbox(path);
        const installed = yield* parse(
          decodeFloors,
          NodePath.join(config.releaseDir, "installed.json"),
        );
        const now = yield* Clock.currentTimeMillis;
        for (const variant of ["plus", "lite"] as const) {
          yield* Effect.gen(function* () {
            const rows = inbox.items.filter((i) => i.variant === variant);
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
                verificationIssue = {
                  item,
                  reason: prior.reason ?? "APK signer mismatch",
                  since: prior.since,
                };
                continue;
              }
              if (prior?.version != null) {
                if (prior.item !== (yield* encode(item)))
                  return yield* deliveryError("Release metadata changed for a verified digest");
                versions.set(item.artifactSha256, prior.version);
                continue;
              }
              const result = yield* verify(item).pipe(Effect.scoped, Effect.result);
              if (result._tag === "Failure") {
                const reason = String(result.failure);
                const invalid =
                  result.failure._tag === "AndroidReleaseDeliveryError" &&
                  result.failure.message === "APK signer mismatch";
                incompleteVerification ||= !invalid;
                const state = invalid ? "invalid-signer" : "pending";
                yield* sql`INSERT INTO android_release_intent(digest,target,state,since,item,reason) VALUES(${item.artifactSha256},${variant},${state},${now},${yield* encode(item)},${reason}) ON CONFLICT(digest) DO UPDATE SET state=excluded.state,reason=excluded.reason`;
                verificationIssue = { item, reason, since: prior?.since ?? now };
                continue;
              }
              const version = result.success.version;
              if (version === null) continue;
              versions.set(item.artifactSha256, version);
              yield* sql`INSERT INTO android_release_intent(digest,target,version,state,since,item) VALUES(${item.artifactSha256},${variant},${version},'pending',${now},${yield* encode(item)}) ON CONFLICT(digest) DO UPDATE SET version=excluded.version,reason=NULL`;
            }
            if (verificationIssue) {
              if (
                (incompleteVerification || versions.size === 0) &&
                now - verificationIssue.since >= config.alertHours * 3_600_000
              )
                yield* alert(
                  "server:android-release-alert:delivery:" +
                    verificationIssue.item.package +
                    ":" +
                    verificationIssue.item.artifactSha256,
                  config.ownerThread,
                  `${verificationIssue.item.package} undelivered for ${config.alertHours} hours: ${verificationIssue.reason}`,
                );
              // A temporary verifier failure cannot establish that a known older build is the winner.
              if (incompleteVerification || versions.size === 0) return;
            }
            const item = selectWinner(rows, versions, installed[variant], byDigest);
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
                : !rows.some((r) => r.kind === "apk" && r.artifactSha256 === apkFloor.digest))
            )
              return;
            if (
              previous &&
              previous.digest !== digest &&
              item.kind === "ota" &&
              !rows.some((r) => r.artifactSha256 === previous.digest)
            )
              return;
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
            const stale =
              yield* sql<Intent>`SELECT * FROM android_release_intent WHERE target=${variant} AND winner=0 AND state='superseded' AND job IS NOT NULL`;
            for (const old of stale) {
              yield* mailbox.revokeJob(old.job!);
              yield* sql`UPDATE android_release_intent SET job=NULL WHERE digest=${old.digest}`;
            }
            const [winner] =
              yield* sql<Intent>`SELECT * FROM android_release_intent WHERE winner=1 AND target=${variant}`;
            if (!winner || ["installed", "imported", "superseded"].includes(winner.state)) return;
            if (winner.state === "pending") {
              yield* Effect.gen(function* () {
                const checked = yield* verify(item);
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
                Effect.catch(
                  (e) =>
                    sql`UPDATE android_release_intent SET reason=${String(e)} WHERE digest=${digest}`,
                ),
              );
            }
            if (now - winner.since >= config.alertHours * 3_600_000)
              yield* alert(
                "server:android-release-alert:delivery:" + item.package + ":" + digest,
                config.ownerThread,
                `${item.package} undelivered for ${config.alertHours} hours: ${winner.reason ?? winner.state}`,
              );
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
      }, Effect.mapError(deliveryError));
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
          Effect.catch((e) => Effect.logWarning(String(e))),
          Effect.andThen(Effect.sleep("45 seconds")),
          Effect.forever,
          Effect.forkScoped,
        );
      }),
    ).pipe(Layer.provide(layerWithConfig(config)));
  }),
);

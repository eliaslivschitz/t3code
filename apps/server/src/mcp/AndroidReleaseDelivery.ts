// oxlint-disable-next-line effecttsgo/node-builtin-import -- Inspect directory entries without following symlinks in the local outbox.
import * as NodeFSP from "node:fs/promises";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Validate absolute native tool and custody paths.
import * as NodePath from "node:path";
import { CommandId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PhoneBridgeError } from "@t3tools/contracts/phoneBridge";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { releaseAlertCommandId } from "./releaseAlertCommandId.ts";
import { ServerConfig } from "../config.ts";
import { acquireServiceSelectionLock } from "../cloud/serviceSelectionLock.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { AndroidUpdateMailbox as Mailbox } from "./AndroidUpdateMailbox.ts";
import { PhoneBridgeBroker } from "./PhoneBridgeBroker.ts";
import {
  type AndroidReleaseBuildStatusResponse,
  readAndroidReleaseBuildStatus,
  UNCONFIGURED_BUILD_STATUS,
} from "./androidReleaseBuildStatus.ts";
import {
  InboxItem,
  decodeInbox,
  DeliveryError,
  deliveryError,
  inspectRelease,
  invalidArtifact,
  isDeliveryError,
  releases,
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
  ownerText: Schema.optional(Schema.NonEmptyString),
});
const receiptDetail = Schema.Struct({
  error: Schema.optional(Schema.String),
  observedVersionCode: Schema.optional(Schema.Int),
  installedLocally: Schema.optional(Schema.Boolean),
});
const decodeInboxItem = Schema.decodeEffect(Schema.fromJsonString(InboxItem));
const decodeDisposition = Schema.decodeEffect(Schema.fromJsonString(disposition));
const decodeSettings = Schema.decodeEffect(Schema.fromJsonString(settings));

const decodeReceiptDetail = Schema.decodeEffect(Schema.fromJsonString(receiptDetail));
const io = <A>(f: () => Promise<A>) => Effect.tryPromise({ try: f, catch: deliveryError });
const writeFileAtomically = Effect.fn("AndroidReleaseDelivery.writeFileAtomically")(function* (
  path: string,
  body: string,
) {
  const tempPath = `${path}.${SecureRandom.uuidV4Unsafe()}.tmp`;
  const cleanup = io(() => NodeFSP.unlink(tempPath)).pipe(Effect.ignore);
  yield* Effect.gen(function* () {
    yield* io(() => NodeFSP.writeFile(tempPath, body, { mode: 0o600 }));
    for (let attempt = 0; ; attempt++) {
      const retry = yield* io(async () => {
        try {
          await NodeFSP.rename(tempPath, path);
          return false;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if ((code === "EPERM" || code === "EBUSY" || code === "EACCES") && attempt < 5) {
            return true;
          }
          throw error;
        }
      });
      if (!retry) return;
      yield* Effect.sleep(`${25 * (attempt + 1)} millis`);
    }
  }).pipe(Effect.onError(() => cleanup));
});
const removeSnapshot = (path: string) =>
  io(() => NodeFSP.unlink(path)).pipe(
    Effect.catchCause((cause) => Effect.logWarning("Release snapshot cleanup failed", { cause })),
  );
const installedApk = Schema.Struct({
  versionCode: Schema.optional(Schema.Int),
  installed: Schema.optional(Schema.Boolean),
  runtime: Schema.optional(Schema.String),
  updateCertificate: Schema.optional(Schema.String),
});
export const fileStamp = (path: string) =>
  io(() =>
    NodeFSP.stat(path, { bigint: true })
      .then((stat) => [stat.ino, stat.size, stat.mtimeNs].join(":"))
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return "";
        throw error;
      }),
  );
export const checkPublication = Effect.fn("AndroidReleaseDelivery.checkPublication")(function* (
  path: string,
  stamp: string,
  receipts: string,
  receiptStamp: string,
) {
  if ((yield* fileStamp(path)) !== stamp || (yield* fileStamp(receipts)) !== receiptStamp)
    return yield* deliveryError("Release inbox or installed APK changed");
});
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

interface ReceiptBase {
  readonly installed?: boolean | undefined;
  readonly runtime?: string | undefined;
  readonly updateCertificate?: string | undefined;
  readonly versionCode?: number | undefined;
}

// The release record carries why a release exists; the delivery queue row stays byte-stable across servers.
type ReleaseItem = InboxItem & { readonly reason?: string; readonly summary?: string };

function releaseAlertText(
  item: ReleaseItem | undefined,
  version: number | undefined,
  reason: string,
  outcome: string,
  action: string,
  packageName = item?.package ?? "Unknown package",
  reported = false,
) {
  const artifact = item ? NodePath.basename(item.artifactPath).replace(/[\r\n]/g, " ") : "unknown";
  const versionLabel =
    version === undefined
      ? "unknown"
      : `${version}${reported ? " (reported by release record)" : ""}`;
  const source = item ? item.sourceSha.slice(0, 10) : "unknown";
  return [
    "Android release delivery",
    `Package: ${packageName}`,
    ...(item?.kind === "ota" ? [] : [`versionCode: ${versionLabel}`]),
    `Artifact: ${artifact}`,
    `Source: ${source}`,
    ...(item?.reason ? [`Why this ${item.kind === "ota" ? "update" : "APK"}: ${item.reason}`] : []),
    `Reason: ${reason}`,
    `Outcome: ${outcome}`,
    `Action: ${action}`,
  ].join("\n");
}

export function invalidReleaseAlertText(
  item: InboxItem,
  version: number | undefined,
  reason: string,
  reported = false,
) {
  const mismatch = /APK signer mismatch/i.test(reason);
  return releaseAlertText(
    item,
    version,
    mismatch
      ? `The APK signing certificate does not match the T3 ${item.variant === "lite" ? "Lite" : "Plus"} release key.`
      : reason.replace(/^AndroidReleaseDeliveryError:\s*/, ""),
    "This APK was skipped. Other eligible releases can still be delivered.",
    mismatch
      ? "If this was a test build, no action is needed. Otherwise rebuild it with the release key."
      : "Inspect the release record and rebuild if necessary.",
    item.package,
    reported,
  );
}

export function delayedReleaseAlertText(
  item: InboxItem | undefined,
  version: number | undefined,
  reason: string,
  hours: number,
  packageName: string,
  reported = false,
) {
  const staged =
    /^(staged|staged_notified|notifications_disabled|imported|awaiting installation confirmation)$/i.test(
      reason,
    );
  const notificationsDisabled = reason === "notifications_disabled";
  const noun = item?.kind === "ota" ? "update" : "APK";
  const name = item
    ? `T3 ${item.variant === "lite" ? "Lite" : "Plus"}${version === undefined ? "" : ` vc${version}`}`
    : packageName;
  const transport =
    /tool|java|apksigner|enrollment|connection|bridge|base url|offline|reachable/i.test(reason);
  const plainReason = notificationsDisabled
    ? `${name} was staged on the Fold while notifications were disabled.`
    : staged
      ? `${name} is on the Fold waiting for your install tap.`
      : reason === "offered" || reason === "queued"
        ? `The ${noun} has been offered and is waiting for the phone to download it.`
        : reason === "pending"
          ? `The ${noun} is waiting to be offered to the phone.`
          : reason === "offer expired"
            ? "The previous offer expired before delivery completed."
            : reason.replace(/^AndroidReleaseDeliveryError:\s*/, "").slice(0, 300);
  return releaseAlertText(
    item,
    version,
    plainReason,
    `Delivery has been waiting for ${hours} hours.`,
    notificationsDisabled
      ? "Open T3 Plus on the Fold and check the update or enable notifications."
      : staged
        ? "Open the install notification on the phone."
        : transport
          ? "Check the connection or required Android verification tools."
          : "Check the delivery status and the reason above.",
    packageName,
    reported,
  );
}

export function heldReleaseAlertText(
  item: InboxItem,
  version: number | undefined,
  reason: string | null,
  otherJobId?: string,
) {
  const explanation =
    reason === "Mailbox digest changed"
      ? `The mailbox job's digest changed, so it was revoked.${otherJobId ? ` Another active mailbox job exists (job ${otherJobId}).` : ""}`
      : otherJobId
        ? `The offer was revoked; another mailbox job exists (job ${otherJobId}).`
        : "The offer was revoked outside release delivery; no other active mailbox job was found.";
  return releaseAlertText(
    item,
    version,
    explanation,
    "Delivery is on hold.",
    "Check the mailbox job before retrying.",
  );
}

export function selectWinner(rows: readonly InboxItem[], versions: ReadonlyMap<string, number>) {
  let winner: InboxItem | undefined;
  let highest = 0;
  for (const row of rows) {
    const version = versions.get(row.artifactSha256);
    if (row.kind === "apk" && version !== undefined && version >= highest) {
      winner = row;
      highest = version;
    }
  }
  return winner;
}

// The producer appends to the queue in release order, so an OTA wins only when it follows every APK.
export function newestOta(items: readonly InboxItem[]) {
  const ota = items.findLastIndex((item) => item.kind === "ota");
  return ota > items.findLastIndex((item) => item.kind === "apk") ? items[ota] : undefined;
}

const fitsApk = (ota: InboxItem, apk: InboxItem) =>
  ota.runtimeVersion === apk.runtimeVersion && ota.updateCertificate === apk.updateCertificate;

export class AndroidReleaseDelivery extends Context.Service<
  AndroidReleaseDelivery,
  {
    readonly drain: () => Effect.Effect<void, DeliveryError>;
    readonly getBuildStatus: (clientId: string) => Effect.Effect<AndroidReleaseBuildStatusResponse>;
  }
>()("t3/mcp/AndroidReleaseDelivery") {}
export const layerWithConfig = (config: typeof settings.Type) =>
  Layer.effect(
    AndroidReleaseDelivery,
    Effect.gen(function* () {
      const mailbox = yield* Mailbox,
        threads = yield* ThreadManagementService,
        sql = yield* SqlClient.SqlClient;
      const broker = yield* PhoneBridgeBroker;
      const appName = (variant: string) => (variant === "lite" ? "T3 Lite" : "T3 Plus");
      // One local phone notification per key, retried while the phone is unreachable for about 15 minutes.
      // The notification id is stable per variant and kind so a newer release replaces the older one.
      const notifyPhone = Effect.fn("AndroidReleaseDelivery.notifyPhone")(function* (
        key: string,
        notificationId: string,
        title: string,
        text: string,
      ) {
        const id = "server:android-release-notify:" + key;
        yield* sql`INSERT OR IGNORE INTO android_release_alert(id) VALUES (${id})`;
        const [row] = yield* sql<{
          acked: number;
          attempt: number;
        }>`SELECT acked,attempt FROM android_release_alert WHERE id=${id}`;
        if (!row || row.acked) return true;
        const sent = yield* broker
          .invoke({
            clientId: config.clientId,
            method: "notify",
            params: { action: "post", id: notificationId, title, text },
            timeoutMs: 10_000,
          })
          .pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
        if (sent || row.attempt >= 20) {
          yield* sql`UPDATE android_release_alert SET acked=1 WHERE id=${id}`;
          return true;
        }
        yield* sql`UPDATE android_release_alert SET attempt=attempt+1 WHERE id=${id}`;
        return false;
      });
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
      yield* sql`CREATE TABLE IF NOT EXISTS android_release_reoffered(digest TEXT PRIMARY KEY, prior_job TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0)`;
      yield* sql`CREATE TABLE IF NOT EXISTS android_release_disabled_notifications(digest TEXT PRIMARY KEY)`;
      yield* sql`CREATE TABLE IF NOT EXISTS android_release_delay(target TEXT PRIMARY KEY,since INTEGER NOT NULL)`;
      yield* sql`CREATE TABLE IF NOT EXISTS android_release_alert_payload(id TEXT PRIMARY KEY,target TEXT NOT NULL,body TEXT NOT NULL)`;
      yield* sql`CREATE TABLE IF NOT EXISTS android_release_floor(target TEXT PRIMARY KEY, version INTEGER, installed INTEGER NOT NULL)`;
      yield* sql`CREATE TABLE IF NOT EXISTS android_release_alert_owner(id TEXT PRIMARY KEY,body TEXT NOT NULL)`;
      const missingThreads = new Set<string>();
      const unconfiguredAlerts = new Set<string>();
      const rejectedUntil = new Map<string, number>();
      const alert = Effect.fn("AndroidReleaseDelivery.alert")(
        function* (
          id: string,
          target: string,
          text: string,
          ownerText?: string,
          envelopePath?: string,
        ) {
          if (target !== config.ownerThread && target !== config.repairThread) {
            if (!unconfiguredAlerts.has(id)) {
              unconfiguredAlerts.add(id);
              yield* Effect.logWarning("Release alert target outside host configuration", {
                id,
                target,
              });
            }
            return;
          }
          if ((rejectedUntil.get(id) ?? 0) > (yield* Clock.currentTimeMillis)) return;

          yield* sql`INSERT OR IGNORE INTO android_release_alert(id) VALUES (${id})`;
          const [row] = yield* sql<{
            acked: number;
            attempt: number;
          }>`SELECT * FROM android_release_alert WHERE id=${id}`;
          if (!row || row.acked) return;
          yield* sql`INSERT OR IGNORE INTO android_release_alert_payload VALUES(${id},${target},${text})`;
          if (id.startsWith("server:android-release-alert:build:") && target === config.ownerThread)
            yield* sql`UPDATE android_release_alert_payload SET target=${target},body=${text} WHERE id=${id} AND target!=${target}`;
          if (ownerText)
            yield* sql`INSERT OR IGNORE INTO android_release_alert_owner VALUES(${id},${ownerText})`;
          const [payload] = yield* sql<{
            target: string;
            body: string;
          }>`SELECT target,body FROM android_release_alert_payload WHERE id=${id}`;
          let destination = payload?.target ?? target;
          let message = payload?.body ?? text;
          let shell = yield* threads.getThreadShell(ThreadId.make(destination));
          if (
            (!shell || shell.archivedAt !== null || shell.deletedAt !== null) &&
            destination === config.repairThread
          ) {
            destination = config.ownerThread;
            const [owner] = yield* sql<{
              body: string;
            }>`SELECT body FROM android_release_alert_owner WHERE id=${id}`;
            message =
              owner?.body ??
              "Android release: repair thread is missing or archived, so the repair request could not be delivered.\nPackage: unknown; versionCode: unknown; artifact: unknown.\nOutcome: automatic repair could not be requested.\nAction: inspect the failure details below and repair the release.\n" +
                message
                  .split("\n")
                  .slice(2)
                  .map((line) =>
                    line.startsWith("Failure record: ")
                      ? "Failure record: " + NodePath.basename(line.slice(16))
                      : line.slice(0, 300),
                  )
                  .join("\n")
                  .slice(0, 600);
            yield* sql`UPDATE android_release_alert_payload SET target=${destination},body=${message} WHERE id=${id}`;
            shell = yield* threads.getThreadShell(ThreadId.make(destination));
          }
          const threadId = ThreadId.make(destination),
            episode = row.attempt ? id + ":attempt:" + row.attempt : id,
            key = releaseAlertCommandId(episode, destination, message) ?? episode;
          if (!shell || shell.archivedAt !== null || shell.deletedAt !== null) {
            if (!missingThreads.has(target))
              yield* Effect.logWarning("Android release alert thread is missing", { target });
            missingThreads.add(target);
            return;
          }
          missingThreads.delete(target);
          if (envelopePath) {
            const current = yield* parse(decodeDisposition, envelopePath).pipe(Effect.option);
            if (
              Option.isNone(current) ||
              (current.value.id !== id &&
                "server:android-release-alert:build:" + current.value.id !== id) ||
              current.value.target !== target ||
              current.value.text !== text
            )
              return;
          }
          const result = yield* threads
            .sendToThread({
              threadId,
              projectId: shell.projectId,
              commandId: CommandId.make(key),
              messageId: MessageId.make(key),
              text: message,
              attachments: [],
              mode: "queue",
              createdBy: "system",
              creationSource: "server",
            })
            .pipe(
              Effect.tapError((e) =>
                e._tag === "OrchestratorCommandPreviouslyRejectedError"
                  ? Effect.gen(function* () {
                      rejectedUntil.set(id, (yield* Clock.currentTimeMillis) + 300_000);
                      yield* sql`UPDATE android_release_alert SET attempt=attempt+1 WHERE id=${id}`;
                    })
                  : Effect.void,
              ),
            );
          if (result.message.id === key && result.run.threadId === threadId)
            yield* sql.withTransaction(
              Effect.gen(function* () {
                yield* sql`UPDATE android_release_alert SET acked=1 WHERE id=${id}`;
                yield* sql`DELETE FROM android_release_alert_payload WHERE id=${id}`;
                yield* sql`DELETE FROM android_release_alert_owner WHERE id=${id}`;
              }),
            );
        },
        Effect.timeout("30 seconds"),
        Effect.catchCause((cause) =>
          Effect.logWarning("Android release alert deferred", { cause }),
        ),
      );
      const persistAlert = Effect.fn("AndroidReleaseDelivery.persistAlert")(function* (
        id: string,
        text: string,
      ) {
        yield* sql`INSERT OR IGNORE INTO android_release_alert(id) VALUES(${id})`;
        yield* sql`INSERT OR IGNORE INTO android_release_alert_payload(id,target,body) SELECT ${id},${config.ownerThread},${text} WHERE NOT EXISTS(SELECT 1 FROM android_release_alert WHERE id=${id} AND acked=1)`;
      });
      const reportedVersion = Effect.fn("AndroidReleaseDelivery.reportedVersion")(function* (
        item: InboxItem,
      ) {
        const reportPath = NodePath.join(
          config.releaseDir,
          "releases",
          item.sourceSha + "-" + item.variant + ".json",
        );
        const report = yield* parse(decodeRecord, reportPath).pipe(Effect.option);
        if (
          Option.isSome(report) &&
          report.value.sourceSha === item.sourceSha &&
          report.value.variant === item.variant &&
          report.value.package === item.package &&
          report.value.artifactSha256 === item.artifactSha256 &&
          typeof report.value.versionCode === "number" &&
          Number.isSafeInteger(report.value.versionCode) &&
          report.value.versionCode > 0
        )
          return report.value.versionCode;
        return undefined;
      });
      const readWhy = Effect.fn("AndroidReleaseDelivery.readWhy")(function* (item: InboxItem) {
        const shown: ReleaseItem = item;
        const report = yield* parse(
          decodeRecord,
          NodePath.join(
            config.releaseDir,
            "releases",
            item.sourceSha + "-" + item.variant + ".json",
          ),
        ).pipe(Effect.option);
        if (Option.isNone(report) || report.value.artifactSha256 !== item.artifactSha256)
          return shown;
        const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
        const reason = text(report.value.reason);
        const summary = text(report.value.summary);
        return {
          ...item,
          ...(reason ? { reason } : {}),
          ...(summary ? { summary } : {}),
        } satisfies ReleaseItem as ReleaseItem;
      });
      const delayed = Effect.fn("AndroidReleaseDelivery.delayed")(function* (
        target: string,
        reason: string,
        queuedItem?: InboxItem,
        knownVersion?: number | null,
      ) {
        const now = yield* Clock.currentTimeMillis;
        yield* sql`INSERT OR IGNORE INTO android_release_delay VALUES(${target},${now})`;
        const [row] = yield* sql<{
          since: number;
        }>`SELECT since FROM android_release_delay WHERE target=${target}`;
        if (row && now - row.since >= config.alertHours * 3_600_000) {
          const [winner] =
            yield* sql<Intent>`SELECT * FROM android_release_intent WHERE target=${target} AND winner=1`;
          const savedItem = winner
            ? yield* decodeInboxItem(winner.item).pipe(Effect.option)
            : Option.none();
          const item = queuedItem ?? Option.getOrUndefined(savedItem);
          const version =
            knownVersion ??
            (queuedItem ? undefined : winner?.version) ??
            (item ? yield* reportedVersion(item) : undefined);
          const packageName =
            item?.package ??
            (target === "plus" || target === "lite" ? releases[target].package : "Unknown package");
          const hours = Math.floor((now - row.since) / 3_600_000);
          const shown = item ? yield* readWhy(item) : undefined;
          yield* alert(
            "server:android-release-alert:delay:" + target + ":" + row.since,
            config.ownerThread,
            delayedReleaseAlertText(
              shown,
              version ?? undefined,
              reason,
              hours,
              packageName,
              knownVersion == null &&
                (queuedItem !== undefined || winner?.version == null) &&
                version !== undefined,
            ),
          );
        }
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
            const envelopePath = NodePath.join(folder, entry.name);
            yield* Effect.acquireUseRelease(
              Effect.tryPromise({
                try: () =>
                  acquireServiceSelectionLock(NodePath.join(dir, "alert-locks", entry.name)),
                catch: deliveryError,
              }),
              () =>
                Effect.gen(function* () {
                  const envelope = yield* parse(decodeDisposition, envelopePath);
                  const key = envelope.id.startsWith("server:android-release-alert:build:")
                    ? envelope.id
                    : "server:android-release-alert:build:" + envelope.id;
                  yield* alert(
                    key,
                    envelope.target,
                    envelope.text,
                    envelope.ownerText,
                    envelopePath,
                  );
                  const [ack] =
                    yield* sql`SELECT id FROM android_release_alert WHERE id=${key} AND acked=1`;
                  if (ack) acknowledgedFiles.add(entry.name);
                }),
              (release) =>
                Effect.sync(release).pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning("Android release alert lock cleanup failed", { cause }),
                  ),
                ),
            ).pipe(Effect.catch((e) => Effect.logWarning(String(e))));
          }
        const ackPath = NodePath.join(dir, "acknowledged-alerts.json");
        const body = yield* encode([...acknowledgedFiles].sort());
        if ((yield* readText(ackPath).pipe(Effect.orElseSucceed(() => "[]"))) !== body) {
          yield* writeFileAtomically(ackPath, body);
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
            AND j.artifact_kind=${"apk"}
            AND NOT EXISTS(SELECT 1 FROM android_update_mailbox_jobs WHERE job_id=${intent.job})
            AND NOT EXISTS(SELECT 1 FROM android_release_reoffered WHERE digest=${intent.digest} AND prior_job=j.job_id)
            AND j.state NOT IN ('failed','expired','revoked') AND j.revoked_at IS NULL
            AND j.expires_at > ${DateTime.formatIso(yield* DateTime.now)} ORDER BY j.created_at DESC LIMIT 1`;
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
            const [disabled] =
              yield* sql`SELECT digest FROM android_release_disabled_notifications WHERE digest=${intent.digest}`;
            const reason =
              disabled || intent.reason === "notifications_disabled"
                ? "notifications_disabled"
                : "awaiting installation confirmation";
            yield* sql`UPDATE android_release_intent SET state='staged',reason=${reason} WHERE digest=${intent.digest}`;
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
          ? yield* decodeReceiptDetail(job.last_receipt_json).pipe(
              Effect.orElseSucceed(() => ({}) as typeof receiptDetail.Type),
            )
          : {};
        const installed =
          item.kind === "apk" &&
          (job.state === "already_imported" ||
            (job.state === "imported" &&
              detail.installedLocally &&
              detail.observedVersionCode === intent.version));
        if (installed) {
          yield* sql`DELETE FROM android_release_delay WHERE target=${item.variant}`;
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
        if (ahead || job.state === "failed" || job.state === "revoked")
          yield* sql`DELETE FROM android_release_delay WHERE target=${item.variant}`;
        if (ahead)
          yield* alert(
            "server:android-release-alert:ahead:" + item.package + ":" + intent.digest,
            config.ownerThread,
            releaseAlertText(
              yield* readWhy(item),
              intent.version ?? undefined,
              "The phone reports a newer APK is already installed.",
              "This offer was superseded.",
              "No action is needed if the newer installation is expected.",
            ),
          );
        if (!ahead && job.state === "failed")
          yield* alert(
            "server:android-release-alert:failed:" + item.package + ":" + intent.digest,
            config.ownerThread,
            releaseAlertText(
              yield* readWhy(item),
              intent.version ?? undefined,
              detail.error ?? "The phone reported an APK delivery failure.",
              "The APK was not delivered successfully.",
              "Check the phone and retry the release if needed.",
            ),
          );
        if (job.state === "staged_notified")
          yield* sql`DELETE FROM android_release_disabled_notifications WHERE digest=${intent.digest}`;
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
        const reason =
          job.state === "notifications_disabled"
            ? "notifications_disabled"
            : (detail.error ?? (job.state === "revoked" ? "offer revoked externally" : job.state));
        yield* sql`UPDATE android_release_intent SET since=CASE WHEN state!='staged' AND ${state}='staged' THEN ${yield* Clock.currentTimeMillis} ELSE since END,state=${state},reason=${reason} WHERE digest=${intent.digest}`;
        if (state === "staged") {
          const { reason: why, summary } = yield* readWhy(item);
          if (why)
            yield* notifyPhone(
              intent.digest,
              "release-apk-" + item.variant,
              `${appName(item.variant)} APK${intent.version == null ? "" : ` vc${intent.version}`} ready to install`,
              `${summary ? `${summary}\n` : ""}Why an APK: ${why}`.slice(0, 600),
            );
        }
      });
      let cachedInbox:
        | { stamp: string; data: { readonly items: readonly InboxItem[] } }
        | undefined;
      const readInbox = Effect.fn("AndroidReleaseDelivery.readInbox")(function* (path: string) {
        const stamp = yield* fileStamp(path);
        if (cachedInbox?.stamp === stamp) return cachedInbox.data;
        if (!stamp) {
          const data = { items: [] };
          cachedInbox = { stamp, data };
          return data;
        }
        const data = yield* parse(decodeInbox, path).pipe(
          Effect.catch(() => parse(decodeInbox, path)),
        );
        cachedInbox = { stamp, data };
        return data;
      });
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
      // OTA rows live under target "<variant>-ota" so they never compete with the APK winner of the variant.
      const otaTarget = (variant: string) => variant + "-ota";
      // The state change and its owner alert commit together, so a stop in between cannot lose the alert.
      const settleOta = Effect.fn("AndroidReleaseDelivery.settleOta")(function* (
        intent: Intent,
        ota: ReleaseItem,
        state: "failed" | "held",
        reason: string,
        text: string,
      ) {
        const id = `server:android-release-alert:${state}:${ota.package}:${intent.digest}`;
        const now = yield* Clock.currentTimeMillis;
        yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`UPDATE android_release_intent SET state=${state},reason=${reason},since=${now} WHERE digest=${intent.digest}`;
            yield* sql`DELETE FROM android_release_delay WHERE target=${intent.target}`;
            yield* persistAlert(id, text);
          }),
        );
        yield* alert(id, config.ownerThread, text);
      });
      // Every OTA intent is reconciled with its mailbox job before anything is selected or retired.
      const reconcileOta = Effect.fn("AndroidReleaseDelivery.reconcileOta")(function* (
        variant: "plus" | "lite",
      ) {
        const now = yield* Clock.currentTimeMillis;
        const intents =
          yield* sql<Intent>`SELECT * FROM android_release_intent WHERE target=${otaTarget(variant)} AND state IN ('pending','offered') AND job IS NOT NULL ORDER BY since`;
        for (const intent of intents) {
          const ota = yield* decodeInboxItem(intent.item);
          const setState = (state: string, reason: string | null = null) =>
            sql`UPDATE android_release_intent SET state=${state},reason=${reason},since=${now} WHERE digest=${intent.digest}`;
          const [job] = yield* sql<{
            state: string;
            expires_at: string;
            last_receipt_json: string | null;
          }>`SELECT state,expires_at,last_receipt_json FROM android_update_mailbox_jobs WHERE job_id=${intent.job} AND sha256=${intent.digest}`;
          // A stop after the mailbox job was published but before this row said so leaves a job in any state.
          if (intent.state === "pending") {
            if (!job) continue;
            yield* setState("offered");
          }
          if (
            !job ||
            job.state === "expired" ||
            (job.state === "queued" && Date.parse(job.expires_at) <= now)
          ) {
            yield* sql`UPDATE android_release_intent SET state='pending',job=NULL,reason='offer expired' WHERE digest=${intent.digest}`;
            continue;
          }
          if (job.state === "failed") {
            const detail = job.last_receipt_json
              ? yield* decodeReceiptDetail(job.last_receipt_json).pipe(
                  Effect.orElseSucceed(() => ({}) as typeof receiptDetail.Type),
                )
              : {};
            const error = detail.error ?? "The phone reported an OTA update failure.";
            yield* settleOta(
              intent,
              ota,
              "failed",
              error,
              releaseAlertText(
                yield* readWhy(ota),
                undefined,
                error,
                "The OTA update was not applied.",
                "The phone rejected the archive; check the reason, or ship an APK if the runtime changed.",
              ),
            );
            continue;
          }
          if (job.state === "revoked") {
            yield* settleOta(
              intent,
              ota,
              "held",
              "offer revoked externally",
              heldReleaseAlertText(ota, undefined, "offer revoked externally"),
            );
            continue;
          }
          if (job.state !== "imported" && job.state !== "already_imported") continue;
          // The phone tells the owner about the update and starts it. It reports nothing later.
          yield* setState("imported");
          yield* sql`DELETE FROM android_release_delay WHERE target=${intent.target}`;
        }
      });
      // An OTA is only valid for the runtime it was planned against, so every observed install must still match it.
      const baseMismatch = Effect.fn("AndroidReleaseDelivery.baseMismatch")(function* (
        ota: InboxItem,
        receipt: ReceiptBase | undefined,
      ) {
        const [seen] = yield* sql<{
          proof: string;
        }>`SELECT proof FROM android_release_observation WHERE target=${ota.variant}`;
        const observed = seen ? yield* decodeRecord(seen.proof).pipe(Effect.option) : Option.none();
        const found = [receipt, Option.getOrUndefined(observed)].flatMap((base) =>
          base && typeof base.runtime === "string"
            ? [
                {
                  runtime: base.runtime,
                  updateCertificate: base.updateCertificate,
                  installed: base.installed === true,
                  versionCode: typeof base.versionCode === "number" ? base.versionCode : 0,
                },
              ]
            : [],
        );
        // The receipts file is refreshed when a build starts, so the phone can have a newer APK by now.
        const newest = Math.max(
          0,
          ...found.filter((base) => base.installed).map((base) => base.versionCode),
        );
        const bases = found.filter((base) => base.versionCode >= newest);
        // A source that was never confirmed installed, or has no certificate, cannot vouch for the base on its own.
        if (!bases.some((base) => base.installed && typeof base.updateCertificate === "string"))
          return "No installed build was observed for this variant, so the OTA's base runtime cannot be checked.";
        const other = bases.find(
          (base) =>
            base.runtime !== ota.runtimeVersion || base.updateCertificate !== ota.updateCertificate,
        );
        return other
          ? `The installed build (runtime ${other.runtime.slice(0, 10)}) is not the one this OTA was planned for (runtime ${ota.runtimeVersion.slice(0, 10)}). The next release will be an APK or a fresh OTA.`
          : undefined;
      });
      const deliverOta = Effect.fn("AndroidReleaseDelivery.deliverOta")(function* (
        variant: "plus" | "lite",
        ota: InboxItem | undefined,
        followsApk: boolean,
        inbox: { readonly items: readonly InboxItem[] },
        path: string,
        stamp: string,
        receipts: string,
        receiptStamp: string,
        now: number,
        receipt: ReceiptBase | undefined,
      ) {
        const target = otaTarget(variant);
        const digest = ota?.artifactSha256 ?? "";
        yield* reconcileOta(variant);
        // The newest release wins whatever its kind, so older OTA offers are retired.
        yield* sql`UPDATE android_release_intent SET state='superseded' WHERE target=${target} AND digest!=${digest} AND state IN ('pending','offered')`;
        const stale = yield* sql<{
          job_id: string;
        }>`SELECT j.job_id FROM android_update_mailbox_jobs j
          JOIN android_update_mailbox_enrollments e ON j.enrollment_id=e.enrollment_id
          WHERE e.client_id=${config.clientId} AND e.connect_proof_key_thumbprint=${config.connectProofKeyThumbprint}
          AND j.update_target=${variant} AND j.artifact_kind='t3update' AND j.sha256!=${digest}
          AND j.sha256 IN (SELECT digest FROM android_release_intent WHERE target=${target})
          AND j.state IN ('queued','downloaded') AND j.revoked_at IS NULL`;
        for (const job of stale) yield* mailbox.revokeJob(job.job_id);
        if (!ota || followsApk) {
          yield* sql`DELETE FROM android_release_delay WHERE target=${target}`;
          return;
        }
        // A newer OTA likewise retires APK offers the phone has not staged. A refused revoke means the phone got there first.
        const offers =
          yield* sql<Intent>`SELECT * FROM android_release_intent WHERE target=${variant} AND state IN ('pending','offered','held')`;
        for (const offer of offers) {
          if (offer.job && !(yield* mailbox.revokeJob(offer.job))) {
            const [job] = yield* sql<{
              state: string;
            }>`SELECT state FROM android_update_mailbox_jobs WHERE job_id=${offer.job}`;
            if (job && ["staged_notified", "imported", "already_imported"].includes(job.state)) {
              yield* sql`UPDATE android_release_intent SET state='staged' WHERE digest=${offer.digest}`;
              continue;
            }
          }
          yield* sql`UPDATE android_release_intent SET state='superseded',winner=0,job=NULL WHERE digest=${offer.digest}`;
        }
        yield* revokeStale();
        const [staged] =
          yield* sql<Intent>`SELECT * FROM android_release_intent WHERE target=${variant} AND state='staged'`;
        const stagedApk = staged ? yield* decodeInboxItem(staged.item) : undefined;
        if (staged && stagedApk && !fitsApk(ota, stagedApk)) {
          // A staged APK cannot be revoked and installing it changes the base runtime, so the OTA waits for it.
          return yield* delayed(variant, staged.reason ?? "staged", stagedApk, staged.version);
        }
        yield* sql`DELETE FROM android_release_delay WHERE target=${variant}`;

        const [known] =
          yield* sql`SELECT digest FROM android_release_intent WHERE digest=${digest}`;
        if (!known) {
          // A replacement starts its own delay clock instead of inheriting the previous OTA's alert.
          yield* sql`DELETE FROM android_release_delay WHERE target=${target}`;
          yield* sql`INSERT INTO android_release_intent(digest,target,state,since,item) VALUES(${digest},${target},'pending',${now},${yield* encode(ota)})`;
        }
        const [current] =
          yield* sql<Intent>`SELECT * FROM android_release_intent WHERE digest=${digest}`;
        if (current?.state === "offered" && current.job) {
          const [job] = yield* sql<{
            state: string;
          }>`SELECT state FROM android_update_mailbox_jobs WHERE job_id=${current.job}`;
          yield* delayed(target, job?.state ?? "offered", ota, null);
        }
        if (current?.state === "pending") {
          const mismatch = yield* baseMismatch(ota, receipt);
          if (mismatch) return yield* delayed(target, mismatch, ota, null);
          if ((retryAfter.get(digest) ?? 0) <= now)
            yield* Effect.gen(function* () {
              const checked = yield* verify(ota);
              if ((yield* readInbox(path)) !== inbox) return;
              const jobId = current.job ?? SecureRandom.uuidV4Unsafe();
              yield* sql`UPDATE android_release_intent SET job=${jobId} WHERE digest=${digest}`;
              const offered = yield* mailbox.enqueueUpdate({
                localPath: checked.path,
                artifactKind: "t3update",
                updateTarget: variant,
                clientId: config.clientId,
                releaseOffer: {
                  jobId,
                  beforePublish: Effect.fn("AndroidReleaseDelivery.beforePublishOta")(
                    function* (actualId: string) {
                      yield* checkPublication(path, stamp, receipts, receiptStamp);
                      yield* sql`UPDATE android_release_intent SET job=${actualId} WHERE digest=${digest}`;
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
          const [waiting] =
            yield* sql<Intent>`SELECT * FROM android_release_intent WHERE digest=${digest}`;
          if (waiting?.state === "pending")
            yield* delayed(target, waiting.reason ?? "pending", ota, null);
        }
      });
      let legacyOtaChecked = false;
      const drain = Effect.fn("AndroidReleaseDelivery.drain")(
        function* () {
          if (!legacyOtaChecked) {
            const legacyInbox = yield* readInbox(
              NodePath.join(config.releaseDir, "delivery-queue.json"),
            );
            const legacyDigests = new Set(
              legacyInbox.items
                .filter((item) => item.kind === "ota")
                .map((item) => item.artifactSha256),
            );
            const jobs = yield* sql<{
              job_id: string;
              sha256: string;
              file_name: string;
              update_target: string;
            }>`SELECT j.job_id, j.sha256, j.file_name, j.update_target FROM android_update_mailbox_jobs j
              JOIN android_update_mailbox_enrollments e ON j.enrollment_id=e.enrollment_id
              WHERE e.client_id=${config.clientId} AND e.connect_proof_key_thumbprint=${config.connectProofKeyThumbprint}
              AND j.artifact_kind='t3update' AND j.state IN ('queued','downloaded') AND j.revoked_at IS NULL`;
            const reportsDir = NodePath.join(config.releaseDir, "releases");
            const reportNames = yield* io(() =>
              NodeFSP.readdir(reportsDir).catch((error: NodeJS.ErrnoException) => {
                if (error.code === "ENOENT") return [];
                throw error;
              }),
            );
            let revoked = 0;
            for (const job of jobs) {
              const [ours] =
                yield* sql`SELECT digest FROM android_release_intent WHERE digest=${job.sha256} AND target=${job.update_target + "-ota"} AND job=${job.job_id}`;
              if (ours) continue;
              if (legacyDigests.has(job.sha256)) {
                yield* mailbox.revokeJob(job.job_id);
                revoked++;
                continue;
              }
              const match = /^([0-9a-f]{10})-(plus|lite)\.t3update$/.exec(job.file_name);
              let namedRelease = match?.[2] === job.update_target;
              if (namedRelease) {
                const records = reportNames.filter(
                  (name) => name.startsWith(match![1]!) && name.endsWith("-" + match![2] + ".json"),
                );
                for (const name of records) {
                  const report = yield* parse(decodeRecord, NodePath.join(reportsDir, name)).pipe(
                    Effect.option,
                  );
                  if (Option.isNone(report)) {
                    namedRelease = false;
                    yield* alert(
                      "server:android-release-alert:legacy-ota:" + job.job_id + ":invalid-record",
                      config.ownerThread,
                      "Cannot verify legacy OTA release record " + name + " for " + job.file_name,
                    );
                    break;
                  }
                  if (
                    report.value.artifactSha256 !== job.sha256 ||
                    report.value.variant !== job.update_target ||
                    report.value.action !== "ota"
                  )
                    namedRelease = false;
                }
              }
              if (namedRelease) {
                yield* mailbox.revokeJob(job.job_id);
                revoked++;
              }
            }
            legacyOtaChecked = true;
            yield* Effect.logInfo("Revoked outstanding legacy OTA offers", { count: revoked });
          }
          yield* revokeStale();
          const heartbeat = NodePath.join(dir, "alert-consumer.json");
          const pending = yield* sql<{
            id: string;
            target: string;
            body: string;
          }>`SELECT p.* FROM android_release_alert_payload p LEFT JOIN android_release_alert a ON p.id=a.id WHERE COALESCE(a.acked,0)=0`;
          for (const row of pending) {
            if (!row.id.startsWith("server:android-release-alert:build:"))
              yield* alert(row.id, row.target, row.body);
          }
          const targets: string[] = [];
          for (const target of new Set([config.ownerThread, config.repairThread])) {
            if (!target) continue;
            const shell = yield* threads
              .getThreadShell(ThreadId.make(target))
              .pipe(Effect.orElseSucceed(() => null));
            if (shell && shell.archivedAt === null && shell.deletedAt === null)
              targets.push(target);
          }
          // The release planner builds an update for one of these instead of the same APK again.
          const apks = yield* sql<{
            digest: string;
          }>`SELECT digest FROM android_release_intent WHERE winner=1 AND state IN ('pending','offered','staged','installed')`;
          const consumer = yield* encode({
            at: yield* Clock.currentTimeMillis,
            targets,
            apks: apks.map((apk) => apk.digest),
          });
          yield* writeFileAtomically(heartbeat, consumer);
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
          const stamp = cachedInbox!.stamp;
          const receipts = NodePath.join(config.releaseDir, "installed.json"),
            receiptStamp = yield* fileStamp(receipts);
          const receiptBases: Partial<Record<"plus" | "lite", ReceiptBase>> = {};
          if (receiptStamp) {
            const parsed = yield* parse(decodeRecord, receipts).pipe(Effect.option);
            if (Option.isSome(parsed)) {
              for (const variant of ["plus", "lite"] as const) {
                const value = yield* Schema.decodeUnknownEffect(installedApk)(
                  parsed.value[variant],
                ).pipe(Effect.option);
                if (Option.isSome(value)) receiptBases[variant] = value.value;
                if (
                  Option.isSome(value) &&
                  value.value.versionCode !== undefined &&
                  value.value.installed !== undefined
                )
                  yield* sql`INSERT OR REPLACE INTO android_release_floor(target,version,installed) VALUES(${variant},${value.value.versionCode ?? null},${value.value.installed ? 1 : 0})`;
              }
            }
          }
          const floors = yield* sql<{
            target: string;
            version: number | null;
            installed: number;
          }>`SELECT * FROM android_release_floor`;
          const installed: Record<string, { installed: boolean; versionCode: number | undefined }> =
            {};
          for (const floor of floors)
            installed[floor.target] = {
              installed: Boolean(floor.installed),
              versionCode: floor.version ?? undefined,
            };
          const now = yield* Clock.currentTimeMillis;
          let allVariantsCompleted = true;
          for (const variant of ["plus", "lite"] as const) {
            yield* Effect.gen(function* () {
              const [current] =
                yield* sql<Intent>`SELECT * FROM android_release_intent WHERE target=${variant} AND winner=1`;
              // Receipts are read for both kinds before either one selects or retires anything.
              if (
                current?.job &&
                !["held", "failed", "installed", "imported", "superseded"].includes(current.state)
              )
                yield* reconcile(current, yield* decodeInboxItem(current.item));
              const items = inbox.items.filter((item) => item.variant === variant);
              const ota = newestOta(items);
              const apk = items.findLast((item) => item.kind === "apk");
              const [offer] = yield* sql<{
                state: string;
              }>`SELECT state FROM android_release_intent WHERE digest=${apk?.artifactSha256 ?? ""}`;
              // An update for an APK that the owner can still install goes out once it is installed.
              const followsApk =
                ota !== undefined &&
                apk !== undefined &&
                fitsApk(ota, apk) &&
                ["pending", "offered", "staged"].includes(offer?.state ?? "pending") &&
                (yield* baseMismatch(ota, receiptBases[variant])) !== undefined;
              yield* deliverOta(
                variant,
                ota,
                followsApk,
                inbox,
                path,
                stamp,
                receipts,
                receiptStamp,
                now,
                receiptBases[variant],
              ).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("Android OTA delivery deferred", { variant, cause }),
                ),
              );
              // Nothing older than the newest release is published, even if that release is still unverified.
              if (ota && !followsApk) return;
              const rows = items.filter((item) => item.kind === "apk");
              const seq = new Map(rows.map((item, index) => [item.artifactSha256, index]));
              const [previous] =
                yield* sql<Intent>`SELECT * FROM android_release_intent WHERE target=${variant} AND winner=1`;
              const known =
                yield* sql<Intent>`SELECT * FROM android_release_intent WHERE target=${variant}`;
              const byDigest = new Map(known.map((i) => [i.digest, i]));
              const versions = new Map<string, number>();

              let verificationIssue: { item: InboxItem; reason: string; since: number } | undefined;
              for (const item of rows) {
                const prior = byDigest.get(item.artifactSha256);
                if (prior?.state === "invalid-signer") continue;
                if (prior?.version != null) {
                  const saved = yield* decodeInboxItem(prior.item).pipe(Effect.option);
                  // Older rows may carry fields the schema no longer has, so compare the decoded form.
                  if (
                    Option.isNone(saved) ||
                    (yield* encode(saved.value)) !== (yield* encode(item))
                  ) {
                    yield* alert(
                      "server:android-release-alert:invalid:" +
                        item.package +
                        ":" +
                        item.artifactSha256,
                      config.ownerThread,
                      invalidReleaseAlertText(
                        item,
                        prior.version,
                        "Release metadata changed for a verified digest",
                      ),
                    );
                    continue;
                  }
                  versions.set(item.artifactSha256, prior.version);
                  continue;
                }
                if ((retryAfter.get(item.artifactSha256) ?? 0) > now) {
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

                  const state = invalid ? "invalid-signer" : "pending";
                  const encodedItem = yield* encode(item);
                  if (invalid) {
                    const alertId =
                      "server:android-release-alert:invalid:" +
                      item.package +
                      ":" +
                      item.artifactSha256;
                    const alertText = invalidReleaseAlertText(
                      item,
                      yield* reportedVersion(item),
                      reason,
                      true,
                    );
                    // Persist intent and pending alert payload atomically so unacked alerts still retry while settled invalid-signer digests are skipped without SQLite or disk reads.
                    yield* sql.withTransaction(
                      Effect.gen(function* () {
                        yield* sql`INSERT INTO android_release_intent(digest,target,state,since,item,reason) VALUES(${item.artifactSha256},${variant},${state},${now},${encodedItem},${reason}) ON CONFLICT(digest) DO UPDATE SET state=excluded.state,reason=excluded.reason`;
                        yield* persistAlert(alertId, alertText);
                      }),
                    );
                    yield* alert(alertId, config.ownerThread, alertText);
                  } else {
                    yield* sql`INSERT INTO android_release_intent(digest,target,state,since,item,reason) VALUES(${item.artifactSha256},${variant},${state},${now},${encodedItem},${reason}) ON CONFLICT(digest) DO UPDATE SET state=excluded.state,reason=excluded.reason`;
                    verificationIssue = { item, reason, since: prior?.since ?? now };
                  }
                  continue;
                }
                const version = result.success.version;

                versions.set(item.artifactSha256, version);
                yield* sql`INSERT INTO android_release_intent(digest,target,version,state,since,item) VALUES(${item.artifactSha256},${variant},${version},'pending',${now},${yield* encode(item)}) ON CONFLICT(digest) DO UPDATE SET version=excluded.version,reason=NULL`;
              }
              const item = selectWinner(rows, versions);
              if (
                verificationIssue &&
                (!item ||
                  seq.get(verificationIssue.item.artifactSha256)! > seq.get(item.artifactSha256)!)
              ) {
                yield* delayed(variant, verificationIssue.reason, verificationIssue.item);
                return;
              }
              const clearDelay = sql`DELETE FROM android_release_delay WHERE target=${variant}`;
              if (!item) {
                yield* clearDelay;
                return;
              }
              const digest = item.artifactSha256,
                highest = versions.get(digest)!;
              if (
                (previous?.version && highest < previous.version) ||
                (installed[variant]?.installed && highest <= (installed[variant]?.versionCode ?? 0))
              ) {
                yield* clearDelay;
                return;
              }
              if (
                previous?.digest !== digest &&
                previous &&
                ["installed", "failed", "superseded", "held"].includes(
                  byDigest.get(previous.digest)?.state ?? previous.state,
                )
              )
                yield* clearDelay;
              if (previous?.digest !== digest) {
                yield* sql.withTransaction(
                  Effect.gen(function* () {
                    yield* sql`INSERT OR IGNORE INTO android_release_intent(digest,target,version,state,since,item) VALUES(${digest},${variant},${highest},'pending',${now},${yield* encode(item)})`;
                    yield* sql`UPDATE android_release_intent SET winner=0,state=CASE WHEN state IN ('installed','imported') THEN state ELSE 'superseded' END WHERE target=${variant} AND winner=1`;
                    yield* sql`UPDATE android_release_intent SET winner=1 WHERE digest=${digest}`;

                    yield* sql`UPDATE android_release_intent SET state='superseded' WHERE target=${variant} AND winner=0 AND state='pending' AND version<=${highest}`;
                  }),
                );
              }
              yield* revokeStale();
              const [winner] =
                yield* sql<Intent>`SELECT * FROM android_release_intent WHERE winner=1 AND target=${variant}`;
              if (!winner || ["installed", "superseded", "failed"].includes(winner.state)) {
                yield* clearDelay;
                return;
              }
              if (
                winner.state === "staged" &&
                winner.job &&
                now - winner.since >= config.alertHours * 3_600_000
              ) {
                const [retry] =
                  yield* sql`SELECT digest FROM android_release_reoffered WHERE digest=${digest}`;
                if (!retry) {
                  const priorJob = winner.job;
                  const [prior] = yield* sql<{
                    state: string;
                  }>`SELECT state FROM android_update_mailbox_jobs WHERE job_id=${priorJob}`;
                  yield* sql.withTransaction(
                    Effect.gen(function* () {
                      yield* sql`INSERT INTO android_release_reoffered(digest,prior_job) VALUES(${digest},${priorJob})`;
                      if (
                        prior?.state === "notifications_disabled" ||
                        winner.reason === "notifications_disabled"
                      )
                        yield* sql`INSERT OR IGNORE INTO android_release_disabled_notifications(digest) VALUES(${digest})`;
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
                    artifactKind: "apk",
                    updateTarget: variant,
                    clientId: config.clientId,
                    releaseOffer: {
                      jobId,
                      beforePublish: Effect.fn("AndroidReleaseDelivery.beforePublish")(
                        function* (actualId: string) {
                          yield* checkPublication(path, stamp, receipts, receiptStamp);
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
                yield* clearDelay;
                const [other] = yield* sql<{
                  job_id: string;
                }>`SELECT j.job_id FROM android_update_mailbox_jobs j
                  JOIN android_update_mailbox_enrollments e ON e.enrollment_id=j.enrollment_id
                  WHERE e.client_id=${config.clientId} AND e.connect_proof_key_thumbprint=${config.connectProofKeyThumbprint}
                  AND j.update_target=${variant} AND j.artifact_kind='apk' AND j.job_id!=${winner.job ?? ""}
                  AND j.revoked_at IS NULL AND j.terminal_at IS NULL AND j.expires_at > ${DateTime.formatIso(yield* DateTime.now)}
                  ORDER BY j.created_at DESC LIMIT 1`;
                yield* alert(
                  "server:android-release-alert:held:" + item.package + ":" + digest,
                  config.ownerThread,
                  heldReleaseAlertText(
                    item,
                    winner.version ?? undefined,
                    winner.reason,
                    other?.job_id,
                  ),
                );
                return;
              }
              yield* delayed(variant, winner.reason ?? winner.state, item, winner.version);
            }).pipe(
              Effect.catchCause((cause) => {
                allVariantsCompleted = false;
                return delayed(variant, String(cause));
              }),
            );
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
              yield* writeFileAtomically(path, body);
            }
          }
          if (allVariantsCompleted)
            yield* sql`DELETE FROM android_release_delay WHERE target='release inbox'`;
        },

        Effect.catchCause((cause) =>
          delayed("release inbox", String(cause)).pipe(
            Effect.andThen(Effect.logWarning("Release drain deferred", { cause })),
          ),
        ),
        Effect.mapError(deliveryError),
      );
      const getBuildStatus = Effect.fn("AndroidReleaseDelivery.getBuildStatus")(function* (
        clientId: string,
      ) {
        if (clientId !== config.clientId) return UNCONFIGURED_BUILD_STATUS;
        return yield* readAndroidReleaseBuildStatus({
          releaseDir: config.releaseDir,
          sql,
        });
      });
      return { drain, getBuildStatus };
    }),
  );

const disabledLayer = Layer.succeed(AndroidReleaseDelivery, {
  drain: Effect.fn("AndroidReleaseDelivery.drain")(() => Effect.void),
  getBuildStatus: Effect.fn("AndroidReleaseDelivery.getBuildStatus")(() =>
    Effect.succeed(UNCONFIGURED_BUILD_STATUS),
  ),
});

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const path = yield* Config.option(Config.String("T3_ANDROID_RELEASE_DELIVERY_CONFIG"));
    if (Option.isNone(path)) return disabledLayer;
    const config = yield* parse(decodeSettings, path.value);
    return layerWithConfig(config).pipe(
      Layer.tap((context) =>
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
        }).pipe(Effect.provide(context)),
      ),
    );
  }),
).pipe(
  Layer.catchCause((cause) =>
    Effect.logWarning("Android release delivery disabled", { cause }).pipe(
      Effect.as(disabledLayer),
      Layer.unwrap,
    ),
  ),
);

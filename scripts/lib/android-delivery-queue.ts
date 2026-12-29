// oxlint-disable-next-line effecttsgo/node-builtin-import -- Release files are identified by their SHA-256.
import * as NodeCrypto from "node:crypto";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { PersonalAndroidVariant } from "./android-candidate-proof.ts";
import { renameReplacing, withFileLock } from "./android-version-allocator.ts";

export class DeliveryQueueError extends Schema.TaggedError<DeliveryQueueError>()(
  "DeliveryQueueError",
  {
    message: Schema.String,
  },
) {}

const DeliveryState = Schema.Literals([
  "queued",
  "queued_on_mailbox",
  "delivered",
  "installed",
  "ota_activated",
  "failed",
]);
export type DeliveryState = typeof DeliveryState.Type;

export const DeliveryItem = Schema.Struct({
  jobId: Schema.NonEmptyString,
  sourceSha: Schema.NonEmptyString,
  variant: Schema.Literals(["plus", "lite"]),
  package: Schema.NonEmptyString,
  kind: Schema.Literals(["ota", "apk"]),
  artifactPath: Schema.NonEmptyString,
  artifactSha256: Schema.NonEmptyString,
  runtimeVersion: Schema.NonEmptyString,
  updateCertificate: Schema.NonEmptyString,
  versionCode: Schema.optional(Schema.Int),
  signingCertificate: Schema.optional(Schema.NonEmptyString),
  updateId: Schema.optional(Schema.NonEmptyString),
  state: DeliveryState,
  attempts: Schema.Int,
  lastError: Schema.optional(Schema.String),
  clientId: Schema.optional(Schema.String),
  mailboxJobId: Schema.optional(Schema.String),
  queuedAt: Schema.NonEmptyString,
  enqueueId: Schema.optional(Schema.NonEmptyString),
  mailboxQueuedAt: Schema.optional(Schema.NonEmptyString),
  deliveredAt: Schema.optional(Schema.NonEmptyString),
  installedAt: Schema.optional(Schema.NonEmptyString),
  otaActivatedAt: Schema.optional(Schema.NonEmptyString),
});
export type DeliveryItem = typeof DeliveryItem.Type;

const DeliveryQueueFile = Schema.Struct({
  version: Schema.Literal(1),
  items: Schema.Array(DeliveryItem),
});
type DeliveryQueueFile = typeof DeliveryQueueFile.Type;

const decodeQueue = Schema.decodeEffect(Schema.fromJsonString(DeliveryQueueFile));
const decodeUnknownJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeRecordJson = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const ConnectedAndroidDevice = Schema.Struct({
  clientId: Schema.String,
  deviceName: Schema.String,
  appVariant: Schema.String,
  source: Schema.optional(Schema.String),
  capabilities: Schema.optional(Schema.Array(Schema.String)),
});
export type ConnectedAndroidDevice = typeof ConnectedAndroidDevice.Type;

const MailboxQueuedPushResult = Schema.Struct({
  queued: Schema.Literal(true),
  jobId: Schema.optional(Schema.String),
});
const decodeMailboxQueuedPushResult = Schema.decodeUnknownOption(MailboxQueuedPushResult);

const AndroidDevicesResult = Schema.Struct({
  devices: Schema.Array(ConnectedAndroidDevice),
});
const decodeAndroidDevicesResult = Schema.decodeUnknownEffect(AndroidDevicesResult);

const McpToolResultEnvelope = Schema.Struct({
  content: Schema.optional(Schema.Array(Schema.Unknown)),
  structuredContent: Schema.optional(Schema.Unknown),
  isError: Schema.optional(Schema.Boolean),
});
const decodeMcpToolResultEnvelope = Schema.decodeUnknownOption(McpToolResultEnvelope);

export interface AndroidBridgeClient {
  readonly listDevices: Effect.Effect<ReadonlyArray<ConnectedAndroidDevice>, DeliveryQueueError>;
  readonly pushFile: (input: {
    readonly clientId: string;
    readonly localPath: string;
    readonly phonePath?: string;
    readonly install?: boolean;
    readonly updateTarget?: PersonalAndroidVariant;
  }) => Effect.Effect<unknown, DeliveryQueueError>;
  readonly act: (input: {
    readonly clientId: string;
    readonly method: string;
    readonly params: Record<string, unknown>;
  }) => Effect.Effect<unknown, DeliveryQueueError>;
}

const resolveMcpCallBin = Effect.fn("resolveMcpCallBin")(function* (mcpCallCommand?: string) {
  if (mcpCallCommand) return mcpCallCommand;
  const androidOverride = yield* Config.option(Config.String("T3_ANDROID_MCP_CALL_CMD")).pipe(
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  if (Option.isSome(androidOverride) && androidOverride.value.trim().length > 0) {
    return androidOverride.value.trim();
  }
  const acpBin = yield* Config.option(Config.String("T3_ACP_MCP_CALL")).pipe(
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  if (Option.isSome(acpBin) && acpBin.value.trim().length > 0) {
    return acpBin.value.trim();
  }
  return yield* new DeliveryQueueError({
    message:
      "T3_ACP_MCP_CALL (or T3_ANDROID_MCP_CALL_CMD) is not set; cannot reach T3 server MCP bridge.",
  });
});

export const callAcpMcpTool = Effect.fn("callAcpMcpTool")(function* (
  toolName: string,
  args: Record<string, unknown>,
  mcpCallCommand?: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const bin = yield* resolveMcpCallBin(mcpCallCommand);
  const payload = yield* encodeJson(args).pipe(
    Effect.mapError(
      (error) =>
        new DeliveryQueueError({
          message: `Failed to encode MCP tool arguments for ${toolName}: ${error instanceof Error ? error.message : String(error)}`,
        }),
    ),
  );
  const spawnCommand = yield* resolveSpawnCommand(bin, [toolName, payload]);
  const output = yield* spawner
    .string(
      ChildProcess.make(spawnCommand.command, spawnCommand.args, {
        stdout: "pipe",
        stderr: "pipe",
        extendEnv: true,
        shell: spawnCommand.shell,
      }),
    )
    .pipe(
      Effect.timeout(toolName === "android_push_file" ? Duration.minutes(13) : Duration.minutes(2)),
      Effect.mapError(
        (error) =>
          new DeliveryQueueError({
            message: `MCP tool ${toolName} failed: ${error instanceof Error ? error.message : String(error)}`,
          }),
      ),
    );
  const parsed = yield* decodeUnknownJson(output).pipe(
    Effect.orElseSucceed(() => output as unknown),
  );
  const envelope = decodeMcpToolResultEnvelope(parsed);
  if (Option.isSome(envelope)) {
    if (envelope.value.isError === true) {
      const errorText = (envelope.value.content ?? [])
        .map((entry) =>
          typeof entry === "object" &&
          entry !== null &&
          "text" in entry &&
          typeof entry.text === "string"
            ? entry.text
            : null,
        )
        .filter((text): text is string => text !== null && text.length > 0)
        .join("\n");
      return yield* new DeliveryQueueError({
        message:
          errorText.length > 0
            ? `MCP tool ${toolName} returned an error: ${errorText}`
            : `MCP tool ${toolName} returned an error`,
      });
    }
    if (envelope.value.structuredContent !== undefined) {
      return envelope.value.structuredContent;
    }
  }
  return parsed;
});

export const makeMcpAndroidBridgeClient = Effect.fn("makeMcpAndroidBridgeClient")(function* (
  mcpCallCommand?: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const runTool = (toolName: string, args: Record<string, unknown>) =>
    callAcpMcpTool(toolName, args, mcpCallCommand).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
  return {
    listDevices: runTool("android_devices", {}).pipe(
      Effect.flatMap((result) =>
        decodeAndroidDevicesResult(result).pipe(
          Effect.map((decoded) => decoded.devices),
          Effect.mapError(
            (error) =>
              new DeliveryQueueError({
                message: `Invalid android_devices payload: ${error instanceof Error ? error.message : String(error)}`,
              }),
          ),
        ),
      ),
    ),
    pushFile: (input) => runTool("android_push_file", { ...input }),
    act: (input) => runTool("android_act", { ...input }),
  } satisfies AndroidBridgeClient;
});

const readQueueFile = Effect.fn("readQueueFile")(function* (queuePath: string) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(queuePath))) {
    return { version: 1 as const, items: [] as Array<DeliveryItem> };
  }
  const parsed = yield* decodeQueue(yield* fs.readFileString(queuePath)).pipe(
    Effect.mapError(
      (error) =>
        new DeliveryQueueError({
          message: `Invalid delivery queue ${queuePath}: ${error instanceof Error ? error.message : String(error)}`,
        }),
    ),
  );
  return { version: 1 as const, items: [...parsed.items] };
});

let writeSerial = 0;

const writeQueueFile = Effect.fn("writeQueueFile")(function* (
  queuePath: string,
  queue: DeliveryQueueFile,
) {
  const fs = yield* FileSystem.FileSystem;
  const encoded = yield* encodeJson(queue);
  const stamp = yield* Clock.currentTimeMillis;
  writeSerial += 1;
  const tempPath = `${queuePath}.${process.pid}.${stamp}.${writeSerial}.tmp`;
  yield* fs.writeFileString(tempPath, `${encoded}\n`);
  yield* Effect.tryPromise({
    try: () => renameReplacing(tempPath, queuePath, { removeSourceOnError: true }),
    catch: (error) =>
      new DeliveryQueueError({
        message: `Failed to replace delivery queue ${queuePath}: ${error instanceof Error ? error.message : String(error)}`,
      }),
  });
});

let enqueueSerial = 0;

function nextEnqueueId(nowMs: number): string {
  enqueueSerial += 1;
  return `${process.pid}-${nowMs}-${enqueueSerial}`;
}

export function deliveryUpdateApplies(item: DeliveryItem, next: DeliveryItem): boolean {
  return (
    item.jobId === next.jobId &&
    item.state === "queued" &&
    item.artifactSha256 === next.artifactSha256 &&
    item.enqueueId === next.enqueueId
  );
}

export function reconcileQueuedUpdate(
  item: DeliveryItem,
  next: DeliveryItem | undefined,
  unpersisted: ReadonlySet<string>,
): DeliveryItem {
  if (next === undefined || !unpersisted.has(item.jobId) || !deliveryUpdateApplies(item, next)) {
    return item;
  }
  return next;
}

export const enqueueDeliveryItems = Effect.fn("enqueueDeliveryItems")(function* (
  stateDir: string,
  itemsToEnqueue: ReadonlyArray<Omit<DeliveryItem, "state" | "attempts" | "queuedAt">>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(stateDir, { recursive: true });
  const queuePath = path.join(stateDir, "delivery-queue.json");
  const lockPath = path.join(stateDir, "delivery-queue.lock");

  return yield* withFileLock(
    lockPath,
    Effect.gen(function* () {
      const queue = yield* readQueueFile(queuePath);
      let items = [...queue.items];
      let dirty = false;
      const results: Array<{ readonly enqueued: boolean; readonly item: DeliveryItem }> = [];
      for (const item of itemsToEnqueue) {
        const existing = items.find((entry) => entry.jobId === item.jobId);
        if (existing && existing.artifactSha256 === item.artifactSha256) {
          results.push({ enqueued: false, item: existing });
          continue;
        }
        const nowMs = yield* Clock.currentTimeMillis;
        const now = DateTime.formatIso(yield* DateTime.now);
        const nextItem: DeliveryItem = {
          ...item,
          state: "queued",
          attempts: 0,
          queuedAt: now,
          enqueueId: nextEnqueueId(nowMs),
        };
        items = [...items.filter((entry) => entry.jobId !== item.jobId), nextItem];
        dirty = true;
        results.push({ enqueued: true, item: nextItem });
      }
      if (dirty) {
        yield* writeQueueFile(queuePath, { version: 1, items });
      }
      return results;
    }),
  );
});

export const enqueueDeliveryItem = Effect.fn("enqueueDeliveryItem")(function* (
  stateDir: string,
  item: Omit<DeliveryItem, "state" | "attempts" | "queuedAt">,
) {
  const [result] = yield* enqueueDeliveryItems(stateDir, [item]);
  return result!;
});

function selectTargetDevice(
  devices: ReadonlyArray<ConnectedAndroidDevice>,
  preferredClientId?: string,
): ConnectedAndroidDevice | undefined {
  if (preferredClientId) {
    return devices.find((d) => d.clientId === preferredClientId);
  }
  return devices.find((d) => d.appVariant === "plus");
}

function isMailboxEligibleItem(item: DeliveryItem): boolean {
  return item.kind === "ota" || item.variant === "plus";
}

const pushSingleItem = Effect.fn("pushSingleItem")(function* (
  bridge: AndroidBridgeClient,
  clientId: string,
  item: DeliveryItem,
) {
  if (item.kind === "ota") {
    const result = yield* bridge.pushFile({
      clientId,
      localPath: item.artifactPath,
      updateTarget: item.variant,
    });
    const mailboxQueued = decodeMailboxQueuedPushResult(result);
    if (Option.isSome(mailboxQueued)) {
      return {
        status: "queued_on_mailbox" as const,
        ...(mailboxQueued.value.jobId ? { mailboxJobId: mailboxQueued.value.jobId } : {}),
      };
    }
    return { status: "delivered" as const };
  }
  if (item.variant === "plus") {
    const result = yield* bridge.pushFile({
      clientId,
      localPath: item.artifactPath,
      install: true,
    });
    const mailboxQueued = decodeMailboxQueuedPushResult(result);
    if (Option.isSome(mailboxQueued)) {
      return {
        status: "queued_on_mailbox" as const,
        ...(mailboxQueued.value.jobId ? { mailboxJobId: mailboxQueued.value.jobId } : {}),
      };
    }
    return { status: "delivered" as const };
  }
  const shortSha = item.sourceSha.slice(0, 10);
  const vcPart = item.versionCode ? `-vc${item.versionCode}` : "";
  const cachePath = `cache:/t3-lite-${shortSha}${vcPart}.apk`;
  yield* bridge.pushFile({
    clientId,
    localPath: item.artifactPath,
    phonePath: cachePath,
  });
  yield* bridge.act({
    clientId,
    method: "installApk",
    params: {
      apkTarget: "lite",
      path: cachePath,
      sha256: item.artifactSha256,
    },
  });
  return { status: "delivered" as const };
});

export const drainDeliveryQueue = Effect.fn("drainDeliveryQueue")(function* (options: {
  readonly stateDir: string;
  readonly bridge: AndroidBridgeClient;
  readonly preferredClientId?: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(options.stateDir, { recursive: true });
  const queuePath = path.join(options.stateDir, "delivery-queue.json");
  const lockPath = path.join(options.stateDir, "delivery-queue.lock");
  const drainLockPath = path.join(options.stateDir, "delivery-drain.lock");

  return yield* withFileLock(
    drainLockPath,
    Effect.gen(function* () {
      const snapshot = yield* withFileLock(
        lockPath,
        Effect.gen(function* () {
          return (yield* readQueueFile(queuePath)).items;
        }),
      );
      const pending = snapshot.filter((item) => item.state === "queued");
      if (pending.length === 0) {
        return { deviceConnected: false, delivered: [] as Array<string>, remaining: 0 };
      }

      const devices = yield* options.bridge.listDevices.pipe(
        Effect.orElseSucceed(() => [] as ReadonlyArray<ConnectedAndroidDevice>),
      );
      const liveTarget = selectTargetDevice(
        devices.filter((device) => device.source !== "mailbox"),
        options.preferredClientId,
      );
      const mailboxTarget = liveTarget
        ? undefined
        : selectTargetDevice(
            devices.filter((device) => device.source === "mailbox"),
            options.preferredClientId,
          );
      const target = liveTarget ?? mailboxTarget;
      if (!target) {
        return {
          deviceConnected: false,
          delivered: [] as Array<string>,
          remaining: pending.length,
        };
      }

      const mailboxOnly = liveTarget === undefined;
      const delivered: Array<string> = [];
      const queuedOnMailbox: Array<string> = [];
      const updates = new Map<string, DeliveryItem>();
      const unpersisted = new Set<string>();
      const persistQueuedItem = (next: DeliveryItem) =>
        withFileLock(
          lockPath,
          Effect.gen(function* () {
            const queue = yield* readQueueFile(queuePath);
            const items = queue.items.map((item) =>
              deliveryUpdateApplies(item, next) ? next : item,
            );
            yield* writeQueueFile(queuePath, { version: 1, items });
          }),
        );
      const reconcileUpdates = withFileLock(
        lockPath,
        Effect.gen(function* () {
          if (unpersisted.size === 0) return;
          const queue = yield* readQueueFile(queuePath);
          const items = queue.items.map((item) =>
            reconcileQueuedUpdate(item, updates.get(item.jobId), unpersisted),
          );
          yield* writeQueueFile(queuePath, { version: 1, items });
        }),
      );
      const loopExit = yield* Effect.exit(
        Effect.gen(function* () {
          for (const item of pending) {
            // Two-step Lite APK delivery needs a live WebSocket for phonePath + installApk; leave queued while offline.
            if (mailboxOnly && !isMailboxEligibleItem(item)) continue;
            const outcome = yield* pushSingleItem(options.bridge, target.clientId, item).pipe(
              Effect.map((result) => ({ ok: true as const, result })),
              Effect.catch((error) =>
                Effect.succeed({
                  ok: false as const,
                  error: error instanceof Error ? error.message : String(error),
                }),
              ),
            );
            if (outcome.ok) {
              const now = DateTime.formatIso(yield* DateTime.now);
              if (mailboxOnly || outcome.result.status === "queued_on_mailbox") {
                queuedOnMailbox.push(item.jobId);
                const mailboxJobId =
                  outcome.result.status === "queued_on_mailbox"
                    ? outcome.result.mailboxJobId
                    : undefined;
                updates.set(item.jobId, {
                  ...item,
                  state: "queued_on_mailbox",
                  attempts: item.attempts + 1,
                  clientId: target.clientId,
                  mailboxQueuedAt: now,
                  ...(mailboxJobId ? { mailboxJobId } : {}),
                  lastError: undefined,
                });
              } else {
                delivered.push(item.jobId);
                updates.set(item.jobId, {
                  ...item,
                  state: "delivered",
                  attempts: item.attempts + 1,
                  clientId: target.clientId,
                  deliveredAt: now,
                  lastError: undefined,
                });
              }
            } else {
              updates.set(item.jobId, {
                ...item,
                attempts: item.attempts + 1,
                lastError: outcome.error,
              });
            }
            const persisted = updates.get(item.jobId);
            if (persisted !== undefined) {
              const wrote = yield* persistQueuedItem(persisted).pipe(Effect.exit);
              if (Exit.isFailure(wrote)) {
                unpersisted.add(item.jobId);
                return yield* Effect.failCause(wrote.cause);
              }
            }
          }
        }),
      );
      if (Exit.isFailure(loopExit)) {
        yield* reconcileUpdates.pipe(Effect.ignore);
        return yield* Effect.failCause(loopExit.cause);
      }
      yield* reconcileUpdates;

      return yield* withFileLock(
        lockPath,
        Effect.gen(function* () {
          const items = (yield* readQueueFile(queuePath)).items;
          const mergedDelivered = items
            .filter((item) => delivered.includes(item.jobId) && item.state === "delivered")
            .map((item) => item.jobId);
          const mergedMailbox = items
            .filter(
              (item) => queuedOnMailbox.includes(item.jobId) && item.state === "queued_on_mailbox",
            )
            .map((item) => item.jobId);
          const remaining = items.filter((item) => item.state === "queued").length;
          const deviceConnected =
            !mailboxOnly && (mergedDelivered.length > 0 || mergedMailbox.length === 0);
          return {
            deviceConnected,
            clientId: target.clientId,
            delivered: mergedDelivered,
            ...(mergedMailbox.length > 0 ? { queuedOnMailbox: mergedMailbox } : {}),
            remaining,
          };
        }),
      );
    }),
    { timeoutMs: 0 },
  ).pipe(
    Effect.catchTags({
      VersionAllocationError: (error) => {
        if (!error.message.includes(drainLockPath)) return Effect.fail(error);
        return Effect.gen(function* () {
          const queued = yield* readQueueFile(queuePath).pipe(
            Effect.map((queue) => queue.items.filter((item) => item.state === "queued").length),
            Effect.orElseSucceed(() => 1),
          );
          return {
            deviceConnected: false,
            delivered: [] as Array<string>,
            remaining: queued,
          };
        });
      },
    }),
  );
});

export const confirmDeliveryState = Effect.fn("confirmDeliveryState")(function* (options: {
  readonly stateDir: string;
  readonly jobId: string;
  readonly state: "installed" | "ota_activated";
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const queuePath = path.join(options.stateDir, "delivery-queue.json");
  const lockPath = path.join(options.stateDir, "delivery-queue.lock");
  const receiptsPath = path.join(options.stateDir, "installed.json");

  return yield* withFileLock(
    path.join(options.stateDir, "run.lock"),
    withFileLock(
      lockPath,
      Effect.gen(function* () {
        const queue = yield* readQueueFile(queuePath);
        const index = queue.items.findIndex((entry) => entry.jobId === options.jobId);
        if (index === -1) {
          return yield* new DeliveryQueueError({
            message: `Delivery job ${options.jobId} not found in ${queuePath}.`,
          });
        }
        const target = queue.items[index]!;
        if (options.state === "ota_activated" && target.kind !== "ota") {
          return yield* new DeliveryQueueError({
            message: `Job ${options.jobId} is an APK job; confirm with state "installed".`,
          });
        }
        const now = DateTime.formatIso(yield* DateTime.now);
        const updated: DeliveryItem = {
          ...target,
          state: options.state,
          ...(options.state === "installed" ? { installedAt: now } : { otaActivatedAt: now }),
        };
        const items = [...queue.items];
        items[index] = updated;
        yield* writeQueueFile(queuePath, { version: 1, items });

        const existingReceipts: Record<string, unknown> = (yield* fs.exists(receiptsPath))
          ? yield* decodeRecordJson(yield* fs.readFileString(receiptsPath)).pipe(
              Effect.mapError(
                (error) =>
                  new DeliveryQueueError({
                    message: `Invalid receipts file ${receiptsPath}: ${error instanceof Error ? error.message : String(error)}`,
                  }),
              ),
            )
          : {};
        const previous = existingReceipts[updated.variant];
        const apkBaseline =
          updated.kind === "ota" && typeof previous === "object" && previous !== null
            ? previous
            : {};
        const nextReceipts = {
          ...existingReceipts,
          [updated.variant]: {
            ...apkBaseline,
            ...(updated.kind === "apk"
              ? { artifactSha256: updated.artifactSha256, versionCode: updated.versionCode }
              : {}),
            variant: updated.variant,
            package: updated.package,
            sourceSha: updated.sourceSha,
            runtime: updated.runtimeVersion,
            updateCertificate: updated.updateCertificate,
            privateRouteVerified: true,
            installed: true,
          },
        };
        const encodedReceipts = yield* encodeJson(nextReceipts);
        const stamp = yield* Clock.currentTimeMillis;
        writeSerial += 1;
        const tempReceipts = `${receiptsPath}.${process.pid}.${stamp}.${writeSerial}.tmp`;
        yield* fs.writeFileString(tempReceipts, `${encodedReceipts}\n`);
        yield* Effect.tryPromise({
          try: () => renameReplacing(tempReceipts, receiptsPath, { removeSourceOnError: true }),
          catch: (error) =>
            new DeliveryQueueError({
              message: `Failed to replace receipts ${receiptsPath}: ${error instanceof Error ? error.message : String(error)}`,
            }),
        });

        return { item: updated, receiptsPath };
      }),
    ),
  ).pipe(
    Effect.catchTags({
      VersionAllocationError: (error) =>
        Effect.fail(
          new DeliveryQueueError({
            message:
              error.message.includes("run.lock") && error.message.includes("Timed out")
                ? "A release build is running. Retry confirmation after it finishes."
                : error.message,
          }),
        ),
    }),
  );
});

export const getDeliveryQueueStatus = Effect.fn("getDeliveryQueueStatus")(function* (
  stateDir: string,
) {
  const path = yield* Path.Path;
  const queuePath = path.join(stateDir, "delivery-queue.json");
  return yield* readQueueFile(queuePath);
});

export const sha256File = Effect.fn("sha256File")(function* (filePath: string) {
  const fs = yield* FileSystem.FileSystem;
  const bytes = yield* fs.readFile(filePath);
  return NodeCrypto.createHash("sha256").update(bytes).digest("hex");
});

const isIntact = (item: DeliveryItem) =>
  sha256File(item.artifactPath).pipe(
    Effect.map((sha256) => sha256 === item.artifactSha256),
    Effect.orElseSucceed(() => false),
  );

export interface ReleaseBase {
  readonly runtime: string;
  readonly updateCertificate: string;
  readonly versionCode?: number | undefined;
}

export const fitsBase = (update: ReleaseBase, base: ReleaseBase | undefined) =>
  update.runtime === base?.runtime && update.updateCertificate === base.updateCertificate;

/** The receipt of an APK that the owner has yet to install. `apks` are those the phone can get. */
export const waitingApk = Effect.fn("waitingApk")(function* (
  stateDir: string,
  options: {
    readonly variant: PersonalAndroidVariant;
    readonly sourceSha: string;
    readonly installed: ReleaseBase;
    readonly apks: ReadonlyArray<string>;
  },
) {
  const { variant, sourceSha, installed, apks } = options;
  const { items } = yield* getDeliveryQueueStatus(stateDir);
  const apk = items.findLast((entry) => entry.variant === variant && entry.kind === "apk");
  if (!apk?.versionCode || apk.versionCode <= (installed.versionCode ?? 0)) return undefined;
  if (apk.sourceSha === sourceSha || !apks.includes(apk.artifactSha256)) return undefined;
  if (!(yield* isIntact(apk))) return undefined;
  return {
    variant,
    package: apk.package,
    sourceSha: apk.sourceSha,
    runtime: apk.runtimeVersion,
    updateCertificate: apk.updateCertificate,
    versionCode: apk.versionCode,
    privateRouteVerified: true,
    installed: true,
  };
});

/** The newest release of an app, apart from one of the same commit. */
export const newestRelease = Effect.fn("newestRelease")(function* (
  stateDir: string,
  options: {
    readonly variant: PersonalAndroidVariant;
    readonly sourceSha: string;
    readonly installed?: ReleaseBase | undefined;
    readonly waiting?: ReleaseBase | undefined;
  },
) {
  const { variant, sourceSha, installed, waiting } = options;
  const { items } = yield* getDeliveryQueueStatus(stateDir);
  const item = items.findLast(
    (entry) => entry.variant === variant && entry.sourceSha !== sourceSha,
  );
  if (!item) return undefined;
  const update = { runtime: item.runtimeVersion, updateCertificate: item.updateCertificate };
  const fits =
    item.kind === "apk"
      ? (item.versionCode ?? 0) >= (installed?.versionCode ?? 0)
      : fitsBase(update, installed) || fitsBase(update, waiting);
  return {
    item,
    /** The phone has it or can still get it. */
    live: item.state !== "failed" && fits && (yield* isIntact(item)),
  };
});

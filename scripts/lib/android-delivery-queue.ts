// oxlint-disable-next-line effecttsgo/node-builtin-import -- Release files are identified by their SHA-256.
import * as NodeCrypto from "node:crypto";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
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
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const McpToolResultEnvelope = Schema.Struct({
  content: Schema.optional(Schema.Array(Schema.Unknown)),
  structuredContent: Schema.optional(Schema.Unknown),
  isError: Schema.optional(Schema.Boolean),
});
const decodeMcpToolResultEnvelope = Schema.decodeUnknownOption(McpToolResultEnvelope);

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
      Effect.timeout(Duration.minutes(2)),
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
        const now = DateTime.formatIso(yield* DateTime.now);
        const nextItem: DeliveryItem = {
          ...item,
          state: "queued",
          attempts: 0,
          queuedAt: now,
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

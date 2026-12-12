// @effect-diagnostics-next-line nodeBuiltinImport:off -- Lock owner tokens are random bytes, not an Effect service.
import * as NodeCrypto from "node:crypto";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Exclusive lockfile creation uses Node fs/promises open("wx").
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

export const DEFAULT_VERSION_FLOORS = {
  "com.t3tools.t3code": 41,
  "local.t3.lite": 23,
} as const;

export class VersionAllocationError extends Schema.TaggedError<VersionAllocationError>()(
  "VersionAllocationError",
  {
    message: Schema.String,
  },
) {}

const AllocationEntry = Schema.Struct({
  versionCode: Schema.Int,
  sourceSha: Schema.NonEmptyString,
  contentKey: Schema.NonEmptyString,
  allocatedAt: Schema.NonEmptyString,
});

const PackageVersionState = Schema.Struct({
  lastVersionCode: Schema.Int,
  allocations: Schema.Record(Schema.String, AllocationEntry),
});

const VersionStore = Schema.Struct({
  version: Schema.Literal(1),
  packages: Schema.Record(Schema.String, PackageVersionState),
});

type VersionStore = typeof VersionStore.Type;
const decodeVersionStore = Schema.decodeEffect(Schema.fromJsonString(VersionStore));
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // ESRCH is dead. EPERM is a process we cannot signal, so it is not our lock holder.
    return false;
  }
}

export function lockStampPredatesBoot(acquiredAtIso: string | undefined): boolean {
  if (!acquiredAtIso) return false;
  const stamp = Date.parse(acquiredAtIso);
  if (Number.isNaN(stamp)) return false;
  const bootMs = Date.now() - NodeOS.uptime() * 1000;
  return stamp + 5_000 < bootMs;
}

async function claimStaleLock(lockPath: string): Promise<boolean> {
  const claimed = `${lockPath}.reclaim.${process.pid}.${NodeCrypto.randomBytes(4).toString("hex")}`;
  try {
    await NodeFSP.rename(lockPath, claimed);
  } catch {
    return false;
  }
  await NodeFSP.rm(claimed, { force: true }).catch(() => undefined);
  return true;
}

async function reclaimDeadLock(lockPath: string): Promise<boolean> {
  let raw = "";
  try {
    raw = await NodeFSP.readFile(lockPath, "utf8");
  } catch {
    return false;
  }
  let parsed: { pid?: unknown; acquiredAt?: unknown } | undefined;
  try {
    parsed = raw.trim().length === 0 ? undefined : (JSON.parse(raw) as { pid?: unknown });
  } catch {
    parsed = undefined;
  }
  const pid = typeof parsed?.pid === "number" ? parsed.pid : undefined;
  const acquiredAt = typeof parsed?.acquiredAt === "string" ? parsed.acquiredAt : undefined;
  if (pid === undefined) {
    const stat = await NodeFSP.stat(lockPath).catch(() => undefined);
    if (!stat || Date.now() - stat.mtimeMs < 5_000) return false;
    return claimStaleLock(lockPath);
  }
  const holderAlive = isProcessAlive(pid) && !lockStampPredatesBoot(acquiredAt);
  if (holderAlive) return false;
  return claimStaleLock(lockPath);
}

async function releaseOwnLock(lockPath: string, token: string): Promise<void> {
  try {
    const parsed = JSON.parse(await NodeFSP.readFile(lockPath, "utf8")) as { token?: unknown };
    if (parsed.token !== token) return;
    const claimed = `${lockPath}.release.${token}`;
    await NodeFSP.rename(lockPath, claimed);
    await NodeFSP.rm(claimed, { force: true });
  } catch {
    // The lock was already reclaimed or replaced.
  }
}

export function defaultAndroidReleaseStateDir(): string {
  const override = process.env.T3_ANDROID_RELEASE_STATE_DIR?.trim();
  if (override) return override;
  return `${NodeOS.homedir()}/.t3/android-release`;
}

export const withFileLock = <A, E, R>(
  lockPath: string,
  effect: Effect.Effect<A, E, R>,
  options?: { readonly timeoutMs?: number; readonly pollMs?: number },
): Effect.Effect<A, E | VersionAllocationError, R> => {
  const timeoutMs = options?.timeoutMs ?? 30_000;
  const pollMs = options?.pollMs ?? 50;
  return Effect.gen(function* () {
    const startMs = yield* Clock.currentTimeMillis;
    const deadline = startMs + timeoutMs;
    let heldToken = "";
    const acquire = Effect.gen(function* () {
      while (true) {
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const token = `${process.pid}.${NodeCrypto.randomBytes(8).toString("hex")}`;
        const lockBody = yield* encodeJson({ pid: process.pid, token, acquiredAt: nowIso }).pipe(
          Effect.mapError(
            (error) =>
              new VersionAllocationError({
                message: `Failed to encode lock metadata: ${error instanceof Error ? error.message : String(error)}`,
              }),
          ),
        );
        const acquired = yield* Effect.tryPromise({
          try: async () => {
            try {
              const handle = await NodeFSP.open(lockPath, "wx");
              await handle.writeFile(lockBody, "utf8");
              await handle.close();
              return true;
            } catch (error) {
              if ((error as NodeJS.ErrnoException | undefined)?.code === "EEXIST") {
                return false;
              }
              throw error;
            }
          },
          catch: (error) =>
            new VersionAllocationError({
              message: `Failed to acquire lock ${lockPath}: ${error instanceof Error ? error.message : String(error)}`,
            }),
        });
        if (acquired) {
          heldToken = token;
          return;
        }
        const reclaimed = yield* Effect.promise(() => reclaimDeadLock(lockPath));
        if (reclaimed) continue;
        const nowMs = yield* Clock.currentTimeMillis;
        if (nowMs >= deadline) {
          return yield* new VersionAllocationError({
            message: `Timed out waiting for lock ${lockPath} after ${timeoutMs}ms.`,
          });
        }
        yield* Effect.sleep(Duration.millis(pollMs));
      }
    });
    yield* acquire;
    return yield* effect.pipe(
      Effect.ensuring(
        Effect.promise(() => releaseOwnLock(lockPath, heldToken)).pipe(Effect.ignore),
      ),
    );
  });
};

export const allocateAndroidVersionCode = Effect.fn("allocateAndroidVersionCode")(
  function* (input: {
    readonly stateDir: string;
    readonly packageName: string;
    readonly sourceSha: string;
    readonly contentKey?: string;
    readonly floorVersionCode?: number;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(input.stateDir, { recursive: true });
    const storePath = path.join(input.stateDir, "version-codes.json");
    const lockPath = path.join(input.stateDir, "version-codes.lock");
    const contentKey = input.contentKey ?? input.sourceSha;
    const defaultFloor =
      input.packageName in DEFAULT_VERSION_FLOORS
        ? DEFAULT_VERSION_FLOORS[input.packageName as keyof typeof DEFAULT_VERSION_FLOORS]
        : 1;
    const floor = Math.max(defaultFloor, input.floorVersionCode ?? 0);

    return yield* withFileLock(
      lockPath,
      Effect.gen(function* () {
        const store: VersionStore = (yield* fs.exists(storePath))
          ? yield* decodeVersionStore(yield* fs.readFileString(storePath)).pipe(
              Effect.mapError(
                (error) =>
                  new VersionAllocationError({
                    message: `Invalid version store ${storePath}: ${error instanceof Error ? error.message : String(error)}`,
                  }),
              ),
            )
          : { version: 1, packages: {} };

        const existingPkg = store.packages[input.packageName] ?? {
          lastVersionCode: floor,
          allocations: {},
        };
        const existingByContent = existingPkg.allocations[contentKey];
        if (existingByContent) {
          return {
            packageName: input.packageName,
            sourceSha: existingByContent.sourceSha,
            contentKey,
            versionCode: existingByContent.versionCode,
            reused: true,
          };
        }

        const nextVersionCode = Math.max(existingPkg.lastVersionCode, floor) + 1;
        const now = DateTime.formatIso(yield* DateTime.now);
        const nextStore: VersionStore = {
          version: 1,
          packages: {
            ...store.packages,
            [input.packageName]: {
              lastVersionCode: nextVersionCode,
              allocations: {
                ...existingPkg.allocations,
                [contentKey]: {
                  versionCode: nextVersionCode,
                  sourceSha: input.sourceSha,
                  contentKey,
                  allocatedAt: now,
                },
              },
            },
          },
        };
        const stamp = yield* Clock.currentTimeMillis;
        const tempPath = `${storePath}.${process.pid}.${stamp}.tmp`;
        const encoded = yield* encodeJson(nextStore);
        yield* fs.writeFileString(tempPath, `${encoded}\n`);
        yield* fs.rename(tempPath, storePath);
        return {
          packageName: input.packageName,
          sourceSha: input.sourceSha,
          contentKey,
          versionCode: nextVersionCode,
          reused: false,
        };
      }),
    );
  },
);

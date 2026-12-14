// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- build and release tooling is a plain Node script that runs outside an Effect service.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Lock owner tokens are random bytes, not an Effect service.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- A reused pid is recognized from its command start time.
import * as NodeChildProcess from "node:child_process";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Exclusive lockfile creation uses Node fs/promises open("wx").
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

export const DEFAULT_VERSION_FLOORS = {
  "com.t3tools.t3code": 50,
  "local.t3.lite": 32,
} as const;

const PACKAGE_VARIANT_SLOTS: Readonly<Record<string, string>> = {
  "com.t3tools.t3code": "plus",
  "local.t3.lite": "lite",
};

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
const decodeRecordJson = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const readInstalledVersionFloor = Effect.fn("readInstalledVersionFloor")(function* (
  stateDir: string,
  packageName: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const receiptsPath = path.join(stateDir, "installed.json");
  if (!(yield* fs.exists(receiptsPath).pipe(Effect.orElseSucceed(() => false)))) return 0;
  const parsed = yield* fs.readFileString(receiptsPath).pipe(
    Effect.flatMap(decodeRecordJson),
    Effect.orElseSucceed(() => ({}) as Record<string, unknown>),
  );
  const expectedSlot = PACKAGE_VARIANT_SLOTS[packageName];
  let floor = 0;
  for (const [slot, value] of Object.entries(parsed)) {
    if (typeof value !== "object" || value === null) continue;
    const entry = value as { package?: unknown; versionCode?: unknown };
    const slotMatches =
      entry.package === packageName ||
      (entry.package === undefined && expectedSlot !== undefined && slot === expectedSlot);
    if (!slotMatches) continue;
    if (
      typeof entry.versionCode === "number" &&
      Number.isSafeInteger(entry.versionCode) &&
      entry.versionCode > floor
    ) {
      floor = entry.versionCode;
    }
  }
  return floor;
});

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

const PROCESS_START_TTL_MS = 2_000;
const processStartCache = new Map<number, { readonly at: number; readonly value: number | null }>();

function processStartMs(pid: number): number | null {
  const now = Date.now();
  const cached = processStartCache.get(pid);
  if (cached !== undefined && now - cached.at < PROCESS_START_TTL_MS) return cached.value;
  if (!isProcessAlive(pid)) {
    processStartCache.set(pid, { at: now, value: null });
    return null;
  }
  let start: number | null = null;
  if (HostProcess.Platform.defaultValue() === "win32") {
    try {
      const output = NodeChildProcess.execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `[DateTimeOffset](Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CreationDate.ToUniversalTime() | ForEach-Object { $_.ToUnixTimeMilliseconds() }`,
        ],
        {
          encoding: "utf8",
          timeout: 8_000,
          windowsHide: true,
          // A CIM notice on stderr is not a failed lookup. A dead pid is handled above.
          stdio: ["ignore", "pipe", "ignore"],
        },
      );
      const parsed = Number(String(output).trim());
      // Number("") is 0. A missing CreationDate must not count as a real start time.
      start = Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    } catch {
      start = null;
    }
  }
  processStartCache.set(pid, { at: now, value: start });
  return start;
}

export function processStartedAfter(pid: number, acquiredAtIso: string | undefined): boolean {
  if (!acquiredAtIso || pid === process.pid) return false;
  const stamp = Date.parse(acquiredAtIso);
  if (Number.isNaN(stamp)) return false;
  // A live process started at or before now, so start > stamp + 1_000 is impossible within 1s.
  if (Date.now() <= stamp + 1_000) return false;
  const start = processStartMs(pid);
  if (start === null) return false;
  // The holder is already running when it writes the lock. A pid whose process
  // started later was reused, including across Fast Startup when uptime does not reset.
  return start > stamp + 1_000;
}

const WINDOWS_TRANSIENT_FS_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

export async function renameReplacing(
  from: string,
  to: string,
  options?: {
    readonly removeSourceOnError?: boolean;
    readonly renameImpl?: (src: string, dst: string) => Promise<void>;
  },
): Promise<void> {
  const doRename = options?.renameImpl ?? ((src: string, dst: string) => NodeFSP.rename(src, dst));
  let last: unknown;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      await doRename(from, to);
      return;
    } catch (error) {
      last = error;
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === undefined || !WINDOWS_TRANSIENT_FS_CODES.has(code)) {
        if (options?.removeSourceOnError) {
          await NodeFSP.rm(from, { force: true }).catch(() => undefined);
        }
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  if (options?.removeSourceOnError) {
    await NodeFSP.rm(from, { force: true }).catch(() => undefined);
  }
  throw last;
}

async function readFileRetrying(
  filePath: string,
  readFile?: (path: string, encoding: "utf8") => Promise<string>,
): Promise<string | undefined> {
  const doRead = readFile ?? ((p: string, enc: "utf8") => NodeFSP.readFile(p, enc));
  let last: unknown;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      return await doRead(filePath, "utf8");
    } catch (error) {
      last = error;
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT") return undefined;
      if (code === undefined || !WINDOWS_TRANSIENT_FS_CODES.has(code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  throw last;
}

function parsedLock(
  raw: string,
): { readonly pid?: number; readonly acquiredAt?: string; readonly token?: string } | undefined {
  try {
    if (raw.trim().length === 0) return undefined;
    const parsed = JSON.parse(raw) as { pid?: unknown; acquiredAt?: unknown; token?: unknown };
    return {
      ...(typeof parsed.pid === "number" ? { pid: parsed.pid } : {}),
      ...(typeof parsed.acquiredAt === "string" ? { acquiredAt: parsed.acquiredAt } : {}),
      ...(typeof parsed.token === "string" ? { token: parsed.token } : {}),
    };
  } catch {
    return undefined;
  }
}

function lockHolderIsLive(raw: string): boolean {
  const parsed = parsedLock(raw);
  if (parsed?.pid === undefined) return false;
  if (!isProcessAlive(parsed.pid)) {
    processStartCache.delete(parsed.pid);
    return false;
  }
  return (
    !lockStampPredatesBoot(parsed.acquiredAt) && !processStartedAfter(parsed.pid, parsed.acquiredAt)
  );
}

const RECLAIM_GATE_MS = 20_000;

async function acquireReclaimGate(lockPath: string): Promise<string | undefined> {
  const gate = `${lockPath}.reclaim`;
  const token = `${process.pid}.${NodeCrypto.randomBytes(8).toString("hex")}`;
  const writeGate = async (): Promise<string | undefined> => {
    let handle: NodeFSP.FileHandle | undefined;
    try {
      handle = await NodeFSP.open(gate, "wx");
      await handle.writeFile(
        JSON.stringify({ pid: process.pid, token, acquiredAt: new Date().toISOString() }),
        "utf8",
      );
      return token;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      return undefined;
    } finally {
      await handle?.close();
    }
  };
  const created = await writeGate();
  if (created !== undefined) return created;
  try {
    const stat = await NodeFSP.stat(gate);
    if (Date.now() - stat.mtimeMs <= RECLAIM_GATE_MS) return undefined;
    await NodeFSP.rm(gate, { force: true });
  } catch {
    return undefined;
  }
  return writeGate();
}

async function releaseReclaimGate(lockPath: string, token: string): Promise<void> {
  const gate = `${lockPath}.reclaim`;
  try {
    const raw = await NodeFSP.readFile(gate, "utf8");
    if (parsedLock(raw)?.token !== token) return;
    await NodeFSP.rm(gate, { force: true });
  } catch {
    // Another holder already replaced the gate.
  }
}

async function putBackIfAbsent(side: string, lockPath: string): Promise<void> {
  try {
    await NodeFSP.link(side, lockPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  await NodeFSP.rm(side, { force: true });
}

async function claimStaleLock(lockPath: string): Promise<boolean> {
  const token = await acquireReclaimGate(lockPath);
  if (token === undefined) return false;
  const side = `${lockPath}.claimed.${process.pid}.${NodeCrypto.randomBytes(4).toString("hex")}`;
  try {
    let raw: string;
    try {
      raw = await NodeFSP.readFile(lockPath, "utf8");
    } catch {
      return false;
    }
    if (lockHolderIsLive(raw)) return false;
    const parsed = parsedLock(raw);
    if (parsed?.pid === undefined) {
      const stat = await NodeFSP.stat(lockPath).catch(() => undefined);
      if (!stat || Date.now() - stat.mtimeMs < 5_000) return false;
    }
    try {
      await NodeFSP.rename(lockPath, side);
    } catch {
      return false;
    }
    const actual = await NodeFSP.readFile(side, "utf8").catch(() => undefined);
    if (actual === undefined) return false;
    if (actual !== raw || lockHolderIsLive(actual)) {
      if (lockHolderIsLive(actual ?? "")) await putBackIfAbsent(side, lockPath);
      else await NodeFSP.rm(side, { force: true });
      return false;
    }
    await NodeFSP.rm(side, { force: true });
    return true;
  } finally {
    await releaseReclaimGate(lockPath, token);
  }
}

async function reclaimDeadLock(lockPath: string): Promise<boolean> {
  let raw = "";
  try {
    raw = await NodeFSP.readFile(lockPath, "utf8");
  } catch {
    return false;
  }
  if (lockHolderIsLive(raw)) return false;
  const parsed = parsedLock(raw);
  if (parsed?.pid === undefined) {
    const stat = await NodeFSP.stat(lockPath).catch(() => undefined);
    if (!stat || Date.now() - stat.mtimeMs < 5_000) return false;
  }
  return claimStaleLock(lockPath);
}

async function releaseOwnLock(lockPath: string, token: string): Promise<void> {
  try {
    const raw = await readFileRetrying(lockPath);
    if (raw === undefined || parsedLock(raw)?.token !== token) return;
    const claimed = `${lockPath}.release.${token}`;
    await renameReplacing(lockPath, claimed);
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

export function runWithFileLock<A>(
  lockPath: string,
  body: () => Promise<A>,
  timeoutMs = 8_000,
): Promise<A> {
  return Effect.runPromise(
    withFileLock(lockPath, Effect.promise(body), { timeoutMs }).pipe(
      Effect.provide(NodeServices.layer),
    ),
  );
}

async function tryCreateAndVerifyLock(
  lockPath: string,
  lockBody: string,
  token: string,
  readLockFile?: (path: string, encoding: "utf8") => Promise<string>,
): Promise<boolean> {
  const openedAt = Date.now();
  let handle: NodeFSP.FileHandle | undefined;
  let created = false;
  try {
    handle = await NodeFSP.open(lockPath, "wx");
    created = true;
    await handle.writeFile(lockBody, "utf8");
  } catch (error) {
    if (!created && (error as NodeJS.ErrnoException | undefined)?.code === "EEXIST") {
      return false;
    }
    await handle?.close().catch(() => undefined);
    handle = undefined;
    if (created) {
      await NodeFSP.rm(lockPath, { force: true }).catch(() => undefined);
    }
    throw error;
  } finally {
    await handle?.close();
  }
  try {
    const current = await readFileRetrying(lockPath, readLockFile);
    if (current === undefined) return false;
    return parsedLock(current)?.token === token;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    // We created lockPath exclusively with "wx" and wrote our token inside the 5s
    // empty-lock reclaim grace window; never abandon our own PID's lock to self-block.
    if (
      code !== undefined &&
      WINDOWS_TRANSIENT_FS_CODES.has(code) &&
      Date.now() - openedAt < 4_000
    ) {
      return true;
    }
    await releaseOwnLock(lockPath, token);
    throw error;
  }
}

export const withFileLock = <A, E, R>(
  lockPath: string,
  effect: Effect.Effect<A, E, R>,
  options?: {
    readonly timeoutMs?: number;
    readonly pollMs?: number;
    readonly readLockFile?: (path: string, encoding: "utf8") => Promise<string>;
  },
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
          try: () => tryCreateAndVerifyLock(lockPath, lockBody, token, options?.readLockFile),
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
    const baseFloor = Math.max(defaultFloor, input.floorVersionCode ?? 0);

    return yield* withFileLock(
      lockPath,
      Effect.gen(function* () {
        const installedFloor = yield* readInstalledVersionFloor(input.stateDir, input.packageName);
        const floor = Math.max(baseFloor, installedFloor);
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
        if (existingByContent && existingByContent.versionCode > installedFloor) {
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
        const tempPath = `${storePath}.${process.pid}.${stamp}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`;
        const encoded = yield* encodeJson(nextStore);
        yield* fs.writeFileString(tempPath, `${encoded}\n`);
        yield* Effect.tryPromise({
          try: () => renameReplacing(tempPath, storePath, { removeSourceOnError: true }),
          catch: (error) =>
            new VersionAllocationError({
              message: `Failed to replace version store ${storePath}: ${error instanceof Error ? error.message : String(error)}`,
            }),
        });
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

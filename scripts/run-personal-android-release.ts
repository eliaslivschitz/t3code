#!/usr/bin/env node
// oxlint-disable effecttsgo/global-timers, effecttsgo/node-builtin-import, effecttsgo/run-effect-inside-effect -- build and release tooling is a plain Node script that runs outside an Effect service.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- SHA-256 artifact hashing requires node:crypto.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Stage commands wait on process exit. A stdout pipe stays open when a grandchild inherits it.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as MutableList from "effect/MutableList";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { acquireServiceSelectionLock } from "@t3tools/shared/serviceSelectionLock";

import {
  type PersonalAndroidVariant,
  readApkRuntime,
  readVariantCertificateFingerprint,
} from "./lib/android-candidate-proof.ts";
import {
  callAcpMcpTool,
  type DeliveryItem,
  enqueueDeliveryItems,
  drainDeliveryQueue,
  getDeliveryQueueStatus,
  makeMcpAndroidBridgeClient,
  newestRelease,
  sha256File,
} from "./lib/android-delivery-queue.ts";
import {
  allocateAndroidVersionCode,
  defaultAndroidReleaseStateDir,
  isProcessAlive,
  lockStampPredatesBoot,
  processStartedAfter,
  renameReplacing,
  withFileLock,
} from "./lib/android-version-allocator.ts";
import {
  CANCEL_WAIT_MS,
  clearBuildOutcome,
  killProcessTree,
  waitForBoolean,
  writeBuildOutcome,
  writeSkippedBuildOutcome,
} from "./lib/android-release-watcher.ts";
import { HEAVY_TURN_ENV, type HeavyTurnStatus, withHeavyTurn } from "./lib/heavy-queue.ts";

const observation = Schema.Struct({
  variant: Schema.Literals(["plus", "lite"]),
  package: Schema.NonEmptyString,
  sourceSha: Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/)),
  runtime: Schema.NonEmptyString,
  updateCertificate: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  artifactSha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  versionCode: Schema.optional(Schema.Int),
  updateId: Schema.optional(Schema.String),
  installed: Schema.Literal(true),
  privateRouteVerified: Schema.Literal(true),
});
const decodeAlertConsumer = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ at: Schema.Number, targets: Schema.Array(Schema.String) })),
);
const decodeAcknowledgedAlerts = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);
const decodeObservations = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, observation)),
);
const decodeInstalledReceipts = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Unknown))),
);
export const mergeReleaseObservations = Effect.fn("mergeReleaseObservations")(function* (
  receiptsPath: string,
  observationsPath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const entries = yield* decodeObservations(yield* fs.readFileString(observationsPath));
  const existing = (yield* fs.exists(receiptsPath))
    ? yield* decodeInstalledReceipts(yield* fs.readFileString(receiptsPath))
    : {};
  const merged = { ...existing };
  for (const variant of ["plus", "lite"] as const) {
    const proof = entries[variant],
      previous = existing[variant];
    if (
      !proof ||
      proof.updateId ||
      proof.variant !== variant ||
      proof.package !== (variant === "plus" ? "com.t3tools.t3code" : "local.t3.lite") ||
      previous?.artifactSha256 === proof.artifactSha256
    )
      continue;
    if (
      typeof previous?.versionCode === "number" &&
      (!proof.versionCode || previous.versionCode > proof.versionCode)
    )
      continue;
    if (!proof.updateId && (!proof.versionCode || proof.versionCode <= 0)) continue;
    merged[variant] = proof;
  }
  if (merged.plus === existing.plus && merged.lite === existing.lite) return;
  const tmp = receiptsPath + "." + NodeCrypto.randomUUID() + ".tmp";
  yield* fs.writeFileString(tmp, (yield* encodeJson(merged)) + "\n");
  yield* Effect.tryPromise({
    try: () => renameReplacing(tmp, receiptsPath, { removeSourceOnError: true }),
    catch: (error) => new PipelineError({ stage: "observations", message: errorText(error) }),
  });
});

export const syncReleaseObservations = Effect.fn("syncReleaseObservations")(function* (
  stateDir: string,
  receiptsPath: string,
  observationsPath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  {
    const ackPath = path.join(path.dirname(observationsPath), "acknowledged-alerts.json");
    yield* Effect.gen(function* () {
      if (!(yield* fs.exists(ackPath))) return;
      const names = yield* decodeAcknowledgedAlerts(yield* fs.readFileString(ackPath));
      for (const name of names) {
        if (/^[a-f0-9]{12}-[0-9]+-(terminal|advisory)-[a-f0-9]{8}\.json$/.test(name))
          yield* fs.remove(path.join(stateDir, "alerts", name), { force: true });
      }
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not prune acknowledged release alerts", { error }),
      ),
    );
  }
  if (yield* fs.exists(observationsPath)) {
    yield* mergeReleaseObservations(receiptsPath, observationsPath).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not merge Android installation observations", { error }),
      ),
    );
  }
});

export const DEFAULT_ESCALATION_THREAD_ID =
  "mcp:launch:ce0609857a22ed79f3ba196fdbaa9068879802d8da941cacb59cca69d89738ba";
const MAX_LOG_TAIL_CHARS = 4_000;
// The planner prints one JSON line listing every changed file; an upstream merge made it 3.6MB.
const MAX_CAPTURED_STDOUT_CHARS = 64_000_000;

export class PipelineError extends Schema.TaggedError<PipelineError>()("PipelineError", {
  stage: Schema.String,
  message: Schema.String,
  logTail: Schema.optional(Schema.String),
}) {}

const PlanJob = Schema.Struct({
  jobId: Schema.NonEmptyString,
  sourceSha: Schema.NonEmptyString,
  variant: Schema.Literals(["plus", "lite"]),
  package: Schema.NonEmptyString,
  action: Schema.Literals(["apk", "ota", "skip", "fail"]),
  reason: Schema.NullOr(Schema.String),
  detail: Schema.optional(Schema.String),
  since: Schema.optional(Schema.NonEmptyString),
  proof: Schema.optional(
    Schema.Struct({
      runtime: Schema.NonEmptyString,
      updateCertificate: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
    }),
  ),
});
export type ReleasePlanJob = typeof PlanJob.Type;

export interface StagedReleaseJob {
  readonly variant: PersonalAndroidVariant;
  readonly releaseRecord: Record<string, unknown>;
  readonly deliveryItem: Omit<DeliveryItem, "state" | "attempts" | "queuedAt">;
}

const PlannerOutput = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("none"),
      reason: Schema.String,
    }),
    Schema.Struct({
      plan: Schema.Struct({
        approvalId: Schema.String,
        sourceSha: Schema.String,
        clientRequestId: Schema.String,
        surfaces: Schema.optional(Schema.Unknown),
        jobs: Schema.Array(PlanJob),
      }),
    }),
  ]),
);

const PackUpdateOutput = Schema.fromJsonString(
  Schema.Struct({
    output: Schema.NonEmptyString,
    variant: Schema.Literals(["plus", "lite"]),
    runtimeVersion: Schema.NonEmptyString,
    updateId: Schema.NonEmptyString,
    sha256: Schema.NonEmptyString,
    updateCertificate: Schema.NonEmptyString,
    sizeBytes: Schema.Number,
    contentHash: Schema.optional(Schema.NonEmptyString),
  }),
);
const ReleaseRecord = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));

const decodePlannerOutput = Schema.decodeEffect(PlannerOutput);
const decodePackUpdateOutput = Schema.decodeEffect(PackUpdateOutput);
const decodeReleaseRecord = Schema.decodeEffect(ReleaseRecord);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const isPipelineError = Schema.is(PipelineError);

export function defaultWorktreeRoot(): string {
  return HostProcess.Platform.defaultValue() === "win32" ? "C:/t3rel" : `${NodeOS.tmpdir()}/t3rel`;
}

function unlinkReparsePoints(dir: string): void {
  let entries: NodeFS.Dirent[];
  try {
    entries = NodeFS.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = NodePath.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      try {
        NodeFS.rmdirSync(full);
      } catch {
        try {
          NodeFS.unlinkSync(full);
        } catch {
          // A live scanner can hold the link. git worktree remove reports that.
        }
      }
      continue;
    }
    if (entry.isDirectory()) unlinkReparsePoints(full);
  }
}

const RELEASE_WORKTREE_MARKER = ".t3-release-worktree";
const RELEASE_WORKTREE_OWNED = ".t3-release-owned";
const RELEASE_WORKTREE_NAME = /^[0-9a-f]{10}$/;
const RELEASE_TRASH_NAME = /^\.trash-(\d+)-(\d+)(?:-[0-9a-f]+)?$/;
const GIT_WORKTREE_ADD_TIMEOUT_MS = 300_000;
const GIT_WORKTREE_REMOVE_TIMEOUT_MS = 300_000;
const GIT_WORKTREE_QUERY_TIMEOUT_MS = 60_000;
const RUNNER_STARTED_AT = DateTime.formatIso(DateTime.nowUnsafe());
const CMAKE_RELATIVE_PATHS = [
  "CMakeLists.txt",
  "android/CMakeLists.txt",
  "src/main/jni/CMakeLists.txt",
  "src/main/cpp/CMakeLists.txt",
  "android/src/main/jni/CMakeLists.txt",
  "android/src/main/cpp/CMakeLists.txt",
] as const;
const INSTALL_ENV = {
  CI: "true",
  COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
} as const;

function node24Version(name: string): readonly [number, number, number] {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(name);
  if (!match) return [0, 0, 0];
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareNode24Desc(left: string, right: string): number {
  const a = node24Version(left);
  const b = node24Version(right);
  return b[0] - a[0] || b[1] - a[1] || b[2] - a[2];
}

function node24CorepackCandidates(nodePath: string, includeEnvironment: boolean): string[] {
  const dir = NodePath.dirname(nodePath);
  const candidates = [
    NodePath.join(dir, "node_modules", "corepack", "dist", "corepack.js"),
    NodePath.join(dir, "..", "node_modules", "corepack", "dist", "corepack.js"),
  ];
  const homes = new Set<string>([NodePath.dirname(dir)]);
  if (includeEnvironment) {
    if (process.env.NVM_HOME) homes.add(process.env.NVM_HOME);
    if (process.env.APPDATA) homes.add(NodePath.join(process.env.APPDATA, "nvm"));
  }
  for (const home of homes) {
    let names: string[] = [];
    try {
      names = NodeFS.readdirSync(home);
    } catch {
      continue;
    }
    const installs = names.filter((name) => /^v?24\.\d+\.\d+/.test(name)).sort(compareNode24Desc);
    for (const name of installs) {
      candidates.push(NodePath.join(home, name, "node_modules", "corepack", "dist", "corepack.js"));
    }
  }
  return candidates;
}

export function resolveCorepackEntry(nodePath: string, includeEnvironment = true): string {
  for (const candidate of node24CorepackCandidates(nodePath, includeEnvironment)) {
    if (NodeFS.existsSync(candidate)) return candidate;
  }
  throw new Error(`Could not find corepack.js next to ${nodePath}`);
}

export interface ReleaseSpawn {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly shell: boolean;
}

export function corepackCommand(
  platform: string,
  args: ReadonlyArray<string>,
  entryPath?: string,
): ReleaseSpawn {
  if (platform !== "win32") return { command: "corepack", args: [...args], shell: false };
  if (entryPath) return { command: process.execPath, args: [entryPath, ...args], shell: false };
  return {
    command: process.execPath,
    args: [resolveCorepackEntry(process.execPath), ...args],
    shell: false,
  };
}

export function pnpmPinFromPackageJson(packageJson: string): string | undefined {
  try {
    const parsed = JSON.parse(packageJson) as { packageManager?: unknown };
    if (typeof parsed.packageManager !== "string") return undefined;
    return /^pnpm@(\d+\.\d+\.\d+)/.exec(parsed.packageManager)?.[1];
  } catch {
    return undefined;
  }
}

function readPnpmPin(worktreeDir: string): string | undefined {
  try {
    return pnpmPinFromPackageJson(
      NodeFS.readFileSync(NodePath.join(worktreeDir, "package.json"), "utf8"),
    );
  } catch {
    return undefined;
  }
}

function runnerAttemptId(): string | undefined {
  const value = process.env.T3_ANDROID_ATTEMPT_ID?.trim();
  return value && value.length > 0 ? value : undefined;
}

function errorText(error: unknown): string {
  if (typeof error === "object" && error !== null && "message" in error) {
    const message = error.message;
    if (typeof message === "string" && message.length > 0) return message;
  }
  return String(error);
}

function corepackEntryOrUndefined(
  nodePath: string,
  includeEnvironment: boolean,
): string | undefined {
  try {
    return resolveCorepackEntry(nodePath, includeEnvironment);
  } catch {
    // Node 26 does not ship corepack.js. A Windows .cmd on PATH still can.
    return undefined;
  }
}

function commandEnv(env: NodeJS.ProcessEnv | undefined): Record<string, string> {
  const source = env ?? INSTALL_ENV;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

export function releaseSkipReason(
  dryRun: boolean,
  stage: string,
): "dry-run" | "lock-busy" | undefined {
  if (stage === "lock-busy") return "lock-busy";
  if (dryRun) return "dry-run";
  return undefined;
}

export const resolveInstallSpawn = Effect.fn("resolveInstallSpawn")(function* (input: {
  readonly args: ReadonlyArray<string>;
  readonly worktreeDir: string;
  readonly nodePath?: string;
  readonly env?: NodeJS.ProcessEnv;
}) {
  const nodePath = input.nodePath ?? process.execPath;
  const entry = corepackEntryOrUndefined(nodePath, nodePath === process.execPath);
  if (entry !== undefined) {
    return {
      command: process.execPath,
      args: [entry, ...input.args],
      shell: false,
    } satisfies ReleaseSpawn;
  }
  const spawnOptions = input.env ? { env: input.env, extendEnv: false as const } : {};
  const corepack = yield* resolveSpawnCommand("corepack", input.args, spawnOptions);
  if (corepack.shell) return corepack;
  const pin = readPnpmPin(input.worktreeDir);
  if (pin === undefined) {
    return yield* new PipelineError({
      stage: "install",
      message: `Could not read the pnpm packageManager pin in ${input.worktreeDir}`,
    });
  }
  const versionSpawn = yield* resolveSpawnCommand("pnpm", ["--version"], spawnOptions);
  if (!versionSpawn.shell && versionSpawn.command === "pnpm") {
    return yield* new PipelineError({
      stage: "install",
      message: `Could not find corepack.js next to ${nodePath}, or corepack.cmd/pnpm.cmd on PATH`,
    });
  }
  const versionLog = NodePath.join(input.worktreeDir, "logs", "pnpm-version.log");
  const version = yield* Effect.promise(() =>
    runLoggedCommand({
      command: versionSpawn.command,
      args: [...versionSpawn.args],
      cwd: input.worktreeDir,
      shell: versionSpawn.shell,
      logPath: versionLog,
      timeoutMs: 30_000,
      env: commandEnv(input.env),
    }),
  );
  if (!version.exited || version.timedOut || version.code !== 0) {
    return yield* new PipelineError({
      stage: "install",
      message: `pnpm --version in ${input.worktreeDir} exited ${version.code ?? "without a code"}`,
    });
  }
  const actual = version.stdout.trim();
  if (actual !== pin) {
    return yield* new PipelineError({
      stage: "install",
      message: `pnpm ${actual} does not match the packageManager pin pnpm@${pin}`,
    });
  }
  const rest = input.args[0] === "pnpm" ? input.args.slice(1) : input.args;
  return yield* resolveSpawnCommand("pnpm", rest, spawnOptions);
});

function pathInside(root: string, target: string): boolean {
  const relative = NodePath.relative(NodePath.resolve(root), NodePath.resolve(target));
  return relative === "" || (!relative.startsWith("..") && !NodePath.isAbsolute(relative));
}

function collectSourceDirs(value: unknown, found: string[]): void {
  if (Array.isArray(value)) {
    for (const entry of value) collectSourceDirs(entry, found);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  for (const [key, entry] of Object.entries(value)) {
    if (key === "sourceDir" && typeof entry === "string") found.push(entry);
    else collectSourceDirs(entry, found);
  }
}

function resolveDependencyPath(dir: string) {
  try {
    return NodeFS.realpathSync.native(dir);
  } catch {
    return NodeFS.realpathSync(dir);
  }
}

export function assertWorktreeNativeDeps(worktreeDir: string): void {
  let root = NodePath.resolve(worktreeDir);
  try {
    root = resolveDependencyPath(worktreeDir);
  } catch {
    // A missing tree fails the package walk below.
  }
  const outside: string[] = [];
  const modulesDir = NodePath.join(root, "apps", "mobile", "node_modules");
  const consider = (packageDir: string) => {
    let real = packageDir;
    try {
      real = resolveDependencyPath(packageDir);
    } catch {
      return;
    }
    if (pathInside(root, real)) return;
    const hasCmake = CMAKE_RELATIVE_PATHS.some((relative) =>
      NodeFS.existsSync(NodePath.join(real, relative)),
    );
    if (hasCmake) outside.push(real);
  };
  const visitModules = (dir: string) => {
    let names: string[];
    try {
      names = NodeFS.readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (name === ".bin" || name === ".cache") continue;
      const full = NodePath.join(dir, name);
      if (name.startsWith("@")) {
        visitModules(full);
        continue;
      }
      consider(full);
    }
  };
  visitModules(modulesDir);
  const autolinking = NodePath.join(
    root,
    "apps",
    "mobile",
    "android",
    "build",
    "generated",
    "autolinking",
    "autolinking.json",
  );
  if (NodeFS.existsSync(autolinking)) {
    const sourceDirs: string[] = [];
    collectSourceDirs(JSON.parse(NodeFS.readFileSync(autolinking, "utf8")) as unknown, sourceDirs);
    for (const sourceDir of sourceDirs) {
      let resolved = NodePath.resolve(root, sourceDir);
      try {
        resolved = resolveDependencyPath(resolved);
      } catch {
        // A missing directory is still outside when its path leaves the worktree.
      }
      if (!pathInside(root, resolved)) outside.push(resolved);
    }
  }
  if (outside.length > 0) {
    throw new Error(
      `Native packages resolve outside the release worktree, so the build would write into another checkout: ${outside.join(", ")}`,
    );
  }
}

function releaseOwnedPath(worktreeDir: string): string {
  return `${worktreeDir}.owned`;
}

// pnpm junctions and CMake debug paths embed the checkout's absolute path.
// Keep the location stable under run.lock, but check out the source anew.
function canReuseReleasePath(dir: string, repoRoot: string, source: string) {
  try {
    NodeChildProcess.execFileSync(
      "git",
      ["cat-file", "-e", `${source}:apps/mobile/scripts/android-release-cache.gradle`],
      { cwd: repoRoot, windowsHide: true, stdio: "ignore" },
    );
    const entry = NodeFS.lstatSync(dir, { throwIfNoEntry: false });
    const marker = NodeFS.lstatSync(releaseOwnedPath(dir), { throwIfNoEntry: false });
    return (
      (!entry && !marker) ||
      ((!entry || entry.isDirectory()) &&
        marker?.isFile() === true &&
        /^[a-f0-9]{40}$/.test(NodeFS.readFileSync(releaseOwnedPath(dir), "utf8").trim()))
    );
  } catch {
    return false;
  }
}

function androidInstallKey(worktreeDir: string) {
  const inputs = NodeChildProcess.execFileSync(
    "git",
    [
      "ls-files",
      "--stage",
      "-z",
      "--",
      "package.json",
      "**/package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      ".npmrc",
      ".pnpmfile.*",
      "patches",
      "apps/mobile/deps",
      "apps/mobile/modules",
      ":(exclude).repos",
    ],
    { cwd: worktreeDir, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
  );
  return NodeCrypto.createHash("sha256")
    .update(JSON.stringify([worktreeDir, process.version, HostProcess.Architecture.defaultValue()]))
    .update(inputs)
    .digest("hex");
}

function withinInstallBudget(root: string) {
  const disk = NodeFS.statfsSync(root);
  if (disk.bavail * disk.bsize < 30 * 1024 ** 3) return false;
  let left = 3 * 1024 ** 3;
  const dirs = [root];
  for (const dir of dirs) {
    for (const file of NodeFS.readdirSync(dir, { withFileTypes: true })) {
      const full = NodePath.join(dir, file.name);
      if (file.isDirectory()) dirs.push(full);
      else if (file.isFile()) left -= NodeFS.lstatSync(full).size;
      if (left < 0) return false;
    }
  }
  return true;
}

// Only a completed JS-only run may seed the next frozen install. Gradle writes
// generated sources and build junctions inside the virtual store during an APK.
export function releaseInstallCache(
  worktreeDir: string,
  pendingTrash: string[],
  withinBudget = withinInstallBudget,
) {
  const saved = `${worktreeDir}.pnpm-v1`;
  const store = NodePath.join(worktreeDir, "node_modules", ".pnpm");
  const modules = NodePath.dirname(store);
  const parent = NodeFS.lstatSync(modules, { throwIfNoEntry: false });
  if (parent && !parent.isDirectory()) return;
  const marker = NodePath.join(saved, ".t3-install-key");
  const key = androidInstallKey(worktreeDir);
  const entry = NodeFS.lstatSync(saved, { throwIfNoEntry: false });
  if (entry) {
    if (!entry.isDirectory() || !NodeFS.lstatSync(marker, { throwIfNoEntry: false })?.isFile())
      return;
    const previous = NodeFS.readFileSync(marker, "utf8");
    if (!/^[a-f0-9]{64}$/.test(previous)) return;
    const fresh =
      DateTime.toEpochMillis(DateTime.nowUnsafe()) - NodeFS.statSync(marker).mtimeMs <
      14 * 24 * 60 * 60 * 1000;
    if (previous === key && fresh) {
      NodeFS.mkdirSync(modules, { recursive: true });
      NodeFS.renameSync(saved, store);
      NodeFS.unlinkSync(NodePath.join(store, ".t3-install-key"));
    } else {
      const trash = NodePath.join(
        NodePath.dirname(saved),
        `.trash-${process.pid}-${DateTime.toEpochMillis(DateTime.nowUnsafe())}-${NodeCrypto.randomBytes(4).toString("hex")}`,
      );
      NodeFS.renameSync(saved, trash);
      pendingTrash.push(trash);
    }
  }
  return () => {
    if (
      !NodeFS.lstatSync(modules).isDirectory() ||
      !NodeFS.lstatSync(store).isDirectory() ||
      !withinBudget(store)
    )
      return;
    NodeFS.writeFileSync(NodePath.join(store, ".t3-install-key"), key, { flag: "wx" });
    NodeFS.renameSync(store, saved);
  };
}

type GitWorktreeHold = "add" | "remove" | "prune";

function rmReleaseTree(dir: string): void {
  NodeFS.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

function gitWorktreeLog(logDir: string, name: string): string {
  return NodePath.join(logDir, `t3-android-git-${name}-${process.pid}.log`);
}

async function runGitWorktree(
  repoRoot: string,
  args: ReadonlyArray<string>,
  name: string,
  logDir: string,
  timeoutMs: number,
  onStillRunning?: (message: string) => void,
): Promise<{
  readonly code: number | null;
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly exited: boolean;
}> {
  const hold: GitWorktreeHold | undefined =
    name === "add" || name === "remove" || name === "prune" ? name : undefined;
  return runLoggedCommand({
    command: "git",
    args,
    cwd: repoRoot,
    logPath: gitWorktreeLog(logDir, name),
    timeoutMs,
    ...(hold !== undefined
      ? {
          waitForExit: true,
          stillRunningLabel: hold,
          ...(onStillRunning ? { onStillRunning } : {}),
        }
      : {}),
  });
}

export function worktreeCleanupDecision(input: {
  readonly renamed: boolean;
  readonly gitExited: boolean;
  readonly reusable: boolean;
}): "renamed" | "removed" | "pending" {
  if (!input.gitExited) return "pending";
  if (input.renamed && input.reusable) return "renamed";
  if (input.reusable) return "removed";
  return "pending";
}

function detachMarkerAndJunctions(worktreeDir: string): void {
  try {
    NodeFS.rmSync(NodePath.join(worktreeDir, RELEASE_WORKTREE_MARKER), { force: true });
  } catch {
    // The ready marker goes first. Ownership lives in the sibling .owned file.
  }
  try {
    unlinkReparsePoints(worktreeDir);
  } catch {
    // A junction that is still open is removed again after git reports the failure.
  }
}

function releaseLogDir(worktreeDir: string, logDir?: string): string {
  return logDir ?? NodePath.join(NodePath.dirname(worktreeDir), "logs");
}

export type WorktreePendingReason =
  | "present"
  | "registered"
  | "list-timeout"
  | "list-failed"
  | "prune-timeout"
  | "remove-timeout";

export function worktreePendingMessage(
  worktreeDir: string,
  reason: WorktreePendingReason | undefined,
): string {
  if (reason === "registered") {
    return `Release worktree ${worktreeDir} is still registered with git`;
  }
  if (reason === "list-failed") {
    return `Release worktree ${worktreeDir} could not be reused because git worktree list failed`;
  }
  if (reason === "list-timeout" || reason === "prune-timeout" || reason === "remove-timeout") {
    const command =
      reason === "list-timeout" ? "list" : reason === "prune-timeout" ? "prune" : "remove";
    return `Release worktree ${worktreeDir} could not be reused because git worktree ${command} timed out`;
  }
  return `Release worktree ${worktreeDir} is still in use`;
}

/** Only a uniquely renamed `.trash-*` directory may be removed after `run.lock` is released. */
export function pathsDeletedAfterLockRelease(
  cleanup: ReleaseWorktreeCleanup,
): ReadonlyArray<string> {
  if (cleanup.trashDir === undefined) return [];
  if (!NodePath.basename(cleanup.trashDir).startsWith(".trash-")) return [];
  return [cleanup.trashDir];
}

export async function worktreePathIsReusable(
  repoRoot: string,
  worktreeDir: string,
  logDir?: string,
): Promise<boolean> {
  const reuse = await describeWorktreeReuse(
    repoRoot,
    worktreeDir,
    releaseLogDir(worktreeDir, logDir),
  );
  return reuse.reusable;
}

async function describeWorktreeReuse(
  repoRoot: string,
  worktreeDir: string,
  logDir: string,
): Promise<
  { readonly reusable: true } | { readonly reusable: false; readonly reason: WorktreePendingReason }
> {
  if (NodeFS.existsSync(worktreeDir)) return { reusable: false, reason: "present" };
  const listed = await runGitWorktree(
    repoRoot,
    ["worktree", "list", "--porcelain"],
    "list",
    logDir,
    GIT_WORKTREE_QUERY_TIMEOUT_MS,
  );
  if (!listed.exited || listed.timedOut) return { reusable: false, reason: "list-timeout" };
  if (listed.code !== 0) return { reusable: false, reason: "list-failed" };
  const resolved = NodePath.resolve(worktreeDir).toLowerCase();
  const registered = listed.stdout.split(/\r?\n/).some((line) => {
    if (!line.startsWith("worktree ")) return false;
    return NodePath.resolve(line.slice("worktree ".length)).toLowerCase() === resolved;
  });
  if (registered) return { reusable: false, reason: "registered" };
  return { reusable: true };
}

function forgetOwnedFile(worktreeDir: string): void {
  if (NodeFS.existsSync(worktreeDir)) return;
  try {
    NodeFS.rmSync(releaseOwnedPath(worktreeDir), { force: true });
  } catch {
    // The next prune removes a sibling proof that outlived its directory.
  }
}

export type ReleaseWorktreeCleanup = {
  readonly status: "renamed" | "ready" | "pending";
  readonly trashDir?: string;
  readonly fallbackDir?: string;
  readonly pendingReason?: WorktreePendingReason;
};

function cleanupResult(
  status: ReleaseWorktreeCleanup["status"],
  extra?: {
    readonly trashDir?: string;
    readonly fallbackDir?: string;
    readonly pendingReason?: WorktreePendingReason;
  },
): ReleaseWorktreeCleanup {
  return {
    status,
    ...(extra?.trashDir !== undefined ? { trashDir: extra.trashDir } : {}),
    ...(extra?.fallbackDir !== undefined ? { fallbackDir: extra.fallbackDir } : {}),
    ...(extra?.pendingReason !== undefined ? { pendingReason: extra.pendingReason } : {}),
  };
}

async function reusableAfterGit(
  repoRoot: string,
  worktreeDir: string,
  logs: string,
  gitExited: boolean,
  renamed: boolean,
  gitCommand: "prune" | "remove",
  trashDir?: string,
  fallbackDir?: string,
): Promise<ReleaseWorktreeCleanup> {
  if (!gitExited) {
    const pendingReason: WorktreePendingReason = NodeFS.existsSync(worktreeDir)
      ? "present"
      : gitCommand === "prune"
        ? "prune-timeout"
        : "remove-timeout";
    return cleanupResult("pending", {
      ...(trashDir !== undefined ? { trashDir } : {}),
      pendingReason,
    });
  }
  const reuse = await describeWorktreeReuse(repoRoot, worktreeDir, logs);
  const decision = worktreeCleanupDecision({
    renamed,
    gitExited: true,
    reusable: reuse.reusable,
  });
  if (decision === "renamed" && trashDir !== undefined) {
    return cleanupResult("renamed", { trashDir });
  }
  if (decision === "removed") {
    forgetOwnedFile(worktreeDir);
    return cleanupResult("ready", trashDir !== undefined ? { trashDir } : undefined);
  }
  return cleanupResult("pending", {
    ...(trashDir !== undefined ? { trashDir } : {}),
    ...(fallbackDir !== undefined && NodeFS.existsSync(fallbackDir) ? { fallbackDir } : {}),
    pendingReason: reuse.reusable ? "present" : reuse.reason,
  });
}

export async function quarantineReleaseWorktree(
  repoRoot: string,
  worktreeDir: string,
  logDir?: string,
  onStillRunning?: (message: string) => void,
): Promise<ReleaseWorktreeCleanup> {
  const logs = releaseLogDir(worktreeDir, logDir);
  if (!NodeFS.existsSync(worktreeDir)) {
    const pruned = await runGitWorktree(
      repoRoot,
      ["worktree", "prune"],
      "prune",
      logs,
      GIT_WORKTREE_REMOVE_TIMEOUT_MS,
      onStillRunning,
    );
    return reusableAfterGit(
      repoRoot,
      worktreeDir,
      logs,
      pruned.exited && !pruned.timedOut,
      false,
      "prune",
    );
  }
  detachMarkerAndJunctions(worktreeDir);
  const trashDir = NodePath.join(
    NodePath.dirname(worktreeDir),
    `.trash-${process.pid}-${DateTime.toEpochMillis(DateTime.nowUnsafe())}-${NodeCrypto.randomBytes(4).toString("hex")}`,
  );
  try {
    NodeFS.renameSync(worktreeDir, trashDir);
  } catch {
    const removed = await runGitWorktree(
      repoRoot,
      ["worktree", "remove", "--force", "--force", worktreeDir],
      "remove",
      logs,
      GIT_WORKTREE_REMOVE_TIMEOUT_MS,
      onStillRunning,
    );
    return reusableAfterGit(
      repoRoot,
      worktreeDir,
      logs,
      removed.exited && !removed.timedOut,
      false,
      "remove",
      undefined,
      worktreeDir,
    );
  }
  forgetOwnedFile(worktreeDir);
  const pruned = await runGitWorktree(
    repoRoot,
    ["worktree", "prune"],
    "prune",
    logs,
    GIT_WORKTREE_REMOVE_TIMEOUT_MS,
    onStillRunning,
  );
  return reusableAfterGit(
    repoRoot,
    worktreeDir,
    logs,
    pruned.exited && !pruned.timedOut,
    true,
    "prune",
    trashDir,
  );
}

const DETACHED_TRASH_CLEANER_SCRIPT = [
  'const fs = require("node:fs");',
  'const path = require("node:path");',
  "for (let i = 0; i < process.argv.length - 1; i += 1) {",
  "  const dir = process.argv[i + 1];",
  '  if (!dir || !path.basename(dir).startsWith(".trash-")) continue;',
  "  let target = dir;",
  "  const owned = path.join(path.dirname(dir), `.trash-${process.pid}-${Date.now()}-${i.toString(16)}`);",
  "  try { fs.renameSync(dir, owned); target = owned; } catch {}",
  "  try { fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}",
  "}",
].join("\n");

export async function deleteQuarantinedReleaseWorktree(
  trashDir: string,
  _worktreeDir: string,
  options?: {
    readonly detach?: boolean;
    readonly extraTrashDirs?: ReadonlyArray<string>;
  },
): Promise<void> {
  if (options?.detach === true) {
    const targets = [...new Set([trashDir, ...(options.extraTrashDirs ?? [])])].filter((dir) =>
      RELEASE_TRASH_NAME.test(NodePath.basename(dir)),
    );
    if (targets.length === 0) return;
    try {
      const child = NodeChildProcess.spawn(
        process.execPath,
        ["-e", DETACHED_TRASH_CLEANER_SCRIPT, "--", ...targets],
        {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        },
      );
      child.unref();
    } catch {
      // Leftover .trash-* directories are reclaimed on the next run.
    }
    return;
  }
  try {
    rmReleaseTree(trashDir);
  } catch {
    // EPERM while deleting the trash dir must not turn a finished release into exit 1.
  }
}

export async function removeReleaseWorktree(repoRoot: string, worktreeDir: string): Promise<void> {
  const cleanup = await quarantineReleaseWorktree(repoRoot, worktreeDir);
  if (cleanup.trashDir !== undefined) {
    await deleteQuarantinedReleaseWorktree(cleanup.trashDir, worktreeDir);
  }
  if (cleanup.fallbackDir !== undefined) {
    try {
      rmReleaseTree(cleanup.fallbackDir);
    } catch {
      // The caller reports the path when it is still there.
    }
  }
  if (NodeFS.existsSync(worktreeDir)) {
    throw new Error(worktreePendingMessage(worktreeDir, cleanup.pendingReason ?? "present"));
  }
}

function trashHolderIsLive(name: string): boolean {
  const match = RELEASE_TRASH_NAME.exec(name);
  const pid = Number(match?.[1]);
  const createdMs = Number(match?.[2]);
  if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isSafeInteger(createdMs)) return false;
  if (!isProcessAlive(pid)) return false;
  const createdIso = DateTime.formatIso(DateTime.makeUnsafe(createdMs));
  if (lockStampPredatesBoot(createdIso)) return false;
  return !processStartedAfter(pid, createdIso);
}

export async function pruneOtherReleaseWorktrees(
  repoRoot: string,
  worktreeRoot: string,
  keepDir: string,
  logPath: string,
  pendingTrash: string[] = [],
  deferredDeletes?: string[],
  onStillRunning?: (message: string) => void,
): Promise<void> {
  let names: string[];
  try {
    names = NodeFS.readdirSync(worktreeRoot);
  } catch {
    return;
  }
  const keep = NodePath.resolve(keepDir);
  const removed: string[] = [];
  for (const name of names) {
    const full = NodePath.join(worktreeRoot, name);
    if (RELEASE_TRASH_NAME.test(name)) {
      if (trashHolderIsLive(name)) continue;
      if (deferredDeletes) {
        deferredDeletes.push(full);
        continue;
      }
      try {
        rmReleaseTree(full);
      } catch {
        // A trash dir still open is removed on the next prune.
      }
      if (!NodeFS.existsSync(full)) removed.push(full);
      continue;
    }
    if (/^[0-9a-f]{10}\.owned$/.test(name)) {
      const shaDir = NodePath.join(worktreeRoot, name.slice(0, -".owned".length));
      if (!NodeFS.existsSync(shaDir)) {
        try {
          NodeFS.rmSync(full, { force: true });
        } catch {
          // The proof file is retried with the next prune.
        }
      }
      continue;
    }
    if (!RELEASE_WORKTREE_NAME.test(name)) continue;
    if (NodePath.resolve(full) === keep) continue;
    const owned =
      NodeFS.existsSync(NodePath.join(full, ".git")) ||
      NodeFS.existsSync(NodePath.join(full, RELEASE_WORKTREE_MARKER)) ||
      NodeFS.existsSync(NodePath.join(full, RELEASE_WORKTREE_OWNED)) ||
      NodeFS.existsSync(releaseOwnedPath(full));
    if (!owned) continue;
    const cleanup = await quarantineReleaseWorktree(
      repoRoot,
      full,
      NodePath.dirname(logPath),
      onStillRunning,
    );
    for (const dir of pathsDeletedAfterLockRelease(cleanup)) pendingTrash.push(dir);
    if (cleanup.fallbackDir !== undefined) {
      try {
        rmReleaseTree(cleanup.fallbackDir);
      } catch {
        // A canonical path is removed only while the release lock is held.
      }
    }
    if (!NodeFS.existsSync(full)) removed.push(full);
  }
  if (removed.length === 0) return;
  const line = `pruned ${removed.length} release worktrees:\n${removed.join("\n")}\n`;
  try {
    NodeFS.mkdirSync(NodePath.dirname(logPath), { recursive: true });
    NodeFS.appendFileSync(logPath, line);
  } catch {
    // The prune already happened. Losing the log line must not abort the release.
  }
}

function pruneOldFiles(dir: string): void {
  let names: string[];
  try {
    names = NodeFS.readdirSync(dir);
  } catch {
    return;
  }
  const cutoff = DateTime.toEpochMillis(DateTime.nowUnsafe()) - 14 * 24 * 60 * 60 * 1000;
  for (const name of names) {
    const full = NodePath.join(dir, name);
    try {
      if (NodeFS.statSync(full).mtimeMs < cutoff) NodeFS.rmSync(full, { force: true });
    } catch {
      // A log still open for the current build stays.
    }
  }
}

export function resolveVariantUpdateKeyPath(variant: PersonalAndroidVariant): string {
  const envKey =
    variant === "lite"
      ? process.env.T3CODE_LITE_UPDATE_KEY?.trim()
      : process.env.T3CODE_PLUS_UPDATE_KEY?.trim();
  if (envKey) return envKey;
  // The Plus key was minted with the expo-updates keys/ layout; Lite's sits flat.
  const keyFile =
    variant === "lite"
      ? "t3code-lite/expo-updates/private-key.pem"
      : "t3code-plus/expo-updates/keys/private-key.pem";
  return `${NodeOS.homedir()}/.t3/signing/${keyFile}`;
}

export interface EscalationPayload {
  readonly sourceSha: string;
  readonly stage: string;
  readonly message: string;
  readonly logTail?: string;
}

const SILENT_RETRY_STAGES = new Set([
  "worktree",
  "resolve-main",
  "unexpected",
  "install",
  "native-deps",
]);

function isSilentRetryStage(stage: string): boolean {
  return (
    SILENT_RETRY_STAGES.has(stage) ||
    stage.startsWith("version-alloc:") ||
    stage.startsWith("enqueue:") ||
    stage.startsWith("measure:") ||
    stage.startsWith("measure-apk:") ||
    stage.startsWith("build-apk:") ||
    stage.startsWith("pack-ota:")
  );
}

export function releaseFailureDisposition(input: {
  readonly attempt: number;
  readonly stage: string;
  readonly repairThreadId?: string;
}): "retry-silently" | "repair-quietly" | "alert-owner" {
  if (input.attempt < 2 && isSilentRetryStage(input.stage)) return "retry-silently";
  if (input.repairThreadId !== undefined && input.repairThreadId.trim().length > 0) {
    return "repair-quietly";
  }
  return "alert-owner";
}

const VERSION_FLOOR_PATTERNS = {
  lite: /APP_VARIANT === "lite"\s*\?\s*\{[^}]*versionCode:\s*(?:resolvePersonalAndroidVersionCode\()?\s*(\d+)/,
  plus: /isPlusVariant\s*\?\s*\{[^}]*versionCode:\s*(?:resolvePersonalAndroidVersionCode\()?\s*(\d+)/,
} as const;

export function readCommittedAndroidVersionFloor(
  appConfigSource: string,
  variant: PersonalAndroidVariant,
): number | undefined {
  const match = VERSION_FLOOR_PATTERNS[variant].exec(appConfigSource);
  if (match?.[1] === undefined) return undefined;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

export function redactOwnerAlertText(
  text: string,
  profile = process.env.USERPROFILE ?? "",
): string {
  const escaped = profile.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const withoutProfile = escaped ? text.replace(new RegExp(escaped, "gi"), "~") : text;
  return withoutProfile
    .replace(
      /(?:~[\\/]|[A-Za-z]:[\\/]|\/)(?:[^\\/\s"'<>|:]+[\\/])*[^\\/\s"'<>|:]+/g,
      (match) => (match.startsWith("~") ? "~/" : "") + match.split(/[\\/]/).pop(),
    )
    .slice(0, 300);
}

function ownerAlertText(payload: EscalationPayload, recordPath: string): string {
  const packageName =
    [
      ...(/:plus\b/.test(payload.stage) ? ["com.t3tools.t3code"] : []),
      ...(/:lite\b/.test(payload.stage) ? ["local.t3.lite"] : []),
    ].join(" and ") || "unknown";
  return [
    "בניית האנדרואיד נכשלה.",
    `SHA: ${payload.sourceSha.slice(0, 10)}`,
    `Package: ${packageName} (build stage: ${payload.stage})`,
    "versionCode: unknown; artifact: not available",
    "Outcome: the Android release build did not complete.",
    "Action: inspect the failure record and resolve the build error.",
    `שלב: ${payload.stage}`,
    `שגיאה: ${redactOwnerAlertText(payload.message)}`,
    `רשומה: ${NodePath.basename(recordPath)}`,
    ...(payload.logTail
      ? ["", "זנב הלוג:", "```", redactOwnerAlertText(payload.logTail), "```"]
      : []),
  ].join("\n");
}

function repairRequestText(
  payload: EscalationPayload,
  recordPath: string,
  ownerThreadId: string | undefined,
): string {
  const owner = ownerThreadId?.trim();
  return [
    "Internal Android release repair. Do not message Elias when you fix this, and do not report success.",
    owner
      ? `Message thread ${owner} only if you cannot fix it. One short alert: SHA, stage, and what is still broken.`
      : "If you cannot fix it, stop after the local failure record. Do not send a success note.",
    `SHA: ${payload.sourceSha}`,
    `Stage: ${payload.stage}`,
    `Error: ${payload.message}`,
    `Failure record: ${recordPath}`,
    ...(payload.logTail ? ["", "Log tail:", "```", payload.logTail, "```"] : []),
  ].join("\n");
}

const decodeQueuedAlert = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.String,
      target: Schema.String,
      text: Schema.String,
      ownerText: Schema.optional(Schema.String),
      createdAt: Schema.Number,
    }),
  ),
);
const postAlertWebhook = Effect.fn("postAlertWebhook")(function* (
  url: string,
  episodeId: string,
  body: string,
  doFetch: typeof fetch,
) {
  const response = yield* Effect.tryPromise({
    try: () =>
      doFetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "Idempotency-Key": episodeId },
        body,
        signal: AbortSignal.timeout(15_000),
      }),
    catch: (error) => new PipelineError({ stage: "escalation", message: String(error) }),
  }).pipe(Effect.option);
  return Option.isSome(response) && response.value.ok;
});

export const retryUnacknowledgedAlerts = Effect.fn("retryUnacknowledgedAlerts")(
  function* (options: {
    stateDir: string;
    observations: string;
    owner: string;
    repair?: string | undefined;
    webhook?: string | undefined;
    mcpCallCommand?: string;
    fetchImpl?: typeof fetch;
  }) {
    const fs = yield* FileSystem.FileSystem,
      path = yield* Path.Path;
    const folder = path.join(options.stateDir, "alerts");
    if (!(yield* fs.exists(folder))) return;
    const ack = yield* fs
      .readFileString(path.join(path.dirname(options.observations), "acknowledged-alerts.json"))
      .pipe(
        Effect.flatMap(decodeAcknowledgedAlerts),
        Effect.orElseSucceed(() => [] as string[]),
      );
    const now = yield* Clock.currentTimeMillis;
    for (const name of yield* fs.readDirectory(folder)) {
      if (
        !/^[a-f0-9]{12}-[0-9]+-(terminal|advisory)-[a-f0-9]{8}\.json$/.test(name) ||
        ack.includes(name)
      )
        continue;
      const file = path.join(folder, name);
      const e = yield* fs
        .readFileString(file)
        .pipe(Effect.flatMap(decodeQueuedAlert), Effect.option);
      if (Option.isNone(e)) continue;
      let envelope = e.value;
      if (
        now - envelope.createdAt < 120_000 ||
        (envelope.target !== options.owner && envelope.target !== options.repair) ||
        !envelope.id.endsWith(":" + name)
      )
        continue;
      const sent = yield* callAcpMcpTool(
        "t3_thread_send",
        {
          threadId: envelope.target,
          message: envelope.text,
          mode: "queue",
          clientRequestId: envelope.id,
        },
        options.mcpCallCommand,
      ).pipe(Effect.result);
      let accepted = sent._tag === "Success";
      if (
        sent._tag === "Failure" &&
        envelope.target === options.repair &&
        options.owner &&
        /thread.*(not found|missing|archived)|(?:not found|missing|archived).*thread/i.test(
          String(sent.failure),
        )
      ) {
        const ownerText =
          envelope.ownerText ??
          "Android release: repair thread is missing or archived, so the repair request could not be delivered.\nPackage: unknown; versionCode: unknown; artifact: unknown.\nOutcome: automatic repair could not be requested.\nAction: inspect the failure details below and repair the release.\n" +
            envelope.text
              .split("\n")
              .slice(2)
              .map((line) =>
                line.startsWith("Failure record: ")
                  ? "Failure record: " + path.basename(line.slice(16))
                  : line.slice(0, 300),
              )
              .join("\n")
              .slice(0, 600);
        envelope = { ...envelope, target: options.owner, text: ownerText };
        yield* Effect.acquireUseRelease(
          Effect.tryPromise({
            try: () =>
              acquireServiceSelectionLock(
                path.join(path.dirname(options.observations), "alert-locks", name),
              ),
            catch: (error) => new PipelineError({ stage: "escalation", message: String(error) }),
          }),
          () =>
            Effect.gen(function* () {
              const tempAlert = `${file}.${process.pid}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`;
              yield* fs.writeFileString(tempAlert, yield* encodeJson(envelope));
              yield* Effect.tryPromise({
                try: () => renameReplacing(tempAlert, file, { removeSourceOnError: true }),
                catch: (error) =>
                  new PipelineError({ stage: "escalation", message: errorText(error) }),
              });
            }),
          (release) =>
            Effect.sync(release).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Android release alert lock cleanup failed", { cause }),
              ),
            ),
        );
        accepted = Option.isSome(
          yield* callAcpMcpTool(
            "t3_thread_send",
            {
              threadId: options.owner,
              message: ownerText,
              mode: "queue",
              clientRequestId: envelope.id,
            },
            options.mcpCallCommand,
          ).pipe(Effect.option),
        );
      }
      if (
        accepted ||
        (options.webhook &&
          (yield* postAlertWebhook(
            options.webhook,
            envelope.id,
            yield* encodeJson({
              event: "android_release_failed",
              episodeId: envelope.id,
              target: envelope.target,
              messageText: envelope.text,
              recordPath: path.join(options.stateDir, "failures", name),
            }),
            options.fetchImpl ?? fetch,
          )))
      )
        yield* fs.remove(file, { force: true });
    }
  },
);

export const escalateReleaseFailure = Effect.fn("escalateReleaseFailure")(function* (options: {
  readonly stateDir: string;
  readonly payload: EscalationPayload;
  readonly webhookUrl?: string;
  readonly threadId?: string;
  readonly repairThreadId?: string;
  readonly notify?: "owner" | "repair";
  readonly terminal?: boolean;
  readonly attemptId?: string;
  readonly mcpCallCommand?: string;
  readonly fetchImpl?: typeof fetch;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const now = DateTime.formatIso(yield* DateTime.now);
  const stamp = yield* Clock.currentTimeMillis;
  const failuresDir = path.join(options.stateDir, "failures");
  yield* fs.makeDirectory(failuresDir, { recursive: true });
  const kind = options.terminal === false ? "advisory" : "terminal";
  const recordPath = path.join(
    failuresDir,
    `${options.payload.sourceSha.slice(0, 12)}-${stamp}-${kind}-${NodeCrypto.randomBytes(4).toString("hex")}.json`,
  );
  const suppliedAttemptId = options.attemptId?.trim();
  const attemptId =
    suppliedAttemptId && suppliedAttemptId.length > 0 ? suppliedAttemptId : runnerAttemptId();
  const record = {
    ...options.payload,
    recordedAt: now,
    ...(attemptId ? { attemptId } : {}),
    ...(options.terminal === false ? { terminal: false } : {}),
  };
  const body = `${yield* encodeJson(record)}\n`;
  const tempPath = `${recordPath}.${process.pid}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`;
  yield* fs.writeFileString(tempPath, body);
  yield* Effect.tryPromise({
    try: () => renameReplacing(tempPath, recordPath, { removeSourceOnError: true }),
    catch: (error) => new PipelineError({ stage: "escalation", message: errorText(error) }),
  });

  const alertText = ownerAlertText(options.payload, recordPath);
  const notify = options.notify ?? "owner";
  const repairThreadId = options.repairThreadId?.trim();

  const observationFile = yield* Config.option(
    Config.String("T3_ANDROID_RELEASE_OBSERVATIONS"),
  ).pipe(
    Effect.mapError(
      (error) => new PipelineError({ stage: "configuration", message: String(error) }),
    ),
  );
  const target = notify === "repair" && repairThreadId ? repairThreadId : options.threadId;
  const episode = path.basename(recordPath);
  const episodeId =
    "server:android-release-alert:build:" +
    options.payload.sourceSha +
    ":" +
    options.payload.stage +
    ":" +
    episode;
  const queueAlert = Effect.gen(function* () {
    if (!target) return { escalated: false, channel: "local-only" as const, recordPath };
    const folder = path.join(options.stateDir, "alerts");
    yield* fs.makeDirectory(folder, { recursive: true });

    const envelope = {
      id: episodeId,
      createdAt: stamp,
      target,
      ownerText: alertText,
      text:
        notify === "repair" && repairThreadId
          ? repairRequestText(options.payload, recordPath, options.threadId)
          : alertText,
    };
    const file = path.join(folder, episode);
    const tempAlert = `${file}.${process.pid}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`;
    yield* fs.writeFileString(tempAlert, yield* encodeJson(envelope));
    yield* Effect.tryPromise({
      try: () => renameReplacing(tempAlert, file, { removeSourceOnError: true }),
      catch: (error) => new PipelineError({ stage: "escalation", message: errorText(error) }),
    });
    yield* Console.error("Android release alert queued for server delivery", {
      target,
      recordPath,
    });
    return { escalated: true, channel: "outbox" as const, recordPath };
  });
  const queued = Option.isSome(observationFile) ? yield* queueAlert : undefined;
  const markAccepted =
    queued && target
      ? fs
          .remove(path.join(options.stateDir, "alerts", episode), { force: true })
          .pipe(Effect.ignore)
      : Effect.void;
  if (Option.isSome(observationFile)) {
    const status = yield* fs
      .readFileString(path.join(path.dirname(observationFile.value), "alert-consumer.json"))
      .pipe(Effect.flatMap(decodeAlertConsumer), Effect.option);
    if (
      target &&
      Option.isSome(status) &&
      status.value.targets.includes(target) &&
      stamp - status.value.at < 120_000
    )
      return queued!;
    yield* Console.error(
      "Android release alert consumer unavailable for target; trying configured fallback",
      { target, recordPath },
    );
  }
  if (notify === "repair" && repairThreadId) {
    const sent = yield* callAcpMcpTool(
      "t3_thread_send",
      {
        threadId: repairThreadId,
        message: repairRequestText(options.payload, recordPath, options.threadId),
        mode: "queue",
        clientRequestId: Option.isSome(observationFile)
          ? episodeId
          : `android-release-repair:${options.payload.sourceSha}:${options.payload.stage}`,
      },
      options.mcpCallCommand,
    ).pipe(Effect.option);
    if (Option.isSome(sent)) {
      yield* markAccepted;
      return { escalated: true, channel: "repair-thread" as const, recordPath };
    }
  }

  if (options.threadId && notify === "owner") {
    const sent = yield* callAcpMcpTool(
      "t3_thread_send",
      {
        threadId: options.threadId,
        message: alertText,
        mode: "queue",
        clientRequestId: Option.isSome(observationFile)
          ? episodeId
          : `android-release-failure:${options.payload.sourceSha}:${options.payload.stage}`,
      },
      options.mcpCallCommand,
    ).pipe(Effect.option);
    if (Option.isSome(sent)) {
      yield* markAccepted;
      return { escalated: true, channel: "t3_thread_send" as const, recordPath };
    }
  }

  if (options.webhookUrl) {
    const doFetch = options.fetchImpl ?? fetch;
    const webhookBody = yield* encodeJson({
      event: "android_release_failed",
      episodeId,
      target,
      ...record,
      messageText:
        notify === "repair" && repairThreadId
          ? repairRequestText(options.payload, recordPath, options.threadId)
          : alertText,
    });
    if (yield* postAlertWebhook(options.webhookUrl, episodeId, webhookBody, doFetch)) {
      yield* markAccepted;
      return { escalated: true, channel: "webhook" as const, recordPath };
    }
  }

  if (options.threadId && notify === "repair") {
    const sent = yield* callAcpMcpTool(
      "t3_thread_send",
      {
        threadId: options.threadId,
        message: alertText,
        mode: "queue",
        clientRequestId: Option.isSome(observationFile)
          ? episodeId
          : `android-release-failure:${options.payload.sourceSha}:${options.payload.stage}`,
      },
      options.mcpCallCommand,
    ).pipe(Effect.option);
    if (Option.isSome(sent)) {
      yield* markAccepted;
      return { escalated: true, channel: "t3_thread_send" as const, recordPath };
    }
  }

  if (queued) return queued;
  return { escalated: false, channel: "local-record-only" as const, recordPath };
});

export function stageTimeoutMs(stage: string): number {
  // The Legion also runs renders and voice jobs; a contended Plus build needs well over 45 minutes.
  if (stage.startsWith("build-apk")) return 90 * 60 * 1000;
  if (stage.startsWith("pack-ota")) return 45 * 60 * 1000;
  // It measures both apps, and each gets ten minutes.
  if (stage === "planner") return 30 * 60 * 1000;
  if (stage === "install") return 15 * 60 * 1000;
  return 5 * 60 * 1000;
}

function readLogTail(filePath: string, stdout: string): string {
  let fd: number | undefined;
  try {
    fd = NodeFS.openSync(filePath, "r");
    const size = NodeFS.fstatSync(fd).size;
    const bytes = Math.min(size, MAX_LOG_TAIL_CHARS * 4);
    const buffer = Buffer.alloc(bytes);
    if (bytes > 0) NodeFS.readSync(fd, buffer, 0, bytes, size - bytes);
    return buffer.toString("utf8").slice(-MAX_LOG_TAIL_CHARS);
  } catch {
    return stdout.slice(-MAX_LOG_TAIL_CHARS);
  } finally {
    if (fd !== undefined) NodeFS.closeSync(fd);
  }
}

export function runLoggedCommand(input: {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd?: string;
  readonly env?: Record<string, string>;
  readonly logPath: string;
  readonly timeoutMs: number;
  readonly shell?: boolean;
  readonly waitForExit?: boolean;
  readonly stillRunningLabel?: GitWorktreeHold;
  readonly onStillRunning?: (message: string) => void;
  readonly stopProcess?: (pid: number) => Promise<boolean>;
  readonly timeoutGraceMs?: number;
}): Promise<{
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly logTail: string;
  readonly timedOut: boolean;
  readonly pid: number | undefined;
  readonly exited: boolean;
}> {
  NodeFS.mkdirSync(NodePath.dirname(input.logPath), { recursive: true });
  return new Promise((resolve) => {
    let child: NodeChildProcess.ChildProcess;
    try {
      child = NodeChildProcess.spawn(input.command, input.args, {
        ...(input.cwd ? { cwd: input.cwd } : {}),
        env: { ...process.env, ...input.env },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        shell: input.shell === true,
      });
    } catch (error) {
      const message = errorText(error);
      try {
        NodeFS.appendFileSync(input.logPath, message);
      } catch {
        // The returned log tail still carries the spawn error.
      }
      resolve({
        code: 1,
        signal: null,
        stdout: "",
        logTail: message.slice(-MAX_LOG_TAIL_CHARS),
        timedOut: false,
        pid: undefined,
        exited: true,
      });
      return;
    }
    const chunks = MutableList.make<string>();
    let captured = 0;
    let logFd: number | undefined;
    let timedOut = false;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const decoder = new TextDecoder("utf8");
    const append = (chunk: Buffer | string) => {
      if (settled) return;
      try {
        logFd ??= NodeFS.openSync(input.logPath, "a");
        NodeFS.appendFileSync(logFd, chunk);
      } catch {
        // Losing a log chunk must not hang the stage.
      }
    };
    const takeStdout = (text: string) => {
      if (!text) return;
      MutableList.append(chunks, text);
      captured += text.length;
      while (captured > MAX_CAPTURED_STDOUT_CHARS) {
        const first = MutableList.take(chunks);
        if (first === MutableList.Empty) break;
        const drop = Math.min(first.length, captured - MAX_CAPTURED_STDOUT_CHARS);
        if (drop < first.length) MutableList.prepend(chunks, first.slice(drop));
        captured -= drop;
      }
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      takeStdout(decoder.decode(chunk, { stream: true }));
      append(chunk);
    });
    child.stderr?.on("data", append);
    const releasePipes = () => {
      child.stdout?.destroy();
      child.stderr?.destroy();
      (child.stdout as unknown as { unref(): void } | null)?.unref();
      (child.stderr as unknown as { unref(): void } | null)?.unref();
    };
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      if (killTimer !== undefined) clearTimeout(killTimer);
      if (graceTimer !== undefined) clearTimeout(graceTimer);
      takeStdout(decoder.decode());
      releasePipes();
      if (logFd !== undefined) {
        try {
          NodeFS.closeSync(logFd);
        } catch {
          // A log failure must not hang the stage.
        }
      }
      const stdout = MutableList.takeAll(chunks).join("");
      const pid = child.pid;
      setImmediate(() => {
        resolve({
          code,
          signal,
          stdout,
          logTail: readLogTail(input.logPath, stdout),
          timedOut,
          pid,
          exited: pid === undefined || !isProcessAlive(pid),
        });
      });
    };
    timer = setTimeout(() => {
      if (settled) return;
      if (input.waitForExit === true) {
        const seconds = Math.round(input.timeoutMs / 1000);
        const pidText = child.pid === undefined ? "unknown" : String(child.pid);
        const op = input.stillRunningLabel ?? "command";
        const line = `git worktree ${op} still running after ${seconds}s, pid ${pidText}; holding run.lock`;
        append(`${line}\n`);
        input.onStillRunning?.(line);
        return;
      }
      timedOut = true;
      const graceMs = input.timeoutGraceMs ?? 15_000;
      if (child.pid === undefined) {
        finish(null, null);
        return;
      }
      // oxlint-disable-next-line effecttsgo/global-timers -- The finish timer starts with the timeout, not after stop resolves.
      killTimer = setTimeout(() => finish(null, null), graceMs);
      const stop = input.stopProcess ?? killProcessTree;
      void waitForBoolean(stop(child.pid), CANCEL_WAIT_MS);
    }, input.timeoutMs);
    child.on("error", (error) => {
      append(errorText(error));
      finish(1, null);
    });
    // 'exit' fires when the process ends. 'close' waits for stdout EOF, which a
    // grandchild holding the inherited pipe never sends. Windows can also deliver
    // exit before the last chunk, so wait briefly for close and then drop the pipes.
    child.on("exit", (code, signal) => {
      if (!timedOut && timer !== undefined) clearTimeout(timer);
      graceTimer = setTimeout(() => finish(code, signal), 1_500);
    });
    child.on("close", (code, signal) => {
      finish(code, signal);
    });
  });
}

const runCommandCapture = Effect.fn("runCommandCapture")(function* (
  stage: string,
  command: string,
  args: ReadonlyArray<string>,
  options?: {
    readonly cwd?: string;
    readonly env?: Record<string, string>;
    readonly logPath?: string;
    readonly timeoutMs?: number;
    readonly shell?: boolean;
    readonly holdUntilExit?: GitWorktreeHold;
    readonly onStillRunning?: (message: string) => void;
  },
) {
  const logPath = options?.logPath ?? NodePath.join(NodeOS.tmpdir(), `t3-android-${stage}.log`);
  const timeoutMs = options?.timeoutMs ?? stageTimeoutMs(stage);
  const result = yield* Effect.tryPromise({
    try: () =>
      runLoggedCommand({
        command,
        args,
        ...(options?.cwd ? { cwd: options.cwd } : {}),
        ...(options?.env ? { env: options.env } : {}),
        ...(options?.shell ? { shell: true } : {}),
        ...(options?.holdUntilExit
          ? {
              waitForExit: true,
              stillRunningLabel: options.holdUntilExit,
              ...(options.onStillRunning ? { onStillRunning: options.onStillRunning } : {}),
            }
          : {}),
        logPath,
        timeoutMs,
      }),
    catch: (error) =>
      new PipelineError({
        stage,
        message: `${command} failed to start`,
        logTail: errorText(error).slice(-MAX_LOG_TAIL_CHARS),
      }),
  });
  if (result.timedOut || result.code !== 0) {
    return yield* new PipelineError({
      stage,
      message: result.timedOut
        ? `${command} timed out after ${timeoutMs}ms`
        : `${command} ${args.join(" ")} failed`,
      logTail: result.logTail,
    });
  }
  return result.stdout;
});

interface ReleaseDirectories {
  readonly stateDir: string;
  readonly releasesDir: string;
}

const readReleaseRecord = Effect.fn("readReleaseRecord")(function* (
  { releasesDir }: ReleaseDirectories,
  { sourceSha, variant }: Pick<DeliveryItem, "sourceSha" | "variant">,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fs
    .readFileString(path.join(releasesDir, `${sourceSha}-${variant}.json`))
    .pipe(Effect.flatMap(decodeReleaseRecord));
});

/** What an attempt that was cut off, or that failed for the other app, already sent. */
const sentBefore = Effect.fn("sentBefore")(
  function* (directories: ReleaseDirectories, job: ReleasePlanJob) {
    const { items } = yield* getDeliveryQueueStatus(directories.stateDir);
    const item = items.findLast((entry) => entry.variant === job.variant);
    if (item?.jobId !== job.jobId || item.kind !== job.action || item.state === "failed")
      return undefined;
    if ((yield* sha256File(item.artifactPath)) !== item.artifactSha256) return undefined;
    return yield* readReleaseRecord(directories, item);
  },
  Effect.orElseSucceed(() => undefined),
);

const repeatsNewestRelease = Effect.fn("repeatsNewestRelease")(
  function* (
    directories: ReleaseDirectories,
    { variant, releaseRecord, deliveryItem }: StagedReleaseJob,
  ) {
    const newest = yield* newestRelease(directories.stateDir, {
      variant,
      sourceSha: deliveryItem.sourceSha,
      installed: {
        runtime: deliveryItem.runtimeVersion,
        updateCertificate: deliveryItem.updateCertificate,
      },
    });
    if (!newest?.live || newest.item.kind !== "ota") return false;
    const { contentHash } = yield* readReleaseRecord(directories, newest.item);
    return contentHash !== undefined && contentHash === releaseRecord.contentHash;
  },
  Effect.orElseSucceed(() => false),
);

const publishRelease = Effect.fn("publishRelease")(
  function* (
    { stateDir, releasesDir }: ReleaseDirectories,
    { variant, releaseRecord, deliveryItem }: StagedReleaseJob,
  ) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(releasesDir, { recursive: true });
    const target = path.join(releasesDir, `${deliveryItem.sourceSha}-${variant}.json`);
    const temp = `${target}.${process.pid}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`;
    yield* fs.writeFileString(temp, `${yield* encodeJson(releaseRecord)}\n`);
    yield* Effect.tryPromise({
      try: () => renameReplacing(temp, target, { removeSourceOnError: true }),
      catch: errorText,
    });
    yield* enqueueDeliveryItems(stateDir, [deliveryItem]);
  },
  (effect, _directories, { variant }) =>
    effect.pipe(
      Effect.mapError(
        (error) => new PipelineError({ stage: `enqueue:${variant}`, message: errorText(error) }),
      ),
    ),
);

function joinFailures(failures: ReadonlyArray<PipelineError>): PipelineError | undefined {
  if (failures.length < 2) return failures[0];
  return new PipelineError({
    stage: failures.map((failure) => failure.stage).join(" and "),
    message: failures.map((failure) => `${failure.stage}: ${failure.message}`).join("; "),
    logTail: failures.map((failure) => `${failure.stage}:\n${failure.logTail ?? ""}`).join("\n"),
  });
}

type BuildProgressStage =
  | "starting"
  | "lock"
  | "worktree"
  | "install"
  | "planner"
  | "building"
  | "delivering"
  | "done"
  | "failed";

type BuildProgressJobStatus =
  | "queued"
  | "waiting-turn"
  | "building"
  | "verifying"
  | "published"
  | "skipped"
  | "failed";

interface BuildProgressJob {
  readonly variant: PersonalAndroidVariant;
  readonly action: "apk" | "ota" | "skip" | "fail";
  readonly status: BuildProgressJobStatus;
  readonly versionCode?: number | undefined;
  readonly reason?: string | undefined;
  readonly summary?: string | undefined;
  readonly startedAt?: number | undefined;
  readonly finishedAt?: number | undefined;
  readonly logFile?: string | undefined;
}

interface BuildProgressHeavyQueue {
  readonly state: "waiting" | "running";
  readonly label: string;
  readonly since: number;
  readonly waitingForMemory?: boolean | undefined;
  readonly aheadCount?: number | undefined;
  readonly running?:
    | ReadonlyArray<{
        readonly kind: string;
        readonly label: string;
        readonly minutes: number;
      }>
    | undefined;
}

export interface BuildProgressSnapshot {
  readonly version: 1;
  readonly state: "running" | "completed" | "failed" | "skipped";
  readonly sourceSha: string;
  readonly commitSubject?: string | undefined;
  readonly pid: number;
  readonly attemptId?: string | undefined;
  readonly attempt: number;
  readonly stage: BuildProgressStage;
  readonly stageStartedAt: number;
  readonly startedAt: number;
  readonly updatedAt: number;
  readonly activeVariant?: PersonalAndroidVariant | undefined;
  readonly activeLogFile?: string | undefined;
  readonly heavyQueue?: BuildProgressHeavyQueue | undefined;
  readonly jobs: ReadonlyArray<BuildProgressJob>;
  readonly error?: { readonly stage: string; readonly message: string } | undefined;
}

type PairedReleaseJobEvent =
  | { readonly type: "published"; readonly variant: PersonalAndroidVariant }
  | { readonly type: "skipped"; readonly variant: PersonalAndroidVariant; readonly reason: string }
  | { readonly type: "failed"; readonly variant: PersonalAndroidVariant; readonly message: string };

const BUILD_PROGRESS_FILENAME = "build-progress.json";

function nowEpochMs(): number {
  return DateTime.toEpochMillis(DateTime.nowUnsafe());
}

function sanitizeProgressText(
  value: string | null | undefined,
  maxChars = 240,
): string | undefined {
  if (!value) return undefined;
  const trimmed = redactOwnerAlertText(value).replace(/\s+/g, " ").trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxChars ? `${trimmed.slice(0, maxChars - 1)}…` : trimmed;
}

function writeBuildProgressFileSync(stateDir: string, snapshot: BuildProgressSnapshot): void {
  try {
    NodeFS.mkdirSync(stateDir, { recursive: true });
    const target = NodePath.join(stateDir, BUILD_PROGRESS_FILENAME);
    const body = `${JSON.stringify(snapshot)}\n`;
    const temp = `${target}.${process.pid}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`;
    try {
      NodeFS.writeFileSync(temp, body);
      for (let attempt = 0; ; attempt += 1) {
        try {
          NodeFS.renameSync(temp, target);
          return;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if ((code === "EPERM" || code === "EBUSY" || code === "EACCES") && attempt < 4) {
            const until = nowEpochMs() + 25;
            while (nowEpochMs() < until) {
              // Brief pause for Windows file scanners reading build-progress.json.
            }
            continue;
          }
          throw error;
        }
      }
    } finally {
      try {
        NodeFS.rmSync(temp, { force: true });
      } catch {
        // Rename already consumed the temp file.
      }
    }
  } catch {
    // Monitoring writes are best-effort and must never interrupt a release build.
  }
}

export function createBuildProgressTracker(input: {
  readonly stateDir: string;
  readonly sourceSha: string;
  readonly commitSubject?: string | undefined;
  readonly attemptId?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly now?: (() => number) | undefined;
}) {
  const enabled = input.enabled !== false;
  const clock = input.now ?? nowEpochMs;
  const startedAt = clock();
  let state: BuildProgressSnapshot = {
    version: 1,
    state: "running",
    sourceSha: input.sourceSha,
    ...(input.commitSubject ? { commitSubject: input.commitSubject.slice(0, 140) } : {}),
    pid: process.pid,
    ...(input.attemptId ? { attemptId: input.attemptId } : {}),
    attempt: 1,
    stage: "starting",
    stageStartedAt: startedAt,
    startedAt,
    updatedAt: startedAt,
    jobs: [],
  };

  const persist = (next: BuildProgressSnapshot) => {
    state = next;
    if (enabled) writeBuildProgressFileSync(input.stateDir, state);
  };

  return {
    snapshot: (): BuildProgressSnapshot => state,
    startAttempt(attempt: number) {
      const now = clock();
      persist({
        version: 1,
        state: "running",
        sourceSha: state.sourceSha,
        ...(state.commitSubject ? { commitSubject: state.commitSubject } : {}),
        pid: state.pid,
        ...(state.attemptId ? { attemptId: state.attemptId } : {}),
        attempt,
        stage: "lock",
        stageStartedAt: now,
        startedAt: state.startedAt,
        updatedAt: now,
        jobs: [],
      });
    },
    setStage(
      stage: BuildProgressStage,
      extra?: {
        readonly activeVariant?: PersonalAndroidVariant | undefined;
        readonly activeLogFile?: string | undefined;
      },
    ) {
      const now = clock();
      persist({
        ...state,
        state: "running",
        stage,
        stageStartedAt: state.stage === stage ? state.stageStartedAt : now,
        updatedAt: now,
        ...(extra && "activeVariant" in extra
          ? { activeVariant: extra.activeVariant }
          : stage !== "building"
            ? { activeVariant: undefined }
            : {}),
        ...(extra && "activeLogFile" in extra ? { activeLogFile: extra.activeLogFile } : {}),
        ...(stage !== "building" ? { heavyQueue: undefined } : {}),
      });
    },
    setPlan(planJobs: ReadonlyArray<ReleasePlanJob>) {
      const now = clock();
      const jobs: Array<BuildProgressJob> = planJobs.map((job) => {
        const reason = sanitizeProgressText(job.detail ?? job.reason);
        return {
          variant: job.variant,
          action: job.action,
          status: job.action === "skip" ? "skipped" : job.action === "fail" ? "failed" : "queued",
          ...(reason ? { reason } : {}),
        };
      });
      persist({
        ...state,
        state: "running",
        stage: "building",
        stageStartedAt: state.stage === "building" ? state.stageStartedAt : now,
        updatedAt: now,
        jobs,
      });
    },
    updateJob(
      variant: PersonalAndroidVariant,
      patch: Partial<BuildProgressJob>,
      extra?: {
        readonly activeVariant?: PersonalAndroidVariant | undefined;
        readonly activeLogFile?: string | undefined;
        readonly clearHeavyQueue?: boolean | undefined;
      },
    ) {
      const now = clock();
      const sanitizedPatch: Partial<BuildProgressJob> = {
        ...patch,
        ...(patch.reason !== undefined ? { reason: sanitizeProgressText(patch.reason) } : {}),
        ...(patch.summary !== undefined ? { summary: sanitizeProgressText(patch.summary) } : {}),
      };
      const existing = state.jobs.some((job) => job.variant === variant);
      const jobs = existing
        ? state.jobs.map((job) => (job.variant === variant ? { ...job, ...sanitizedPatch } : job))
        : [
            ...state.jobs,
            {
              variant,
              action: sanitizedPatch.action ?? "apk",
              status: sanitizedPatch.status ?? "building",
              ...sanitizedPatch,
            },
          ];
      persist({
        ...state,
        updatedAt: now,
        ...(extra && "activeVariant" in extra ? { activeVariant: extra.activeVariant } : {}),
        ...(extra && "activeLogFile" in extra ? { activeLogFile: extra.activeLogFile } : {}),
        ...(extra?.clearHeavyQueue ? { heavyQueue: undefined } : {}),
        jobs,
      });
    },
    setHeavyQueue(variant: PersonalAndroidVariant, label: string, status: HeavyTurnStatus) {
      const now = clock();
      if (status.state === "waiting") {
        const heavyQueue: BuildProgressHeavyQueue = {
          state: "waiting",
          label,
          since: status.since,
          ...(status.waitingForMemory !== undefined
            ? { waitingForMemory: status.waitingForMemory }
            : {}),
          ...(status.aheadCount !== undefined ? { aheadCount: status.aheadCount } : {}),
          ...(status.running && status.running.length > 0
            ? {
                running: status.running.map((row) => ({
                  kind: row.kind,
                  label: sanitizeProgressText(row.label, 80) ?? row.kind,
                  minutes: row.minutes,
                })),
              }
            : {}),
        };
        const jobs = state.jobs.map((job) =>
          job.variant === variant ? { ...job, status: "waiting-turn" as const } : job,
        );
        persist({
          ...state,
          stage: "building",
          activeVariant: variant,
          heavyQueue,
          updatedAt: now,
          jobs,
        });
        return;
      }
      const jobs = state.jobs.map((job) =>
        job.variant === variant && (job.status === "waiting-turn" || job.status === "queued")
          ? { ...job, status: "building" as const, startedAt: job.startedAt ?? now }
          : job,
      );
      persist({
        ...state,
        activeVariant: variant,
        heavyQueue: undefined,
        updatedAt: now,
        jobs,
      });
    },
    finish(
      outcome: "completed" | "failed" | "skipped",
      error?: { readonly stage: string; readonly message: string },
    ) {
      const now = clock();
      const stage: BuildProgressStage = outcome === "failed" ? "failed" : "done";
      persist({
        ...state,
        state: outcome,
        stage,
        stageStartedAt: now,
        updatedAt: now,
        activeVariant: undefined,
        heavyQueue: undefined,
        ...(error
          ? {
              error: {
                stage: error.stage,
                message: sanitizeProgressText(error.message, 300) ?? error.stage,
              },
            }
          : { error: undefined }),
      });
    },
  };
}

type BuildProgressTracker = ReturnType<typeof createBuildProgressTracker>;

function readCommitSubject(repoRoot: string, sha: string): string | undefined {
  try {
    const out = NodeChildProcess.execFileSync("git", ["log", "-1", "--format=%s", sha], {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: 5_000,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out.length > 0 ? out.slice(0, 140) : undefined;
  } catch {
    return undefined;
  }
}

export const executePairedReleaseJobs = Effect.fn("executePairedReleaseJobs")(function* (input: {
  readonly stateDir: string;
  readonly ledgerDir: string;
  readonly releasesDir: string;
  readonly sourceSha: string;
  readonly ledgerPlan: unknown;
  readonly jobs: ReadonlyArray<ReleasePlanJob>;
  readonly onJobEvent?: ((event: PairedReleaseJobEvent) => void) | undefined;
  readonly buildJob: (
    job: Omit<ReleasePlanJob, "action"> & { readonly action: "apk" | "ota" },
  ) => Effect.Effect<
    StagedReleaseJob,
    PipelineError,
    FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
  >;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const ledgerEntry = path.join(input.ledgerDir, `${input.sourceSha}.json`);
  const encodedPlan = yield* encodeJson(input.ledgerPlan).pipe(
    Effect.mapError((error) => new PipelineError({ stage: "planner", message: errorText(error) })),
  );
  const ledgerExists = yield* fs
    .exists(ledgerEntry)
    .pipe(
      Effect.mapError(
        (error) => new PipelineError({ stage: "planner", message: errorText(error) }),
      ),
    );
  if (ledgerExists) {
    const existingPlan = yield* fs
      .readFileString(ledgerEntry)
      .pipe(
        Effect.mapError(
          (error) => new PipelineError({ stage: "planner", message: errorText(error) }),
        ),
      );
    if (existingPlan !== encodedPlan) {
      return yield* new PipelineError({
        stage: "planner",
        message: `A different personal Android plan already exists for ${input.sourceSha}.`,
      });
    }
  }

  const builtJobs: Array<Record<string, unknown>> = [];
  const failures: Array<PipelineError> = [];

  for (const job of input.jobs) {
    if (job.action === "skip") {
      builtJobs.push({
        jobId: job.jobId,
        variant: job.variant,
        action: "skip",
        reason: job.reason,
      });
      continue;
    }
    if (job.action === "fail") {
      failures.push(
        new PipelineError({ stage: `measure:${job.variant}`, message: job.reason ?? "" }),
      );
      continue;
    }
    // The ledger entry is written last. Without one, no attempt for this commit has finished.
    const sent = ledgerExists ? undefined : yield* sentBefore(input, job);
    if (sent) {
      input.onJobEvent?.({ type: "published", variant: job.variant });
      builtJobs.push(sent);
      continue;
    }
    const built = yield* input.buildJob({ ...job, action: job.action }).pipe(Effect.result);
    if (built._tag === "Failure") {
      input.onJobEvent?.({
        type: "failed",
        variant: job.variant,
        message: built.failure.message,
      });
      failures.push(built.failure);
      // These fail only their own variant; the other variant is still built.
      if (/^(measure-apk|pack-ota):/.test(built.failure.stage)) continue;
      break;
    }
    if (yield* repeatsNewestRelease(input, built.success)) {
      const reason = "The newest release already has this content.";
      input.onJobEvent?.({ type: "skipped", variant: job.variant, reason });
      builtJobs.push({
        jobId: job.jobId,
        variant: job.variant,
        action: "skip",
        reason,
      });
      continue;
    }
    // Lite must not hold back a finished Plus, so each app goes out as soon as it is ready.
    yield* publishRelease(input, built.success);
    input.onJobEvent?.({ type: "published", variant: job.variant });
    builtJobs.push(built.success.releaseRecord);
  }

  // Left out of the ledger so the retry can replan what failed.
  const failure = joinFailures(failures);
  if (failure) return yield* failure;

  yield* fs
    .makeDirectory(input.ledgerDir, { recursive: true })
    .pipe(
      Effect.mapError(
        (error) => new PipelineError({ stage: "planner", message: errorText(error) }),
      ),
    );
  yield* Effect.scoped(
    Effect.gen(function* () {
      const tempDir = yield* fs.makeTempDirectoryScoped({ directory: input.ledgerDir });
      const tempFile = path.join(tempDir, "plan.json");
      yield* fs.writeFileString(tempFile, encodedPlan);
      const created = yield* fs.link(tempFile, ledgerEntry).pipe(
        Effect.as(true),
        Effect.catch((error) =>
          Effect.gen(function* () {
            if (!(yield* fs.exists(ledgerEntry))) return yield* error;
            return false;
          }),
        ),
      );
      if (!created && (yield* fs.readFileString(ledgerEntry)) !== encodedPlan) {
        return yield* new PipelineError({
          stage: "planner",
          message: `A different personal Android plan already exists for ${input.sourceSha}.`,
        });
      }
    }),
  ).pipe(
    Effect.mapError((error) =>
      isPipelineError(error)
        ? error
        : new PipelineError({ stage: "planner", message: errorText(error) }),
    ),
  );

  return builtJobs;
});

const runPipeline = Effect.fn("runPersonalAndroidReleasePipeline")(function* (options: {
  readonly repoRoot: string;
  readonly sourceSha: string;
  readonly stateDir: string;
  readonly worktreeRoot: string;
  readonly dryRun: boolean;
  readonly skipDelivery: boolean;
  readonly preferredClientId?: string;
  readonly keepWorktree: boolean;
  readonly useCache: boolean;
  readonly onStillRunning?: (message: string) => void;
  readonly progress?: BuildProgressTracker | undefined;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(options.stateDir, { recursive: true });
  const receiptsPath = path.join(options.stateDir, "installed.json");
  const ledgerDir = path.join(options.stateDir, "ledger");
  const artifactsDir = path.join(options.stateDir, "artifacts");
  const releasesDir = path.join(options.stateDir, "releases");

  const shortSha = options.sourceSha.slice(0, 10);
  const reusableDir = path.join(options.worktreeRoot, "release");
  let worktreeDir = path.join(options.worktreeRoot, shortSha);
  const stageLog = (stage: string) =>
    path.join(options.stateDir, "logs", `${shortSha}-${stage.replace(/[^a-z0-9]+/gi, "_")}.log`);
  yield* fs.makeDirectory(options.worktreeRoot, { recursive: true });
  let createdWorktree = false;
  const pendingTrash: string[] = [];
  const deferredDeletes: string[] = [];
  return yield* withFileLock(
    path.join(options.stateDir, "run.lock"),
    Effect.gen(function* () {
      const useCache =
        options.useCache &&
        !options.dryRun &&
        !options.keepWorktree &&
        HostProcess.Platform.defaultValue() === "win32" &&
        canReuseReleasePath(reusableDir, options.repoRoot, options.sourceSha);
      if (useCache) worktreeDir = reusableDir;
      const observations = yield* Config.option(
        Config.String("T3_ANDROID_RELEASE_OBSERVATIONS"),
      ).pipe(
        Effect.mapError(
          (error) => new PipelineError({ stage: "configuration", message: String(error) }),
        ),
      );
      if (!options.dryRun && Option.isSome(observations))
        yield* syncReleaseObservations(options.stateDir, receiptsPath, observations.value);
      options.progress?.setStage("worktree", {
        activeLogFile: NodePath.basename(stageLog("worktree")),
      });
      yield* Effect.promise(async () => {
        try {
          pruneOldFiles(path.join(options.stateDir, "logs"));
          pruneOldFiles(path.join(options.stateDir, "builds"));
          if (!options.dryRun) {
            await pruneOtherReleaseWorktrees(
              options.repoRoot,
              options.worktreeRoot,
              worktreeDir,
              stageLog("prune"),
              pendingTrash,
              deferredDeletes,
              options.onStillRunning,
            );
          }
        } catch {
          // A locked stale worktree stays until the next run.
        }
      });

      yield* Effect.tryPromise({
        try: async () => {
          const stale = await quarantineReleaseWorktree(
            options.repoRoot,
            worktreeDir,
            path.join(options.stateDir, "logs"),
            options.onStillRunning,
          );
          for (const dir of pathsDeletedAfterLockRelease(stale)) pendingTrash.push(dir);
          if (stale.status === "pending") {
            throw new Error(worktreePendingMessage(worktreeDir, stale.pendingReason));
          }
        },
        catch: (error) =>
          new PipelineError({
            stage: "worktree",
            message: errorText(error),
          }),
      });
      createdWorktree = true;
      yield* Effect.try({
        try: () => NodeFS.writeFileSync(releaseOwnedPath(worktreeDir), `${options.sourceSha}\n`),
        catch: (error) =>
          new PipelineError({
            stage: "worktree",
            message: `Could not mark the build worktree owned: ${errorText(error)}`,
          }),
      });
      // sparse-checkout may enable worktreeConfig in the shared repository. Only
      // use it when this repository already has per-worktree configuration.
      const sparse =
        useCache &&
        (yield* runCommandCapture(
          "worktree",
          "git",
          ["config", "--bool", "--get", "extensions.worktreeConfig"],
          { cwd: options.repoRoot, logPath: stageLog("worktree") },
        ).pipe(Effect.orElseSucceed(() => ""))).trim() === "true";
      yield* runCommandCapture(
        "worktree",
        "git",
        [
          "worktree",
          "add",
          "--force",
          "--force",
          "--detach",
          ...(sparse ? ["--no-checkout"] : []),
          worktreeDir,
          options.sourceSha,
        ],
        {
          cwd: options.repoRoot,
          logPath: stageLog("worktree"),
          timeoutMs: GIT_WORKTREE_ADD_TIMEOUT_MS,
          holdUntilExit: "add",
          ...(options.onStillRunning ? { onStillRunning: options.onStillRunning } : {}),
        },
      );
      if (sparse) {
        for (const args of [
          ["sparse-checkout", "set", "--no-cone", "/*", "!/.repos/"],
          ["read-tree", "-mu", "HEAD"],
        ]) {
          yield* runCommandCapture("worktree", "git", args, {
            cwd: worktreeDir,
            logPath: stageLog("worktree"),
            timeoutMs: GIT_WORKTREE_ADD_TIMEOUT_MS,
            holdUntilExit: "add",
            ...(options.onStillRunning ? { onStillRunning: options.onStillRunning } : {}),
          });
        }
      }
      const saveInstall = useCache
        ? yield* Effect.try({
            try: () => releaseInstallCache(worktreeDir, pendingTrash),
            catch: (error) => errorText(error),
          }).pipe(
            Effect.catch((reason) =>
              Console.warn(`Android install cache skipped: ${reason}`).pipe(Effect.as(undefined)),
            ),
          )
        : undefined;
      const installArgs = [
        "pnpm",
        "install",
        "--frozen-lockfile",
        "--filter",
        "@t3tools/mobile...",
        "--filter",
        "@t3tools/scripts...",
      ] as const;
      const installLog = stageLog("install");
      options.progress?.setStage("install", {
        activeLogFile: NodePath.basename(installLog),
      });
      const noteInstall = (flags: string) => {
        try {
          NodeFS.mkdirSync(NodePath.dirname(installLog), { recursive: true });
          NodeFS.appendFileSync(
            installLog,
            `corepack pnpm install --frozen-lockfile --filter @t3tools/mobile... --filter @t3tools/scripts... ${flags}\n`,
          );
        } catch {
          // The install output is still captured by the stage log.
        }
      };
      const runInstall = Effect.fn("runInstall")(function* (flags: ReadonlyArray<string>) {
        const spawn = yield* resolveInstallSpawn({
          args: [...installArgs, ...flags],
          worktreeDir,
        });
        return yield* runCommandCapture("install", spawn.command, spawn.args, {
          cwd: worktreeDir,
          logPath: installLog,
          env: INSTALL_ENV,
          shell: spawn.shell,
        });
      });
      if (saveInstall && NodeFS.existsSync(NodePath.join(worktreeDir, "node_modules", ".pnpm"))) {
        yield* Console.log("Android: reusing the virtual store for the frozen install.");
      }
      noteInstall("--offline");
      const installedOffline = yield* runInstall(["--offline"]).pipe(Effect.option);
      if (installedOffline._tag === "None") {
        noteInstall("--prefer-offline");
        yield* runInstall(["--prefer-offline"]);
      }
      yield* Effect.try({
        try: () => assertWorktreeNativeDeps(worktreeDir),
        catch: (error) =>
          new PipelineError({
            stage: "native-deps",
            message: errorText(error),
          }),
      });
      yield* Effect.try({
        try: () =>
          NodeFS.writeFileSync(
            NodePath.join(worktreeDir, RELEASE_WORKTREE_MARKER),
            `${options.sourceSha}\n`,
          ),
        catch: (error) =>
          new PipelineError({
            stage: "worktree",
            message: `Could not mark the build worktree ready: ${errorText(error)}`,
          }),
      });

      let ranApkBuild = false;
      const executeInWorktree = Effect.gen(function* () {
        options.progress?.setStage("planner", {
          activeLogFile: NodePath.basename(stageLog("planner")),
        });
        // Compute the plan with --dry-run so a failed or superseded build does not lock
        // ledger/<sha>.json before all variants finish; executePairedReleaseJobs commits it.
        const plannerStdout = yield* runCommandCapture(
          "planner",
          "node",
          [
            path.join(worktreeDir, "scripts", "personal-android-release.ts"),
            "--source",
            options.sourceSha,
            "--receipts",
            receiptsPath,
            "--ledger",
            ledgerDir,
            "--measure-candidates",
            "--repo-root",
            worktreeDir,
            "--dry-run",
          ],
          { cwd: worktreeDir, logPath: stageLog("planner") },
        );
        if (plannerStdout.trim().length === 0) {
          return yield* new PipelineError({
            stage: "planner",
            message:
              "Planner produced no JSON. The detached build worktree could not load the installed script dependencies.",
          });
        }

        const parsedPlan = yield* decodePlannerOutput(plannerStdout.trim()).pipe(
          Effect.mapError(
            (error) =>
              new PipelineError({
                stage: "planner",
                message: `Invalid planner JSON output: ${errorText(error)}`,
                logTail: plannerStdout.slice(-MAX_LOG_TAIL_CHARS),
              }),
          ),
        );

        if ("kind" in parsedPlan) {
          return {
            status: "no-op" as const,
            reason: parsedPlan.reason,
            sourceSha: options.sourceSha,
          };
        }

        const plan = parsedPlan.plan;
        if (
          plan.sourceSha !== options.sourceSha ||
          plan.jobs.some(
            (job) =>
              job.sourceSha !== plan.sourceSha || job.jobId !== `${plan.sourceSha}:${job.variant}`,
          )
        ) {
          return yield* new PipelineError({
            stage: "planner",
            message: "Planner jobs do not match the release checkout.",
          });
        }
        if (options.dryRun) {
          return { status: "dry-run" as const, plan };
        }
        options.progress?.setPlan(plan.jobs);

        yield* fs.makeDirectory(artifactsDir, { recursive: true });

        const appConfigPath = path.join(worktreeDir, "apps", "mobile", "app.config.ts");
        const appConfigSource = (yield* fs.exists(appConfigPath))
          ? yield* fs.readFileString(appConfigPath)
          : "";
        const installedCommit = Effect.fn("installedCommit")(
          function* (variant: ReleasePlanJob["variant"]) {
            const receipts = yield* fs
              .readFileString(receiptsPath)
              .pipe(Effect.flatMap(decodeInstalledReceipts));
            const commit = receipts[variant]?.sourceSha;
            return typeof commit === "string" ? commit : undefined;
          },
          Effect.orElseSucceed(() => undefined),
        );
        // What the app gets since the installed build, for its notification. Never blocks a release.
        const changeSummary = Effect.fn("changeSummary")(
          function* (job: ReleasePlanJob, since: string) {
            const subjects = (yield* runCommandCapture(
              `summary:${job.variant}`,
              "node",
              [
                path.join(worktreeDir, "scripts", "lib", "android-relevant-commits.ts"),
                worktreeDir,
                since,
                job.sourceSha,
                job.variant,
              ],
              { cwd: worktreeDir, logPath: stageLog(`summary-${job.variant}`) },
            ))
              .split(/\r?\n/)
              .filter((line) => line.length > 0);
            if (subjects.length === 0) return undefined;
            const shown = subjects.slice(0, 3).map((line) => line.slice(0, 80));
            const more = subjects.length - shown.length;
            return `${shown.join("; ")}${more > 0 ? ` (+${more} more)` : ""}`;
          },
          Effect.orElseSucceed(() => undefined),
        );
        const buildReleaseJob = Effect.fn("buildReleaseJob")(function* (
          job: Omit<ReleasePlanJob, "action"> & { readonly action: "apk" | "ota" },
        ) {
          const reason = job.detail ?? job.reason ?? undefined;
          options.progress?.updateJob(
            job.variant,
            { status: "building", startedAt: nowEpochMs() },
            { activeVariant: job.variant, clearHeavyQueue: true },
          );
          const since = job.since ?? (yield* installedCommit(job.variant));
          const summary = since ? yield* changeSummary(job, since) : undefined;
          if (summary) options.progress?.updateJob(job.variant, { summary });
          const why = {
            ...(reason ? { reason } : {}),
            ...(summary ? { summary } : {}),
          };
          const packOta = Effect.fn("packOta")(function* () {
            const keyPath = resolveVariantUpdateKeyPath(job.variant);
            const outPath = path.join(artifactsDir, `${shortSha}-${job.variant}.t3update`);
            const otaLog = stageLog(`pack-ota-${job.variant}`);
            const otaLogFile = NodePath.basename(otaLog);
            options.progress?.updateJob(
              job.variant,
              { status: "building", logFile: otaLogFile },
              { activeVariant: job.variant, activeLogFile: otaLogFile },
            );
            const packStdout = yield* runCommandCapture(
              `pack-ota:${job.variant}`,
              "node",
              [
                path.join(worktreeDir, "scripts", "pack-plus-update.ts"),
                "--variant",
                job.variant,
                ...(!ranApkBuild && job.proof ? ["--runtime-version", job.proof.runtime] : []),
                ...(since ? ["--since", since] : []),
                "--key",
                keyPath,
                "--output",
                outPath,
                "--json",
              ],
              { cwd: worktreeDir, logPath: otaLog },
            );
            const packed = yield* decodePackUpdateOutput(packStdout.trim()).pipe(
              Effect.mapError(
                (error) =>
                  new PipelineError({
                    stage: `pack-ota:${job.variant}`,
                    message: `Invalid pack-plus-update JSON: ${errorText(error)}`,
                    logTail: packStdout.slice(-MAX_LOG_TAIL_CHARS),
                  }),
              ),
            );
            if (
              packed.variant !== job.variant ||
              (job.proof &&
                (packed.runtimeVersion !== job.proof.runtime ||
                  packed.updateCertificate !== job.proof.updateCertificate))
            ) {
              return yield* new PipelineError({
                stage: `pack-ota:${job.variant}`,
                message:
                  "Packed update does not match the planned variant, runtime or certificate.",
              });
            }
            const releaseRecord = {
              sourceSha: job.sourceSha,
              variant: job.variant,
              package: job.package,
              action: "ota" as const,
              runtimeVersion: packed.runtimeVersion,
              updateId: packed.updateId,
              updateCertificate: packed.updateCertificate,
              artifactPath: packed.output,
              artifactSha256: packed.sha256,
              sizeBytes: packed.sizeBytes,
              ...(packed.contentHash ? { contentHash: packed.contentHash } : {}),
              ...why,
              recordedAt: DateTime.formatIso(yield* DateTime.now),
            };
            return {
              variant: job.variant,
              releaseRecord,
              deliveryItem: {
                jobId: job.jobId,
                sourceSha: job.sourceSha,
                variant: job.variant,
                package: job.package,
                kind: "ota" as const,
                artifactPath: packed.output,
                artifactSha256: packed.sha256,
                runtimeVersion: packed.runtimeVersion,
                updateCertificate: packed.updateCertificate,
                updateId: packed.updateId,
              },
            };
          });
          if (job.action === "ota") return yield* packOta();

          const floorVersionCode = readCommittedAndroidVersionFloor(appConfigSource, job.variant);
          const allocation = yield* allocateAndroidVersionCode({
            stateDir: options.stateDir,
            packageName: job.package,
            sourceSha: job.sourceSha,
            ...(floorVersionCode !== undefined ? { floorVersionCode } : {}),
          }).pipe(
            Effect.mapError(
              (error) =>
                new PipelineError({
                  stage: `version-alloc:${job.variant}`,
                  message: error.message,
                }),
            ),
          );
          const outApk = path.join(
            artifactsDir,
            `${shortSha}-${job.variant}-vc${allocation.versionCode}.apk`,
          );
          const apkLog = stageLog(`build-apk-${job.variant}`);
          const apkLogFile = NodePath.basename(apkLog);
          options.progress?.updateJob(
            job.variant,
            {
              status: "building",
              versionCode: allocation.versionCode,
              logFile: apkLogFile,
            },
            { activeVariant: job.variant, activeLogFile: apkLogFile },
          );
          ranApkBuild = true;
          yield* runCommandCapture(
            `build-apk:${job.variant}`,
            "powershell",
            [
              "-NoProfile",
              "-ExecutionPolicy",
              "Bypass",
              "-File",
              path.join(worktreeDir, "apps", "mobile", "scripts", "build-android-plus.ps1"),
              "-Variant",
              job.variant,
              "-VersionCode",
              String(allocation.versionCode),
              "-OutApk",
              outApk,
              ...(useCache
                ? [
                    "-ReleaseCache",
                    "-ProfileReport",
                    path.join(options.stateDir, "logs", `${shortSha}-gradle-${job.variant}.html`),
                  ]
                : []),
            ],
            {
              cwd: worktreeDir,
              logPath: apkLog,
              env: {
                ...HEAVY_TURN_ENV,
                T3CODE_PLUS_CXX_DIR: NodePath.join(worktreeDir, ".c"),
              },
            },
          );
          options.progress?.updateJob(job.variant, { status: "verifying" });
          const { runtimeVersion, updateCertificate, artifactSha256 } = yield* Effect.all({
            runtimeVersion: readApkRuntime(outApk),
            updateCertificate: readVariantCertificateFingerprint(worktreeDir, job.variant),
            artifactSha256: sha256File(outApk),
          }).pipe(
            Effect.mapError(
              (error) =>
                new PipelineError({
                  stage: `measure-apk:${job.variant}`,
                  message: `Built ${outApk}, but could not read it: ${errorText(error)}`,
                }),
            ),
          );
          const releaseRecord = {
            sourceSha: job.sourceSha,
            variant: job.variant,
            package: job.package,
            action: "apk" as const,
            versionCode: allocation.versionCode,
            runtimeVersion,
            updateCertificate,
            artifactPath: outApk,
            artifactSha256,
            ...why,
            recordedAt: DateTime.formatIso(yield* DateTime.now),
          };
          return {
            variant: job.variant,
            releaseRecord,
            deliveryItem: {
              jobId: job.jobId,
              sourceSha: job.sourceSha,
              variant: job.variant,
              package: job.package,
              kind: "apk" as const,
              artifactPath: outApk,
              artifactSha256,
              runtimeVersion,
              updateCertificate,
              versionCode: allocation.versionCode,
            },
          };
        });
        const builtJobs = yield* executePairedReleaseJobs({
          stateDir: options.stateDir,
          ledgerDir,
          releasesDir,
          sourceSha: options.sourceSha,
          ledgerPlan: parsedPlan.plan,
          jobs: plan.jobs,
          onJobEvent: (event) => {
            if (event.type === "published") {
              options.progress?.updateJob(event.variant, {
                status: "published",
                finishedAt: nowEpochMs(),
              });
            } else if (event.type === "skipped") {
              options.progress?.updateJob(event.variant, {
                status: "skipped",
                reason: event.reason,
                finishedAt: nowEpochMs(),
              });
            } else {
              options.progress?.updateJob(event.variant, {
                status: "failed",
                reason: event.message,
                finishedAt: nowEpochMs(),
              });
            }
          },
          // Without the commit in the label, the release that replaces this one keeps its place.
          buildJob: (job) =>
            buildReleaseJob(job).pipe(
              withHeavyTurn("android", `release ${job.variant}`, (turn) =>
                options.progress?.setHeavyQueue(job.variant, `release ${job.variant}`, turn),
              ),
            ),
        });
        options.progress?.setStage("delivering");

        const delivery = Option.isSome(observations)
          ? { queued: true }
          : options.skipDelivery
            ? { skipped: true }
            : yield* Effect.gen(function* () {
                const bridge = yield* makeMcpAndroidBridgeClient();
                return yield* drainDeliveryQueue({
                  stateDir: options.stateDir,
                  bridge,
                  ...(options.preferredClientId
                    ? { preferredClientId: options.preferredClientId }
                    : {}),
                });
              }).pipe(
                Effect.catch((error) =>
                  Effect.succeed({ deviceConnected: false, error: error.message }),
                ),
              );
        return {
          status: "completed" as const,
          sourceSha: options.sourceSha,
          jobs: builtJobs,
          delivery,
        };
      });

      return yield* executeInWorktree.pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            if (!ranApkBuild && saveInstall) {
              try {
                saveInstall();
              } catch {
                // A locked or full disk only costs the next install its cache.
              }
            }
            const attemptId = runnerAttemptId();
            if (options.dryRun) {
              writeSkippedBuildOutcome(
                options.stateDir,
                options.sourceSha,
                process.pid,
                "dry-run",
                RUNNER_STARTED_AT,
                attemptId,
              );
              return;
            }
            writeBuildOutcome(
              options.stateDir,
              options.sourceSha,
              process.pid,
              0,
              RUNNER_STARTED_AT,
              attemptId,
            );
          }),
        ),
      );
    }).pipe(
      Effect.ensuring(
        Effect.promise(async () => {
          if (!createdWorktree || options.keepWorktree) return;
          try {
            const trashed = await quarantineReleaseWorktree(
              options.repoRoot,
              worktreeDir,
              path.join(options.stateDir, "logs"),
              options.onStillRunning,
            );
            for (const dir of pathsDeletedAfterLockRelease(trashed)) pendingTrash.push(dir);
            if (trashed.fallbackDir !== undefined) {
              try {
                rmReleaseTree(trashed.fallbackDir);
              } catch {
                // The release lock is still held, so a later checkout cannot reuse this path yet.
              }
            }
          } catch {
            // A stuck registration is retried on the next run. It must not replace the build error.
          }
        }),
      ),
    ),
    { timeoutMs: 60_000 },
  ).pipe(
    Effect.catchTags({
      VersionAllocationError: (error) =>
        Effect.fail(new PipelineError({ stage: "lock-busy", message: error.message })),
    }),
    Effect.ensuring(
      Effect.promise(async () => {
        const trashDirs = [...pendingTrash, ...deferredDeletes].filter((dir) =>
          RELEASE_TRASH_NAME.test(NodePath.basename(dir)),
        );
        const [firstTrash, ...restTrash] = trashDirs;
        if (firstTrash !== undefined) {
          await deleteQuarantinedReleaseWorktree(firstTrash, worktreeDir, {
            detach: true,
            extraTrashDirs: restTrash,
          });
        }
      }),
    ),
  );
});

const command = Command.make(
  "run-personal-android-release",
  {
    source: Flag.String("source").pipe(Flag.optional),
    stateDir: Flag.String("state-dir").pipe(Flag.withDefault(defaultAndroidReleaseStateDir())),
    worktreeRoot: Flag.String("worktree-root").pipe(Flag.withDefault(defaultWorktreeRoot())),
    dryRun: Flag.Boolean("dry-run").pipe(Flag.withDefault(false)),
    skipDelivery: Flag.Boolean("skip-delivery").pipe(Flag.withDefault(false)),
    clientId: Flag.String("client-id").pipe(Flag.optional),
    keepWorktree: Flag.Boolean("keep-worktree").pipe(Flag.withDefault(false)),
    escalateWebhook: Flag.String("escalate-webhook").pipe(Flag.optional),
    escalateThread: Flag.String("escalate-thread").pipe(
      Flag.withDefault(process.env.T3_ANDROID_ESCALATION_THREAD_ID ?? DEFAULT_ESCALATION_THREAD_ID),
    ),
    repairThread: Flag.String("repair-thread").pipe(Flag.optional),
    noEscalate: Flag.Boolean("no-escalate").pipe(Flag.withDefault(false)),
  },
  ({
    source,
    stateDir,
    worktreeRoot,
    dryRun,
    skipDelivery,
    clientId,
    keepWorktree,
    escalateWebhook,
    escalateThread,
    repairThread,
    noEscalate,
  }) =>
    Effect.gen(function* () {
      const repoRoot = process.cwd();
      const sourceSha = Option.isSome(source)
        ? source.value.trim()
        : (yield* runCommandCapture("resolve-main", "git", ["rev-parse", "refs/heads/main"], {
            cwd: repoRoot,
          })).trim();
      clearBuildOutcome(stateDir, sourceSha, process.pid);

      const envWebhook = yield* Config.option(
        Config.String("T3_ANDROID_ESCALATION_WEBHOOK_URL"),
      ).pipe(Effect.orElseSucceed(() => Option.none<string>()));
      const webhookUrl =
        Option.getOrUndefined(escalateWebhook) ?? Option.getOrUndefined(envWebhook)?.trim();
      const envRepair = yield* Config.option(Config.String("T3_ANDROID_REPAIR_THREAD_ID")).pipe(
        Effect.orElseSucceed(() => Option.none<string>()),
      );
      const repairThreadId = (
        Option.getOrUndefined(repairThread) ?? Option.getOrUndefined(envRepair)
      )?.trim();

      const progress = createBuildProgressTracker({
        stateDir,
        sourceSha,
        commitSubject: readCommitSubject(repoRoot, sourceSha),
        attemptId: runnerAttemptId(),
        enabled: !dryRun,
      });

      const pipelineOptions = {
        repoRoot,
        sourceSha,
        stateDir,
        worktreeRoot,
        dryRun,
        skipDelivery,
        ...(Option.isSome(clientId) ? { preferredClientId: clientId.value } : {}),
        keepWorktree,
        progress,
        ...(noEscalate
          ? {}
          : {
              onStillRunning: (message: string) => {
                void Effect.runPromise(
                  escalateReleaseFailure({
                    stateDir,
                    terminal: false,
                    payload: { sourceSha, stage: "worktree", message },
                    threadId: escalateThread,
                    ...(webhookUrl ? { webhookUrl } : {}),
                    notify: "owner",
                  }).pipe(Effect.provide(NodeServices.layer), Effect.ignore),
                );
              },
            }),
      };

      let attempt = 0;
      while (true) {
        progress.startAttempt(attempt + 1);
        const outcome = yield* Effect.result(
          runPipeline({ ...pipelineOptions, useCache: attempt === 0 }),
        );
        if (outcome._tag === "Success") {
          const attemptId = runnerAttemptId();
          if (dryRun) {
            writeSkippedBuildOutcome(
              stateDir,
              sourceSha,
              process.pid,
              "dry-run",
              RUNNER_STARTED_AT,
              attemptId,
            );
          } else {
            writeBuildOutcome(stateDir, sourceSha, process.pid, 0, RUNNER_STARTED_AT, attemptId);
            progress.finish(outcome.success.status === "no-op" ? "skipped" : "completed");
          }
          yield* Console.log(yield* encodeJson(outcome.success));
          return;
        }

        attempt += 1;
        const error = outcome.failure;
        const payload: EscalationPayload = isPipelineError(error)
          ? {
              sourceSha,
              stage: error.stage,
              message: error.message,
              ...(error.logTail ? { logTail: error.logTail } : {}),
            }
          : {
              sourceSha,
              stage: "unexpected",
              message: errorText(error),
            };
        if (payload.stage === "worktree" && payload.message.includes("is still in use")) {
          writeSkippedBuildOutcome(
            stateDir,
            sourceSha,
            process.pid,
            "worktree-busy",
            RUNNER_STARTED_AT,
            runnerAttemptId(),
            payload.message,
          );
          progress.finish("skipped");
          yield* Console.error(yield* encodeJson({ status: "not-escalated", attempt, ...payload }));
          return yield* error;
        }
        const skipReason = releaseSkipReason(dryRun, payload.stage);
        if (skipReason !== undefined) {
          writeSkippedBuildOutcome(
            stateDir,
            sourceSha,
            process.pid,
            skipReason,
            RUNNER_STARTED_AT,
            runnerAttemptId(),
          );
          progress.finish("skipped");
          yield* Console.error(yield* encodeJson({ status: "not-escalated", attempt, ...payload }));
          return yield* error;
        }
        const disposition = releaseFailureDisposition({
          attempt,
          stage: payload.stage,
          ...(repairThreadId ? { repairThreadId } : {}),
        });
        if (disposition === "retry-silently") {
          yield* Console.error(yield* encodeJson({ status: "retrying", attempt, ...payload }));
          continue;
        }
        writeBuildOutcome(
          stateDir,
          sourceSha,
          process.pid,
          1,
          RUNNER_STARTED_AT,
          runnerAttemptId(),
        );
        progress.finish("failed", { stage: payload.stage, message: payload.message });

        const escalation = noEscalate
          ? { escalated: false, channel: "disabled" as const }
          : yield* escalateReleaseFailure({
              stateDir,
              payload,
              ...(webhookUrl ? { webhookUrl } : {}),
              threadId: escalateThread,
              ...(repairThreadId ? { repairThreadId } : {}),
              notify: disposition === "repair-quietly" ? "repair" : "owner",
            });
        yield* Console.error(yield* encodeJson({ status: "failed", ...payload, escalation }));
        return yield* error;
      }
    }),
);

if (import.meta.main) {
  Command.run(command, { version: "1" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}

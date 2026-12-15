// oxlint-disable-next-line effecttsgo/node-builtin-import -- Each watcher launch gets its own attempt id.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Spawning and killing exact captured child PID trees requires node:child_process.
import * as NodeChildProcess from "node:child_process";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The build child writes to its own log file so it does not inherit the watcher's pipe.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The build log path is joined without the Effect Path service.
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import {
  isProcessAlive,
  lockStampPredatesBoot,
  processStartedAfter,
} from "./android-version-allocator.ts";
import { classifyAndroidReleasePath } from "../personal-android-release.ts";

export const SUPERSEDE_RELEVANT_COMMIT_THRESHOLD = 3;

export type SkippedBuildReason = "dry-run" | "lock-busy" | "worktree-busy" | "irrelevant";

export function countRelevantCommitsFromGitLog(output: string): number {
  let relevant = 0;
  let inCommit = false;
  let commitHasRelevant = false;
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    if (line.startsWith("COMMIT:")) {
      if (inCommit && commitHasRelevant) relevant += 1;
      inCommit = true;
      commitHasRelevant = false;
      continue;
    }
    if (inCommit && !commitHasRelevant && classifyAndroidReleasePath(line) !== "irrelevant") {
      commitHasRelevant = true;
    }
  }
  if (inCommit && commitHasRelevant) relevant += 1;
  return relevant;
}

export async function countRelevantCommitsSince(
  repoRoot: string,
  fromSha: string,
  toSha: string,
): Promise<number | undefined> {
  if (fromSha === toSha) return 0;
  const execGit = (args: ReadonlyArray<string>) =>
    new Promise<{ readonly ok: boolean; readonly stdout: string }>((resolve) => {
      NodeChildProcess.execFile(
        "git",
        args,
        { cwd: repoRoot, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
        (error, stdout) => {
          resolve({ ok: error === null, stdout: error === null ? stdout : "" });
        },
      );
    });
  const ancestor = await execGit(["merge-base", "--is-ancestor", fromSha, toSha]);
  if (!ancestor.ok) return undefined;
  const log = await execGit([
    "-c",
    "core.quotepath=false",
    "log",
    "--first-parent",
    "-m",
    "--no-renames",
    "--diff-filter=ACDMRTUXB",
    "--format=COMMIT:%H",
    "--name-only",
    `${fromSha}..${toSha}`,
  ]);
  if (!log.ok) return undefined;
  return countRelevantCommitsFromGitLog(log.stdout);
}

function isoNow(): string {
  return DateTime.formatIso(DateTime.nowUnsafe());
}

function isoFromEpoch(ms: number): string {
  return DateTime.formatIso(DateTime.makeUnsafe(ms));
}

export interface RunningBuildHandle {
  readonly sha: string;
  readonly pid: number | undefined;
  readonly attemptId?: string;
  readonly legacy?: boolean;
  readonly done: Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>;
  readonly cancel: () => Promise<boolean | void>;
}

/** A build the current watcher started has an attemptId. A pre-upgrade adopt is legacy. */
export interface AttemptMatch {
  readonly attemptId?: string;
  readonly legacy?: boolean;
  readonly startedAt?: string;
}

export interface AttemptOutcome {
  readonly skipped: boolean;
  readonly reason: string | undefined;
  readonly exitCode: number | undefined;
  readonly detail?: string;
}

export type ExternalBuildMatch = "ours" | "other" | "unknown";

export interface WatcherRunner {
  readonly resolveMainSha: () => Promise<string>;
  readonly startBuild: (sha: string) => RunningBuildHandle;
  readonly onEvent?: (event: WatcherEvent) => void;
  readonly readAttemptOutcome?: (
    sha: string,
    pid: number,
    attempt: AttemptMatch,
  ) => AttemptOutcome | undefined;
  readonly attemptIsFinalizing?: (sha: string, pid: number) => boolean;
  readonly readBuildOutcome?: (
    sha: string,
    pid: number,
    attempt?: AttemptMatch,
  ) => number | undefined;
  readonly isSkippedBuildOutcome?: (sha: string, pid: number, attempt?: AttemptMatch) => boolean;
  readonly readSkippedBuildReason?: (
    sha: string,
    pid: number,
    attempt?: AttemptMatch,
  ) => SkippedBuildReason | undefined;
  readonly countRelevantCommits?: (fromSha: string, toSha: string) => Promise<number | undefined>;
  readonly recordSkippedOutcome?: (sha: string, reason: "irrelevant") => void;
  readonly failureRecordSince?: (sha: string, sinceMs: number, attempt?: AttemptMatch) => boolean;
  readonly recordBuildOutcome?: (
    sha: string,
    pid: number,
    exitCode: number,
    attempt?: AttemptMatch,
  ) => void;
  readonly externalBuildMatch?: (pid: number, sha: string) => ExternalBuildMatch;
  readonly cancelExternal?: (pid: number, sha: string) => Promise<boolean | void>;
}

export type WatcherEvent =
  | { readonly type: "initialized"; readonly sha: string }
  | { readonly type: "build_started"; readonly sha: string; readonly pid: number | undefined }
  | { readonly type: "build_cancelled"; readonly cancelledSha: string; readonly nextSha: string }
  | {
      readonly type: "build_finished";
      readonly sha: string;
      readonly exitCode: number | null;
      readonly superseded: boolean;
    }
  | { readonly type: "build_skipped"; readonly sha: string; readonly reason: "irrelevant" }
  | { readonly type: "retries_exhausted"; readonly sha: string; readonly attemptId?: string }
  | { readonly type: "lock_busy_repeated"; readonly sha: string; readonly attemptId?: string }
  | {
      readonly type: "worktree_busy_repeated";
      readonly sha: string;
      readonly message: string;
      readonly attemptId?: string;
    }
  | { readonly type: "external_build_unknown"; readonly sha: string; readonly pid: number };

const WatcherStateSchema = Schema.Struct({
  version: Schema.Literal(1),
  lastCompletedSha: Schema.optional(Schema.String),
  lastAttemptedSha: Schema.optional(Schema.String),
  lastExitCode: Schema.optional(Schema.NullOr(Schema.Int)),
  interruptedSha: Schema.optional(Schema.String),
  interruptedCount: Schema.optional(Schema.Int),
  retriesExhausted: Schema.optional(Schema.Boolean),
  activeBuildPid: Schema.optional(Schema.Int),
  activeBuildSha: Schema.optional(Schema.String),
  activeBuildStartedAt: Schema.optional(Schema.Int),
  activeBuildAttemptId: Schema.optional(Schema.String),
  updatedAt: Schema.NonEmptyString,
});
type WatcherState = typeof WatcherStateSchema.Type;
const decodeWatcherState = Schema.decodeEffect(Schema.fromJsonString(WatcherStateSchema));
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

// Stop-Process/TerminateProcess(-1) exits 0xFFFFFFFF and Ctrl-C/console close exits 0xC000013A.
// taskkill /F exits 1, which classifyBuildExit already marks interrupted without a failure record.
const KILLED_EXIT_CODE = 4294967295;
const CTRL_C_EXIT_CODE = 0xc000013a;

export interface WatcherRestartState {
  readonly lastCompletedSha?: string | undefined;
  readonly lastAttemptedSha?: string | undefined;
  readonly lastExitCode?: number | null | undefined;
  readonly interruptedSha?: string | undefined;
  readonly interruptedCount?: number | undefined;
  readonly retriesExhausted?: boolean | undefined;
  readonly activeBuildPid?: number | undefined;
  readonly activeBuildSha?: string | undefined;
  readonly activeBuildStartedAt?: number | undefined;
  readonly activeBuildAttemptId?: string | undefined;
}

export function initialAttemptedShaForRestart(
  state: WatcherRestartState | undefined,
): string | undefined {
  if (!state?.lastAttemptedSha) return undefined;
  if (state.retriesExhausted) return state.lastAttemptedSha;
  if (state.interruptedSha === state.lastAttemptedSha) return undefined;
  if (
    state.lastExitCode === null ||
    state.lastExitCode === KILLED_EXIT_CODE ||
    state.lastExitCode === CTRL_C_EXIT_CODE
  ) {
    return undefined;
  }
  // An older watcher stored the SHA when the build started. A finished failure
  // records lastExitCode. No exit code means the process was killed mid-build.
  if (state.lastExitCode === undefined && state.lastAttemptedSha !== state.lastCompletedSha) {
    return undefined;
  }
  return state.lastAttemptedSha;
}

function watcherSnapshotKey(state: Omit<WatcherState, "version" | "updatedAt">): string {
  return [
    state.lastCompletedSha ?? "",
    state.lastAttemptedSha ?? "",
    state.lastExitCode === undefined ? "" : String(state.lastExitCode),
    state.interruptedSha ?? "",
    state.interruptedCount === undefined ? "" : String(state.interruptedCount),
    state.retriesExhausted ? "1" : "",
    state.activeBuildSha ?? "",
    state.activeBuildPid === undefined ? "" : String(state.activeBuildPid),
    state.activeBuildStartedAt === undefined ? "" : String(state.activeBuildStartedAt),
    state.activeBuildAttemptId ?? "",
  ].join("\0");
}

const MAX_INTERRUPTED_RETRIES = 3;
export const MAX_CONSECUTIVE_LOCK_SKIPS = 3;
export const WORKTREE_BUSY_BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000] as const;
// Two release APKs, two OTA packs, and the shorter stages. An adopted pid we cannot
// identify is not left running past that.
export const MAX_EXTERNAL_BUILD_MS = 2 * 45 * 60 * 1000 + 2 * 15 * 60 * 1000 + 6 * 5 * 60 * 1000;

export function classifyBuildExit(input: {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly hasFailureRecord: boolean;
}): "success" | "failed" | "interrupted" {
  if (input.signal === null && input.code === 0) return "success";
  if (input.hasFailureRecord) return "failed";
  return "interrupted";
}

export function buildOutcomePath(stateDir: string, sha: string, pid: number): string {
  return NodePath.join(stateDir, "builds", `${sha}-${pid}.json`);
}

export function writeBuildOutcome(
  stateDir: string,
  sha: string,
  pid: number,
  exitCode: number,
  startedAt?: string,
  attemptId?: string,
): void {
  try {
    const dir = NodePath.join(stateDir, "builds");
    NodeFS.mkdirSync(dir, { recursive: true });
    const target = buildOutcomePath(stateDir, sha, pid);
    const body = `${JSON.stringify({
      sha,
      pid,
      ...(attemptId ? { attemptId } : {}),
      exitCode,
      startedAt: startedAt ?? isoNow(),
      finishedAt: isoNow(),
    })}\n`;
    const temp = `${target}.${process.pid}.tmp`;
    try {
      NodeFS.writeFileSync(temp, body);
      NodeFS.renameSync(temp, target);
    } finally {
      try {
        NodeFS.rmSync(temp, { force: true });
      } catch {
        // The rename already consumed the temp file.
      }
    }
  } catch {
    // The failure record and the watcher exit handler are the other copies.
  }
}

function readOutcomeFile(
  stateDir: string,
  sha: string,
  pid: number,
):
  | {
      readonly sha?: unknown;
      readonly pid?: unknown;
      readonly exitCode?: unknown;
      readonly skipped?: unknown;
      readonly reason?: unknown;
      readonly startedAt?: unknown;
      readonly attemptId?: unknown;
      readonly message?: unknown;
    }
  | undefined {
  try {
    return JSON.parse(NodeFS.readFileSync(buildOutcomePath(stateDir, sha, pid), "utf8")) as {
      sha?: unknown;
      pid?: unknown;
      exitCode?: unknown;
      skipped?: unknown;
      reason?: unknown;
      startedAt?: unknown;
      attemptId?: unknown;
      message?: unknown;
    };
  } catch {
    return undefined;
  }
}

function outcomeBelongsToAttempt(
  parsed: {
    readonly sha?: unknown;
    readonly pid?: unknown;
    readonly attemptId?: unknown;
  },
  sha: string,
  pid: number,
  attempt: AttemptMatch | undefined,
): boolean {
  if (typeof parsed.attemptId === "string" && parsed.attemptId.length > 0) {
    return attempt?.attemptId === parsed.attemptId;
  }
  if (attempt?.legacy !== true) return false;
  if (parsed.sha !== undefined && parsed.sha !== sha) return false;
  if (parsed.pid !== undefined && parsed.pid !== pid) return false;
  return true;
}

function readMatchingOutcome(stateDir: string, sha: string, pid: number, attempt?: AttemptMatch) {
  const parsed = readOutcomeFile(stateDir, sha, pid);
  if (!parsed || !outcomeBelongsToAttempt(parsed, sha, pid, attempt)) return undefined;
  return parsed;
}

export function readAttemptOutcome(
  stateDir: string,
  sha: string,
  pid: number,
  attempt?: AttemptMatch,
): AttemptOutcome | undefined {
  const parsed = readMatchingOutcome(stateDir, sha, pid, attempt);
  if (!parsed) return undefined;
  const detail = typeof parsed.message === "string" ? parsed.message : undefined;
  return {
    skipped: parsed.skipped === true,
    reason: typeof parsed.reason === "string" ? parsed.reason : undefined,
    exitCode: typeof parsed.exitCode === "number" ? parsed.exitCode : undefined,
    ...(detail !== undefined ? { detail } : {}),
  };
}

export function attemptOutcomeIsFinalizing(stateDir: string, sha: string, pid: number): boolean {
  const prefix = `${sha}-${pid}.`;
  try {
    return NodeFS.readdirSync(NodePath.join(stateDir, "builds")).some(
      (name) => name.startsWith(prefix) && name.endsWith(".tmp"),
    );
  } catch {
    return false;
  }
}

export function readBuildOutcome(
  stateDir: string,
  sha: string,
  pid: number,
  attempt?: AttemptMatch,
): number | undefined {
  const parsed = readAttemptOutcome(stateDir, sha, pid, attempt);
  if (!parsed || parsed.skipped) return undefined;
  return parsed.exitCode;
}

export function isSkippedBuildOutcome(
  stateDir: string,
  sha: string,
  pid: number,
  attempt?: AttemptMatch,
): boolean {
  return readAttemptOutcome(stateDir, sha, pid, attempt)?.skipped === true;
}

export function readSkippedBuildReason(
  stateDir: string,
  sha: string,
  pid: number,
  attempt?: AttemptMatch,
): SkippedBuildReason | undefined {
  const reason = readAttemptOutcome(stateDir, sha, pid, attempt)?.reason;
  if (
    reason === "dry-run" ||
    reason === "lock-busy" ||
    reason === "worktree-busy" ||
    reason === "irrelevant"
  ) {
    return reason;
  }
  return undefined;
}

export function clearBuildOutcome(stateDir: string, sha: string, pid: number): void {
  try {
    NodeFS.rmSync(buildOutcomePath(stateDir, sha, pid), { force: true });
  } catch {
    // A missing outcome is the usual start of a run.
  }
}

export function writeSkippedBuildOutcome(
  stateDir: string,
  sha: string,
  pid: number,
  reason: SkippedBuildReason,
  startedAt?: string,
  attemptId?: string,
  message?: string,
): void {
  try {
    const dir = NodePath.join(stateDir, "builds");
    NodeFS.mkdirSync(dir, { recursive: true });
    const target = buildOutcomePath(stateDir, sha, pid);
    // Main's watcher reads exitCode and ignores skipped. 0 would mark the SHA
    // built, so a dry-run records 1 and that watcher parks it. A lock-busy or
    // worktree-busy record has no exitCode, so that watcher retries the exit.
    // Three interrupts still park it. Stop the old watcher before merging.
    const body = `${JSON.stringify({
      sha,
      pid,
      ...(attemptId ? { attemptId } : {}),
      protocol: 2,
      skipped: true,
      reason,
      ...(reason === "dry-run" ? { exitCode: 1 } : {}),
      ...(message ? { message } : {}),
      startedAt: startedAt ?? isoNow(),
      finishedAt: isoNow(),
    })}\n`;
    const temp = `${target}.${process.pid}.tmp`;
    try {
      NodeFS.writeFileSync(temp, body);
      NodeFS.renameSync(temp, target);
    } finally {
      try {
        NodeFS.rmSync(temp, { force: true });
      } catch {
        // The rename already consumed the temp file.
      }
    }
  } catch {
    // A missing skip marker falls through to the process exit code.
  }
}

export function hasFailureRecordSince(
  stateDir: string,
  sha: string,
  sinceMs: number,
  attempt?: AttemptMatch,
): boolean {
  const dir = NodePath.join(stateDir, "failures");
  let names: string[];
  try {
    names = NodeFS.readdirSync(dir);
  } catch {
    return false;
  }
  const prefix = sha.slice(0, 12);
  return names.some((name) => {
    if (!name.startsWith(prefix) || !name.endsWith(".json")) return false;
    const filePath = NodePath.join(dir, name);
    try {
      const parsed = JSON.parse(NodeFS.readFileSync(filePath, "utf8")) as {
        sourceSha?: unknown;
        terminal?: unknown;
        attemptId?: unknown;
      };
      if (parsed.sourceSha !== sha || parsed.terminal === false) return false;
      const recordAttempt = typeof parsed.attemptId === "string" ? parsed.attemptId : undefined;
      if (attempt?.attemptId) return recordAttempt === attempt.attemptId;
      if (attempt !== undefined && attempt.legacy !== true) return false;
      if (attempt?.legacy === true && recordAttempt !== undefined) return false;
      // NTFS timestamps exposed to Node can sit a few milliseconds behind the attempt start.
      return NodeFS.statSync(filePath).mtimeMs + 2_000 >= sinceMs;
    } catch {
      return false;
    }
  });
}

// PowerShell `>>` writes UTF-16 with a BOM. Appending UTF-8 onto that file makes
// Get-Content read the tail as garbage. Move the old file aside once.
export function rotateLegacyUtf16Log(filePath: string): boolean {
  let bom: Buffer;
  try {
    const fd = NodeFS.openSync(filePath, "r");
    try {
      bom = Buffer.alloc(2);
      const read = NodeFS.readSync(fd, bom, 0, 2, 0);
      if (read < 2) return false;
    } finally {
      NodeFS.closeSync(fd);
    }
  } catch {
    return false;
  }
  const utf16Le = bom[0] === 0xff && bom[1] === 0xfe;
  const utf16Be = bom[0] === 0xfe && bom[1] === 0xff;
  if (!utf16Le && !utf16Be) return false;
  const rotated = `${filePath}.utf16.${process.pid}.${DateTime.toEpochMillis(DateTime.nowUnsafe())}`;
  try {
    NodeFS.renameSync(filePath, rotated);
    return true;
  } catch {
    return false;
  }
}

export const CANCEL_WAIT_MS = 5_000;

export function waitForBoolean(promise: Promise<boolean>, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    // oxlint-disable-next-line effecttsgo/global-timers -- A stuck taskkill must not hang the watcher tick.
    const timer = setTimeout(() => finish(false), timeoutMs);
    promise.then(finish, () => finish(false));
  });
}

export function confirmProcessStop(
  pid: number,
  options?: {
    readonly kill?: (pid: number) => Promise<boolean>;
    readonly exited?: Promise<boolean>;
    readonly isAlive?: (pid: number) => boolean;
  },
): Promise<boolean | undefined> {
  const kill = options?.kill ?? killProcessTree;
  const isAlive = options?.isAlive ?? isProcessAlive;
  return (async () => {
    const killLanded = await waitForBoolean(kill(pid), CANCEL_WAIT_MS);
    if (options?.exited !== undefined) {
      await waitForBoolean(options.exited, CANCEL_WAIT_MS);
    } else if (isAlive(pid)) {
      await waitForBoolean(
        new Promise<boolean>((resolve) => {
          // oxlint-disable-next-line effecttsgo/global-timers -- An adopted pid has no exit event. One wait is the exit check.
          setTimeout(() => resolve(!isAlive(pid)), CANCEL_WAIT_MS);
        }),
        CANCEL_WAIT_MS,
      );
    }
    if (isAlive(pid)) return false;
    if (killLanded) return true;
    return undefined;
  })();
}

export function killProcessTree(pid: number): Promise<boolean> {
  return new Promise((resolve) => {
    if (HostProcess.Platform.defaultValue() === "win32") {
      // Kill only the exact process tree rooted at the captured child PID.
      const killer = NodeChildProcess.spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.on("error", () => resolve(false));
      killer.on("close", (code) => resolve(code === 0));
      return;
    }
    try {
      process.kill(-pid, "SIGTERM");
      resolve(true);
    } catch {
      try {
        process.kill(pid, "SIGTERM");
        resolve(true);
      } catch {
        resolve(false);
      }
    }
  });
}

export function spawnReleaseBuildProcess(options: {
  readonly repoRoot: string;
  readonly sha: string;
  readonly stateDir: string;
  readonly worktreeRoot?: string;
  readonly extraArgs?: ReadonlyArray<string>;
  readonly attemptId?: string;
}): RunningBuildHandle {
  const attemptId = options.attemptId ?? NodeCrypto.randomUUID();
  const scriptPath = `${options.repoRoot}/scripts/run-personal-android-release.ts`;
  const args = [
    scriptPath,
    "--source",
    options.sha,
    "--state-dir",
    options.stateDir,
    ...(options.worktreeRoot ? ["--worktree-root", options.worktreeRoot] : []),
    ...(options.extraArgs ?? []),
  ];
  // Stdio is a file the parent closes. On Windows, detached does not leave the
  // child's job, so this only avoids inheriting the watcher's console handles.
  const logPath = NodePath.join(options.stateDir, "build.log");
  let logFd: number | undefined;
  try {
    NodeFS.mkdirSync(options.stateDir, { recursive: true });
    logFd = NodeFS.openSync(logPath, "a");
  } catch {
    logFd = undefined;
  }
  const stdio: NodeChildProcess.StdioOptions =
    logFd === undefined ? "ignore" : ["ignore", logFd, logFd];
  let child: NodeChildProcess.ChildProcess;
  try {
    child = NodeChildProcess.spawn(process.execPath, args, {
      cwd: options.repoRoot,
      env: { ...process.env, T3_ANDROID_ATTEMPT_ID: attemptId },
      stdio,
      detached: true,
      windowsHide: true,
    });
  } catch {
    if (logFd !== undefined) NodeFS.closeSync(logFd);
    return {
      sha: options.sha,
      attemptId,
      pid: undefined,
      done: Promise.resolve({ code: 1, signal: null }),
      cancel: async () => undefined,
    };
  }
  if (logFd !== undefined) NodeFS.closeSync(logFd);
  let exited = false;
  const done = new Promise<{
    readonly code: number | null;
    readonly signal: NodeJS.Signals | null;
  }>((resolve) => {
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (exited) return;
      exited = true;
      resolve({ code, signal });
    };
    // 'exit' does not wait for a grandchild to drop an inherited log handle.
    child.on("exit", (code, signal) => finish(code, signal));
    child.on("error", () => finish(1, null));
  });
  const cancel = async (): Promise<boolean | void> => {
    if (child.pid === undefined) return exited ? undefined : false;
    if (exited) return undefined;
    return confirmProcessStop(child.pid, {
      exited: done.then(
        () => true,
        () => false,
      ),
    });
  };
  return { sha: options.sha, attemptId, pid: child.pid, done, cancel };
}

export interface WatchControllerOptions {
  readonly debounceMs: number;
  readonly initialCompletedSha?: string;
  readonly initialAttemptedSha?: string;
  readonly initialLastExitCode?: number | null;
  readonly initialInterruptedSha?: string;
  readonly initialExternalBuild?: {
    readonly sha: string;
    readonly pid: number;
    readonly startedAt?: number;
    readonly attemptId?: string;
    readonly legacy?: boolean;
  };
  readonly initialInterruptedCount?: number;
  readonly initialRetriesExhausted?: boolean;
  readonly buildOnStart?: boolean;
  readonly dryRun?: boolean;
  readonly supersedeRelevantCommits?: number;
}

export function adoptedBuildFromState(
  state: WatcherRestartState | undefined,
): WatchControllerOptions["initialExternalBuild"] {
  if (state?.activeBuildPid === undefined || state.activeBuildSha === undefined) return undefined;
  return {
    sha: state.activeBuildSha,
    pid: state.activeBuildPid,
    startedAt: state.activeBuildStartedAt ?? DateTime.toEpochMillis(DateTime.nowUnsafe()),
    ...(state.activeBuildAttemptId ? { attemptId: state.activeBuildAttemptId } : { legacy: true }),
  };
}

export function watchRestartOptions(
  state: WatcherRestartState | undefined,
  extras: { readonly debounceMs: number; readonly buildOnStart: boolean },
): WatchControllerOptions {
  const attemptedSha = initialAttemptedShaForRestart(state);
  const adopted = adoptedBuildFromState(state);
  return {
    debounceMs: extras.debounceMs,
    buildOnStart: extras.buildOnStart,
    ...(state?.lastCompletedSha ? { initialCompletedSha: state.lastCompletedSha } : {}),
    ...(attemptedSha ? { initialAttemptedSha: attemptedSha } : {}),
    ...(state?.lastExitCode !== undefined ? { initialLastExitCode: state.lastExitCode } : {}),
    ...(state?.interruptedSha ? { initialInterruptedSha: state.interruptedSha } : {}),
    ...(state?.interruptedCount ? { initialInterruptedCount: state.interruptedCount } : {}),
    ...(state?.retriesExhausted ? { initialRetriesExhausted: true } : {}),
    ...(adopted ? { initialExternalBuild: adopted } : {}),
  };
}

export class MainReleaseWatchController {
  private readonly runner: WatcherRunner;
  private readonly options: WatchControllerOptions;
  private lastCompletedSha: string | undefined;
  private lastAttemptedSha: string | undefined;
  private lastExitCode: number | null | undefined;
  private interruptedSha: string | undefined;
  private interruptedCount = 0;
  private retriesExhausted = false;
  private buildStartedAt: number | undefined;
  private externalConfirmed = false;
  private externalUnknownLogged = false;
  private externalBuild: {
    readonly sha: string;
    readonly pid: number;
    readonly startedAt?: number;
    readonly attemptId?: string;
    readonly legacy?: boolean;
  } | null = null;
  private active: {
    readonly handle: RunningBuildHandle;
    superseded: boolean;
    cancelling: boolean;
    settled: boolean;
    finishedLogged: boolean;
    exited: { readonly code: number | null; readonly signal: NodeJS.Signals | null } | undefined;
  } | null = null;
  private pendingSha: string | undefined;
  private pendingSinceMs = 0;
  private lastDryRunSha: string | undefined;
  private lockSkipSha: string | undefined;
  private lockSkipCount = 0;
  private lockSkipAlerted = false;
  private lastTickMs = 0;
  private worktreeBusySha: string | undefined;
  private worktreeBusyCount = 0;
  private worktreeBusyAlerted = false;
  private worktreeBusyUntil = 0;
  private worktreeBusyDetail: string | undefined;
  private readonly relevantCommitCache = new Map<string, number>();

  constructor(runner: WatcherRunner, options: WatchControllerOptions) {
    this.runner = runner;
    this.options = options;
    this.lastCompletedSha = options.initialCompletedSha;
    this.lastAttemptedSha = options.initialAttemptedSha;
    this.lastExitCode = options.initialLastExitCode;
    this.interruptedSha = options.initialInterruptedSha;
    this.interruptedCount = options.initialInterruptedCount ?? 0;
    this.retriesExhausted = options.initialRetriesExhausted ?? false;
    this.externalBuild = options.initialExternalBuild ?? null;
    this.buildStartedAt = options.initialExternalBuild?.startedAt;
  }

  getActiveSha(): string | undefined {
    return this.active?.handle.sha;
  }

  getLastCompletedSha(): string | undefined {
    return this.lastCompletedSha;
  }

  getLastAttemptedSha(): string | undefined {
    return this.lastAttemptedSha;
  }

  getInterruptedSha(): string | undefined {
    return this.interruptedSha;
  }

  stateSnapshot(): Omit<WatcherState, "version" | "updatedAt"> {
    const activePid = this.active?.handle.pid ?? this.externalBuild?.pid;
    const activeSha = this.active?.handle.sha ?? this.externalBuild?.sha;
    return {
      ...(this.lastCompletedSha ? { lastCompletedSha: this.lastCompletedSha } : {}),
      ...(this.lastAttemptedSha ? { lastAttemptedSha: this.lastAttemptedSha } : {}),
      ...(this.lastExitCode !== undefined ? { lastExitCode: this.lastExitCode } : {}),
      ...(this.interruptedSha ? { interruptedSha: this.interruptedSha } : {}),
      ...(this.interruptedCount > 0 ? { interruptedCount: this.interruptedCount } : {}),
      ...(this.retriesExhausted ? { retriesExhausted: true } : {}),
      ...(activePid !== undefined && activeSha
        ? {
            activeBuildPid: activePid,
            activeBuildSha: activeSha,
            ...(this.buildStartedAt !== undefined
              ? { activeBuildStartedAt: this.buildStartedAt }
              : {}),
            ...((this.active?.handle.attemptId ?? this.externalBuild?.attemptId)
              ? {
                  activeBuildAttemptId:
                    this.active?.handle.attemptId ?? this.externalBuild?.attemptId,
                }
              : {}),
          }
        : {}),
    };
  }

  private emitBuildFinished(sha: string, exitCode: number | null, superseded: boolean): void {
    this.runner.onEvent?.({
      type: "build_finished",
      sha,
      exitCode,
      superseded,
    });
  }

  private resetLockSkips(): void {
    this.lockSkipCount = 0;
    this.lockSkipAlerted = false;
    this.lockSkipSha = undefined;
  }

  private resetWorktreeBusy(): void {
    this.worktreeBusySha = undefined;
    this.worktreeBusyCount = 0;
    this.worktreeBusyAlerted = false;
    this.worktreeBusyUntil = 0;
    this.worktreeBusyDetail = undefined;
  }

  private noteSuccess(sha: string): void {
    this.lastCompletedSha = sha;
    this.lastAttemptedSha = sha;
    this.lastExitCode = 0;
    this.interruptedSha = undefined;
    this.interruptedCount = 0;
    this.retriesExhausted = false;
    this.lastDryRunSha = undefined;
    this.resetLockSkips();
    this.resetWorktreeBusy();
  }

  private noteFailure(sha: string, code: number | null): void {
    this.lastAttemptedSha = sha;
    this.lastExitCode = code ?? 1;
    this.interruptedSha = undefined;
    this.interruptedCount = 0;
    this.retriesExhausted = false;
    this.resetLockSkips();
    this.resetWorktreeBusy();
  }

  private noteInterrupted(sha: string, code: number | null, attempt?: AttemptMatch): void {
    this.resetLockSkips();
    this.resetWorktreeBusy();
    if (this.interruptedSha !== sha) this.interruptedCount = 0;
    this.interruptedCount += 1;
    if (this.interruptedCount >= MAX_INTERRUPTED_RETRIES) {
      this.lastAttemptedSha = sha;
      this.lastExitCode = code ?? KILLED_EXIT_CODE;
      this.interruptedSha = undefined;
      this.interruptedCount = 0;
      this.retriesExhausted = true;
      this.runner.onEvent?.({
        type: "retries_exhausted",
        sha,
        ...(attempt?.attemptId ? { attemptId: attempt.attemptId } : {}),
      });
      return;
    }
    this.interruptedSha = sha;
    this.retriesExhausted = false;
    if (this.lastAttemptedSha === sha) {
      this.lastAttemptedSha = undefined;
      this.lastExitCode = null;
    }
  }

  private attemptFor(handle: {
    readonly attemptId?: string | undefined;
    readonly legacy?: boolean | undefined;
    readonly startedAt?: number | undefined;
  }): AttemptMatch {
    return {
      ...(handle.attemptId ? { attemptId: handle.attemptId } : {}),
      ...(handle.legacy ? { legacy: true } : {}),
      ...(handle.startedAt !== undefined
        ? { startedAt: isoFromEpoch(handle.startedAt) }
        : this.buildStartedAt !== undefined
          ? { startedAt: isoFromEpoch(this.buildStartedAt) }
          : {}),
    };
  }

  private readDecision(
    sha: string,
    pid: number,
    attempt: AttemptMatch,
  ): AttemptOutcome | undefined {
    if (this.runner.readAttemptOutcome) return this.runner.readAttemptOutcome(sha, pid, attempt);
    const skipped = this.runner.isSkippedBuildOutcome?.(sha, pid, attempt) === true;
    const reason = this.runner.readSkippedBuildReason?.(sha, pid, attempt);
    const exitCode = this.runner.readBuildOutcome?.(sha, pid, attempt);
    if (!skipped && reason === undefined && exitCode === undefined) return undefined;
    return { skipped, reason, exitCode };
  }

  private async publishedBeforeCancel(
    sha: string,
    pid: number,
    attempt: AttemptMatch,
  ): Promise<AttemptOutcome | undefined> {
    const ready = (outcome: AttemptOutcome | undefined) =>
      outcome !== undefined && (outcome.skipped || typeof outcome.exitCode === "number");
    const first = this.readDecision(sha, pid, attempt);
    if (ready(first)) return first;
    if (this.runner.attemptIsFinalizing?.(sha, pid) === true) {
      for (let wait = 0; wait < 20; wait += 1) {
        // oxlint-disable-next-line effecttsgo/global-timers -- The runner is renaming its outcome file. One second is enough to read it.
        await new Promise((resolve) => setTimeout(resolve, 50));
        const next = this.readDecision(sha, pid, attempt);
        if (ready(next)) return next;
      }
    }
    const again = this.readDecision(sha, pid, attempt);
    return ready(again) ? again : undefined;
  }

  private settleFromPublished(
    sha: string,
    published: AttemptOutcome,
    attempt?: AttemptMatch,
  ): void {
    if (published.skipped) {
      this.noteSkipped(sha, published.reason, attempt, published.detail);
      return;
    }
    if (published.exitCode === 0) this.noteSuccess(sha);
    else if (typeof published.exitCode === "number") this.noteFailure(sha, published.exitCode);
  }

  private noteWorktreeBusy(sha: string, detail: string | undefined, attempt?: AttemptMatch): void {
    if (this.worktreeBusySha !== sha) {
      this.worktreeBusySha = sha;
      this.worktreeBusyCount = 0;
      this.worktreeBusyAlerted = false;
      this.worktreeBusyDetail = undefined;
    }
    if (detail !== undefined && detail.length > 0) {
      this.worktreeBusyDetail = detail;
    }
    this.worktreeBusyCount += 1;
    const step =
      WORKTREE_BUSY_BACKOFF_MS[
        Math.min(this.worktreeBusyCount - 1, WORKTREE_BUSY_BACKOFF_MS.length - 1)
      ] ?? WORKTREE_BUSY_BACKOFF_MS[2];
    this.worktreeBusyUntil = this.lastTickMs + step;
    if (this.lastAttemptedSha === sha) {
      this.lastAttemptedSha = undefined;
      this.lastExitCode = null;
    }
    if (this.worktreeBusyCount < 3 || this.worktreeBusyAlerted) return;
    this.worktreeBusyAlerted = true;
    const effectiveDetail =
      detail !== undefined && detail.length > 0 ? detail : this.worktreeBusyDetail;
    const message =
      effectiveDetail !== undefined && effectiveDetail.length > 0
        ? effectiveDetail
        : `Release worktree for ${sha} is still in use`;
    this.runner.onEvent?.({
      type: "worktree_busy_repeated",
      sha,
      message,
      ...(attempt?.attemptId ? { attemptId: attempt.attemptId } : {}),
    });
  }

  private async countRelevantCommitsCached(
    fromSha: string,
    toSha: string,
  ): Promise<number | undefined> {
    if (fromSha === toSha) return 0;
    if (!this.runner.countRelevantCommits) return undefined;
    const key = `${fromSha}..${toSha}`;
    const cached = this.relevantCommitCache.get(key);
    if (cached !== undefined) return cached;
    let count: number | undefined;
    try {
      count = await this.runner.countRelevantCommits(fromSha, toSha);
    } catch {
      return undefined;
    }
    if (typeof count === "number" && Number.isFinite(count) && count >= 0) {
      if (this.relevantCommitCache.size >= 128) this.relevantCommitCache.clear();
      this.relevantCommitCache.set(key, count);
      return count;
    }
    return undefined;
  }

  private async shouldSupersede(buildingSha: string, mainSha: string): Promise<boolean> {
    if (mainSha === buildingSha) return false;
    if (!this.runner.countRelevantCommits) return true;
    const threshold = this.options.supersedeRelevantCommits ?? SUPERSEDE_RELEVANT_COMMIT_THRESHOLD;
    const relevant = await this.countRelevantCommitsCached(buildingSha, mainSha);
    return relevant !== undefined && relevant >= threshold;
  }

  private noteSkipped(
    sha: string,
    reason: string | undefined,
    attempt?: AttemptMatch,
    detail?: string,
  ): void {
    if (reason === "dry-run" && this.options.dryRun === true) {
      this.lastDryRunSha = sha;
      this.resetLockSkips();
      return;
    }
    if (reason === "dry-run") {
      this.resetLockSkips();
      return;
    }
    if (reason === "irrelevant") {
      if (this.options.dryRun === true) {
        this.lastDryRunSha = sha;
        this.resetLockSkips();
        this.resetWorktreeBusy();
      } else {
        this.noteSuccess(sha);
      }
      return;
    }
    if (reason === "worktree-busy") {
      this.noteWorktreeBusy(sha, detail, attempt);
      return;
    }
    if (reason !== "lock-busy") {
      this.resetLockSkips();
      this.noteInterrupted(sha, null, attempt);
      return;
    }
    if (this.lockSkipSha !== sha) {
      this.lockSkipSha = sha;
      this.lockSkipCount = 0;
      this.lockSkipAlerted = false;
    }
    this.lockSkipCount += 1;
    if (this.lockSkipCount < MAX_CONSECUTIVE_LOCK_SKIPS || this.lockSkipAlerted) return;
    this.lockSkipAlerted = true;
    this.runner.onEvent?.({
      type: "lock_busy_repeated",
      sha,
      ...(attempt?.attemptId ? { attemptId: attempt.attemptId } : {}),
    });
  }

  private settleObservedExit(
    sha: string,
    pid: number | undefined,
    code: number | null,
    signal: NodeJS.Signals | null,
    attempt: AttemptMatch,
    sinceMs: number | undefined,
  ): void {
    const decision = pid !== undefined ? this.readDecision(sha, pid, attempt) : undefined;
    if (decision?.skipped) {
      this.noteSkipped(sha, decision.reason, attempt, decision.detail);
      return;
    }
    if (decision?.exitCode === 0) {
      this.noteSuccess(sha);
      return;
    }
    if (typeof decision?.exitCode === "number") {
      this.noteFailure(sha, decision.exitCode);
      return;
    }
    const hasFailureRecord =
      this.runner.failureRecordSince?.(sha, sinceMs ?? Number.POSITIVE_INFINITY, attempt) ?? false;
    const kind = classifyBuildExit({
      code,
      signal,
      hasFailureRecord,
    });
    if (kind === "success") {
      this.noteSuccess(sha);
      if (pid !== undefined) this.runner.recordBuildOutcome?.(sha, pid, 0, attempt);
      return;
    }
    if (kind === "failed") {
      this.noteFailure(sha, code);
      return;
    }
    this.noteInterrupted(sha, code, attempt);
  }

  async initialize(nowMs: number): Promise<string> {
    const sha = (await this.runner.resolveMainSha()).trim();
    this.runner.onEvent?.({ type: "initialized", sha });
    // A build saved from the previous process is still the current attempt.
    // Seeding lastCompleted here would mark that SHA finished before it is.
    if (
      this.lastCompletedSha === undefined &&
      this.lastAttemptedSha === undefined &&
      this.interruptedSha === undefined &&
      !this.options.buildOnStart &&
      this.externalBuild === null
    ) {
      this.lastCompletedSha = sha;
      return sha;
    }
    if (sha !== this.lastCompletedSha) {
      this.pendingSha = sha;
      this.pendingSinceMs = nowMs;
    }
    return sha;
  }

  async tick(nowMs: number): Promise<{
    readonly mainSha: string;
    readonly action:
      | "idle"
      | "debouncing"
      | "started"
      | "cancelled_and_queued"
      | "running"
      | "skipped";
  }> {
    this.lastTickMs = nowMs;
    const mainSha = (await this.runner.resolveMainSha()).trim();

    if (this.externalBuild) {
      const held = this.externalBuild;
      const heldAttempt = this.attemptFor(held);
      const heldOutcome = this.readDecision(held.sha, held.pid, heldAttempt);
      if (heldOutcome?.skipped === true) {
        this.externalBuild = null;
        this.externalConfirmed = false;
        this.externalUnknownLogged = false;
        this.noteSkipped(held.sha, heldOutcome.reason, heldAttempt, heldOutcome.detail);
        this.emitBuildFinished(held.sha, heldOutcome.exitCode ?? null, false);
      } else {
        const outcome = heldOutcome?.exitCode;
        const failed =
          this.runner.failureRecordSince?.(
            held.sha,
            held.startedAt ?? Number.POSITIVE_INFINITY,
            heldAttempt,
          ) ?? false;
        const settleHeld = () => {
          this.externalBuild = null;
          this.externalConfirmed = false;
          this.externalUnknownLogged = false;
          if (outcome === 0) {
            this.noteSuccess(held.sha);
            this.emitBuildFinished(held.sha, 0, false);
          } else if (typeof outcome === "number" || failed) {
            const exitCode = outcome ?? 1;
            this.noteFailure(held.sha, exitCode);
            this.emitBuildFinished(held.sha, exitCode, false);
          } else {
            this.settleObservedExit(held.sha, held.pid, null, null, heldAttempt, held.startedAt);
            this.emitBuildFinished(held.sha, null, false);
          }
        };
        if (outcome === 0 || (typeof outcome === "number" && outcome !== 0) || failed) {
          settleHeld();
        } else {
          const alive = isProcessAlive(held.pid);
          const startedIso =
            held.startedAt !== undefined ? isoFromEpoch(held.startedAt) : undefined;
          const reused = alive && processStartedAfter(held.pid, startedIso);
          const predatesBoot = startedIso !== undefined && lockStampPredatesBoot(startedIso);
          const expired =
            held.startedAt !== undefined && nowMs >= held.startedAt + MAX_EXTERNAL_BUILD_MS;
          if (!alive || predatesBoot || reused) this.externalConfirmed = false;
          if (!alive || predatesBoot || reused || (expired && !this.externalConfirmed)) {
            settleHeld();
          } else {
            const match: ExternalBuildMatch = this.externalConfirmed
              ? "ours"
              : (this.runner.externalBuildMatch?.(held.pid, held.sha) ?? "unknown");
            if (match === "ours" && !reused) {
              this.externalConfirmed = true;
              if (mainSha === held.sha || !(await this.shouldSupersede(held.sha, mainSha))) {
                return { mainSha, action: "running" };
              }
              const published = await this.publishedBeforeCancel(held.sha, held.pid, heldAttempt);
              if (published) {
                this.externalBuild = null;
                this.externalConfirmed = false;
                this.externalUnknownLogged = false;
                this.settleFromPublished(held.sha, published, heldAttempt);
                this.emitBuildFinished(held.sha, published.exitCode ?? null, false);
              } else {
                const killed = this.runner.cancelExternal
                  ? await this.runner.cancelExternal(held.pid, held.sha)
                  : false;
                if (killed === false) return { mainSha, action: "running" };
                this.externalBuild = null;
                this.externalConfirmed = false;
                this.externalUnknownLogged = false;
                const after = this.readDecision(held.sha, held.pid, heldAttempt);
                if (after && (after.skipped || typeof after.exitCode === "number")) {
                  this.settleFromPublished(held.sha, after, heldAttempt);
                  this.emitBuildFinished(held.sha, after.exitCode ?? null, false);
                } else if (killed === true) {
                  this.emitBuildFinished(held.sha, null, true);
                  this.runner.onEvent?.({
                    type: "build_cancelled",
                    cancelledSha: held.sha,
                    nextSha: mainSha,
                  });
                } else {
                  this.settleObservedExit(
                    held.sha,
                    held.pid,
                    null,
                    null,
                    heldAttempt,
                    held.startedAt,
                  );
                  this.emitBuildFinished(held.sha, null, false);
                }
              }
              this.pendingSha = mainSha;
              this.pendingSinceMs = nowMs;
              return { mainSha, action: "cancelled_and_queued" };
            }
            if (match === "unknown" && !expired) {
              if (!this.externalUnknownLogged) {
                this.externalUnknownLogged = true;
                this.runner.onEvent?.({
                  type: "external_build_unknown",
                  sha: held.sha,
                  pid: held.pid,
                });
              }
              return { mainSha, action: "running" };
            }
            settleHeld();
          }
        }
      }
    }

    if (this.active) {
      if (
        mainSha !== this.active.handle.sha &&
        (await this.shouldSupersede(this.active.handle.sha, mainSha))
      ) {
        const current = this.active;
        const pid = current.handle.pid;
        const startedAt = this.buildStartedAt;
        const attempt = this.attemptFor({ ...current.handle, startedAt });
        current.cancelling = true;
        this.active = null;
        const finishIfExited = (superseded: boolean) => {
          if (current.exited === undefined || current.finishedLogged) return;
          current.finishedLogged = true;
          this.emitBuildFinished(current.handle.sha, current.exited.code, superseded);
        };
        const published =
          pid !== undefined
            ? await this.publishedBeforeCancel(current.handle.sha, pid, attempt)
            : undefined;
        if (published) {
          current.settled = true;
          current.superseded = false;
          current.cancelling = false;
          this.settleFromPublished(current.handle.sha, published, attempt);
          finishIfExited(false);
        } else {
          const killed = await current.handle.cancel();
          if (killed === false) {
            current.cancelling = false;
            if (current.exited !== undefined) {
              if (!current.settled) {
                current.settled = true;
                this.settleObservedExit(
                  current.handle.sha,
                  pid,
                  current.exited.code,
                  current.exited.signal,
                  attempt,
                  startedAt,
                );
              }
              finishIfExited(false);
              this.pendingSha = mainSha;
              this.pendingSinceMs = nowMs;
              return { mainSha, action: "cancelled_and_queued" };
            }
            this.active = current;
            return { mainSha, action: "running" };
          }
          const after =
            pid !== undefined ? this.readDecision(current.handle.sha, pid, attempt) : undefined;
          if (after && (after.skipped || typeof after.exitCode === "number")) {
            current.settled = true;
            current.superseded = false;
            current.cancelling = false;
            this.settleFromPublished(current.handle.sha, after, attempt);
            finishIfExited(false);
          } else if (killed === true) {
            current.settled = true;
            current.superseded = true;
            current.cancelling = false;
            finishIfExited(true);
            this.runner.onEvent?.({
              type: "build_cancelled",
              cancelledSha: current.handle.sha,
              nextSha: mainSha,
            });
          } else {
            current.superseded = false;
            current.cancelling = false;
            if (current.exited !== undefined && !current.settled) {
              current.settled = true;
              this.settleObservedExit(
                current.handle.sha,
                pid,
                current.exited.code,
                current.exited.signal,
                attempt,
                startedAt,
              );
              finishIfExited(false);
            } else {
              current.settled = true;
            }
          }
        }
        this.pendingSha = mainSha;
        this.pendingSinceMs = nowMs;
        return { mainSha, action: "cancelled_and_queued" };
      }
      return { mainSha, action: "running" };
    }

    if (
      mainSha === this.lastCompletedSha ||
      mainSha === this.lastDryRunSha ||
      (mainSha === this.lastAttemptedSha && mainSha !== this.interruptedSha)
    ) {
      this.pendingSha = undefined;
      return { mainSha, action: "idle" };
    }

    if (this.pendingSha !== mainSha) {
      this.pendingSha = mainSha;
      this.pendingSinceMs = nowMs;
      if (this.options.debounceMs > 0) {
        return { mainSha, action: "debouncing" };
      }
    }

    if (nowMs - this.pendingSinceMs < this.options.debounceMs) {
      return { mainSha, action: "debouncing" };
    }

    if (this.worktreeBusySha !== undefined && this.worktreeBusySha !== mainSha) {
      this.resetWorktreeBusy();
    }
    if (this.worktreeBusySha === mainSha && nowMs < this.worktreeBusyUntil) {
      return { mainSha, action: "debouncing" };
    }

    if (this.lastCompletedSha !== undefined && this.runner.countRelevantCommits !== undefined) {
      const relevant = await this.countRelevantCommitsCached(this.lastCompletedSha, mainSha);
      if (relevant === 0) {
        this.pendingSha = undefined;
        this.externalBuild = null;
        this.externalUnknownLogged = false;
        this.noteSkipped(mainSha, "irrelevant");
        this.runner.recordSkippedOutcome?.(mainSha, "irrelevant");
        this.runner.onEvent?.({ type: "build_skipped", sha: mainSha, reason: "irrelevant" });
        return { mainSha, action: "skipped" };
      }
    }

    this.pendingSha = undefined;
    this.externalBuild = null;
    this.externalUnknownLogged = false;
    const handle = this.runner.startBuild(mainSha);
    this.buildStartedAt = DateTime.toEpochMillis(DateTime.nowUnsafe());
    const startedAt = this.buildStartedAt;
    const activeEntry: NonNullable<MainReleaseWatchController["active"]> = {
      handle,
      superseded: false,
      cancelling: false,
      settled: false,
      finishedLogged: false,
      exited: undefined,
    };
    this.active = activeEntry;
    this.runner.onEvent?.({ type: "build_started", sha: mainSha, pid: handle.pid });

    void handle.done.then(({ code, signal }) => {
      activeEntry.exited = { code, signal };
      if (this.active === activeEntry) {
        this.active = null;
      }
      if (activeEntry.cancelling) {
        return;
      }
      if (!activeEntry.settled && !activeEntry.superseded) {
        activeEntry.settled = true;
        this.settleObservedExit(
          mainSha,
          handle.pid,
          code,
          signal,
          this.attemptFor({ ...handle, startedAt }),
          startedAt,
        );
      }
      if (!activeEntry.finishedLogged) {
        activeEntry.finishedLogged = true;
        this.emitBuildFinished(mainSha, code, activeEntry.superseded);
      }
    });

    return { mainSha, action: "started" };
  }

  async shutdown(): Promise<void> {
    // An adopted build keeps running so the next start can read its outcome file.
    if (!this.active) return;
    const current = this.active;
    const pid = current.handle.pid;
    const startedAt = this.buildStartedAt;
    const attempt = this.attemptFor({ ...current.handle, startedAt });
    current.cancelling = true;
    this.active = null;
    const finishIfExited = (superseded: boolean) => {
      if (current.exited === undefined || current.finishedLogged) return;
      current.finishedLogged = true;
      this.emitBuildFinished(current.handle.sha, current.exited.code, superseded);
    };
    const published =
      pid !== undefined
        ? await this.publishedBeforeCancel(current.handle.sha, pid, attempt)
        : undefined;
    if (published) {
      current.settled = true;
      current.superseded = false;
      current.cancelling = false;
      this.settleFromPublished(current.handle.sha, published, attempt);
      finishIfExited(false);
      return;
    }
    const killed = await current.handle.cancel();
    if (killed === false) {
      current.cancelling = false;
      if (current.exited !== undefined) {
        if (!current.settled) {
          current.settled = true;
          this.settleObservedExit(
            current.handle.sha,
            pid,
            current.exited.code,
            current.exited.signal,
            attempt,
            startedAt,
          );
        }
        finishIfExited(false);
        return;
      }
      this.active = current;
      return;
    }
    const after =
      pid !== undefined ? this.readDecision(current.handle.sha, pid, attempt) : undefined;
    if (after && (after.skipped || typeof after.exitCode === "number")) {
      current.settled = true;
      current.superseded = false;
      current.cancelling = false;
      this.settleFromPublished(current.handle.sha, after, attempt);
      finishIfExited(false);
      return;
    }
    if (killed === true) {
      current.settled = true;
      current.superseded = true;
      current.cancelling = false;
      finishIfExited(true);
      return;
    }
    current.superseded = false;
    current.cancelling = false;
    if (current.exited !== undefined && !current.settled) {
      current.settled = true;
      this.settleObservedExit(
        current.handle.sha,
        pid,
        current.exited.code,
        current.exited.signal,
        attempt,
        startedAt,
      );
      finishIfExited(false);
    } else {
      current.settled = true;
    }
  }
}

export const readWatcherState = Effect.fn("readWatcherState")(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const statePath = path.join(stateDir, "watcher-state.json");
  if (!(yield* fs.exists(statePath))) return undefined;
  return yield* decodeWatcherState(yield* fs.readFileString(statePath)).pipe(
    Effect.orElseSucceed(() => undefined),
  );
});

export const writeWatcherState = Effect.fn("writeWatcherState")(function* (
  stateDir: string,
  state: Omit<WatcherState, "version" | "updatedAt">,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(stateDir, { recursive: true });
  const statePath = path.join(stateDir, "watcher-state.json");
  const stamp = yield* Clock.currentTimeMillis;
  const now = DateTime.formatIso(yield* DateTime.now);
  const encoded = yield* encodeJson({
    version: 1,
    ...state,
    updatedAt: now,
  });
  const tempPath = `${statePath}.${process.pid}.${stamp}.tmp`;
  yield* fs.writeFileString(tempPath, `${encoded}\n`);
  yield* Effect.try({
    try: () => renameReplacing(tempPath, statePath),
    catch: renameFailure,
  });
});

function renameFailure(error: unknown): string {
  if (typeof error === "object" && error !== null && "message" in error) {
    const message = error.message;
    if (typeof message === "string" && message.length > 0) return message;
  }
  return "Could not replace the watcher state file";
}

function renameReplacing(from: string, to: string): void {
  let last: unknown;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      NodeFS.renameSync(from, to);
      return;
    } catch (error) {
      last = error;
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES") {
        try {
          NodeFS.rmSync(from, { force: true });
        } catch {
          // The temp file is already gone.
        }
        throw error;
      }
      const until = DateTime.toEpochMillis(DateTime.nowUnsafe()) + 25;
      while (DateTime.toEpochMillis(DateTime.nowUnsafe()) < until) {
        // Windows renames fail while a scanner still has the destination open.
      }
    }
  }
  try {
    NodeFS.rmSync(from, { force: true });
  } catch {
    // The temp file is already gone.
  }
  throw last;
}

export const WATCHER_HEARTBEAT_INTERVAL_MS = 30_000;

export interface WatcherHeartbeat {
  readonly at: number;
  readonly pid: number;
  readonly sha: string | null;
}

export function writeWatcherHeartbeat(stateDir: string, heartbeat: WatcherHeartbeat): void {
  const target = NodePath.join(stateDir, "watcher-heartbeat.json");
  const temp = `${target}.${heartbeat.pid}.${heartbeat.at}.tmp`;
  try {
    NodeFS.mkdirSync(stateDir, { recursive: true });
    NodeFS.writeFileSync(temp, `${JSON.stringify(heartbeat)}\n`);
    renameReplacing(temp, target);
  } catch {
    try {
      NodeFS.rmSync(temp, { force: true });
    } catch {
      // Heartbeat writes are best-effort and must never take the watcher down.
    }
  }
}

export function createWatcherHeartbeatWriter(
  stateDir: string,
  options?: {
    readonly intervalMs?: number;
    readonly pid?: number;
    readonly writeFile?: (stateDir: string, heartbeat: WatcherHeartbeat) => void;
  },
): (at: number, sha: string | null) => boolean {
  const intervalMs = options?.intervalMs ?? WATCHER_HEARTBEAT_INTERVAL_MS;
  const pid = options?.pid ?? process.pid;
  const write = options?.writeFile ?? writeWatcherHeartbeat;
  let lastWrittenAt: number | undefined;
  return (at, sha) => {
    if (lastWrittenAt !== undefined && at >= lastWrittenAt && at - lastWrittenAt < intervalMs) {
      return false;
    }
    lastWrittenAt = at;
    write(stateDir, { at, pid, sha });
    return true;
  };
}

export const runWatcherLoop = Effect.fn("runWatcherLoop")(function* (options: {
  readonly stateDir: string;
  readonly controller: MainReleaseWatchController;
  readonly pollMs: number;
  readonly maxTicks?: number;
  readonly heartbeatIntervalMs?: number;
}) {
  const startMs = yield* Clock.currentTimeMillis;
  const initialized = yield* Effect.exit(
    Effect.promise(() => options.controller.initialize(startMs)),
  );
  let lastSeenSha: string | null = null;
  if (Exit.isSuccess(initialized)) {
    lastSeenSha = initialized.value;
  } else {
    yield* Effect.logWarning("watcher initialize failed; the next tick will retry");
  }
  let persisted = "";
  const persist = Effect.gen(function* () {
    const next = options.controller.stateSnapshot();
    const encoded = watcherSnapshotKey(next);
    if (encoded === persisted) return;
    yield* writeWatcherState(options.stateDir, next);
    persisted = encoded;
  });
  const persistedExit = yield* Effect.exit(persist);
  if (Exit.isFailure(persistedExit)) {
    yield* Effect.logWarning("watcher state was not saved");
  }

  const writeHeartbeat = createWatcherHeartbeatWriter(
    options.stateDir,
    options.heartbeatIntervalMs !== undefined
      ? { intervalMs: options.heartbeatIntervalMs }
      : undefined,
  );

  let ticks = 0;
  while (options.maxTicks === undefined || ticks < options.maxTicks) {
    const nowMs = yield* Clock.currentTimeMillis;
    const tickExit = yield* Effect.exit(Effect.promise(() => options.controller.tick(nowMs)));
    if (Exit.isSuccess(tickExit)) {
      lastSeenSha = tickExit.value.mainSha;
    } else {
      yield* Effect.logWarning("watcher tick failed; polling continues");
    }
    yield* Effect.promise(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const saved = yield* Effect.exit(persist);
    if (Exit.isFailure(saved)) {
      yield* Effect.logWarning("watcher state was not saved");
    }
    writeHeartbeat(yield* Clock.currentTimeMillis, lastSeenSha);
    ticks += 1;
    if (options.maxTicks !== undefined && ticks >= options.maxTicks) break;
    yield* Effect.sleep(Duration.millis(options.pollMs));
  }
});

// @effect-diagnostics-next-line nodeBuiltinImport:off -- Spawning and killing exact captured child PID trees requires node:child_process.
import * as NodeChildProcess from "node:child_process";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- The build child writes to its own log file so it does not inherit the watcher's pipe.
import * as NodeFS from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- The build log path is joined without the Effect Path service.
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

export interface RunningBuildHandle {
  readonly sha: string;
  readonly pid: number | undefined;
  readonly done: Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>;
  readonly cancel: () => Promise<void>;
}

export type ExternalBuildMatch = "ours" | "other" | "unknown";

export interface WatcherRunner {
  readonly resolveMainSha: () => Promise<string>;
  readonly startBuild: (sha: string) => RunningBuildHandle;
  readonly onEvent?: (event: WatcherEvent) => void;
  readonly readBuildOutcome?: (
    sha: string,
    pid: number,
    attemptStartedAtMs?: number,
  ) => number | undefined;
  readonly isSkippedBuildOutcome?: (
    sha: string,
    pid: number,
    attemptStartedAtMs?: number,
  ) => boolean;
  readonly readSkippedBuildReason?: (
    sha: string,
    pid: number,
    attemptStartedAtMs?: number,
  ) => "dry-run" | "lock-busy" | undefined;
  readonly failureRecordSince?: (sha: string, sinceMs: number) => boolean;
  readonly recordBuildOutcome?: (
    sha: string,
    pid: number,
    exitCode: number,
    startedAtMs?: number,
  ) => void;
  readonly externalBuildMatch?: (pid: number, sha: string) => ExternalBuildMatch;
  readonly cancelExternal?: (pid: number, sha: string) => Promise<void>;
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
  | { readonly type: "retries_exhausted"; readonly sha: string }
  | { readonly type: "lock_busy_repeated"; readonly sha: string }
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
  updatedAt: Schema.NonEmptyString,
});
type WatcherState = typeof WatcherStateSchema.Type;
const decodeWatcherState = Schema.decodeEffect(Schema.fromJsonString(WatcherStateSchema));
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

// Windows reports a killed process as 4294967295 (0xFFFFFFFF). That is not a finished build.
const KILLED_EXIT_CODE = 4294967295;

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
}

export function initialAttemptedShaForRestart(
  state: WatcherRestartState | undefined,
): string | undefined {
  if (!state?.lastAttemptedSha) return undefined;
  if (state.retriesExhausted) return state.lastAttemptedSha;
  if (state.interruptedSha === state.lastAttemptedSha) return undefined;
  if (state.lastExitCode === null || state.lastExitCode === KILLED_EXIT_CODE) return undefined;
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
  ].join("\0");
}

const MAX_INTERRUPTED_RETRIES = 3;
export const MAX_CONSECUTIVE_LOCK_SKIPS = 3;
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
): void {
  try {
    const dir = NodePath.join(stateDir, "builds");
    NodeFS.mkdirSync(dir, { recursive: true });
    const target = buildOutcomePath(stateDir, sha, pid);
    const body = `${JSON.stringify({
      sha,
      pid,
      exitCode,
      startedAt: startedAt ?? new Date().toISOString(),
      finishedAt: new Date().toISOString(),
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
    };
  } catch {
    return undefined;
  }
}

function outcomeBelongsToAttempt(
  parsed: { readonly sha?: unknown; readonly pid?: unknown; readonly startedAt?: unknown },
  sha: string,
  pid: number,
  attemptStartedAtMs: number | undefined,
): boolean {
  if (parsed.sha !== undefined && parsed.sha !== sha) return false;
  if (parsed.pid !== undefined && parsed.pid !== pid) return false;
  if (attemptStartedAtMs === undefined) return true;
  if (typeof parsed.startedAt !== "string") return false;
  const started = Date.parse(parsed.startedAt);
  if (Number.isNaN(started) || started + 10_000 < attemptStartedAtMs) return false;
  return !processStartedAfter(pid, parsed.startedAt);
}

function readMatchingOutcome(
  stateDir: string,
  sha: string,
  pid: number,
  attemptStartedAtMs?: number,
) {
  const parsed = readOutcomeFile(stateDir, sha, pid);
  if (!parsed || !outcomeBelongsToAttempt(parsed, sha, pid, attemptStartedAtMs)) return undefined;
  return parsed;
}

export function readBuildOutcome(
  stateDir: string,
  sha: string,
  pid: number,
  attemptStartedAtMs?: number,
): number | undefined {
  const parsed = readMatchingOutcome(stateDir, sha, pid, attemptStartedAtMs);
  if (!parsed || parsed.skipped === true) return undefined;
  return typeof parsed.exitCode === "number" ? parsed.exitCode : undefined;
}

export function isSkippedBuildOutcome(
  stateDir: string,
  sha: string,
  pid: number,
  attemptStartedAtMs?: number,
): boolean {
  return readMatchingOutcome(stateDir, sha, pid, attemptStartedAtMs)?.skipped === true;
}

export function readSkippedBuildReason(
  stateDir: string,
  sha: string,
  pid: number,
  attemptStartedAtMs?: number,
): "dry-run" | "lock-busy" | undefined {
  const reason = readMatchingOutcome(stateDir, sha, pid, attemptStartedAtMs)?.reason;
  if (reason === "dry-run" || reason === "lock-busy") return reason;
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
  reason: "dry-run" | "lock-busy",
  startedAt?: string,
): void {
  try {
    const dir = NodePath.join(stateDir, "builds");
    NodeFS.mkdirSync(dir, { recursive: true });
    const target = buildOutcomePath(stateDir, sha, pid);
    // Main's watcher reads exitCode and ignores skipped. 0 would mark the SHA
    // built, so a dry-run records 1 and that watcher parks it. A lock-busy
    // records no exitCode, so that watcher retries the non-zero process exit.
    // Three interrupts still park it: restart the watcher with the merge.
    const body = `${JSON.stringify({
      sha,
      pid,
      protocol: 2,
      skipped: true,
      reason,
      ...(reason === "dry-run" ? { exitCode: 1 } : {}),
      startedAt: startedAt ?? new Date().toISOString(),
      finishedAt: new Date().toISOString(),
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

export function hasFailureRecordSince(stateDir: string, sha: string, sinceMs: number): boolean {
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
      };
      if (parsed.sourceSha !== sha || parsed.terminal === false) return false;
      // NTFS timestamps exposed to Node can sit a few milliseconds behind Date.now().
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
  const rotated = `${filePath}.utf16.${process.pid}.${Date.now()}`;
  try {
    NodeFS.renameSync(filePath, rotated);
    return true;
  } catch {
    return false;
  }
}

export function killProcessTree(pid: number): Promise<void> {
  return new Promise((resolve) => {
    if (HostProcess.Platform.defaultValue() === "win32") {
      // Kill only the exact process tree rooted at the captured child PID.
      const killer = NodeChildProcess.spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.on("error", () => resolve());
      killer.on("close", () => resolve());
      return;
    }
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        // Already exited.
      }
    }
    resolve();
  });
}

export function spawnReleaseBuildProcess(options: {
  readonly repoRoot: string;
  readonly sha: string;
  readonly stateDir: string;
  readonly worktreeRoot?: string;
  readonly extraArgs?: ReadonlyArray<string>;
}): RunningBuildHandle {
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
      stdio,
      detached: true,
      windowsHide: true,
    });
  } catch {
    if (logFd !== undefined) NodeFS.closeSync(logFd);
    return {
      sha: options.sha,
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
  const cancel = async () => {
    if (exited || child.pid === undefined) return;
    await killProcessTree(child.pid);
    await done;
  };
  return { sha: options.sha, pid: child.pid, done, cancel };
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
  };
  readonly initialInterruptedCount?: number;
  readonly initialRetriesExhausted?: boolean;
  readonly buildOnStart?: boolean;
  readonly dryRun?: boolean;
}

export function adoptedBuildFromState(
  state: WatcherRestartState | undefined,
): WatchControllerOptions["initialExternalBuild"] {
  if (state?.activeBuildPid === undefined || state.activeBuildSha === undefined) return undefined;
  return {
    sha: state.activeBuildSha,
    pid: state.activeBuildPid,
    startedAt: state.activeBuildStartedAt ?? Date.now(),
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
  } | null = null;
  private active: {
    readonly handle: RunningBuildHandle;
    superseded: boolean;
  } | null = null;
  private pendingSha: string | undefined;
  private pendingSinceMs = 0;
  private lastDryRunSha: string | undefined;
  private lockSkipSha: string | undefined;
  private lockSkipCount = 0;
  private lockSkipAlerted = false;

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
          }
        : {}),
    };
  }

  private resetLockSkips(): void {
    this.lockSkipCount = 0;
    this.lockSkipAlerted = false;
    this.lockSkipSha = undefined;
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
  }

  private noteFailure(sha: string, code: number | null): void {
    this.lastAttemptedSha = sha;
    this.lastExitCode = code ?? 1;
    this.interruptedSha = undefined;
    this.interruptedCount = 0;
    this.retriesExhausted = false;
    this.resetLockSkips();
  }

  private noteInterrupted(sha: string, code: number | null): void {
    this.resetLockSkips();
    if (this.interruptedSha !== sha) this.interruptedCount = 0;
    this.interruptedCount += 1;
    if (this.interruptedCount >= MAX_INTERRUPTED_RETRIES) {
      this.lastAttemptedSha = sha;
      this.lastExitCode = code ?? KILLED_EXIT_CODE;
      this.interruptedSha = undefined;
      this.interruptedCount = 0;
      this.retriesExhausted = true;
      this.runner.onEvent?.({ type: "retries_exhausted", sha });
      return;
    }
    this.interruptedSha = sha;
    this.retriesExhausted = false;
    if (this.lastAttemptedSha === sha) {
      this.lastAttemptedSha = undefined;
      this.lastExitCode = null;
    }
  }

  private noteSkipped(sha: string, reason: "dry-run" | "lock-busy" | undefined): void {
    if (reason === "dry-run" && this.options.dryRun === true) {
      this.lastDryRunSha = sha;
      this.resetLockSkips();
      return;
    }
    if (reason !== "lock-busy") {
      this.resetLockSkips();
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
    this.runner.onEvent?.({ type: "lock_busy_repeated", sha });
  }

  private settleObservedExit(
    sha: string,
    pid: number | undefined,
    code: number | null,
    signal: NodeJS.Signals | null,
    sinceMs: number | undefined,
  ): void {
    if (pid !== undefined && this.runner.isSkippedBuildOutcome?.(sha, pid, sinceMs) === true) {
      this.noteSkipped(sha, this.runner.readSkippedBuildReason?.(sha, pid, sinceMs));
      return;
    }
    const recorded =
      pid !== undefined ? this.runner.readBuildOutcome?.(sha, pid, sinceMs) : undefined;
    if (typeof recorded === "number" && recorded !== 0) {
      this.noteFailure(sha, recorded);
      return;
    }
    if (recorded === 0) {
      this.noteSuccess(sha);
      return;
    }
    const hasFailureRecord =
      this.runner.failureRecordSince?.(sha, sinceMs ?? Number.POSITIVE_INFINITY) ?? false;
    const kind = classifyBuildExit({
      code: recorded === 0 ? 0 : code,
      signal,
      hasFailureRecord,
    });
    if (kind === "success") {
      this.noteSuccess(sha);
      if (pid !== undefined) this.runner.recordBuildOutcome?.(sha, pid, 0, sinceMs);
      return;
    }
    if (kind === "failed") {
      this.noteFailure(sha, code);
      return;
    }
    this.noteInterrupted(sha, code);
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
    readonly action: "idle" | "debouncing" | "started" | "cancelled_and_queued" | "running";
  }> {
    const mainSha = (await this.runner.resolveMainSha()).trim();

    if (this.externalBuild) {
      const held = this.externalBuild;
      if (this.runner.isSkippedBuildOutcome?.(held.sha, held.pid, held.startedAt) === true) {
        this.externalBuild = null;
        this.externalConfirmed = false;
        this.externalUnknownLogged = false;
        this.noteSkipped(
          held.sha,
          this.runner.readSkippedBuildReason?.(held.sha, held.pid, held.startedAt),
        );
      } else {
        const outcome = this.runner.readBuildOutcome?.(held.sha, held.pid, held.startedAt);
        const failed =
          this.runner.failureRecordSince?.(held.sha, held.startedAt ?? Number.POSITIVE_INFINITY) ??
          false;
        const settleHeld = () => {
          this.externalBuild = null;
          this.externalConfirmed = false;
          this.externalUnknownLogged = false;
          if (outcome === 0) this.noteSuccess(held.sha);
          else if (typeof outcome === "number" || failed) this.noteFailure(held.sha, outcome ?? 1);
          else this.settleObservedExit(held.sha, held.pid, null, null, held.startedAt);
        };
        if (outcome === 0 || (typeof outcome === "number" && outcome !== 0) || failed) {
          settleHeld();
        } else {
          const alive = isProcessAlive(held.pid);
          const startedIso =
            held.startedAt !== undefined ? new Date(held.startedAt).toISOString() : undefined;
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
              if (mainSha === held.sha) return { mainSha, action: "running" };
              this.externalBuild = null;
              this.externalConfirmed = false;
              await this.runner.cancelExternal?.(held.pid, held.sha);
              this.runner.onEvent?.({
                type: "build_cancelled",
                cancelledSha: held.sha,
                nextSha: mainSha,
              });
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
      if (mainSha !== this.active.handle.sha) {
        const current = this.active;
        const pid = current.handle.pid;
        const startedAt = this.buildStartedAt;
        const recorded =
          pid !== undefined
            ? this.runner.readBuildOutcome?.(current.handle.sha, pid, startedAt)
            : undefined;
        current.superseded = true;
        this.active = null;
        this.runner.onEvent?.({
          type: "build_cancelled",
          cancelledSha: current.handle.sha,
          nextSha: mainSha,
        });
        if (
          pid !== undefined &&
          this.runner.isSkippedBuildOutcome?.(current.handle.sha, pid, startedAt) === true
        ) {
          this.noteSkipped(
            current.handle.sha,
            this.runner.readSkippedBuildReason?.(current.handle.sha, pid, startedAt),
          );
        } else if (typeof recorded === "number") {
          if (recorded === 0) this.noteSuccess(current.handle.sha);
          else this.noteFailure(current.handle.sha, recorded);
        } else {
          await current.handle.cancel();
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

    this.pendingSha = undefined;
    this.externalBuild = null;
    this.externalUnknownLogged = false;
    const handle = this.runner.startBuild(mainSha);
    this.buildStartedAt = Date.now();
    const startedAt = this.buildStartedAt;
    const activeEntry = { handle, superseded: false };
    this.active = activeEntry;
    this.runner.onEvent?.({ type: "build_started", sha: mainSha, pid: handle.pid });

    void handle.done.then(({ code, signal }) => {
      if (this.active === activeEntry) {
        this.active = null;
      }
      if (!activeEntry.superseded) {
        this.settleObservedExit(mainSha, handle.pid, code, signal, startedAt);
      }
      this.runner.onEvent?.({
        type: "build_finished",
        sha: mainSha,
        exitCode: code,
        superseded: activeEntry.superseded,
      });
    });

    return { mainSha, action: "started" };
  }

  async shutdown(): Promise<void> {
    // An adopted build keeps running so the next start can read its outcome file.
    if (!this.active) return;
    const current = this.active;
    current.superseded = true;
    this.active = null;
    await current.handle.cancel();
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
    catch: (error) => error,
  });
});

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
      const until = Date.now() + 25;
      while (Date.now() < until) {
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

export const runWatcherLoop = Effect.fn("runWatcherLoop")(function* (options: {
  readonly stateDir: string;
  readonly controller: MainReleaseWatchController;
  readonly pollMs: number;
  readonly maxTicks?: number;
}) {
  const startMs = yield* Clock.currentTimeMillis;
  const initialized = yield* Effect.exit(
    Effect.promise(() => options.controller.initialize(startMs)),
  );
  if (Exit.isFailure(initialized)) {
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

  let ticks = 0;
  while (options.maxTicks === undefined || ticks < options.maxTicks) {
    const nowMs = yield* Clock.currentTimeMillis;
    const tickExit = yield* Effect.exit(Effect.promise(() => options.controller.tick(nowMs)));
    if (Exit.isFailure(tickExit)) {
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
    ticks += 1;
    if (options.maxTicks !== undefined && ticks >= options.maxTicks) break;
    yield* Effect.sleep(Duration.millis(options.pollMs));
  }
});

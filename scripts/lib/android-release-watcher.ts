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
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { isProcessAlive } from "./android-version-allocator.ts";

export interface RunningBuildHandle {
  readonly sha: string;
  readonly pid: number | undefined;
  readonly done: Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>;
  readonly cancel: () => Promise<void>;
}

export interface WatcherRunner {
  readonly resolveMainSha: () => Promise<string>;
  readonly startBuild: (sha: string) => RunningBuildHandle;
  readonly onEvent?: (event: WatcherEvent) => void;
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
    };

const WatcherStateSchema = Schema.Struct({
  version: Schema.Literal(1),
  lastCompletedSha: Schema.optional(Schema.String),
  lastAttemptedSha: Schema.optional(Schema.String),
  lastExitCode: Schema.optional(Schema.NullOr(Schema.Int)),
  interruptedSha: Schema.optional(Schema.String),
  activeBuildPid: Schema.optional(Schema.Int),
  activeBuildSha: Schema.optional(Schema.String),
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
  readonly activeBuildPid?: number | undefined;
  readonly activeBuildSha?: string | undefined;
}

export function initialAttemptedShaForRestart(
  state: WatcherRestartState | undefined,
): string | undefined {
  if (!state?.lastAttemptedSha) return undefined;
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
    state.activeBuildSha ?? "",
    state.activeBuildPid === undefined ? "" : String(state.activeBuildPid),
  ].join("\0");
}

function buildWasKilled(code: number | null, signal: NodeJS.Signals | null): boolean {
  return signal !== null || code === null || code === KILLED_EXIT_CODE;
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
  const rotated = `${filePath}.utf16`;
  try {
    NodeFS.rmSync(rotated, { force: true });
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
  // The watcher is started under PowerShell `1>>` / `2>>`. That pipe closes when the
  // launcher exits, and inheriting it kills both processes on EPIPE before close runs.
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
    child.on("close", (code, signal) => {
      exited = true;
      resolve({ code, signal });
    });
    child.on("error", () => {
      exited = true;
      resolve({ code: 1, signal: null });
    });
  });
  const cancel = async () => {
    if (exited || child.pid === undefined) return;
    await killProcessTree(child.pid);
    await done;
  };
  return { sha: options.sha, pid: child.pid, done, cancel };
}

export class MainReleaseWatchController {
  private readonly runner: WatcherRunner;
  private readonly options: {
    readonly debounceMs: number;
    readonly initialCompletedSha?: string;
    readonly initialAttemptedSha?: string;
    readonly initialExternalBuild?: { readonly sha: string; readonly pid: number };
    readonly buildOnStart?: boolean;
  };
  private lastCompletedSha: string | undefined;
  private lastAttemptedSha: string | undefined;
  private lastExitCode: number | null | undefined;
  private interruptedSha: string | undefined;
  private externalBuild: { readonly sha: string; readonly pid: number } | null = null;
  private active: {
    readonly handle: RunningBuildHandle;
    superseded: boolean;
  } | null = null;
  private pendingSha: string | undefined;
  private pendingSinceMs = 0;

  constructor(
    runner: WatcherRunner,
    options: {
      readonly debounceMs: number;
      readonly initialCompletedSha?: string;
      readonly initialAttemptedSha?: string;
      readonly initialExternalBuild?: { readonly sha: string; readonly pid: number };
      readonly buildOnStart?: boolean;
    },
  ) {
    this.runner = runner;
    this.options = options;
    this.lastCompletedSha = options.initialCompletedSha;
    this.lastAttemptedSha = options.initialAttemptedSha;
    this.externalBuild = options.initialExternalBuild ?? null;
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
      ...(activePid !== undefined && activeSha
        ? { activeBuildPid: activePid, activeBuildSha: activeSha }
        : {}),
    };
  }

  async initialize(nowMs: number): Promise<string> {
    const sha = (await this.runner.resolveMainSha()).trim();
    this.runner.onEvent?.({ type: "initialized", sha });
    if (this.lastCompletedSha === undefined && !this.options.buildOnStart) {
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
      if (mainSha === held.sha && isProcessAlive(held.pid)) {
        return { mainSha, action: "running" };
      }
      if (!isProcessAlive(held.pid)) {
        this.interruptedSha = held.sha;
        if (this.lastAttemptedSha === held.sha) {
          this.lastAttemptedSha = undefined;
          this.lastExitCode = null;
        }
      }
      this.externalBuild = null;
    }

    if (this.active) {
      if (mainSha !== this.active.handle.sha) {
        const current = this.active;
        current.superseded = true;
        this.active = null;
        this.runner.onEvent?.({
          type: "build_cancelled",
          cancelledSha: current.handle.sha,
          nextSha: mainSha,
        });
        await current.handle.cancel();
        this.pendingSha = mainSha;
        this.pendingSinceMs = nowMs;
        return { mainSha, action: "cancelled_and_queued" };
      }
      return { mainSha, action: "running" };
    }

    if (
      mainSha === this.lastCompletedSha ||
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
    if (this.interruptedSha === mainSha) this.interruptedSha = undefined;
    this.externalBuild = null;
    const handle = this.runner.startBuild(mainSha);
    const activeEntry = { handle, superseded: false };
    this.active = activeEntry;
    this.runner.onEvent?.({ type: "build_started", sha: mainSha, pid: handle.pid });

    void handle.done.then(({ code, signal }) => {
      if (this.active === activeEntry) {
        this.active = null;
      }
      if (!activeEntry.superseded) {
        if (buildWasKilled(code, signal)) {
          this.interruptedSha = mainSha;
          if (this.lastAttemptedSha === mainSha) {
            this.lastAttemptedSha = undefined;
            this.lastExitCode = null;
          }
        } else if (code === 0) {
          this.lastCompletedSha = mainSha;
          this.lastAttemptedSha = mainSha;
          this.interruptedSha = undefined;
          this.lastExitCode = 0;
        } else {
          this.lastAttemptedSha = mainSha;
          this.interruptedSha = undefined;
          this.lastExitCode = code;
        }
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
  yield* fs.rename(tempPath, statePath);
});

export const runWatcherLoop = Effect.fn("runWatcherLoop")(function* (options: {
  readonly stateDir: string;
  readonly controller: MainReleaseWatchController;
  readonly pollMs: number;
  readonly maxTicks?: number;
}) {
  const startMs = yield* Clock.currentTimeMillis;
  yield* Effect.promise(() => options.controller.initialize(startMs));
  let persisted = "";
  const persist = () =>
    Effect.suspend(() => {
      const next = options.controller.stateSnapshot();
      const encoded = watcherSnapshotKey(next);
      if (encoded === persisted) return Effect.void;
      persisted = encoded;
      return writeWatcherState(options.stateDir, next);
    });
  yield* persist();

  let ticks = 0;
  while (options.maxTicks === undefined || ticks < options.maxTicks) {
    const nowMs = yield* Clock.currentTimeMillis;
    yield* Effect.promise(() => options.controller.tick(nowMs));
    yield* Effect.promise(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    yield* persist();
    ticks += 1;
    if (options.maxTicks !== undefined && ticks >= options.maxTicks) break;
    yield* Effect.sleep(Duration.millis(options.pollMs));
  }
});

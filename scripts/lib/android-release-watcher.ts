// @effect-diagnostics-next-line nodeBuiltinImport:off -- Spawning and killing exact captured child PID trees requires node:child_process.
import * as NodeChildProcess from "node:child_process";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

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
  updatedAt: Schema.NonEmptyString,
});
type WatcherState = typeof WatcherStateSchema.Type;
const decodeWatcherState = Schema.decodeEffect(Schema.fromJsonString(WatcherStateSchema));
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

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
  const child: NodeChildProcess.ChildProcess = NodeChildProcess.spawn(process.execPath, args, {
    cwd: options.repoRoot,
    stdio: "inherit",
    detached: HostProcess.Platform.defaultValue() !== "win32",
    windowsHide: true,
  });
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
    readonly buildOnStart?: boolean;
  };
  private lastCompletedSha: string | undefined;
  private lastAttemptedSha: string | undefined;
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
      readonly buildOnStart?: boolean;
    },
  ) {
    this.runner = runner;
    this.options = options;
    this.lastCompletedSha = options.initialCompletedSha;
    this.lastAttemptedSha = options.initialAttemptedSha;
  }

  getActiveSha(): string | undefined {
    return this.active?.handle.sha;
  }

  getLastCompletedSha(): string | undefined {
    return this.lastCompletedSha;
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

    if (mainSha === this.lastCompletedSha || mainSha === this.lastAttemptedSha) {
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
    this.lastAttemptedSha = mainSha;
    const handle = this.runner.startBuild(mainSha);
    const activeEntry = { handle, superseded: false };
    this.active = activeEntry;
    this.runner.onEvent?.({ type: "build_started", sha: mainSha, pid: handle.pid });

    void handle.done.then(({ code }) => {
      if (this.active === activeEntry) {
        this.active = null;
      }
      if (!activeEntry.superseded && code === 0) {
        this.lastCompletedSha = mainSha;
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
  const initialSha = yield* Effect.promise(() => options.controller.initialize(startMs));
  yield* writeWatcherState(options.stateDir, {
    ...(options.controller.getLastCompletedSha()
      ? { lastCompletedSha: options.controller.getLastCompletedSha() }
      : {}),
    lastAttemptedSha: initialSha,
  });

  let ticks = 0;
  let persistedCompletedSha = options.controller.getLastCompletedSha();
  while (options.maxTicks === undefined || ticks < options.maxTicks) {
    const nowMs = yield* Clock.currentTimeMillis;
    const step = yield* Effect.promise(() => options.controller.tick(nowMs));
    const currentCompletedSha = options.controller.getLastCompletedSha();
    if (
      step.action === "started" ||
      step.action === "cancelled_and_queued" ||
      currentCompletedSha !== persistedCompletedSha
    ) {
      persistedCompletedSha = currentCompletedSha;
      yield* writeWatcherState(options.stateDir, {
        ...(currentCompletedSha ? { lastCompletedSha: currentCompletedSha } : {}),
        lastAttemptedSha: step.mainSha,
      });
    }
    ticks += 1;
    if (options.maxTicks !== undefined && ticks >= options.maxTicks) break;
    yield* Effect.sleep(Duration.millis(options.pollMs));
  }
});

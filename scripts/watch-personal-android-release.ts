#!/usr/bin/env node
// oxlint-disable effecttsgo/global-date, effecttsgo/run-effect-inside-effect -- build and release tooling is a plain Node script that runs outside an Effect service.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Resolving git refs and process command lines uses node:child_process.
import * as NodeChildProcess from "node:child_process";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Watcher events are appended to a file the process owns, not only the launcher pipe.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The early stderr path is joined before the Effect Path service exists.
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Config from "effect/Config";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import {
  attemptOutcomeIsFinalizing,
  hasFailureRecordSince,
  confirmProcessStop,
  MainReleaseWatchController,
  readAttemptOutcome,
  readWatcherState,
  rotateLegacyUtf16Log,
  writeWatcherState,
  runWatcherLoop,
  spawnReleaseBuildProcess,
  watchRestartOptions,
  writeBuildOutcome,
  writeSkippedBuildOutcome,
  type ExternalBuildMatch,
  type WatcherEvent,
} from "./lib/android-release-watcher.ts";
import {
  defaultAndroidReleaseStateDir,
  isProcessAlive,
  withFileLock,
} from "./lib/android-version-allocator.ts";
import {
  DEFAULT_ESCALATION_THREAD_ID,
  defaultWorktreeRoot,
  escalateReleaseFailure,
  retryUnacknowledgedAlerts,
} from "./run-personal-android-release.ts";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const encodeJsonSync = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const guardedStreams = new WeakSet<NodeJS.WritableStream>();

export function ignoreBrokenPipe(stream: NodeJS.WritableStream): void {
  if (guardedStreams.has(stream)) return;
  guardedStreams.add(stream);
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EPIPE" || error.code === "ERR_STREAM_DESTROYED") return;
    process.nextTick(() => {
      throw error;
    });
  });
}

export function stateDirFromArgs(argv: readonly string[]): string | undefined {
  for (const arg of argv) {
    if (!arg.startsWith("--state-dir=")) continue;
    const value = arg.slice("--state-dir=".length).trim();
    return value.length > 0 ? value : undefined;
  }
  const index = argv.indexOf("--state-dir");
  const value = index >= 0 ? argv[index + 1] : undefined;
  const trimmed = value?.trim();
  return trimmed && !trimmed.startsWith("-") ? trimmed : undefined;
}

function stateDirFromArgv(): string | undefined {
  return stateDirFromArgs(process.argv);
}

function rememberStderr(text: string): void {
  const dir =
    stateDirFromArgv() ||
    process.env.T3_ANDROID_RELEASE_STATE_DIR?.trim() ||
    defaultAndroidReleaseStateDir();
  try {
    NodeFS.mkdirSync(dir, { recursive: true });
    NodeFS.appendFileSync(
      NodePath.join(dir, "watcher.err.log"),
      text.endsWith("\n") ? text : `${text}\n`,
    );
  } catch {
    // The launcher also appends fd 2.
  }
}

function appendWatcherLog(filePath: string, line: string): void {
  const stamped = `${new Date().toISOString()} ${line.startsWith("\n") ? line.slice(1) : line}`;
  try {
    NodeFS.appendFileSync(filePath, stamped.endsWith("\n") ? stamped : `${stamped}\n`);
  } catch {
    // Losing one status line must not take the watcher down.
  }
  if (!process.stdout.isTTY) return;
  try {
    process.stdout.write(line);
  } catch {
    // A closed console must not take the watcher down.
  }
}

// A process of its own reads the rules of the new commit. This one keeps those it started with.
function countRelevantCommits(
  repoRoot: string,
  fromSha: string,
  toSha: string,
): Promise<number | undefined> {
  const script = NodePath.join(repoRoot, "scripts", "lib", "android-relevant-commits.ts");
  return new Promise((resolve) => {
    NodeChildProcess.execFile(
      process.execPath,
      [script, repoRoot, fromSha, toSha],
      { timeout: 60_000, windowsHide: true },
      (error, stdout) => {
        const count = Number.parseInt(stdout, 10);
        resolve(error || Number.isNaN(count) ? undefined : count);
      },
    );
  });
}

const processCommandLineCache = new Map<
  number,
  { readonly value: string | undefined; readonly at: number }
>();
let processCommandLineCacheTtlMs = 3_000;

function setProcessCommandLineCacheTtl(pollMs: number): void {
  processCommandLineCacheTtlMs = Math.max(pollMs, 1);
}

function readProcessCommandLine(pid: number): string | undefined {
  if (!Number.isInteger(pid) || pid <= 0) return undefined;
  const now = DateTime.toEpochMillis(DateTime.nowUnsafe());
  const cached = processCommandLineCache.get(pid);
  if (cached !== undefined && now - cached.at < processCommandLineCacheTtlMs) return cached.value;
  let value: string | undefined;
  try {
    if (HostProcess.Platform.defaultValue() === "win32") {
      const output = NodeChildProcess.execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`,
        ],
        {
          encoding: "utf8",
          timeout: 8_000,
          windowsHide: true,
          stdio: ["ignore", "pipe", "ignore"],
        },
      );
      const text = output.trim();
      value = text.length > 0 ? text : undefined;
    } else {
      const text = NodeFS.readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ").trim();
      value = text.length > 0 ? text : undefined;
    }
  } catch {
    value = undefined;
  }
  processCommandLineCache.set(pid, { value, at: now });
  return value;
}

function externalBuildMatch(pid: number, sha: string): ExternalBuildMatch {
  if (!isProcessAlive(pid)) return "other";
  const command = readProcessCommandLine(pid);
  if (command === undefined) return "unknown";
  if (command.includes("run-personal-android-release") && command.includes(sha)) return "ours";
  return "other";
}

function gitRevParseMain(repoRoot: string): Promise<string> {
  return new Promise((resolve, reject) => {
    NodeChildProcess.execFile(
      "git",
      ["rev-parse", "refs/heads/main"],
      { cwd: repoRoot },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(stdout.trim());
      },
    );
  });
}

const command = Command.make(
  "watch-personal-android-release",
  {
    repoRoot: Flag.String("repo-root").pipe(Flag.optional),
    stateDir: Flag.String("state-dir").pipe(Flag.withDefault(defaultAndroidReleaseStateDir())),
    worktreeRoot: Flag.String("worktree-root").pipe(Flag.withDefault(defaultWorktreeRoot())),
    pollMs: Flag.Int("poll-ms").pipe(Flag.withDefault(3_000)),
    debounceMs: Flag.Int("debounce-ms").pipe(Flag.withDefault(2_000)),
    buildOnStart: Flag.Boolean("build-on-start").pipe(Flag.withDefault(false)),
    dryRun: Flag.Boolean("dry-run").pipe(Flag.withDefault(false)),
    skipDelivery: Flag.Boolean("skip-delivery").pipe(Flag.withDefault(false)),
  },
  ({ repoRoot, stateDir, worktreeRoot, pollMs, debounceMs, buildOnStart, dryRun, skipDelivery }) =>
    Effect.gen(function* () {
      ignoreBrokenPipe(process.stdout);
      ignoreBrokenPipe(process.stderr);
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.makeDirectory(stateDir, { recursive: true });
      setProcessCommandLineCacheTtl(pollMs);
      const resolvedRepo = Option.getOrElse(repoRoot, () => process.cwd());
      const lockPath = path.join(stateDir, "watcher.lock");
      const watcherLogPath = path.join(stateDir, "watcher.log");
      yield* withFileLock(
        lockPath,
        Effect.gen(function* () {
          rotateLegacyUtf16Log(watcherLogPath);
          rotateLegacyUtf16Log(path.join(stateDir, "watcher.err.log"));
          const previousState = yield* readWatcherState(stateDir);
          const restart = watchRestartOptions(previousState, { debounceMs, buildOnStart });

          const extraArgs = [
            ...(dryRun ? ["--dry-run"] : []),
            ...(skipDelivery ? ["--skip-delivery"] : []),
          ];

          const logEvent = (event: WatcherEvent) => {
            appendWatcherLog(watcherLogPath, `${encodeJsonSync(event)}\n`);
            if (
              event.type !== "retries_exhausted" &&
              event.type !== "lock_busy_repeated" &&
              event.type !== "worktree_busy_repeated"
            ) {
              return;
            }
            const advisory =
              event.type === "lock_busy_repeated" || event.type === "worktree_busy_repeated";
            const worktreeBusy = event.type === "worktree_busy_repeated";
            void Effect.runPromise(
              escalateReleaseFailure({
                stateDir,
                ...(advisory ? { terminal: false } : {}),
                ...(event.attemptId !== undefined ? { attemptId: event.attemptId } : {}),
                payload: {
                  sourceSha: event.sha,
                  stage: worktreeBusy
                    ? "worktree"
                    : event.type === "lock_busy_repeated"
                      ? "lock-busy"
                      : "watch",
                  message: worktreeBusy
                    ? `${event.message} The watcher will keep trying until that path is free or main moves.`
                    : event.type === "lock_busy_repeated"
                      ? "The release lock stayed busy across three skips. The watcher will keep trying."
                      : "The release was interrupted three times and will not be retried until main changes.",
                },
                threadId:
                  process.env.T3_ANDROID_ESCALATION_THREAD_ID?.trim() ||
                  DEFAULT_ESCALATION_THREAD_ID,
                ...(process.env.T3_ANDROID_ESCALATION_WEBHOOK_URL?.trim()
                  ? { webhookUrl: process.env.T3_ANDROID_ESCALATION_WEBHOOK_URL.trim() }
                  : {}),
                notify: "owner",
              }).pipe(Effect.provide(NodeServices.layer), Effect.ignore),
            );
          };

          const controller = new MainReleaseWatchController(
            {
              resolveMainSha: () => gitRevParseMain(resolvedRepo),
              startBuild: (sha) =>
                spawnReleaseBuildProcess({
                  repoRoot: resolvedRepo,
                  sha,
                  stateDir,
                  worktreeRoot,
                  extraArgs,
                }),
              onEvent: logEvent,
              readAttemptOutcome: (sha, pid, attempt) =>
                readAttemptOutcome(stateDir, sha, pid, attempt),
              attemptIsFinalizing: (sha, pid) => attemptOutcomeIsFinalizing(stateDir, sha, pid),
              failureRecordSince: (sha, since, attempt) =>
                hasFailureRecordSince(stateDir, sha, since, attempt),
              recordBuildOutcome: (sha, pid, code, attempt) =>
                writeBuildOutcome(stateDir, sha, pid, code, attempt?.startedAt, attempt?.attemptId),
              countRelevantCommits: (fromSha, toSha) =>
                countRelevantCommits(resolvedRepo, fromSha, toSha),
              recordSkippedOutcome: (sha, reason) =>
                writeSkippedBuildOutcome(stateDir, sha, process.pid, reason),
              externalBuildMatch,
              cancelExternal: (pid, sha) => {
                if (externalBuildMatch(pid, sha) !== "ours") return Promise.resolve(false);
                return confirmProcessStop(pid);
              },
            },
            { ...restart, dryRun },
          );

          const statusLine = yield* encodeJson({
            status: "watching",
            repoRoot: resolvedRepo,
            stateDir,
            pollMs,
            debounceMs,
            buildOnStart,
          });
          appendWatcherLog(watcherLogPath, `${statusLine}\n`);
          const observations = yield* Config.String("T3_ANDROID_RELEASE_OBSERVATIONS").pipe(
            Config.withDefault(""),
          );
          if (observations && !dryRun)
            yield* retryUnacknowledgedAlerts({
              stateDir,
              observations,
              owner: yield* Config.String("T3_ANDROID_ESCALATION_THREAD_ID").pipe(
                Config.withDefault(DEFAULT_ESCALATION_THREAD_ID),
              ),
              repair: yield* Config.String("T3_ANDROID_REPAIR_THREAD_ID").pipe(
                Config.withDefault(""),
              ),
              webhook: yield* Config.String("T3_ANDROID_ESCALATION_WEBHOOK_URL").pipe(
                Config.withDefault(""),
              ),
            }).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Release alert retry deferred", { cause }),
              ),
              Effect.andThen(Effect.sleep("1 minute")),
              Effect.forever,
              Effect.forkScoped,
            );
          yield* runWatcherLoop({
            stateDir,
            controller,
            pollMs,
          }).pipe(
            Effect.ensuring(
              Effect.gen(function* () {
                yield* Effect.promise(() => controller.shutdown());
                yield* writeWatcherState(stateDir, controller.stateSnapshot());
              }).pipe(Effect.ignore),
            ),
          );
        }),
        { timeoutMs: 2_000 },
      );
    }),
);

if (import.meta.main) {
  process.on("uncaughtException", (error) => {
    rememberStderr(error instanceof Error ? (error.stack ?? error.message) : String(error));
    process.exit(1);
  });
  process.on("unhandledRejection", (error) => {
    rememberStderr(error instanceof Error ? (error.stack ?? error.message) : String(error));
    process.exit(1);
  });
  ignoreBrokenPipe(process.stdout);
  ignoreBrokenPipe(process.stderr);
  Command.run(command, { version: "1" }).pipe(
    Effect.scoped,
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}

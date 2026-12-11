#!/usr/bin/env node
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Resolving git refs synchronously inside the watcher runner uses node:child_process.
import * as NodeChildProcess from "node:child_process";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Watcher events are appended to a file the process owns, not only the launcher pipe.
import * as NodeFS from "node:fs";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";

import {
  initialAttemptedShaForRestart,
  MainReleaseWatchController,
  readWatcherState,
  rotateLegacyUtf16Log,
  runWatcherLoop,
  spawnReleaseBuildProcess,
  type WatcherEvent,
} from "./lib/android-release-watcher.ts";
import {
  defaultAndroidReleaseStateDir,
  isProcessAlive,
  withFileLock,
} from "./lib/android-version-allocator.ts";
import { defaultWorktreeRoot } from "./run-personal-android-release.ts";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const encodeJsonSync = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

function ignoreBrokenPipe(stream: NodeJS.WriteStream): void {
  stream.on("error", () => {});
}

function appendWatcherLog(filePath: string, line: string): void {
  try {
    NodeFS.appendFileSync(filePath, line);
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

function attachWatcherStderrLog(filePath: string): void {
  rotateLegacyUtf16Log(filePath);
  let stream: NodeFS.WriteStream;
  try {
    stream = NodeFS.createWriteStream(filePath, { flags: "a" });
  } catch {
    return;
  }
  stream.on("error", () => {});
  const write = process.stderr.write.bind(process.stderr) as (
    chunk: string | Uint8Array,
    encoding?: BufferEncoding,
    callback?: (error?: Error | null) => void,
  ) => boolean;
  process.stderr.write = ((chunk: string | Uint8Array, encoding?: unknown, callback?: unknown) => {
    try {
      stream.write(chunk);
    } catch {
      // The error log is optional.
    }
    if (typeof encoding === "function") {
      return write(chunk, undefined, encoding as (error?: Error | null) => void);
    }
    return write(
      chunk,
      typeof encoding === "string" ? (encoding as BufferEncoding) : undefined,
      typeof callback === "function" ? (callback as (error?: Error | null) => void) : undefined,
    );
  }) as typeof process.stderr.write;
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
      const resolvedRepo = Option.getOrElse(repoRoot, () => process.cwd());
      const lockPath = path.join(stateDir, "watcher.lock");
      const watcherLogPath = path.join(stateDir, "watcher.log");
      rotateLegacyUtf16Log(watcherLogPath);
      attachWatcherStderrLog(path.join(stateDir, "watcher.err.log"));
      const previousState = yield* readWatcherState(stateDir);
      const attemptedSha = initialAttemptedShaForRestart(previousState);
      const activePid = previousState?.activeBuildPid;
      const activeSha = previousState?.activeBuildSha;
      const adoptedBuild =
        activePid !== undefined && activeSha !== undefined && isProcessAlive(activePid)
          ? { sha: activeSha, pid: activePid }
          : undefined;

      const extraArgs = [
        ...(dryRun ? ["--dry-run"] : []),
        ...(skipDelivery ? ["--skip-delivery"] : []),
      ];

      const logEvent = (event: WatcherEvent) => {
        appendWatcherLog(watcherLogPath, `${encodeJsonSync(event)}\n`);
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
        },
        {
          debounceMs,
          ...(previousState?.lastCompletedSha
            ? { initialCompletedSha: previousState.lastCompletedSha }
            : {}),
          ...(attemptedSha ? { initialAttemptedSha: attemptedSha } : {}),
          ...(adoptedBuild ? { initialExternalBuild: adoptedBuild } : {}),
          buildOnStart,
        },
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
      yield* Console.log(statusLine).pipe(Effect.ignore);

      yield* withFileLock(
        lockPath,
        runWatcherLoop({
          stateDir,
          controller,
          pollMs,
        }).pipe(Effect.ensuring(Effect.promise(() => controller.shutdown()).pipe(Effect.ignore))),
        { timeoutMs: 2_000 },
      );
    }),
);

if (import.meta.main) {
  ignoreBrokenPipe(process.stdout);
  ignoreBrokenPipe(process.stderr);
  Command.run(command, { version: "1" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}

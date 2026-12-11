#!/usr/bin/env node
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Resolving git refs synchronously inside the watcher runner uses node:child_process.
import * as NodeChildProcess from "node:child_process";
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
  MainReleaseWatchController,
  readWatcherState,
  runWatcherLoop,
  spawnReleaseBuildProcess,
  type WatcherEvent,
} from "./lib/android-release-watcher.ts";
import { defaultAndroidReleaseStateDir, withFileLock } from "./lib/android-version-allocator.ts";
import { defaultWorktreeRoot } from "./run-personal-android-release.ts";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const encodeJsonSync = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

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
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.makeDirectory(stateDir, { recursive: true });
      const resolvedRepo = Option.getOrElse(repoRoot, () => process.cwd());
      const lockPath = path.join(stateDir, "watcher.lock");
      const previousState = yield* readWatcherState(stateDir);

      const extraArgs = [
        ...(dryRun ? ["--dry-run"] : []),
        ...(skipDelivery ? ["--skip-delivery"] : []),
      ];

      const logEvent = (event: WatcherEvent) => {
        process.stdout.write(`${encodeJsonSync(event)}\n`);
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
          ...(previousState?.lastAttemptedSha
            ? { initialAttemptedSha: previousState.lastAttemptedSha }
            : {}),
          buildOnStart,
        },
      );

      yield* Console.log(
        yield* encodeJson({
          status: "watching",
          repoRoot: resolvedRepo,
          stateDir,
          pollMs,
          debounceMs,
          buildOnStart,
        }),
      );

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
  Command.run(command, { version: "1" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}

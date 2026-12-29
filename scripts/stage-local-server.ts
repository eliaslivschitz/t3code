#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  ensurePinnedRuntimeInstalled,
  pinnedRuntimeVersionsDir,
} from "../apps/server/src/cloud/pinnedRuntime.ts";
import {
  SERVICE_LAUNCHER_PROTOCOL,
  isExactServiceVersion,
} from "../apps/server/src/cloud/serviceProtocol.ts";
import { runStagedServicePreflight } from "../apps/server/src/cloud/servicePreflight.ts";
import * as ProcessRunner from "../apps/server/src/processRunner.ts";
import { buildCliArchive } from "./build-cli-archive.ts";
import { withBuildCommit } from "./lib/build-commit.ts";
import { smokeCliArchive } from "./smoke-cli-archive.ts";

class LocalBuildError extends Schema.TaggedError<LocalBuildError>()("LocalBuildError", {
  message: Schema.String,
}) {}

export const stageLocalServer = Effect.fn("stageLocalServer")(function* (input: {
  version: string;
  baseDir: string;
  resourceMonitorDir: Option.Option<string>;
}) {
  if (!isExactServiceVersion(input.version) || !input.version.includes("-dev.")) {
    return yield* new LocalBuildError({
      message: "Use a unique prerelease version such as 0.1.14-dev.1.",
    });
  }
  const version = withBuildCommit(input.version);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  if (platform !== "win32" || (arch !== "arm64" && arch !== "x64")) {
    return yield* new LocalBuildError({
      message: "This development workflow targets Windows x64 and arm64.",
    });
  }
  const baseDir = path.resolve(input.baseDir);
  // The commit after the + does not make a version newer, so it does not make one unique either.
  const number = (name: string) => name.split("+")[0];
  const staged = yield* fs
    .readDirectory(pinnedRuntimeVersionsDir(path, baseDir))
    .pipe(Effect.orElseSucceed(() => []));
  if (staged.some((name) => number(name) === number(version))) {
    return yield* new LocalBuildError({
      message: "This version already exists. Choose a new development version.",
    });
  }
  const root = yield* path.fromFileUrl(new URL("..", import.meta.url));
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "t3-local-server-" });
  const child = yield* spawner.spawn(
    ChildProcess.make(
      yield* HostProcess.ExecutablePath,
      ["apps/server/scripts/cli.ts", "build-exe", "--target", "win-" + arch],
      { cwd: root, env: { APP_VERSION: version }, stdout: "inherit", stderr: "inherit" },
    ),
  );
  if (Number(yield* child.exitCode) !== 0) {
    return yield* new LocalBuildError({ message: "The server executable build failed." });
  }
  const archive = yield* buildCliArchive({
    platform: "win",
    arch,
    version,
    outputDir: scratch,
    resourceMonitorDir: input.resourceMonitorDir,
    notarySubmissionFile: Option.none(),
  });
  yield* smokeCliArchive({ archive, expectVersion: version });
  const runner = yield* ProcessRunner.ProcessRunner;
  const runtime = yield* ensurePinnedRuntimeInstalled({
    baseDir,
    version,
    fs,
    path,
    platform,
    arch,
    runner,
    httpClient: yield* HttpClient.HttpClient,
    localArchivePath: archive,
    validate: (runtime) =>
      runStagedServicePreflight({
        runner,
        runtime,
        targetVersion: version,
        databasePath: path.join(baseDir, "userdata", "statev2.sqlite"),
        launcherProtocol: SERVICE_LAUNCHER_PROTOCOL,
      }),
  });
  yield* Effect.log(`Staged ${runtime.entryPath}`);
});

const command = Command.make(
  "stage-local-server",
  {
    baseDir: Flag.String("base-dir"),
    version: Flag.String("build-version"),
    resourceMonitorDir: Flag.String("resource-monitor-dir").pipe(Flag.optional),
  },
  (input) => stageLocalServer(input).pipe(Effect.scoped),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(
      Layer.mergeAll(
        ProcessRunner.layer.pipe(Layer.provide(NodeServices.layer)),
        NetService.layer,
        FetchHttpClient.layer,
        NodeServices.layer,
      ),
    ),
    NodeRuntime.runMain,
  );
}

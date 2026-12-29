// oxlint-disable-next-line effecttsgo/node-builtin-import -- joins candidate paths for the probed HostProcess.Platform (win32 or posix).
import * as NodePath from "node:path";

import type { McpServerName, ResolvedMcpServer } from "@t3tools/contracts/agentTools";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import * as ProcessRunner from "../processRunner.ts";

export const GORTEX_MCP_SERVER_NAME = "gortex" as McpServerName;

function candidatePaths(
  platform: NodeJS.Platform,
  home: string,
  env: Readonly<Record<string, string | undefined>>,
): ReadonlyArray<string> {
  const path = platform === "win32" ? NodePath.win32 : NodePath.posix;
  const separator = platform === "win32" ? ";" : ":";
  const executable = platform === "win32" ? "gortex.exe" : "gortex";
  const candidates: string[] = [];
  const pathValue = env.PATH ?? env.Path ?? "";
  for (const dir of pathValue.split(separator)) {
    const trimmed = dir.trim();
    if (trimmed.length > 0) candidates.push(path.join(trimmed, executable));
  }
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData && localAppData.length > 0) {
      candidates.push(path.join(localAppData, "Programs", "gortex", executable));
    }
    candidates.push(path.join(home, "AppData", "Local", "Programs", "gortex", executable));
    candidates.push(path.join(home, "scoop", "shims", executable));
  } else {
    candidates.push(path.join(home, ".local", "bin", executable));
    candidates.push("/opt/homebrew/bin/gortex");
    candidates.push("/usr/local/bin/gortex");
  }
  return [...new Set(candidates)];
}

export const findGortexExecutable = Effect.fn("gortex.findExecutable")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const home = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  for (const candidate of candidatePaths(platform, home, env)) {
    const exists = yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false));
    if (exists) return candidate;
  }
  return undefined;
});

const decodeRepos = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Schema.Struct({ path: Schema.String }))),
);
const decodeReady = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ ready: Schema.Literal(true) })),
);

export const prepareGortex = Effect.fn("gortex.prepare")(function* (
  command: string,
  cwd: string,
  scope: Scope.Scope,
) {
  const runner = yield* ProcessRunner.make();
  const run = (args: string[]) => runner.run({ command, args, cwd, timeout: "10 seconds" });
  // The MCP proxy can advertise tools even when every call would fail without a daemon.
  const readStatus = run(["daemon", "status", "--format", "json"]);
  const status = yield* readStatus;
  if (status.code !== 0) yield* run(["daemon", "start", "--detach"]);
  const repos = yield* run(["repos", "--json"]);
  const tracked = yield* decodeRepos(repos.stdout);
  if (!tracked.some((repo) => NodePath.relative(repo.path, cwd) === "")) {
    // During warmup Gortex rolls back new registrations. Once ready it can hold
    // track open for the entire first index, even without --wait.
    const tracking = yield* Effect.gen(function* () {
      const ready = (result: ProcessRunner.ProcessRunOutput) =>
        result.code === 0 && Option.isSome(decodeReady(result.stdout));
      if (!ready(status)) {
        const current = yield* readStatus.pipe(
          Effect.repeat({ schedule: Schedule.spaced("1 second"), until: ready, times: 60 }),
        );
        if (!ready(current))
          return yield* Effect.logWarning("Gortex daemon is unavailable", { cwd });
      }
      const result = yield* runner.run({
        command,
        args: ["track", cwd],
        cwd,
        timeout: "15 minutes",
      });
      if (result.code !== 0)
        yield* Effect.logWarning("Gortex could not track the workspace", {
          cwd,
          stderr: result.stderr,
        });
    }).pipe(
      Effect.catch((cause) => Effect.logWarning("Gortex tracking failed", { cwd, cause })),
      Effect.forkIn(scope),
    );
    yield* Fiber.join(tracking).pipe(Effect.timeoutOption("5 seconds"));
  }
});

export function buildGortexMcpServer(command: string): ResolvedMcpServer {
  return {
    name: GORTEX_MCP_SERVER_NAME,
    transport: {
      type: "stdio",
      command,
      args: ["mcp", "--tools", "nav"],
      env: [],
    },
  };
}

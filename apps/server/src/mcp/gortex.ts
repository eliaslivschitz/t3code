// oxlint-disable-next-line effecttsgo/node-builtin-import -- joins candidate paths for the probed HostProcess.Platform (win32 or posix).
import * as NodePath from "node:path";

import type { McpServerName, ResolvedMcpServer } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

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

export function buildGortexMcpServer(command: string): ResolvedMcpServer {
  return {
    name: GORTEX_MCP_SERVER_NAME,
    transport: {
      type: "stdio",
      command,
      args: ["mcp"],
      env: [],
    },
  };
}

// oxlint-disable effecttsgo/node-builtin-import -- resolves the local `bd` and `dolt` executables and reads a project's `.beads` on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const isFile = (filePath: string) => {
  try {
    return NodeFS.statSync(filePath).isFile();
  } catch {
    return false;
  }
};

const executableNames = (name: string, platform: NodeJS.Platform) =>
  platform === "win32" ? [`${name}.exe`, `${name}.cmd`, name] : [name];

function findOnPath(name: string, platform: NodeJS.Platform, pathEnv: string): string | null {
  const delimiter = platform === "win32" ? ";" : ":";
  for (const entry of pathEnv.split(delimiter)) {
    const dir = entry.trim();
    if (dir === "") continue;
    for (const candidate of executableNames(name, platform)) {
      const full = NodePath.join(dir, candidate);
      if (isFile(full)) return full;
    }
  }
  return null;
}

/** An explicit path is used as given (no fallback when it is wrong); empty searches PATH. */
export function resolveBeadsBinary(
  explicitPath: string,
  env: { readonly platform: NodeJS.Platform; readonly pathEnv: string },
): string | null {
  const trimmed = explicitPath.trim();
  if (trimmed !== "") return isFile(trimmed) ? trimmed : null;
  return findOnPath("bd", env.platform, env.pathEnv);
}

/** The PATH `bd` and its children run with: `bd`'s own folder first, so a `dolt` beside it is found. */
export function beadsChildPath(
  binary: string,
  env: { readonly platform: NodeJS.Platform; readonly pathEnv: string },
): string {
  const delimiter = env.platform === "win32" ? ";" : ":";
  return [NodePath.dirname(binary), env.pathEnv].filter((part) => part !== "").join(delimiter);
}

/** The `dolt` that `bd` would run; without a `bd`, the one on PATH. */
export function findDolt(
  binary: string | null,
  env: { readonly platform: NodeJS.Platform; readonly pathEnv: string },
): string | null {
  const pathEnv = binary === null ? env.pathEnv : beadsChildPath(binary, env);
  return findOnPath("dolt", env.platform, pathEnv);
}

/** How a project's `.beads` stores its data; `bd serve` refuses an embedded one. */
export type BeadsMode = "none" | "server" | "embedded";

/** The PID in `.beads/dolt/proxy.pid`: the proxy `bd serve` starts, which can outlive it. */
export function readProxyPid(root: string): number | null {
  try {
    const parsed: unknown = JSON.parse(
      NodeFS.readFileSync(NodePath.join(root, ".beads", "dolt", "proxy.pid"), "utf8"),
    );
    const pid =
      typeof parsed === "object" && parsed !== null && "pid" in parsed ? parsed.pid : null;
    return typeof pid === "number" && Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** `bd init` writes `.beads/metadata.json`; its `dolt_mode` says embedded or server. */
export function readBeadsMode(root: string): BeadsMode {
  let text: string;
  try {
    text = NodeFS.readFileSync(NodePath.join(root, ".beads", "metadata.json"), "utf8");
  } catch {
    return "none";
  }
  try {
    const parsed: unknown = JSON.parse(text);
    const mode =
      typeof parsed === "object" && parsed !== null && "dolt_mode" in parsed
        ? parsed.dolt_mode
        : undefined;
    return mode === "embedded" ? "embedded" : "server";
  } catch {
    // Let `bd serve` say what is wrong with it.
    return "server";
  }
}

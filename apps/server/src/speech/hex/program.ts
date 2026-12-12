// oxlint-disable effecttsgo/node-builtin-import -- resolves local Hex executable path on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export type ResolvedHexProgram = {
  readonly path: string;
  readonly version: string | null;
};

function compareSemverDesc(a: string, b: string): number {
  const pa = a.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const pb = b.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return b.localeCompare(a);
}

function versionFromFilename(filePath: string): string | null {
  const match = /hex-(\d+\.\d+\.\d+[\w.+-]*)/i.exec(NodePath.basename(filePath));
  return match?.[1] ?? null;
}

function isExistingFile(filePath: string): boolean {
  try {
    return NodeFS.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function findInPath(binary: string, envPath: string): string | null {
  for (const entry of envPath.split(NodePath.delimiter)) {
    const dir = entry.trim();
    if (!dir) continue;
    const candidate = NodePath.join(dir, binary);
    if (isExistingFile(candidate)) return candidate;
  }
  return null;
}

/** Explicit path (no fallback if invalid), else official installer, else portable Windows install. */
export function resolveHexProgram(
  explicitPath: string,
  env: {
    readonly platform: NodeJS.Platform;
    readonly appData?: string;
    readonly localAppData?: string;
    readonly pathEnv?: string;
  },
): ResolvedHexProgram | null {
  const trimmed = explicitPath.trim();
  if (trimmed !== "") {
    if (!isExistingFile(trimmed)) return null;
    return { path: trimmed, version: versionFromFilename(trimmed) };
  }

  const { platform } = env;
  if (platform !== "win32") {
    const fromPath = findInPath("hex", env.pathEnv ?? process.env.PATH ?? "");
    if (fromPath) return { path: fromPath, version: versionFromFilename(fromPath) };
    if (platform === "darwin") {
      const macApp = "/Applications/Hex.app/Contents/MacOS/hex";
      if (isExistingFile(macApp)) return { path: macApp, version: null };
    }
    return null;
  }

  const appData = env.appData ?? process.env.APPDATA ?? "";
  if (appData !== "") {
    try {
      const root = NodePath.join(appData, "hex");
      const version = NodeFS.readFileSync(NodePath.join(root, "current-version"), "utf8").trim();
      const program = NodePath.join(root, "versions", version, "hex.exe");
      if (/^[\w.+-]+$/.test(version) && isExistingFile(program)) {
        return { path: program, version };
      }
    } catch {
      // Official install not present; fall through to portable install lookup.
    }
  }

  const localAppData = env.localAppData ?? process.env.LOCALAPPDATA ?? "";
  if (localAppData !== "") {
    const portableRoot = NodePath.join(localAppData, "Programs", "hex-portable");
    try {
      if (NodeFS.existsSync(portableRoot)) {
        const versionDirs = NodeFS.readdirSync(portableRoot, { withFileTypes: true })
          .filter((entry) => entry.isDirectory() && /^\d+\.\d+/.test(entry.name))
          .map((entry) => entry.name)
          .toSorted(compareSemverDesc);
        for (const version of versionDirs) {
          const dir = NodePath.join(portableRoot, version);
          const direct = NodePath.join(dir, "hex.exe");
          if (isExistingFile(direct)) return { path: direct, version };
          const candidates = NodeFS.readdirSync(dir, { withFileTypes: true })
            .filter((entry) => entry.isFile() && /^hex.*\.exe$/i.test(entry.name))
            .map((entry) => entry.name)
            .toSorted();
          if (candidates[0]) {
            return { path: NodePath.join(dir, candidates[0]), version };
          }
        }
      }
    } catch {
      // Portable directory unreadable or absent.
    }
  }

  return null;
}

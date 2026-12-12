// oxlint-disable effecttsgo/node-builtin-import -- synchronous local git boundary for Top Git.
import * as NodeChildProcess from "node:child_process";

const DEFAULT_GIT_TIMEOUT_MS = 30_000;

export interface GitRawResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

export function gitRaw(
  cwd: string,
  args: readonly string[],
  options?: {
    readonly input?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly timeoutMs?: number;
  },
): GitRawResult {
  const result = NodeChildProcess.spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    input: options?.input,
    env: options?.env ?? process.env,
    maxBuffer: 16 * 1024 * 1024,
    timeout: options?.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  if (result.error !== undefined) {
    throw result.error;
  }
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

export function git(
  cwd: string,
  args: readonly string[],
  options?: { readonly input?: string; readonly env?: NodeJS.ProcessEnv },
): string {
  const result = gitRaw(cwd, args, options);
  if (result.status !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim() || `git ${args[0] ?? ""} failed`;
    throw new Error(detail);
  }
  return result.stdout;
}

export function gitOptional(
  cwd: string,
  args: readonly string[],
  options?: { readonly input?: string; readonly env?: NodeJS.ProcessEnv },
): string | null {
  try {
    const result = gitRaw(cwd, args, options);
    return result.status === 0 ? result.stdout : null;
  } catch {
    return null;
  }
}

/** `git show <sha>:<path>` against Bottom Git. A missing path is not a match. */
export function showBottomGitFile(root: string, sha: string, filePath: string): string | null {
  if (!/^[0-9a-f]{7,64}$/i.test(sha)) return null;
  return gitOptional(root, ["show", `${sha}:${filePath}`]);
}

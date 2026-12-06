// @effect-diagnostics nodeBuiltinImport:off - synchronous local git boundary for Top Git.
import * as NodeChildProcess from "node:child_process";

export function git(cwd: string, args: readonly string[]): string {
  return NodeChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: process.env,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
}

export function gitOptional(cwd: string, args: readonly string[]): string | null {
  try {
    return git(cwd, args);
  } catch {
    return null;
  }
}

/** `git show <sha>:<path>` against Bottom Git. A missing path is not a match. */
export function showBottomGitFile(root: string, sha: string, filePath: string): string | null {
  if (!/^[0-9a-f]{7,64}$/i.test(sha)) return null;
  return gitOptional(root, ["show", `${sha}:${filePath}`]);
}

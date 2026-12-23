// oxlint-disable-next-line effecttsgo/node-builtin-import -- Build configs need the commit before an Effect runtime exists.
import * as NodeChildProcess from "node:child_process";

/**
 * Marks a version with the commit it is built from, such as 2.6.2+1a2b3c4d5, so that every screen
 * that shows a version tells what runs. Comparisons of versions ignore everything after the +.
 */
export function withBuildCommit(version: string): string {
  if (version.includes("+")) return version;
  try {
    const commit = NodeChildProcess.execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: import.meta.dirname,
      encoding: "utf8",
      stdio: "pipe",
      windowsHide: true,
    });
    return `${version}+${commit.slice(0, 9)}`;
  } catch {
    // A copy of the source without Git.
    return version;
  }
}

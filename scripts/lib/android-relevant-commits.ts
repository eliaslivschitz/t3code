// Counts the commits on main that reach the phone. The release watcher runs this file as a process
// of its own, because the watcher outlives many commits and would keep the rules it started with.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The watcher and this helper run outside an Effect service.
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";

import { reachesPhone } from "./update-route.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

/** Undefined when the new commit does not follow the old one. */
export async function countRelevantCommitsSince(
  repoRoot: string,
  fromSha: string,
  toSha: string,
): Promise<number | undefined> {
  const git = (...args: ReadonlyArray<string>) =>
    execFile("git", args, { cwd: repoRoot, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
  const follows = await git("merge-base", "--is-ancestor", fromSha, toSha).then(
    () => true,
    () => false,
  );
  if (!follows) return undefined;
  const { stdout } = await git(
    "-c",
    "core.quotepath=false",
    "log",
    "--first-parent",
    "-m",
    "--no-renames",
    "--diff-filter=ACDMRTUXB",
    "--format=COMMIT:%H",
    "--name-only",
    `${fromSha}..${toSha}`,
  );
  return stdout.split("COMMIT:").filter((commit) =>
    commit
      .split(/\r?\n/)
      .slice(1)
      .some((file) => file !== "" && reachesPhone(file)),
  ).length;
}

if (import.meta.main) {
  const [repoRoot = "", fromSha = "", toSha = ""] = process.argv.slice(2);
  process.stdout.write(String(await countRelevantCommitsSince(repoRoot, fromSha, toSha)));
}

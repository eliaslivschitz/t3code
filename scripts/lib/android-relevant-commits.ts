// The commits on main that reach the phone. The release watcher and its runner run this file as a
// process of its own, because they start from another checkout and would use other rules.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The watcher and this helper run outside an Effect service.
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";

import { type AndroidVariant, phonePage, reachesPhone, updateRoute } from "./update-route.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

interface MainCommit {
  readonly sha: string;
  readonly subject: string;
  readonly files: ReadonlyArray<string>;
}

/** Newest first. Undefined when the new commit does not follow the old one. */
async function commitsSince(
  repoRoot: string,
  fromSha: string,
  toSha: string,
): Promise<ReadonlyArray<MainCommit> | undefined> {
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
    "--format=%x00%H%n%s",
    "--name-only",
    `${fromSha}..${toSha}`,
  );
  return stdout
    .split("\0")
    .slice(1)
    .map((commit) => {
      const [sha = "", subject = "", ...files] = commit.split(/\r?\n/);
      return { sha, subject, files: files.filter((file) => file !== "") };
    });
}

export async function countRelevantCommitsSince(
  repoRoot: string,
  fromSha: string,
  toSha: string,
): Promise<number | undefined> {
  const commits = await commitsSince(repoRoot, fromSha, toSha);
  return commits?.filter(({ files }) => files.some(reachesPhone)).length;
}

/**
 * What an app gets since the build that is installed, newest first: commit, subject and pages. A
 * commit that brings the app nothing has only its name, so that the phone finds the one it runs.
 */
export async function appChangesSince(
  repoRoot: string,
  fromSha: string,
  toSha: string,
  variant: AndroidVariant,
) {
  const commits = await commitsSince(repoRoot, fromSha, toSha);
  return commits?.slice(0, 100).map(({ sha, subject, files }) => {
    const c = sha.slice(0, 9);
    const own = files.filter((file) => updateRoute(file)[variant] !== "none");
    if (own.length === 0) return { c };
    const title = subject.replace(/^[a-z]+(\([^)]*\))?!?: */, "");
    return {
      c,
      s: title.charAt(0).toUpperCase() + title.slice(1),
      p: [...new Set(own.flatMap((file) => phonePage(file) ?? []))],
    };
  });
}

if (import.meta.main) {
  const [repoRoot = "", fromSha = "", toSha = "", variant] = process.argv.slice(2);
  process.stdout.write(
    variant === "plus" || variant === "lite"
      ? ((await appChangesSince(repoRoot, fromSha, toSha, variant)) ?? [])
          .flatMap(({ s }) => s ?? [])
          .join("\n")
      : String(await countRelevantCommitsSince(repoRoot, fromSha, toSha)),
  );
}

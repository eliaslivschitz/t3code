// The commits on main that reach the phone. The release watcher and its runner run this file as a
// process of its own, because they start from another checkout and would use other rules.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The watcher and this helper run outside an Effect service.
import * as NodeChildProcess from "node:child_process";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The watcher and this helper run outside an Effect service.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The watcher and this helper run outside an Effect service.
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { type AndroidVariant, phonePage, reachesPhone, updateRoute } from "./update-route.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

interface MainCommit {
  readonly sha: string;
  readonly subject: string;
  readonly files: ReadonlyArray<string>;
}

const APP_SOURCE = "apps/mobile/src/";
const APP_INDEX = "apps/mobile/index.ts";
const APP_ENTRY = { plus: `${APP_SOURCE}App.tsx`, lite: `${APP_SOURCE}LiteApp.tsx` } as const;
const EXTENSIONS = [".android.tsx", ".android.ts", ".native.tsx", ".native.ts", ".tsx", ".ts"];
// A relative import that is still there once the types are gone.
const IMPORT =
  /(?:^|\n)\s*(?:import|export)(?!\s+type\b|\s*\{(?:\s*type\s[^,}]*,?)+\s*\}\s*from\b)(?:[^"';]*?\bfrom)?\s*["'](\.[^"']+)["']|(?<!typeof )\b(?:import|require)\(\s*["'](\.[^"']+)["']/g;

/** The app's own sources that end up in one variant's bundle, as checked out. */
function appSources(repoRoot: string, variant: AndroidVariant): ReadonlySet<string> {
  const found = new Set<string>();
  const add = (base: string) => {
    const file = ["", ...EXTENSIONS, ...EXTENSIONS.map((extension) => `/index${extension}`)]
      .map((ending) => base + ending)
      .find(
        (path) =>
          path.startsWith(APP_SOURCE) &&
          NodeFS.statSync(NodePath.join(repoRoot, path), { throwIfNoEntry: false })?.isFile(),
      );
    if (file) found.add(file);
  };
  const importsOf = (file: string) =>
    [...NodeFS.readFileSync(NodePath.join(repoRoot, file), "utf8").matchAll(IMPORT)].map(
      ([, named, called]) =>
        NodePath.posix.join(NodePath.posix.dirname(file), named ?? called ?? ""),
    );
  add(APP_ENTRY[variant]);
  // Both apps start at index.ts, and Metro swaps only the app component for T3 Lite.
  if (NodeFS.existsSync(NodePath.join(repoRoot, APP_INDEX))) {
    for (const base of importsOf(APP_INDEX)) if (base !== `${APP_SOURCE}App`) add(base);
  }
  // A Set also visits what is added to it during the loop.
  for (const file of found) {
    if (/\.tsx?$/.test(file)) for (const base of importsOf(file)) add(base);
  }
  return found;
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
 * T3 Lite is one thread of the app, so a commit that also changes what only T3Code+ has is news of
 * T3Code+. T3Code+ leaves out only a commit whose app files are all T3 Lite's own.
 */
export async function appChangesSince(
  repoRoot: string,
  fromSha: string,
  toSha: string,
  variant: AndroidVariant,
) {
  const commits = await commitsSince(repoRoot, fromSha, toSha);
  if (!commits) return undefined;
  const mine = appSources(repoRoot, variant);
  const theirs = appSources(repoRoot, variant === "plus" ? "lite" : "plus");
  const otherAppOnly = (file: string) => theirs.has(file) && !mine.has(file);
  return commits.slice(0, 100).map(({ sha, subject, files }) => {
    const c = sha.slice(0, 9);
    const own = files.filter((file) => updateRoute(file)[variant] !== "none");
    const inApp = own.filter((file) => file.startsWith("apps/mobile/"));
    const elsewhere =
      variant === "lite" ? inApp.some(otherAppOnly) : inApp.length > 0 && inApp.every(otherAppOnly);
    if (own.length === 0 || elsewhere) return { c };
    const title = subject.replace(/^[a-z]+(\([^)]*\))?!?: */, "");
    return {
      c,
      s: title.charAt(0).toUpperCase() + title.slice(1),
      p: [...new Set(own.flatMap((file) => (otherAppOnly(file) ? [] : (phonePage(file) ?? []))))],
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

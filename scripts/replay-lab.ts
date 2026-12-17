#!/usr/bin/env node
// Replay lab: shows what Magic Composer and Beads would have made of old threads. An agent thread
// records the threads' facts and their `t3_magic_route` dry runs in a private file; this adds the
// repository's Git history and writes snapshot.json and a self-contained lab.html to --out.

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Flag } from "effect/cli";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";

import {
  extractCandidateSegments,
  segmentsCoverPrompt,
} from "../apps/server/src/magicComposer/segments.ts";
import {
  LIVE_BUDGET,
  LIVE_BUDGET_MAX,
  LIVE_SHELL_DATA,
  routeOverMcp,
  serveLive,
} from "./replay-lab/live.ts";
import {
  buildSnapshot,
  ReplayFacts,
  type BranchGit,
  type BranchHint,
  type CommitFact,
  type RepoGit,
} from "./replay-lab/model.ts";

export class ReplayLabError extends Schema.TaggedError<ReplayLabError>()("ReplayLabError", {
  message: Schema.String,
}) {}

const DATA_PLACEHOLDER = "__LAB_DATA__";
const COMMIT_FORMAT = "--format=%H%x09%cI%x09%P%x09%s";

const utc = (value: string) => DateTime.formatIso(DateTime.makeUnsafe(value));

/** One read-only Git call. A non-zero exit is an answer ("no such ref", "not an ancestor"). */
const git = Effect.fn("replayLab.git")(function* (
  cwd: string,
  args: ReadonlyArray<string>,
  env?: Record<string, string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  // Windows names are case-insensitive, so match the bearer's variable in any case.
  const inherited = Object.fromEntries(
    Object.entries(yield* HostProcess.Environment).filter(
      ([name]) => name.toUpperCase() !== "T3_REPLAY_LAB_TOKEN",
    ),
  );
  return yield* Effect.gen(function* () {
    const child = yield* spawner.spawn(
      ChildProcess.make("git", args, {
        cwd,
        stdout: "pipe",
        stderr: "pipe",
        extendEnv: false,
        env: { ...inherited, ...env },
      }),
    );
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [
        Stream.mkString(Stream.decodeText(child.stdout)),
        Stream.mkString(Stream.decodeText(child.stderr)),
        child.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    return {
      ok: Number(exitCode) === 0,
      exitCode: Number(exitCode),
      stderr: stderr.trim(),
      lines: stdout
        .split("\n")
        .map((line) => line.trimEnd())
        .filter((line) => line.length > 0),
    };
  }).pipe(
    Effect.scoped,
    Effect.mapError(
      (cause) => new ReplayLabError({ message: `git ${args[0] ?? ""} did not run: ${cause}` }),
    ),
  );
});

const parseCommit = (line: string): CommitFact => {
  const [sha = "", at = "", parents = "", ...subject] = line.split("\t");
  return {
    sha,
    at: utc(at),
    parents: parents.split(" ").filter((parent) => parent.length > 0),
    subject: subject.join("\t"),
  };
};

interface ReflogEntry {
  readonly sha: string;
  readonly at: string;
  /** What moved the ref, such as "merge feat/x: Fast-forward". */
  readonly action: string;
  /** The subject of the commit the ref moved to. */
  readonly subject: string;
}

/** A ref's reflog, oldest entry first. Empty for a deleted branch: Git drops its reflog with it. */
const readReflog = Effect.fn("replayLab.readReflog")(function* (cwd: string, ref: string) {
  const { lines } = yield* git(cwd, [
    "reflog",
    "show",
    "--date=iso-strict",
    "--format=%H%x09%gd%x09%gs%x09%s",
    "--end-of-options",
    ref,
    "--",
  ]);
  return lines
    .flatMap((line): ReadonlyArray<ReflogEntry> => {
      const [sha = "", selector = "", action = "", ...subject] = line.split("\t");
      const at = /@\{([^}]+)\}$/.exec(selector)?.[1];
      return at === undefined ? [] : [{ sha, at: utc(at), action, subject: subject.join("\t") }];
    })
    .toReversed();
});

interface Repo {
  readonly cwd: string;
  /** No thread in the facts is older, so history before it is not searched. */
  readonly since: string;
  readonly defaultRef: string | null;
  readonly remotes: ReadonlyArray<string>;
  readonly refs: ReadonlyMap<string, string>;
  /** Recorded default branch movements, oldest first. May be empty or truncated. */
  readonly defaultLog: ReadonlyArray<ReflogEntry>;
}

const contains = (repo: Repo, ancestor: string, descendant: string) =>
  git(repo.cwd, ["merge-base", "--is-ancestor", "--end-of-options", ancestor, descendant]).pipe(
    Effect.map((result) => result.ok),
  );

const mergeBase = (repo: Repo, left: string, right: string) =>
  git(repo.cwd, ["merge-base", "--end-of-options", left, right]).pipe(
    Effect.map((result) => result.lines[0] ?? null),
  );

/** First position containing the tip, assuming the default branch moved forward. */
const firstContaining = Effect.fn("replayLab.firstContaining")(function* (
  repo: Repo,
  tip: string,
  log: ReadonlyArray<{ readonly sha: string }>,
) {
  let low = 0;
  let high = log.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (yield* contains(repo, tip, log[middle]?.sha ?? tip)) high = middle;
    else low = middle + 1;
  }
  return low;
});

const findLanding = Effect.fn("replayLab.findLanding")(function* (repo: Repo, tip: string) {
  const { defaultRef, defaultLog } = repo;
  if (defaultRef === null || !(yield* contains(repo, tip, defaultRef))) return null;
  if (defaultLog.at(-1)?.sha === repo.refs.get(defaultRef)) {
    const index = yield* firstContaining(repo, tip, defaultLog);
    const entry = defaultLog[index];
    const prior = defaultLog[index - 1];
    if (entry && prior) {
      return { at: entry.at, subject: entry.subject, before: prior.sha, source: "reflog" as const };
    }
  }
  // The first reflog entry may be a clone long after the merge. Trace the first-parent
  // history instead. A fast-forward leaves only the tip's commit time as an estimate.
  const history = (yield* git(repo.cwd, [
    "log",
    "--first-parent",
    "--reverse",
    COMMIT_FORMAT,
    "--end-of-options",
    defaultRef,
    "^" + tip,
    "--",
  ])).lines.map(parseCommit);
  const first = history[yield* firstContaining(repo, tip, history)];
  if (!first || first.parents[0] === tip) {
    const line = (yield* git(repo.cwd, ["log", "-1", COMMIT_FORMAT, "--end-of-options", tip, "--"]))
      .lines[0];
    if (!line) return null;
    const commit = parseCommit(line);
    return {
      at: commit.at,
      subject: commit.subject,
      before: commit.parents[0] ?? null,
      source: "first-parent" as const,
    };
  }
  return {
    at: first.at,
    subject: first.subject,
    before: first.parents[0] ?? null,
    source: "merge" as const,
  };
});

/** Recover a deleted branch's tip from a named merge. */
const findMerge = Effect.fn("replayLab.findMerge")(function* (repo: Repo, name: string) {
  if (repo.defaultRef === null) return null;
  // The default branch's reflog names what it merged, also after a fast-forward.
  const landed = repo.defaultLog.findLast((entry) => entry.action.startsWith(`merge ${name}: `));
  if (landed !== undefined) {
    if (landed.action.endsWith(": Fast-forward")) return landed.sha;
    const parents = yield* git(repo.cwd, [
      "log",
      "-1",
      "--format=%P",
      "--end-of-options",
      landed.sha,
      "--",
    ]);
    const tip = parents.lines[0]?.split(" ")[1];
    if (tip !== undefined) return tip;
  }
  // Merged into another branch, it is a parent of the merge commit whose subject names it.
  const merges = yield* git(repo.cwd, [
    "log",
    "--merges",
    `--since=${repo.since}`,
    "--fixed-strings",
    `--grep='${name}'`,
    "--format=%P%x09%s",
    "--end-of-options",
    repo.defaultRef,
    "--",
  ]);
  for (const line of merges.lines) {
    const [parents = "", subject = ""] = line.split("\t");
    if (!subject.startsWith("Merge branch")) continue;
    const [, ...merged] = parents.split(" ");
    const tip = merged[[...subject.matchAll(/'([^']+)'/g)].findIndex((match) => match[1] === name)];
    if (tip !== undefined) return tip;
  }
  return null;
});

/** A matching subject is weaker evidence than a patch match. Neither proves direction. */
const findCopies = Effect.fn("replayLab.findCopies")(function* (
  repo: Repo,
  defaultRef: string,
  commits: ReadonlyArray<CommitFact>,
) {
  const copies: Array<BranchGit["copies"][number]> = [];
  for (const commit of commits) {
    if (commit.parents.length !== 1) continue;
    // Limit the right side to this one change so '=' on the left identifies its counterpart.
    const compared = yield* git(repo.cwd, [
      "log",
      "--left-only",
      "--cherry-mark",
      "--no-merges",
      "--reverse",
      "--format=%m%H%x09%s",
      "--end-of-options",
      `${defaultRef}...${commit.sha}`,
      "^" + commit.parents[0],
      "--",
    ]);
    const patch = compared.lines.find((line) => line.startsWith("="));
    const match =
      patch ?? compared.lines.find((line) => line.slice(line.indexOf("\t") + 1) === commit.subject);
    if (!match) continue;
    const matchedSha = match.slice(1, match.indexOf("\t"));
    const landing = yield* findLanding(repo, matchedSha);
    if (landing) {
      copies.push({
        sha: commit.sha,
        by: patch ? "patch" : "title",
        matchedSha,
        at: landing.at,
        timeKnown: landing.source === "reflog",
      });
    }
  }
  return copies.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
});

const readBranch = Effect.fn("replayLab.readBranch")(function* (repo: Repo, hint: BranchHint) {
  const ref = `refs/heads/${hint.name}`;
  const localTip = repo.refs.get(ref) ?? null;
  const reflog = localTip === null ? [] : yield* readReflog(repo.cwd, ref);
  const created = reflog[0];
  const renamed = reflog.find((entry) => entry.action.startsWith("Branch: renamed "));

  const resolve = (commit: string | undefined) =>
    commit === undefined
      ? Effect.succeed(null)
      : git(repo.cwd, [
          "rev-parse",
          "--verify",
          "--quiet",
          "--end-of-options",
          `${commit}^{commit}`,
        ]).pipe(Effect.map((result) => result.lines[0] ?? null));
  const hinted = yield* resolve(hint.tipHint);
  const tip = localTip ?? hinted ?? (yield* findMerge(repo, hint.name));
  const landed = tip === null ? null : yield* findLanding(repo, tip);

  // Exclude default history before the merge and the branch's original base. On the first-parent
  // line alone, without a creation ref, a fast-forward is indistinguishable from an untouched ref.
  const defaultBefore =
    landed === null
      ? repo.defaultRef
      : landed.source === "first-parent" && localTip !== null
        ? (created?.sha ?? localTip)
        : landed.before;
  const defaultThen =
    created === undefined || (landed !== null && landed.source !== "reflog")
      ? undefined
      : repo.defaultLog.findLast((entry) => Date.parse(entry.at) <= Date.parse(created.at));
  const createdOn =
    created === undefined || defaultThen === undefined
      ? null
      : yield* mergeBase(repo, created.sha, defaultThen.sha);
  const given = [defaultBefore, createdOn].filter((commit) => commit !== null);
  const commits =
    tip === null || given.length === 0
      ? []
      : (yield* git(repo.cwd, [
          "log",
          "--first-parent",
          "--reverse",
          COMMIT_FORMAT,
          "--end-of-options",
          tip,
          ...given.map((commit) => "^" + commit),
          "--",
        ])).lines.map(parseCommit);
  const landing = commits.length === 0 ? null : landed;

  const remoteTips: Array<BranchGit["remoteTips"][number]> = [];
  for (const remote of repo.remotes) {
    const sha = repo.refs.get(`refs/remotes/${remote}/${hint.name}`);
    if (sha === undefined) continue;
    remoteTips.push({
      sha,
      inDefault: repo.defaultRef !== null && (yield* contains(repo, sha, repo.defaultRef)),
    });
  }

  return {
    exists: localTip !== null,
    tip,
    remoteTips,
    forkPoint: commits[0]?.parents[0] ?? tip,
    createdAt: created?.at ?? null,
    renamedFrom:
      renamed === undefined
        ? null
        : (/^Branch: renamed (?:refs\/heads\/)?(\S+) to /.exec(renamed.action)?.[1] ?? null),
    renamedAt: renamed?.at ?? null,
    commits,
    landedAt: landing?.at ?? null,
    landedWith: landing?.subject ?? null,
    landingKnown: landing?.source === "reflog",
    copies:
      localTip === null || landing !== null || repo.defaultRef === null
        ? []
        : yield* findCopies(repo, repo.defaultRef, commits),
  } satisfies BranchGit;
});

/** One default ref for the replay, preferring the local branch. */
export const readRepoGit = Effect.fn("replayLab.readRepoGit")(function* (
  cwd: string,
  facts: ReplayFacts,
  now: string,
) {
  const head = (yield* git(cwd, ["rev-parse", "--verify", "--end-of-options", "HEAD"])).lines[0];
  if (head === undefined) {
    return yield* new ReplayLabError({ message: `${cwd} is not a Git repository.` });
  }
  const remoteList = yield* git(cwd, ["remote"]);
  const remotes = remoteList.ok ? remoteList.lines : [];
  const primary = remotes.includes("origin") ? "origin" : (remotes[0] ?? null);
  const remoteDefault =
    primary === null
      ? null
      : ((yield* git(cwd, [
          "symbolic-ref",
          "--quiet",
          "--short",
          "--end-of-options",
          `refs/remotes/${primary}/HEAD`,
        ])).lines[0]?.slice(primary.length + 1) ?? null);
  const hints = facts.threads.flatMap((thread) => thread.branches);
  const candidates = [...new Set([remoteDefault, "main", "master"])].filter(
    (name): name is string => name !== null,
  );
  const wanted = [...candidates, ...hints.map((hint) => hint.name)].flatMap((name) => [
    `refs/heads/${name}`,
    ...remotes.map((remote) => `refs/remotes/${remote}/${name}`),
  ]);
  const refs = new Map(
    (yield* git(cwd, [
      "for-each-ref",
      "--format=%(objectname) %(refname)",
      "--end-of-options",
      ...wanted,
    ])).lines.map((line) => {
      const space = line.indexOf(" ");
      return [line.slice(space + 1), line.slice(0, space)] as const;
    }),
  );
  const defaultBranch =
    remoteDefault ??
    candidates.find(
      (name) => refs.has(`refs/heads/${name}`) || refs.has(`refs/remotes/${primary}/${name}`),
    ) ??
    null;
  const defaultRef =
    defaultBranch === null
      ? null
      : ([`refs/heads/${defaultBranch}`, `refs/remotes/${primary}/${defaultBranch}`].find((ref) =>
          refs.has(ref),
        ) ?? null);
  const defaultTip = defaultRef === null ? undefined : refs.get(defaultRef);
  const reflog = defaultRef === null ? [] : yield* readReflog(cwd, defaultRef);
  const repo: Repo = {
    cwd,
    since:
      facts.threads
        .map((thread) => thread.createdAt)
        .toSorted((a, b) => Date.parse(a) - Date.parse(b))[0] ?? now,
    defaultRef,
    remotes,
    refs,
    defaultLog: reflog,
  };

  const branches = Object.fromEntries(
    yield* Effect.forEach(
      hints,
      (hint) => readBranch(repo, hint).pipe(Effect.map((branch) => [hint.name, branch] as const)),
      { concurrency: 4 },
    ),
  );

  const commits: Record<string, CommitFact> = {};
  for (const { sha } of facts.threads.flatMap((thread) => thread.mainCommits)) {
    const line = (yield* git(cwd, ["log", "-1", COMMIT_FORMAT, "--end-of-options", sha, "--"]))
      .lines[0];
    if (line === undefined || defaultRef === null) continue;
    const commit = parseCommit(line);
    if (yield* contains(repo, commit.sha, defaultRef)) commits[sha] = commit;
  }

  return {
    defaultBranch,
    remotesKnown: remoteList.ok,
    tip: defaultTip ?? head,
    branches,
    commits,
  } satisfies RepoGit;
});

const decodeFacts = Schema.decodeUnknownEffect(Schema.fromJsonString(ReplayFacts));
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const encodeJsonPretty = Schema.encodeEffect(fromJsonStringPretty(Schema.Unknown));

export const replayOutputDirectory = Effect.fn("replayLab.outputDirectory")(function* (
  repoRoot: string,
  requested: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const plain = (value: string) =>
    path.sep === "\\" ? value.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "") : value;
  const root = plain(yield* fs.realPath(repoRoot));
  const hasEntry = (file: string) =>
    fs.lstat(file).pipe(
      Effect.as(true),
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(false),
      ),
    );
  let existing = path.resolve(plain(requested));
  const missing: Array<string> = [];
  while (!(yield* hasEntry(existing))) {
    const parent = path.dirname(existing);
    if (parent === existing) {
      return yield* new ReplayLabError({ message: "No existing parent directory for --out." });
    }
    missing.unshift(path.basename(existing));
    existing = parent;
  }
  const ancestor = plain(yield* fs.realPath(existing));
  const out = path.join(ancestor, ...missing);
  const relative = path.relative(root, out);
  const outside =
    path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep);
  const inside = new ReplayLabError({
    message: "The page holds private prompts. Give --out a folder outside all Git worktrees.",
  });
  if (!outside) return yield* inside;
  // Git discovery can stop early at GIT_CEILING_DIRECTORIES. A worktree's .git can be a file.
  for (let dir = ancestor; ; dir = path.dirname(dir)) {
    if (yield* hasEntry(path.join(dir, ".git"))) return yield* inside;
    if (path.dirname(dir) === dir) break;
  }
  const discovery = yield* git(root, ["-C", ancestor, "rev-parse", "--git-dir"], {
    LC_ALL: "C",
    GIT_DISCOVERY_ACROSS_FILESYSTEM: "1",
  });
  if (discovery.ok) return yield* inside;
  // A malformed repository, bad Git environment, or failed access can also exit with 128.
  if (
    discovery.exitCode !== 128 ||
    discovery.stderr !== "fatal: not a git repository (or any of the parent directories): .git"
  ) {
    return yield* new ReplayLabError({
      message: "Could not verify that --out is outside all Git worktrees.",
    });
  }
  return out;
});

export const writeReplayLab = Effect.fn("replayLab.write")(function* (options: {
  readonly input: string;
  readonly out: string;
  readonly repo: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const fail = (what: string) => (cause: unknown) =>
    new ReplayLabError({ message: `Could not ${what}: ${cause}` });

  const repoRoot = (yield* git(path.resolve(options.repo), ["rev-parse", "--show-toplevel"]))
    .lines[0];
  if (repoRoot === undefined) {
    return yield* new ReplayLabError({ message: `${options.repo} is not a Git repository.` });
  }
  const out = yield* replayOutputDirectory(repoRoot, options.out);

  const facts = yield* fs
    .readFileString(path.resolve(options.input))
    .pipe(Effect.flatMap(decodeFacts), Effect.mapError(fail("read the facts file")));
  const now = DateTime.formatIso(yield* DateTime.now);
  const snapshot = buildSnapshot({
    facts,
    git: yield* readRepoGit(repoRoot, facts, now),
    now,
    splitNow: (text) => {
      const segments = extractCandidateSegments(text);
      return segments.length >= 2 && segmentsCoverPrompt(text, segments) ? segments.length : 0;
    },
  });

  const templatePath = yield* path.fromFileUrl(new URL("./replay-lab/lab.html", import.meta.url));
  const template = yield* fs
    .readFileString(templatePath)
    .pipe(Effect.mapError(fail("read the page template")));
  // "<" is escaped so no prompt can close the data block; a function keeps "$" in a prompt literal.
  const data = (yield* encodeJson(snapshot).pipe(
    Effect.mapError(fail("encode the lab data")),
  )).replaceAll("<", "\\u003c");
  const page = template.replace(DATA_PLACEHOLDER, () => data);
  yield* Effect.gen(function* () {
    yield* fs.makeDirectory(out, { recursive: true, mode: 0o700 });
    const directory = yield* replayOutputDirectory(repoRoot, out);
    // Rename fresh files over the old names so a file link cannot redirect private data.
    const temp = yield* fs.makeTempDirectoryScoped({ directory, prefix: ".replay-" });
    for (const [name, contents] of [
      ["snapshot.json", `${yield* encodeJsonPretty(snapshot)}\n`],
      ["lab.html", page],
    ] as const) {
      const file = path.join(temp, name);
      yield* fs.writeFileString(file, contents, { flag: "wx", mode: 0o600 });
      yield* fs.rename(file, path.join(directory, name));
    }
  }).pipe(Effect.scoped, Effect.mapError(fail("write the lab")));

  const branches = snapshot.threads.flatMap((thread) => thread.branches);
  yield* Console.log(
    `${snapshot.threads.length} threads, ${snapshot.threads.flatMap((thread) => thread.beads).length} virtual beads, ${branches.length} branches (${branches.filter((branch) => branch.blocker === null).length} linkable) -> ${out}`,
  );
  return { template, snapshot };
});

/** Writes the lab, then serves it on loopback with live dry runs until interrupted. */
export const serveReplayLab = Effect.fn("replayLab.serve")(function* (options: {
  readonly input: string;
  readonly out: string;
  readonly repo: string;
  readonly mcp: string;
  readonly tokenFile: Option.Option<string>;
  readonly budget: number;
}) {
  const fs = yield* FileSystem.FileSystem;
  const endpoint = URL.parse(options.mcp);
  if (endpoint === null || !["http:", "https:"].includes(endpoint.protocol)) {
    return yield* new ReplayLabError({
      message: "--mcp takes the server's MCP URL, such as http://127.0.0.1:3773/mcp.",
    });
  }
  if (!Number.isInteger(options.budget) || options.budget < 1 || options.budget > LIVE_BUDGET_MAX) {
    return yield* new ReplayLabError({ message: `--budget must be 1 to ${LIVE_BUDGET_MAX}.` });
  }
  const given = Option.isSome(options.tokenFile)
    ? yield* fs
        .readFileString(options.tokenFile.value)
        .pipe(
          Effect.mapError(
            (cause) => new ReplayLabError({ message: `Could not read --token-file: ${cause}` }),
          ),
        )
    : ((yield* HostProcess.Environment).T3_REPLAY_LAB_TOKEN ?? "");
  const token = Redacted.make(given.trim());
  if (!/^[\w.~+/=-]{16,}$/.test(Redacted.value(token))) {
    return yield* new ReplayLabError({
      message: "Give the thread's MCP session token in T3_REPLAY_LAB_TOKEN or --token-file.",
    });
  }
  const { template, snapshot } = yield* writeReplayLab(options);
  const { threads } = snapshot;
  if (
    new Set(threads.map((thread) => thread.key)).size !== threads.length ||
    new Set(threads.map((thread) => thread.threadId)).size !== threads.length
  ) {
    return yield* new ReplayLabError({
      message: "Live mode needs a distinct key and threadId for every thread in the facts file.",
    });
  }

  const key = yield* SecureRandom.SecureRandom.pipe(
    Effect.flatMap((random) => random.randomBytes(24)),
    Effect.map((bytes) => Redacted.make(Buffer.from(bytes).toString("base64url"))),
    Effect.provide(SecureRandom.layerWebCrypto),
  );
  return yield* serveLive(
    {
      key,
      token,
      budget: options.budget,
      page: template.replace(DATA_PLACEHOLDER, () => LIVE_SHELL_DATA),
      snapshot,
      prompts: new Map(threads.map((thread) => [thread.key, thread.prompt])),
      route: routeOverMcp(endpoint.href, token),
    },
    (url) =>
      Console.log(
        `Live lab: ${url} (${options.budget} Decision Engine calls). Ctrl+C stops it.
Lab key for the page (this run only): ${Redacted.value(key)}`,
      ),
  ).pipe(
    Effect.mapError(
      (cause) => new ReplayLabError({ message: `Could not start the live lab: ${cause}` }),
    ),
  );
});

const files = {
  input: Flag.String("input").pipe(
    Flag.withDescription("Facts file: threads, turn times, branches and recorded dry runs."),
  ),
  out: Flag.String("out").pipe(
    Flag.withDescription("Folder for snapshot.json and lab.html, outside the repository."),
  ),
  repo: Flag.String("repo").pipe(
    Flag.withDescription("Repository whose history the threads' branches live in."),
    Flag.withDefault("."),
  ),
};

const root = Command.make("replay-lab").pipe(Command.withSharedFlags(files));

const serve = Command.make(
  "serve",
  {
    mcp: Flag.String("mcp").pipe(
      Flag.withDescription("The T3 server's MCP endpoint, such as http://127.0.0.1:3773/mcp."),
    ),
    tokenFile: Flag.String("token-file").pipe(
      Flag.withDescription(
        "File holding the MCP session token of a thread with an active run. Default: T3_REPLAY_LAB_TOKEN.",
      ),
      Flag.optional,
    ),
    budget: Flag.Int("budget").pipe(
      Flag.withDescription("Most Decision Engine calls this run may start."),
      Flag.withDefault(LIVE_BUDGET),
    ),
  },
  (flags) => Effect.flatMap(root, (shared) => serveReplayLab({ ...shared, ...flags })),
).pipe(
  Command.withDescription(
    "Write the lab, then serve it on 127.0.0.1 with live Magic Composer dry runs.",
  ),
);

const command = root.pipe(
  Command.withHandler((options) => writeReplayLab(options).pipe(Effect.asVoid)),
  Command.withSubcommands([serve]),
  Command.withDescription(
    "Replay old threads through Magic Composer and the Beads branch rules, on paper.",
  ),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}

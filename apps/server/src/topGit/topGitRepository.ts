// oxlint-disable effecttsgo/node-builtin-import -- synchronous local git plumbing and json store.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Schema from "effect/Schema";

import { git, gitOptional, gitRaw } from "./git.ts";
import type { TopGitTaskRecord, TopGitThreadEdgeRecord } from "./records.ts";

const ZERO_OID = "0000000000000000000000000000000000000000";

interface TopGitFileWrite {
  readonly path: string;
  readonly content: string;
}

const AUTHOR = { name: "Top Git", email: "top-git@localhost" };

export function ensureTopGitRepository(root: string): void {
  NodeFS.mkdirSync(root, { recursive: true });
  if (
    !NodeFS.existsSync(NodePath.join(root, ".git")) &&
    !NodeFS.existsSync(NodePath.join(root, "HEAD"))
  ) {
    git(root, ["init", "-q"]);
  }
}

export function defaultBaseRef(root: string): string {
  if (resolveRef(root, "refs/heads/master") !== null) return "refs/heads/master";
  if (resolveRef(root, "refs/heads/main") !== null) return "refs/heads/main";
  const sym = gitOptional(root, ["symbolic-ref", "-q", "HEAD"])?.trim();
  if (
    sym !== undefined &&
    sym.startsWith("refs/heads/") &&
    !sym.startsWith("refs/heads/task/") &&
    !sym.startsWith("refs/heads/release/")
  ) {
    return sym;
  }
  return "refs/heads/master";
}

export function resolveRef(root: string, ref: string): string | null {
  const sha = gitOptional(root, ["rev-parse", "--verify", "--quiet", ref])?.trim();
  return sha !== undefined && sha.length > 0 ? sha : null;
}

export class TopGitRevisionError extends Schema.TaggedError<TopGitRevisionError>()(
  "TopGitRevisionError",
  {
    message: Schema.String,
  },
) {}

function withTempIndex<A>(fn: (indexEnv: NodeJS.ProcessEnv) => A): A {
  const indexPath = NodePath.join(
    NodeOS.tmpdir(),
    `t3-topgit-idx-${process.pid}-${NodeCrypto.randomBytes(8).toString("hex")}`,
  );
  const indexEnv: NodeJS.ProcessEnv = { ...process.env, GIT_INDEX_FILE: indexPath };
  try {
    return fn(indexEnv);
  } finally {
    NodeFS.rmSync(indexPath, { force: true });
  }
}

function buildTreeWithFiles(input: {
  readonly root: string;
  readonly baseTreeOrCommit: string | null;
  readonly files: readonly TopGitFileWrite[];
  readonly deletedPaths?: readonly string[];
}): string {
  return withTempIndex((env) => {
    if (input.baseTreeOrCommit !== null) {
      git(input.root, ["read-tree", input.baseTreeOrCommit], { env });
    }
    for (const deletedPath of input.deletedPaths ?? []) {
      const normalizedPath = deletedPath.replaceAll("\\", "/").replace(/^\/+/, "");
      gitRaw(input.root, ["update-index", "--force-remove", "--", normalizedPath], { env });
    }
    for (const file of input.files) {
      const normalizedPath = file.path.replaceAll("\\", "/").replace(/^\/+/, "");
      const blobOid = git(input.root, ["hash-object", "-w", "--stdin"], {
        input: file.content,
        env,
      }).trim();
      git(
        input.root,
        ["update-index", "--add", "--cacheinfo", `100644,${blobOid},${normalizedPath}`],
        { env },
      );
    }
    return git(input.root, ["write-tree"], { env }).trim();
  });
}

function commitEnv(date: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_AUTHOR_NAME: AUTHOR.name,
    GIT_AUTHOR_EMAIL: AUTHOR.email,
    GIT_COMMITTER_NAME: AUTHOR.name,
    GIT_COMMITTER_EMAIL: AUTHOR.email,
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
  };
}

/**
 * Atomically writes files directly into a ref via Git plumbing (`hash-object`, `update-index`,
 * `write-tree`, `commit-tree`, `update-ref`), never touching the checked-out working tree.
 */
export function commitTopGitFiles(input: {
  readonly root: string;
  readonly ref: string;
  readonly expectedOldSha: string | null;
  readonly files: readonly TopGitFileWrite[];
  readonly deletedPaths?: readonly string[];
  readonly message: string;
  readonly date: string;
}): void {
  ensureTopGitRepository(input.root);
  const parentSha = input.expectedOldSha;
  const treeOid = buildTreeWithFiles({
    root: input.root,
    baseTreeOrCommit: parentSha,
    files: input.files,
    ...(input.deletedPaths ? { deletedPaths: input.deletedPaths } : {}),
  });
  const commitArgs = ["commit-tree", treeOid, ...(parentSha === null ? [] : ["-p", parentSha])];
  const commitOid = git(input.root, commitArgs, {
    input: `${input.message}\n`,
    env: commitEnv(input.date),
  }).trim();

  const update = gitRaw(input.root, [
    "update-ref",
    input.ref,
    commitOid,
    input.expectedOldSha ?? ZERO_OID,
  ]);
  if (update.status !== 0) {
    throw new TopGitRevisionError({ message: "The Top Git record changed." });
  }
}

const parseJson = <T>(root: string, relativePath: string, revision: string): T => {
  const text = git(root, ["show", `${revision}:${relativePath}`]);
  return JSON.parse(text) as T;
};

interface TopGitHead {
  readonly revisionSha: string;
  readonly baseRef: string;
  readonly mergedTasks: readonly TopGitTaskRecord[];
  readonly graphEdges: readonly TopGitThreadEdgeRecord[];
}

export function readTopGitHead(root: string): TopGitHead {
  const baseRef = defaultBaseRef(root);
  const sym = gitOptional(root, ["symbolic-ref", "-q", "HEAD"])?.trim();
  const headIsTaskOrRelease =
    sym !== undefined &&
    (sym.startsWith("refs/heads/task/") || sym.startsWith("refs/heads/release/"));
  const revisionSha =
    resolveRef(root, baseRef) ?? (headIsTaskOrRelease ? null : resolveRef(root, "HEAD")) ?? "";
  if (revisionSha.length === 0) {
    return { revisionSha: "", baseRef, mergedTasks: [], graphEdges: [] };
  }
  const files = git(root, ["ls-tree", "-r", "--name-only", revisionSha])
    .split(/\r?\n/)
    .filter((name) => name.length > 0);
  const mergedTasks = files
    .filter((name) => /^tasks\/[^/]+\/task\.json$/.test(name))
    .map((name) => parseJson<TopGitTaskRecord>(root, name, revisionSha));
  const graphEdges = files
    .filter((name) => name.startsWith("graph/edges/") && name.endsWith(".json"))
    .flatMap((name) => {
      try {
        return [parseJson<TopGitThreadEdgeRecord>(root, name, revisionSha)];
      } catch {
        return [];
      }
    });
  return { revisionSha, baseRef, mergedTasks, graphEdges };
}

interface TopGitBranchTaskSnapshot {
  readonly headSha: string;
  readonly task: TopGitTaskRecord;
}

/** Reads every `refs/heads/task/*` and `refs/heads/release/*` branch head without checkout. */
export function readTopGitTaskBranches(root: string): readonly TopGitBranchTaskSnapshot[] {
  const raw = gitOptional(root, [
    "for-each-ref",
    "--format=%(refname:short)\x1f%(objectname)",
    "refs/heads/task",
    "refs/heads/release",
  ]);
  if (raw === null || raw.trim().length === 0) return [];
  const snapshots: TopGitBranchTaskSnapshot[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (line.length === 0) continue;
    const [branch, headSha] = line.split("\x1f");
    if (!branch || !headSha) continue;
    const taskId = branch.replace(/^(?:task|release)\//, "");
    const text = gitOptional(root, ["show", `${headSha}:tasks/${taskId}/task.json`]);
    if (text === null) continue;
    try {
      const task = JSON.parse(text) as TopGitTaskRecord;
      snapshots.push({ headSha, task });
    } catch {
      // Ignore malformed task snapshots on unrelated branches.
    }
  }
  return snapshots;
}

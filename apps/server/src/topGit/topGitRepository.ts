// oxlint-disable effecttsgo/node-builtin-import -- synchronous local git plumbing and json store.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Schema from "effect/Schema";

import { git, gitOptional, gitRaw } from "./git.ts";
import type {
  TopGitRequestRecord,
  TopGitTaskRecord,
  TopGitTaskVerdict,
  TopGitThreadEdgeRecord,
  TopGitUpdateRecord,
} from "./records.ts";

const ZERO_OID = "0000000000000000000000000000000000000000";

export interface TopGitFileWrite {
  readonly path: string;
  readonly content: string;
}

export interface TopGitAuthor {
  readonly name: string;
  readonly email: string;
}

const DEFAULT_AUTHOR: TopGitAuthor = {
  name: "Top Git",
  email: "top-git@localhost",
};

export function topGitRepoId(repositoryPath: string): string {
  return NodeCrypto.createHash("sha256")
    .update(NodePath.resolve(repositoryPath))
    .digest("hex")
    .slice(0, 20);
}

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

export function defaultBaseBranch(root: string): string {
  return defaultBaseRef(root).replace(/^refs\/heads\//, "");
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

function commitEnv(author: TopGitAuthor, date?: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_AUTHOR_NAME: author.name,
    GIT_AUTHOR_EMAIL: author.email,
    GIT_COMMITTER_NAME: DEFAULT_AUTHOR.name,
    GIT_COMMITTER_EMAIL: DEFAULT_AUTHOR.email,
    ...(date !== undefined
      ? {
          GIT_AUTHOR_DATE: date,
          GIT_COMMITTER_DATE: date,
        }
      : {}),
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
  readonly baseSha?: string | null;
  readonly files: readonly TopGitFileWrite[];
  readonly deletedPaths?: readonly string[];
  readonly author?: TopGitAuthor;
  readonly message: string;
  readonly extraParents?: readonly string[];
  readonly date?: string;
}): { readonly revisionSha: string } {
  ensureTopGitRepository(input.root);
  const parentSha = input.expectedOldSha ?? input.baseSha ?? null;
  const treeOid = buildTreeWithFiles({
    root: input.root,
    baseTreeOrCommit: parentSha,
    files: input.files,
    ...(input.deletedPaths ? { deletedPaths: input.deletedPaths } : {}),
  });
  const parents = [...(parentSha !== null ? [parentSha] : []), ...(input.extraParents ?? [])];
  const commitArgs = ["commit-tree", treeOid, ...parents.flatMap((parent) => ["-p", parent])];
  const commitOid = git(input.root, commitArgs, {
    input: `${input.message}\n`,
    env: commitEnv(input.author ?? DEFAULT_AUTHOR, input.date),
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
  return { revisionSha: commitOid };
}

export type TopGitMergeResult =
  | {
      readonly status: "merged";
      readonly mergeSha: string;
      readonly baseSha: string;
      readonly headSha: string;
    }
  | {
      readonly status: "conflict";
      readonly detail: string;
    };

/**
 * Performs a two-parent merge of `taskSha` into `baseRef` using `git merge-tree --write-tree`
 * without touching any working tree. Exit status != 0 is treated as a clean conflict refusal.
 */
export function mergeTopGitBranch(input: {
  readonly root: string;
  readonly baseRef: string;
  readonly expectedBaseSha: string;
  readonly taskSha: string;
  readonly deleteRef?: { readonly ref: string; readonly expectedSha: string };
  readonly author?: TopGitAuthor;
  readonly message: string;
  readonly extraFiles?: readonly TopGitFileWrite[];
  readonly date?: string;
}): TopGitMergeResult {
  const merged = gitRaw(input.root, [
    "merge-tree",
    "--write-tree",
    input.expectedBaseSha,
    input.taskSha,
  ]);
  if (merged.status !== 0) {
    const detail = merged.stdout.trim() || merged.stderr.trim() || "Merge conflict.";
    return { status: "conflict", detail };
  }
  const mergedTreeOid = merged.stdout.split(/\r?\n/)[0]?.trim() ?? "";
  if (!/^[0-9a-f]{40,64}$/i.test(mergedTreeOid)) {
    return { status: "conflict", detail: "Merge tree returned no valid tree OID." };
  }
  const finalTreeOid =
    input.extraFiles !== undefined && input.extraFiles.length > 0
      ? buildTreeWithFiles({
          root: input.root,
          baseTreeOrCommit: mergedTreeOid,
          files: input.extraFiles,
        })
      : mergedTreeOid;
  const mergeSha = git(
    input.root,
    ["commit-tree", finalTreeOid, "-p", input.expectedBaseSha, "-p", input.taskSha],
    {
      input: `${input.message}\n`,
      env: commitEnv(input.author ?? DEFAULT_AUTHOR, input.date),
    },
  ).trim();
  const txLines = [
    "start",
    `update ${input.baseRef} ${mergeSha} ${input.expectedBaseSha}`,
    ...(input.deleteRef !== undefined
      ? [`delete ${input.deleteRef.ref} ${input.deleteRef.expectedSha}`]
      : []),
    "commit",
    "",
  ];
  const update = gitRaw(input.root, ["update-ref", "--stdin"], {
    input: txLines.join("\n"),
  });
  if (update.status !== 0) {
    throw new TopGitRevisionError({
      message: "The Top Git branch or base moved during merge.",
    });
  }
  return {
    status: "merged",
    mergeSha,
    baseSha: input.expectedBaseSha,
    headSha: input.taskSha,
  };
}

const requestPath = (requestId: string) => `requests/${requestId}.json`;
const updatePath = (updateId: string) => `updates/${updateId}.json`;
const formatJson = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

export function writeTopGitRecords(input: {
  readonly root: string;
  readonly requests: readonly TopGitRequestRecord[];
  readonly update: TopGitUpdateRecord;
  readonly message?: string;
}): { readonly revisionSha: string } {
  ensureTopGitRepository(input.root);
  const baseRef = defaultBaseRef(input.root);
  const current = resolveRef(input.root, baseRef);
  const files: TopGitFileWrite[] = [
    ...input.requests.map((request) => ({
      path: requestPath(request.id),
      content: formatJson(request),
    })),
    {
      path: updatePath(input.update.id),
      content: formatJson(input.update),
    },
  ];
  return commitTopGitFiles({
    root: input.root,
    ref: baseRef,
    expectedOldSha: current,
    files,
    message: input.message ?? `Record ${input.update.id}`,
  });
}

const parseJson = <T>(root: string, relativePath: string, revision: string): T => {
  const text = git(root, ["show", `${revision}:${relativePath}`]);
  return JSON.parse(text) as T;
};

export interface TopGitHead {
  readonly revisionSha: string;
  readonly baseRef: string;
  readonly baseBranch: string;
  readonly requests: readonly TopGitRequestRecord[];
  readonly updates: readonly TopGitUpdateRecord[];
  readonly mergedTasks: readonly TopGitTaskRecord[];
  readonly graphEdges: readonly TopGitThreadEdgeRecord[];
}

export function readTopGitHead(root: string): TopGitHead {
  const baseRef = defaultBaseRef(root);
  const baseBranch = baseRef.replace(/^refs\/heads\//, "");
  const sym = gitOptional(root, ["symbolic-ref", "-q", "HEAD"])?.trim();
  const headIsTaskOrRelease =
    sym !== undefined &&
    (sym.startsWith("refs/heads/task/") || sym.startsWith("refs/heads/release/"));
  const revisionSha =
    resolveRef(root, baseRef) ?? (headIsTaskOrRelease ? null : resolveRef(root, "HEAD")) ?? "";
  if (revisionSha.length === 0) {
    return {
      revisionSha: "",
      baseRef,
      baseBranch,
      requests: [],
      updates: [],
      mergedTasks: [],
      graphEdges: [],
    };
  }
  const files = git(root, ["ls-tree", "-r", "--name-only", revisionSha])
    .split(/\r?\n/)
    .filter((name) => name.length > 0);
  const requests = files
    .filter((name) => name.startsWith("requests/") && name.endsWith(".json"))
    .map((name) => parseJson<TopGitRequestRecord>(root, name, revisionSha));
  const updates = files
    .filter((name) => name.startsWith("updates/") && name.endsWith(".json"))
    .map((name) => parseJson<TopGitUpdateRecord>(root, name, revisionSha));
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
  return { revisionSha, baseRef, baseBranch, requests, updates, mergedTasks, graphEdges };
}

export interface TopGitBranchTaskSnapshot {
  readonly ref: string;
  readonly branch: string;
  readonly headSha: string;
  readonly task: TopGitTaskRecord;
}

/** Reads every `refs/heads/task/*` and `refs/heads/release/*` branch head without checkout. */
export function readTopGitTaskBranches(root: string): readonly TopGitBranchTaskSnapshot[] {
  const raw = gitOptional(root, [
    "for-each-ref",
    "--format=%(refname)\x1f%(refname:short)\x1f%(objectname)",
    "refs/heads/task",
    "refs/heads/release",
  ]);
  if (raw === null || raw.trim().length === 0) return [];
  const snapshots: TopGitBranchTaskSnapshot[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (line.length === 0) continue;
    const [ref, branch, headSha] = line.split("\x1f");
    if (!ref || !branch || !headSha) continue;
    const taskId = branch.replace(/^(?:task|release)\//, "");
    const text = gitOptional(root, ["show", `${headSha}:tasks/${taskId}/task.json`]);
    if (text === null) continue;
    try {
      const task = JSON.parse(text) as TopGitTaskRecord;
      snapshots.push({ ref, branch, headSha, task });
    } catch {
      // Ignore malformed task snapshots on unrelated branches.
    }
  }
  return snapshots;
}

/** Compare-and-write of the update record directly via plumbing. */
export function writeTopGitUpdate(input: {
  readonly root: string;
  readonly expectedHeadSha: string;
  readonly update: TopGitUpdateRecord;
  readonly message: string;
}): { readonly revisionSha: string } {
  const baseRef = defaultBaseRef(input.root);
  const head = resolveRef(input.root, baseRef);
  if (head !== input.expectedHeadSha) {
    throw new TopGitRevisionError({ message: "The Top Git record changed." });
  }
  return commitTopGitFiles({
    root: input.root,
    ref: baseRef,
    expectedOldSha: input.expectedHeadSha,
    files: [{ path: updatePath(input.update.id), content: formatJson(input.update) }],
    message: input.message,
  });
}

function verdictsFilePath(root: string): string {
  const gitDir = gitOptional(root, ["rev-parse", "--git-dir"])?.trim() ?? ".git";
  return NodePath.resolve(root, gitDir, "top-git-verdicts.json");
}

export function readTopGitVerdicts(root: string): Readonly<Record<string, TopGitTaskVerdict>> {
  const filePath = verdictsFilePath(root);
  if (!NodeFS.existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(NodeFS.readFileSync(filePath, "utf8")) as unknown;
    return parsed !== null && typeof parsed === "object"
      ? (parsed as Record<string, TopGitTaskVerdict>)
      : {};
  } catch {
    return {};
  }
}

export function writeTopGitVerdict(root: string, verdict: TopGitTaskVerdict): void {
  ensureTopGitRepository(root);
  const filePath = verdictsFilePath(root);
  const existing = { ...readTopGitVerdicts(root) };
  existing[verdict.taskId] = verdict;
  const tempPath = `${filePath}.${process.pid}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`;
  NodeFS.writeFileSync(tempPath, `${JSON.stringify(existing, null, 2)}\n`);
  NodeFS.renameSync(tempPath, filePath);
}

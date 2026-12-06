// @effect-diagnostics nodeBuiltinImport:off - synchronous local git boundary for Top Git.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as Schema from "effect/Schema";
import {
  ProjectId,
  PullRequestOperationError,
  PullRequestUnavailableError,
  SourceControlProviderKind,
  type PullRequestActivity,
  type PullRequestCheck,
  type PullRequestChecks,
  type PullRequestChecksState,
  type PullRequestCommit,
  type PullRequestDetail,
  type PullRequestDiffFileContentsResult,
  type PullRequestDiffResult,
  type PullRequestListEntry,
  type PullRequestListResult,
  type PullRequestListState,
  type PullRequestPreview,
  type PullRequestSummary,
} from "@t3tools/contracts";

import {
  evaluateTopGitRequest,
  evaluateTopGitUpdate,
  topGitUpdateRequestIds,
} from "./evaluateTopGitUpdate.ts";
import { git, gitOptional } from "./git.ts";
import {
  TOP_GIT_HOST,
  TOP_GIT_KIND,
  type TopGitGateResult,
  type TopGitUpdateRecord,
} from "./records.ts";
import {
  readTopGitHead,
  topGitRepoId,
  writeTopGitUpdate,
  type TopGitHead,
} from "./topGitRepository.ts";

export class TopGitUnavailableError extends Schema.TaggedError<TopGitUnavailableError>()(
  "TopGitUnavailableError",
  {
    message: Schema.String,
  },
) {}

export class TopGitBlockedError extends Schema.TaggedError<TopGitBlockedError>()(
  "TopGitBlockedError",
  {
    message: Schema.String,
  },
) {}

const isTopGitUnavailableError = Schema.is(TopGitUnavailableError);

export function topGitServiceError(
  operation: string,
  error: unknown,
): PullRequestUnavailableError | PullRequestOperationError {
  if (isTopGitUnavailableError(error)) {
    return new PullRequestUnavailableError({
      reason: "provider-unsupported",
      provider: SourceControlProviderKind.make(TOP_GIT_KIND),
    });
  }
  const detail =
    error instanceof Error && error.message.trim().length > 0
      ? error.message
      : "Top Git refused the read.";
  return new PullRequestOperationError({ operation, detail });
}

export function isTopGitRef(ref: {
  readonly host?: string | undefined;
  readonly local?: { readonly kind: string } | undefined;
}): boolean {
  return ref.local?.kind === TOP_GIT_KIND || ref.host?.toLowerCase() === TOP_GIT_HOST;
}

export interface TopGitSettings {
  readonly path: string;
  readonly personalView: boolean;
}

const providerKind = SourceControlProviderKind.make(TOP_GIT_KIND);
const projectId = ProjectId.make("top-git");

const capabilities = {
  diff: true,
  comment: false,
  actions: ["merge", "close", "reopen"] as const,
  mergeMethods: ["merge"] as const,
  search: false,
  review: { inlineComment: false, reply: false, resolve: false, verdicts: [] as const },
  reviewers: { request: false, listCandidates: false },
  mergeRequiresPassingChecks: true,
};

const viewerPermissions = {
  actions: ["merge", "close", "reopen"] as const,
  comment: false,
  resolve: false,
  verdicts: [] as const,
  requestReviewers: false,
};

const sha7 = (sha: string) => sha.slice(0, 7);

function topGitChecksState(checks: readonly PullRequestCheck[]): PullRequestChecksState {
  const required = checks.filter((check) => check.required === true);
  if (required.some((check) => check.status === "pending" || check.status === "action-required")) {
    return "pending";
  }
  if (
    required.some(
      (check) =>
        check.status !== "success" && check.status !== "skipped" && check.status !== "neutral",
    )
  ) {
    return "failing";
  }
  return "passing";
}

function boundRoot(settings: TopGitSettings): string {
  const root = settings.path.trim();
  if (root.length === 0 || !NodeFS.existsSync(root)) {
    throw new TopGitUnavailableError({ message: "Top Git is not available." });
  }
  return root;
}

function assertRepo(
  root: string,
  ref: { readonly repository: string; readonly local?: { readonly repoId: string } | undefined },
) {
  const repoId = topGitRepoId(root);
  if (ref.repository !== repoId || (ref.local !== undefined && ref.local.repoId !== repoId)) {
    throw new TopGitUnavailableError({ message: "Top Git is not available." });
  }
}

interface PresentedUpdate {
  readonly update: TopGitUpdateRecord;
  readonly entry: PullRequestListEntry;
  readonly detail: PullRequestDetail;
  readonly checks: PullRequestChecks;
  readonly activity: PullRequestActivity;
  readonly summary: PullRequestSummary;
  readonly preview: PullRequestPreview;
  readonly gate: TopGitGateResult;
  readonly diff: PullRequestDiffResult;
}

function presentHead(root: string): {
  readonly head: TopGitHead;
  readonly presented: readonly PresentedUpdate[];
} {
  const head = readTopGitHead(root);
  if (head.revisionSha.length === 0) {
    throw new TopGitUnavailableError({ message: "Top Git is not available." });
  }
  const repoId = topGitRepoId(root);
  const stamp = git(root, ["log", "-1", "--format=%cI"]).trim();
  const branch = currentBranch(root);
  const diff = diffTopGitRecords(root);
  const presented = head.updates.map((update) =>
    presentUpdate(root, head, update, repoId, stamp, branch, diff),
  );
  return { head, presented };
}

function currentBranch(root: string): string {
  const name = gitOptional(root, ["rev-parse", "--abbrev-ref", "HEAD"])?.trim();
  return name && name !== "HEAD" ? name : "main";
}

function presentUpdate(
  root: string,
  head: TopGitHead,
  update: TopGitUpdateRecord,
  repoId: string,
  stamp: string,
  branch: string,
  diff: TopGitDiffSnapshot,
): PresentedUpdate {
  const gate = evaluateTopGitUpdate({
    bottomGitRoot: update.bottomGitRoot,
    update,
    requests: head.requests,
  });
  const titles = new Map(head.requests.map((request) => [request.id, request.title]));
  const checks: PullRequestCheck[] = topGitUpdateRequestIds(update).map((requestId) => {
    const title = titles.get(requestId) ?? requestId;
    const evaluation = evaluateTopGitRequest({
      bottomGitRoot: update.bottomGitRoot,
      update,
      requestId,
    });
    if (evaluation.status === "excluded") {
      return {
        name: `Request: ${title}`,
        status: "skipped" as const,
        description: evaluation.reason,
        url: null,
        required: false,
      };
    }
    const passed = evaluation.status === "ready";
    return {
      name: `Request: ${title}`,
      status: passed ? ("success" as const) : ("failure" as const),
      description: passed
        ? `verified on ${sha7(update.testedSha)}`
        : `not verified on ${sha7(update.testedSha)}`,
      url: null,
      required: true,
    };
  });
  const checksState = topGitChecksState(checks);
  const owner = head.requests.find((request) =>
    update.linkedRequestIds.includes(request.id),
  )?.owner;
  const author = {
    login: owner && owner.trim().length > 0 ? owner : "top-git",
    name: null,
    avatarUrl: null,
  };
  const local = { kind: "top-git" as const, repoId, updateId: update.id };
  const entry: PullRequestListEntry = {
    provider: providerKind,
    host: TOP_GIT_HOST,
    projectId,
    projectTitle: "Top Git",
    repository: repoId,
    number: update.number,
    title: update.title,
    author,
    headBranch: branch,
    baseBranch: branch,
    state: update.state,
    isDraft: false,
    mergeability: "mergeable",
    additions: diff.additions,
    deletions: diff.deletions,
    createdAt: stamp,
    updatedAt: stamp,
    viewerReviewRequested: false,
    labels: [],
    checksState,
    local,
  };
  const detail: PullRequestDetail = {
    provider: providerKind,
    capabilities,
    viewerPermissions,
    projectId,
    projectTitle: "Top Git",
    workspaceRoot: NodePath.resolve(root),
    repository: repoId,
    number: update.number,
    title: update.title,
    body: `Linked ${update.linkedRequestIds.join(", ")}`,
    author,
    state: update.state,
    isDraft: false,
    mergeability: "mergeable",
    additions: diff.additions,
    deletions: diff.deletions,
    changedFiles: diff.changedFiles,
    headBranch: branch,
    headSha: head.revisionSha,
    baseBranch: branch,
    createdAt: stamp,
    updatedAt: stamp,
    mergedAt: update.state === "merged" ? (update.approval?.approvedAt ?? stamp) : null,
    closedAt: update.state === "closed" ? stamp : null,
    reviewers: [],
    labels: [],
    checks,
    mergeCapabilities: { merge: true, squash: false, rebase: false },
    local,
  };
  const summary: PullRequestSummary = {
    provider: providerKind,
    projectId,
    repository: repoId,
    number: update.number,
    title: update.title,
    state: update.state,
    isDraft: false,
    headBranch: branch,
    baseBranch: branch,
    updatedAt: stamp,
    author,
    checksState,
    mergeability: "mergeable",
    headSha: head.revisionSha,
    local,
  };
  const preview: PullRequestPreview = {
    projectId,
    repository: repoId,
    number: update.number,
    title: update.title,
    author,
    state: update.state,
    isDraft: false,
    createdAt: stamp,
    local,
  };
  const activity: PullRequestActivity = {
    author,
    reviewers: [],
    comments: [],
    commentCount: 0,
    commentsTruncated: false,
    reviewThreads: [],
    commits: commitsOf(root),
  };
  return {
    update,
    entry,
    detail,
    checks: { state: update.state, checks },
    activity,
    summary,
    preview,
    gate,
    diff: { patch: diff.patch, truncated: false, nextCursor: null },
  };
}

function commitsOf(root: string): PullRequestCommit[] {
  const raw = gitOptional(root, ["log", "--format=%H%x1f%s%x1f%cI"]);
  if (raw === null || raw.trim().length === 0) return [];
  return raw
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => {
      const [oid, messageHeadline, committedDate] = line.split("\x1f");
      return {
        oid: oid ?? "",
        messageHeadline: messageHeadline ?? "",
        committedDate: committedDate ?? "",
      };
    })
    .filter((commit) => commit.oid.length > 0);
}

interface TopGitDiffSnapshot {
  readonly cwd: string;
  readonly base: string;
  readonly head: string;
  readonly patch: string;
  readonly additions: number;
  readonly deletions: number;
  readonly changedFiles: number;
}

const EMPTY_TREE_SHA = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

function diffTopGitRecords(root: string): TopGitDiffSnapshot {
  const head = git(root, ["rev-parse", "HEAD"]).trim();
  const parent = gitOptional(root, ["rev-parse", "--verify", `${head}^`])?.trim();
  const base = parent !== undefined && parent.length > 0 ? parent : EMPTY_TREE_SHA;
  const numstat = git(root, ["diff", "--numstat", "--no-ext-diff", base, head]);
  let additions = 0;
  let deletions = 0;
  let changedFiles = 0;
  for (const line of numstat.split(/\r?\n/)) {
    if (line.length === 0) continue;
    const [addedRaw, deletedRaw] = line.split("\t");
    const added = Number.parseInt(addedRaw ?? "0", 10);
    const deleted = Number.parseInt(deletedRaw ?? "0", 10);
    if (!Number.isNaN(added)) additions += added;
    if (!Number.isNaN(deleted)) deletions += deleted;
    changedFiles += 1;
  }
  return {
    cwd: NodePath.resolve(root),
    base,
    head,
    patch: git(root, ["diff", "--no-ext-diff", base, head]),
    additions,
    deletions,
    changedFiles,
  };
}

function findPresented(
  root: string,
  ref: { readonly number: number; readonly local?: { readonly updateId: string } | undefined },
): PresentedUpdate {
  const { presented } = presentHead(root);
  const match =
    ref.local?.updateId !== undefined
      ? presented.find((item) => item.update.id === ref.local?.updateId)
      : presented.find((item) => item.update.number === ref.number);
  if (match === undefined) {
    throw new TopGitUnavailableError({ message: "Top Git is not available." });
  }
  return match;
}

export function listTopGitPullRequests(
  settings: TopGitSettings,
  state: PullRequestListState,
): PullRequestListResult {
  const root = boundRoot(settings);
  const { presented } = presentHead(root);
  const entries = presented
    .filter((item) => state === "all" || item.update.state === state)
    .map((item) => item.entry);
  return {
    viewers: {},
    providers: [
      {
        host: TOP_GIT_HOST,
        kind: providerKind,
        searchesOnHost: false,
        actions: ["merge", "close", "reopen"],
        projectCount: 1,
        configured: true,
        detail: null,
      },
    ],
    entries,
    errors: [],
    truncated: false,
    nextCursors: {},
  };
}

export function detailTopGit(
  settings: TopGitSettings,
  ref: {
    readonly repository: string;
    readonly number: number;
    readonly local?: { readonly repoId: string; readonly updateId: string } | undefined;
  },
): PullRequestDetail {
  const root = boundRoot(settings);
  assertRepo(root, ref);
  return findPresented(root, ref).detail;
}

export function checksTopGit(
  settings: TopGitSettings,
  ref: Parameters<typeof detailTopGit>[1],
): PullRequestChecks {
  const root = boundRoot(settings);
  assertRepo(root, ref);
  return findPresented(root, ref).checks;
}

export function activityTopGit(
  settings: TopGitSettings,
  ref: Parameters<typeof detailTopGit>[1],
): PullRequestActivity {
  const root = boundRoot(settings);
  assertRepo(root, ref);
  return findPresented(root, ref).activity;
}

export function summaryTopGit(
  settings: TopGitSettings,
  ref: Parameters<typeof detailTopGit>[1],
): PullRequestSummary {
  const root = boundRoot(settings);
  assertRepo(root, ref);
  return findPresented(root, ref).summary;
}

export function previewTopGit(
  settings: TopGitSettings,
  ref: Parameters<typeof detailTopGit>[1],
): PullRequestPreview {
  const root = boundRoot(settings);
  assertRepo(root, ref);
  return findPresented(root, ref).preview;
}

export function diffTopGit(
  settings: TopGitSettings,
  ref: Parameters<typeof detailTopGit>[1],
): PullRequestDiffResult {
  const root = boundRoot(settings);
  assertRepo(root, ref);
  return findPresented(root, ref).diff;
}

export function diffFileContentsTopGit(
  settings: TopGitSettings,
  input: Parameters<typeof detailTopGit>[1] & {
    readonly oldPath: string;
    readonly newPath: string;
    readonly commit?: string | undefined;
  },
): PullRequestDiffFileContentsResult {
  const root = boundRoot(settings);
  assertRepo(root, input);
  findPresented(root, input);
  const head =
    input.commit !== undefined && /^[0-9a-f]{7,64}$/i.test(input.commit)
      ? input.commit
      : git(root, ["rev-parse", "HEAD"]).trim();
  const parent = gitOptional(root, ["rev-parse", "--verify", `${head}^`])?.trim();
  const oldContents =
    parent && input.oldPath.length > 0
      ? (gitOptional(root, ["show", `${parent}:${input.oldPath}`]) ?? "")
      : "";
  const newContents =
    input.newPath.length > 0 ? (gitOptional(root, ["show", `${head}:${input.newPath}`]) ?? "") : "";
  return { oldContents, newContents };
}

export function presentTopGitByThread(settings: TopGitSettings, threadId: string): PresentedUpdate {
  const root = boundRoot(settings);
  const { head, presented } = presentHead(root);
  const request = head.requests.find((item) => item.executingThreadIds.includes(threadId));
  const match = presented.find(
    (item) =>
      request !== undefined &&
      (item.update.linkedRequestIds.includes(request.id) ||
        item.update.requiredRequestIds.includes(request.id)),
  );
  if (match === undefined)
    throw new TopGitUnavailableError({ message: "Top Git is not available." });
  return match;
}

export function presentTopGitByUpdateId(
  settings: TopGitSettings,
  updateId: string,
): PresentedUpdate {
  const root = boundRoot(settings);
  const { presented } = presentHead(root);
  const match = presented.find((item) => item.update.id === updateId);
  if (match === undefined)
    throw new TopGitUnavailableError({ message: "Top Git is not available." });
  return match;
}

export function runTopGitAction(input: {
  readonly settings: TopGitSettings;
  readonly ref: Parameters<typeof detailTopGit>[1];
  readonly action: "merge" | "close" | "reopen";
  readonly expectedHeadSha?: string | undefined;
  readonly approver: string;
  readonly now: string;
}): PullRequestSummary {
  const root = boundRoot(input.settings);
  assertRepo(root, input.ref);
  const current = findPresented(root, input.ref);
  if (input.expectedHeadSha === undefined || input.expectedHeadSha !== current.detail.headSha) {
    throw new TopGitBlockedError({ message: "The Top Git record changed." });
  }
  if (input.action === "merge") {
    const again = evaluateTopGitUpdate({
      bottomGitRoot: current.update.bottomGitRoot,
      update: current.update,
      requests: readTopGitHead(root).requests,
    });
    if (again.status !== "ready") {
      throw new TopGitBlockedError({ message: "Required checks have not passed." });
    }
    const approved: TopGitUpdateRecord = {
      ...current.update,
      state: "merged",
      approval: {
        approver: input.approver,
        approvedAt: input.now,
        testedSha: current.update.testedSha,
        readyForReleasePlanner: true,
      },
    };
    // scripts/personal-android-release.ts is the next step and is not called here.
    writeTopGitUpdate({
      root,
      expectedHeadSha: input.expectedHeadSha,
      update: approved,
      message: `Approve ${approved.id}`,
    });
  } else {
    writeTopGitUpdate({
      root,
      expectedHeadSha: input.expectedHeadSha,
      update: { ...current.update, state: input.action === "close" ? "closed" : "open" },
      message: `${input.action} ${current.update.id}`,
    });
  }
  return summaryTopGit(input.settings, input.ref);
}

export function listUserBranches(input: {
  readonly personalView: boolean;
  readonly topGitPath: string;
  readonly projectCwd: string;
}): ReadonlyArray<{ readonly provider: "top-git" | "github"; readonly name: string }> {
  if (!input.personalView) {
    return branchNames(input.projectCwd).map((name) => ({ provider: "github" as const, name }));
  }
  return branchNames(input.topGitPath).map((name) => ({ provider: "top-git" as const, name }));
}

export function userDiffSource(input: {
  readonly personalView: boolean;
  readonly topGitPath: string;
  readonly projectCwd: string;
}): { readonly cwd: string; readonly provider: "top-git" | "github" } {
  if (input.personalView) {
    return { cwd: NodePath.resolve(input.topGitPath), provider: "top-git" };
  }
  return { cwd: NodePath.resolve(input.projectCwd), provider: "github" };
}

function branchNames(cwd: string): readonly string[] {
  const text = gitOptional(cwd, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]) ?? "";
  return text
    .split(/\r?\n/)
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
}

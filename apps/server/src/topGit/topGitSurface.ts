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
  type PullRequestLabel,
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
  type TopGitApprovalKind,
  type TopGitDiffCounts,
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
  if (required.some((check) => check.status === "failure" || check.status === "cancelled")) {
    return "failing";
  }
  if (required.some((check) => check.status === "pending" || check.status === "action-required")) {
    return "pending";
  }
  return "passing";
}

function updateRepositoryLabel(update: TopGitUpdateRecord): string {
  const explicit = update.projectLabel?.trim();
  if (explicit !== undefined && explicit.length > 0) return explicit;
  const root = update.bottomGitRoot.trim().replace(/[\\/]+$/, "");
  if (root.length > 0) {
    const base = NodePath.basename(root);
    if (base.length > 0 && base !== "." && base !== "..") return base;
  }
  return "Top Git";
}

function approvalKindLabels(kind: TopGitApprovalKind | undefined): readonly PullRequestLabel[] {
  if (kind === "technical") {
    return [{ name: "Technical", color: "0e8a16" }];
  }
  if (kind === "product-decision") {
    return [{ name: "Product decision", color: "fbca04" }];
  }
  if (kind === "release") {
    return [{ name: "Release", color: "5319e7" }];
  }
  return [];
}

function boundRoot(settings: TopGitSettings): string {
  const root = settings.path.trim();
  if (root.length === 0 || !NodeFS.existsSync(root)) {
    throw new TopGitUnavailableError({ message: "Top Git is not available." });
  }
  return root;
}

interface TopGitRefInput {
  readonly host?: string | undefined;
  readonly repository: string;
  readonly number: number;
  readonly local?: { readonly repoId: string; readonly updateId: string } | undefined;
}

function assertRepo(
  root: string,
  ref: {
    readonly host?: string | undefined;
    readonly repository: string;
    readonly local?: { readonly repoId: string } | undefined;
  },
) {
  const repoId = topGitRepoId(root);
  if (ref.local !== undefined) {
    if (ref.local.repoId !== repoId) {
      throw new TopGitUnavailableError({ message: "Top Git is not available." });
    }
    return;
  }
  if (ref.host?.toLowerCase() === TOP_GIT_HOST) {
    return;
  }
  if (ref.repository !== repoId) {
    throw new TopGitUnavailableError({ message: "Top Git is not available." });
  }
}

export interface PresentedUpdate {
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

interface PresentedUpdateSummary {
  readonly update: TopGitUpdateRecord;
  readonly entry: PullRequestListEntry;
  readonly checks: PullRequestChecks;
  readonly summary: PullRequestSummary;
  readonly preview: PullRequestPreview;
  readonly gate: TopGitGateResult;
  readonly author: PullRequestListEntry["author"];
  readonly labels: readonly PullRequestLabel[];
  readonly repositoryLabel: string;
  readonly counts: TopGitDiffCounts;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly scopePaths: readonly string[];
  readonly branch: string;
  readonly repoId: string;
}

function readHeadOrThrow(root: string): TopGitHead {
  const head = readTopGitHead(root);
  if (head.revisionSha.length === 0) {
    throw new TopGitUnavailableError({ message: "Top Git is not available." });
  }
  return head;
}

function currentBranch(root: string): string {
  const name = gitOptional(root, ["rev-parse", "--abbrev-ref", "HEAD"])?.trim();
  return name && name !== "HEAD" ? name : "master";
}

function updateScopePaths(update: TopGitUpdateRecord): readonly string[] {
  return [
    `updates/${update.id}.json`,
    ...topGitUpdateRequestIds(update).map((id) => `requests/${id}.json`),
  ];
}

function buildUpdateChecks(
  head: TopGitHead,
  update: TopGitUpdateRecord,
): readonly PullRequestCheck[] {
  const titles = new Map(head.requests.map((request) => [request.id, request.title]));
  const requestIds = topGitUpdateRequestIds(update);
  const checks: PullRequestCheck[] = requestIds.map((requestId) => {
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
    if (evaluation.status === "ready") {
      return {
        name: `Request: ${title}`,
        status: "success" as const,
        description: `verified on ${sha7(update.testedSha)}`,
        url: null,
        required: true,
      };
    }
    if (evaluation.reason === "content-mismatch") {
      return {
        name: `Request: ${title}`,
        status: "failure" as const,
        description: `content mismatch on ${sha7(update.testedSha)}`,
        url: null,
        required: true,
      };
    }
    if (evaluation.reason === "evidence-failed") {
      return {
        name: `Request: ${title}`,
        status: "failure" as const,
        description: `verification failed on ${sha7(update.testedSha)}`,
        url: null,
        required: true,
      };
    }
    if (evaluation.reason === "evidence-mismatch") {
      return {
        name: `Request: ${title}`,
        status: "pending" as const,
        description: `stale evidence, re-verify on ${sha7(update.testedSha)}`,
        url: null,
        required: true,
      };
    }
    if (evaluation.reason === "unverified") {
      return {
        name: `Request: ${title}`,
        status: "pending" as const,
        description: `awaiting verification on ${sha7(update.testedSha)}`,
        url: null,
        required: true,
      };
    }
    return {
      name: `Request: ${title}`,
      status: "pending" as const,
      description: `missing required verification on ${sha7(update.testedSha)}`,
      url: null,
      required: true,
    };
  });
  if (requestIds.length === 0) {
    checks.push({
      name: "Scope",
      status: "pending",
      description: "no linked requests yet",
      url: null,
      required: true,
    });
  }
  if (
    (update.approvalKind === "product-decision" || update.approvalKind === "release") &&
    update.state === "open" &&
    update.approval === undefined
  ) {
    checks.push({
      name: "Owner approval",
      status: "action-required",
      description: "waiting for owner approval",
      url: null,
      required: true,
    });
  }
  return checks;
}

function summarizeUpdate(
  root: string,
  head: TopGitHead,
  update: TopGitUpdateRecord,
  repoId: string,
  fallbackStamp: string,
  branch: string,
): PresentedUpdateSummary {
  const gate = evaluateTopGitUpdate({
    bottomGitRoot: update.bottomGitRoot,
    update,
    requests: head.requests,
  });
  const checks = buildUpdateChecks(head, update);
  const checksState = topGitChecksState(checks);
  const owner = head.requests.find((request) =>
    update.linkedRequestIds.includes(request.id),
  )?.owner;
  const author = {
    login: owner && owner.trim().length > 0 ? owner : "top-git",
    name: null,
    avatarUrl: null,
  };
  const repositoryLabel = updateRepositoryLabel(update);
  const labels = approvalKindLabels(update.approvalKind);
  const scopePaths = updateScopePaths(update);
  const counts = scopedDiffCounts(root, head.revisionSha, update, scopePaths);
  const { createdAt, updatedAt } = scopedTimestamps(root, update, scopePaths, fallbackStamp);
  const local = { kind: "top-git" as const, repoId, updateId: update.id };
  const entry: PullRequestListEntry = {
    provider: providerKind,
    host: TOP_GIT_HOST,
    projectId,
    projectTitle: repositoryLabel,
    repository: repositoryLabel,
    number: update.number,
    title: update.title,
    author,
    headBranch: branch,
    baseBranch: branch,
    state: update.state,
    isDraft: false,
    mergeability: "mergeable",
    additions: counts.additions,
    deletions: counts.deletions,
    createdAt,
    updatedAt,
    viewerReviewRequested:
      update.approvalKind === "product-decision" || update.approvalKind === "release",
    labels,
    checksState,
    local,
  };
  const summary: PullRequestSummary = {
    provider: providerKind,
    projectId,
    repository: repositoryLabel,
    number: update.number,
    title: update.title,
    state: update.state,
    isDraft: false,
    headBranch: branch,
    baseBranch: branch,
    updatedAt,
    author,
    checksState,
    mergeability: "mergeable",
    headSha: head.revisionSha,
    local,
  };
  const preview: PullRequestPreview = {
    projectId,
    repository: repositoryLabel,
    number: update.number,
    title: update.title,
    author,
    state: update.state,
    isDraft: false,
    createdAt,
    local,
  };
  return {
    update,
    entry,
    checks: { state: update.state, checks },
    summary,
    preview,
    gate,
    author,
    labels,
    repositoryLabel,
    counts,
    createdAt,
    updatedAt,
    scopePaths,
    branch,
    repoId,
  };
}

function hydrateUpdateDetail(
  root: string,
  head: TopGitHead,
  item: PresentedUpdateSummary,
): PresentedUpdate {
  const { update, author, labels, repositoryLabel, counts, createdAt, updatedAt, branch, repoId } =
    item;
  const local = { kind: "top-git" as const, repoId, updateId: update.id };
  const detail: PullRequestDetail = {
    provider: providerKind,
    capabilities,
    viewerPermissions,
    projectId,
    projectTitle: repositoryLabel,
    workspaceRoot: NodePath.resolve(root),
    repository: repositoryLabel,
    number: update.number,
    title: update.title,
    body: `Linked ${update.linkedRequestIds.join(", ")}`,
    author,
    state: update.state,
    isDraft: false,
    mergeability: "mergeable",
    additions: counts.additions,
    deletions: counts.deletions,
    changedFiles: counts.changedFiles,
    headBranch: branch,
    headSha: head.revisionSha,
    baseBranch: branch,
    createdAt,
    updatedAt,
    mergedAt: update.state === "merged" ? (update.approval?.approvedAt ?? updatedAt) : null,
    closedAt: update.state === "closed" ? updatedAt : null,
    reviewers: [],
    labels,
    checks: item.checks.checks,
    mergeCapabilities: { merge: true, squash: false, rebase: false },
    local,
  };
  const activity: PullRequestActivity = {
    author,
    reviewers: [],
    comments: [],
    commentCount: 0,
    commentsTruncated: false,
    reviewThreads: [],
    commits: commitsForPaths(root, item.scopePaths),
  };
  const diff = scopedDiffPatch(root, head.revisionSha, item.scopePaths);
  return {
    update,
    entry: item.entry,
    detail,
    checks: item.checks,
    activity,
    summary: item.summary,
    preview: item.preview,
    gate: item.gate,
    diff: { patch: diff.patch, truncated: false, nextCursor: null },
  };
}

function commitsForPaths(root: string, paths: readonly string[]): PullRequestCommit[] {
  const raw = gitOptional(root, ["log", "--format=%H%x1f%s%x1f%cI", "--", ...paths]);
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

const EMPTY_TREE_SHA = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

function parseNumstat(numstat: string): TopGitDiffCounts {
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
  return { additions, deletions, changedFiles };
}

function scopedDiffCounts(
  root: string,
  headSha: string,
  update: TopGitUpdateRecord,
  paths: readonly string[],
): TopGitDiffCounts {
  if (update.diffStats !== undefined) {
    return update.diffStats;
  }
  const numstat =
    gitOptional(root, [
      "diff",
      "--numstat",
      "--no-ext-diff",
      EMPTY_TREE_SHA,
      headSha,
      "--",
      ...paths,
    ]) ?? "";
  return parseNumstat(numstat);
}

function scopedTimestamps(
  root: string,
  update: TopGitUpdateRecord,
  paths: readonly string[],
  fallbackStamp: string,
): { readonly createdAt: string; readonly updatedAt: string } {
  if (update.createdAt !== undefined && update.updatedAt !== undefined) {
    return { createdAt: update.createdAt, updatedAt: update.updatedAt };
  }
  const raw = gitOptional(root, ["log", "--format=%cI", "--", ...paths]);
  const lines =
    raw === null
      ? []
      : raw
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length > 0);
  const updatedAt = update.updatedAt ?? lines[0] ?? fallbackStamp;
  const createdAt = update.createdAt ?? lines[lines.length - 1] ?? updatedAt;
  return { createdAt, updatedAt };
}

function scopedCommitRange(
  root: string,
  headSha: string,
  paths: readonly string[],
): { readonly base: string; readonly head: string } {
  const raw = gitOptional(root, ["log", "--format=%H", "--", ...paths]);
  const commits =
    raw === null
      ? []
      : raw
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length > 0);
  const latest = commits[0] ?? headSha;
  const oldest = commits[commits.length - 1] ?? latest;
  const parent = gitOptional(root, ["rev-parse", "--verify", `${oldest}^`])?.trim();
  return {
    base: parent !== undefined && parent.length > 0 ? parent : EMPTY_TREE_SHA,
    head: latest,
  };
}

function scopedDiffPatch(
  root: string,
  headSha: string,
  paths: readonly string[],
): { readonly base: string; readonly head: string; readonly patch: string } {
  const { base, head } = scopedCommitRange(root, headSha, paths);
  return {
    base,
    head,
    patch: git(root, ["diff", "--no-ext-diff", base, head, "--", ...paths]),
  };
}

function findUpdateSummary(
  root: string,
  ref: TopGitRefInput,
): {
  readonly head: TopGitHead;
  readonly summary: PresentedUpdateSummary;
} {
  const head = readHeadOrThrow(root);
  const match =
    ref.local?.updateId !== undefined
      ? head.updates.find((item) => item.id === ref.local?.updateId)
      : head.updates.find((item) => item.number === ref.number);
  if (match === undefined) {
    throw new TopGitUnavailableError({ message: "Top Git is not available." });
  }
  const repoId = topGitRepoId(root);
  const fallbackStamp = git(root, ["log", "-1", "--format=%cI"]).trim();
  const branch = currentBranch(root);
  return {
    head,
    summary: summarizeUpdate(root, head, match, repoId, fallbackStamp, branch),
  };
}

export function listTopGitPullRequests(
  settings: TopGitSettings,
  state: PullRequestListState,
): PullRequestListResult {
  const root = boundRoot(settings);
  const head = readHeadOrThrow(root);
  const repoId = topGitRepoId(root);
  const fallbackStamp = git(root, ["log", "-1", "--format=%cI"]).trim();
  const branch = currentBranch(root);
  const entries = head.updates
    .filter((update) => state === "all" || update.state === state)
    .map((update) => summarizeUpdate(root, head, update, repoId, fallbackStamp, branch).entry);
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

export function detailTopGit(settings: TopGitSettings, ref: TopGitRefInput): PullRequestDetail {
  const root = boundRoot(settings);
  assertRepo(root, ref);
  const { head, summary } = findUpdateSummary(root, ref);
  return hydrateUpdateDetail(root, head, summary).detail;
}

export function checksTopGit(settings: TopGitSettings, ref: TopGitRefInput): PullRequestChecks {
  const root = boundRoot(settings);
  assertRepo(root, ref);
  return findUpdateSummary(root, ref).summary.checks;
}

export function activityTopGit(settings: TopGitSettings, ref: TopGitRefInput): PullRequestActivity {
  const root = boundRoot(settings);
  assertRepo(root, ref);
  const { head, summary } = findUpdateSummary(root, ref);
  return hydrateUpdateDetail(root, head, summary).activity;
}

export function summaryTopGit(settings: TopGitSettings, ref: TopGitRefInput): PullRequestSummary {
  const root = boundRoot(settings);
  assertRepo(root, ref);
  return findUpdateSummary(root, ref).summary.summary;
}

export function previewTopGit(settings: TopGitSettings, ref: TopGitRefInput): PullRequestPreview {
  const root = boundRoot(settings);
  assertRepo(root, ref);
  return findUpdateSummary(root, ref).summary.preview;
}

export function diffTopGit(settings: TopGitSettings, ref: TopGitRefInput): PullRequestDiffResult {
  const root = boundRoot(settings);
  assertRepo(root, ref);
  const { head, summary } = findUpdateSummary(root, ref);
  return hydrateUpdateDetail(root, head, summary).diff;
}

export function diffFileContentsTopGit(
  settings: TopGitSettings,
  input: TopGitRefInput & {
    readonly oldPath: string;
    readonly newPath: string;
    readonly commit?: string | undefined;
  },
): PullRequestDiffFileContentsResult {
  const root = boundRoot(settings);
  assertRepo(root, input);
  const { head: repoHead, summary } = findUpdateSummary(root, input);
  const range =
    input.commit !== undefined && /^[0-9a-f]{7,64}$/i.test(input.commit)
      ? {
          base:
            gitOptional(root, ["rev-parse", "--verify", `${input.commit}^`])?.trim() ??
            EMPTY_TREE_SHA,
          head: input.commit,
        }
      : scopedCommitRange(root, repoHead.revisionSha, summary.scopePaths);
  const oldContents =
    range.base !== EMPTY_TREE_SHA && input.oldPath.length > 0
      ? (gitOptional(root, ["show", `${range.base}:${input.oldPath}`]) ?? "")
      : "";
  const newContents =
    input.newPath.length > 0
      ? (gitOptional(root, ["show", `${range.head}:${input.newPath}`]) ?? "")
      : "";
  return { oldContents, newContents };
}

export function presentTopGitByThread(settings: TopGitSettings, threadId: string): PresentedUpdate {
  const root = boundRoot(settings);
  const head = readHeadOrThrow(root);
  const request = head.requests.find((item) => item.executingThreadIds.includes(threadId));
  const match = head.updates.find(
    (item) =>
      request !== undefined &&
      (item.linkedRequestIds.includes(request.id) || item.requiredRequestIds.includes(request.id)),
  );
  if (match === undefined)
    throw new TopGitUnavailableError({ message: "Top Git is not available." });
  const repoId = topGitRepoId(root);
  const fallbackStamp = git(root, ["log", "-1", "--format=%cI"]).trim();
  const branch = currentBranch(root);
  return hydrateUpdateDetail(
    root,
    head,
    summarizeUpdate(root, head, match, repoId, fallbackStamp, branch),
  );
}

export function presentTopGitByUpdateId(
  settings: TopGitSettings,
  updateId: string,
): PresentedUpdate {
  const root = boundRoot(settings);
  const head = readHeadOrThrow(root);
  const match = head.updates.find((item) => item.id === updateId);
  if (match === undefined)
    throw new TopGitUnavailableError({ message: "Top Git is not available." });
  const repoId = topGitRepoId(root);
  const fallbackStamp = git(root, ["log", "-1", "--format=%cI"]).trim();
  const branch = currentBranch(root);
  return hydrateUpdateDetail(
    root,
    head,
    summarizeUpdate(root, head, match, repoId, fallbackStamp, branch),
  );
}

export function runTopGitAction(input: {
  readonly settings: TopGitSettings;
  readonly ref: TopGitRefInput;
  readonly action: "merge" | "close" | "reopen";
  readonly expectedHeadSha?: string | undefined;
  readonly approver: string;
  readonly now: string;
}): PullRequestSummary {
  const root = boundRoot(input.settings);
  assertRepo(root, input.ref);
  const { head, summary } = findUpdateSummary(root, input.ref);
  if (input.action === "merge") {
    if (input.expectedHeadSha === undefined || input.expectedHeadSha !== head.revisionSha) {
      throw new TopGitBlockedError({ message: "The Top Git record changed." });
    }
    const again = evaluateTopGitUpdate({
      bottomGitRoot: summary.update.bottomGitRoot,
      update: summary.update,
      requests: head.requests,
    });
    if (again.status !== "ready") {
      throw new TopGitBlockedError({ message: "Required checks have not passed." });
    }
    const approved: TopGitUpdateRecord = {
      ...summary.update,
      state: "merged",
      approval: {
        approver: input.approver,
        approvedAt: input.now,
        testedSha: summary.update.testedSha,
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
    if (input.expectedHeadSha !== undefined && input.expectedHeadSha !== head.revisionSha) {
      throw new TopGitBlockedError({ message: "The Top Git record changed." });
    }
    writeTopGitUpdate({
      root,
      expectedHeadSha: head.revisionSha,
      update: { ...summary.update, state: input.action === "close" ? "closed" : "open" },
      message: `${input.action} ${summary.update.id}`,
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

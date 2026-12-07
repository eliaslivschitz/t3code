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

import { TopGitBlockedError, TopGitUnavailableError } from "./errors.ts";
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
  type TopGitTaskRecord,
  type TopGitUpdateRecord,
} from "./records.ts";
import {
  defaultBaseRef,
  readTopGitHead,
  resolveRef,
  topGitRepoId,
  writeTopGitUpdate,
  type TopGitHead,
} from "./topGitRepository.ts";
import {
  appendTopGitOutcome,
  deriveConciseTopGitTitle,
  isValidVerifierThreadId,
  loadAllTopGitTasks,
  mergeTopGitTask,
  recordTopGitVerdict,
  setTopGitTaskState,
  type LoadedTopGitTask,
} from "./topGitTasks.ts";

export { TopGitBlockedError, TopGitUnavailableError };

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

const taskCapabilities = {
  diff: true,
  comment: false,
  actions: ["merge", "close", "reopen"] as const,
  mergeMethods: ["merge"] as const,
  search: false,
  review: {
    inlineComment: false,
    reply: false,
    resolve: false,
    verdicts: ["comment", "approve", "request-changes"] as const,
  },
  reviewers: { request: false, listCandidates: false },
  mergeRequiresPassingChecks: true,
};

const taskViewerPermissions = {
  actions: ["merge", "close", "reopen"] as const,
  comment: false,
  resolve: false,
  verdicts: ["comment", "approve", "request-changes"] as const,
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
      required: false,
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
  const { createdAt, updatedAt } = scopedTimestamps(
    root,
    head.revisionSha,
    update,
    scopePaths,
    fallbackStamp,
  );
  const local = { kind: "top-git" as const, repoId, updateId: update.id };
  const conciseTitle = deriveConciseTopGitTitle(update.title, update.conciseTitle);
  const entry: PullRequestListEntry = {
    provider: providerKind,
    host: TOP_GIT_HOST,
    projectId,
    projectTitle: repositoryLabel,
    repository: repositoryLabel,
    number: update.number,
    title: update.title,
    ...(conciseTitle ? { conciseTitle } : {}),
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
    ...(conciseTitle ? { conciseTitle } : {}),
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
    ...(conciseTitle ? { conciseTitle } : {}),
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
    ...(item.entry.conciseTitle ? { conciseTitle: item.entry.conciseTitle } : {}),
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
    commits: commitsForPaths(root, head.revisionSha, item.scopePaths),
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

function commitsForPaths(
  root: string,
  revision: string,
  paths: readonly string[],
): PullRequestCommit[] {
  const raw = gitOptional(root, ["log", revision, "--format=%H%x1f%s%x1f%cI", "--", ...paths]);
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
  revision: string,
  update: TopGitUpdateRecord,
  paths: readonly string[],
  fallbackStamp: string,
): { readonly createdAt: string; readonly updatedAt: string } {
  if (update.createdAt !== undefined && update.updatedAt !== undefined) {
    return { createdAt: update.createdAt, updatedAt: update.updatedAt };
  }
  const raw = gitOptional(root, ["log", revision, "--format=%cI", "--", ...paths]);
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
  const raw = gitOptional(root, ["log", headSha, "--format=%H", "--", ...paths]);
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

function taskChecks(
  loaded: LoadedTopGitTask,
  allTasks: readonly LoadedTopGitTask[],
): readonly PullRequestCheck[] {
  const { task, headSha, verdict } = loaded;
  if (task.kind === "technical") {
    if (task.state === "merged") {
      return [
        {
          name: "Neutral verification",
          status: "success",
          description:
            verdict?.summary ?? `merged by ${task.approval?.approver ?? "neutral judge"}`,
          url: null,
          required: true,
        },
      ];
    }
    if (
      verdict !== null &&
      verdict.reviewedHeadSha === headSha &&
      isValidVerifierThreadId(verdict.verifierThreadId)
    ) {
      return [
        {
          name: "Neutral verification",
          status: verdict.status,
          description: `${verdict.verifierActor}: ${verdict.summary}`,
          url: null,
          required: true,
        },
      ];
    }
    return [
      {
        name: "Neutral verification",
        status: "pending",
        description:
          verdict !== null
            ? "task updated since last check, awaiting re-verification"
            : "awaiting neutral verification",
        url: null,
        required: true,
      },
    ];
  }
  if (task.kind === "product-decision") {
    const ownerApproved =
      task.state === "merged" ||
      (verdict !== null &&
        verdict.status === "success" &&
        verdict.reviewedHeadSha === headSha &&
        verdict.verifierThreadId === "owner");
    const ownerRejected =
      task.state !== "merged" &&
      verdict !== null &&
      verdict.status === "failure" &&
      verdict.reviewedHeadSha === headSha &&
      verdict.verifierThreadId === "owner";
    return [
      {
        name: "Owner decision",
        status: ownerApproved ? "success" : ownerRejected ? "failure" : "action-required",
        description: ownerApproved
          ? `approved by ${verdict?.verifierActor ?? task.approval?.approver ?? task.owner}`
          : ownerRejected
            ? `${verdict.verifierActor}: ${verdict.summary}`
            : "waiting for owner approval",
        url: null,
        required: true,
      },
    ];
  }
  // Release PR: verify candidate SHA + included tasks + owner release approval.
  const checks: PullRequestCheck[] = [];
  const excludedMap = new Map(
    (task.excludedTaskReasons ?? []).map((item) => [item.taskId, item.reason] as const),
  );
  for (const includedId of task.includedTaskIds ?? []) {
    const excludedReason = excludedMap.get(includedId);
    if (excludedReason !== undefined && excludedReason.trim().length > 0) {
      checks.push({
        name: `Task ${includedId}`,
        status: "skipped",
        description: excludedReason,
        url: null,
        required: false,
      });
      continue;
    }
    const dep = allTasks.find((item) => item.task.id === includedId);
    const merged = dep?.task.state === "merged";
    checks.push({
      name: `Task ${includedId}`,
      status: merged ? "success" : "pending",
      description: merged ? `accepted (${dep.task.title})` : "awaiting task merge",
      url: null,
      required: true,
    });
  }
  const hasTestedSha = Boolean(task.testedSha && task.testedSha.trim().length > 0);
  const releaseApproved =
    task.state === "merged" ||
    (hasTestedSha &&
      verdict !== null &&
      verdict.status === "success" &&
      verdict.reviewedHeadSha === headSha &&
      verdict.verifierThreadId === "owner");
  const releaseRejected =
    task.state !== "merged" &&
    verdict !== null &&
    verdict.status === "failure" &&
    verdict.reviewedHeadSha === headSha &&
    verdict.verifierThreadId === "owner";
  checks.push({
    name: "Release approval",
    status: releaseApproved ? "success" : releaseRejected ? "failure" : "action-required",
    description: releaseApproved
      ? `approved by ${verdict?.verifierActor ?? task.approval?.approver ?? task.owner} on ${sha7(task.testedSha ?? headSha)}`
      : releaseRejected
        ? `${verdict.verifierActor}: ${verdict.summary}`
        : hasTestedSha
          ? `waiting for owner approval on ${sha7(task.testedSha!)}`
          : "missing pinned Bottom Git testedSha",
    url: null,
    required: true,
  });
  return checks;
}

function taskComparisonRange(
  root: string,
  loaded: LoadedTopGitTask,
): { readonly base: string; readonly head: string } {
  if (loaded.task.frozenComparison !== undefined) {
    return {
      base: loaded.task.frozenComparison.baseSha,
      head: loaded.task.frozenComparison.headSha,
    };
  }
  const baseSha =
    resolveRef(root, `refs/heads/${loaded.task.baseBranch}`) ??
    resolveRef(root, defaultBaseRef(root)) ??
    EMPTY_TREE_SHA;
  const mergeBase =
    baseSha !== EMPTY_TREE_SHA
      ? (gitOptional(root, ["merge-base", baseSha, loaded.headSha])?.trim() ?? EMPTY_TREE_SHA)
      : EMPTY_TREE_SHA;
  return { base: mergeBase, head: loaded.headSha };
}

function taskHumanPaths(taskId: string): readonly string[] {
  return [`tasks/${taskId}/request.md`, `tasks/${taskId}/outcomes`];
}

function taskCommits(root: string, base: string, head: string): PullRequestCommit[] {
  const range = base !== EMPTY_TREE_SHA ? `${base}..${head}` : head;
  const raw = gitOptional(root, ["log", "--format=%H%x1f%s%x1f%cI%x1f%an", range]);
  if (raw === null || raw.trim().length === 0) return [];
  return raw
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => {
      const [oid, messageHeadline, committedDate, authorName] = line.split("\x1f");
      return {
        oid: oid ?? "",
        messageHeadline: messageHeadline ?? "",
        committedDate: committedDate ?? "",
        ...(authorName
          ? {
              authors: [{ login: authorName, name: authorName, avatarUrl: null }],
            }
          : {}),
      };
    })
    .filter((commit) => commit.oid.length > 0);
}

function presentTaskEntry(
  loaded: LoadedTopGitTask,
  allTasks: readonly LoadedTopGitTask[],
  repoId: string,
): {
  readonly entry: PullRequestListEntry;
  readonly checks: PullRequestChecks;
  readonly summary: PullRequestSummary;
  readonly preview: PullRequestPreview;
} {
  const { task, headSha } = loaded;
  const checks = taskChecks(loaded, allTasks);
  const checksState = topGitChecksState(checks);
  const author = { login: task.owner || "top-git", name: null, avatarUrl: null };
  const labels = approvalKindLabels(task.kind);
  const local = { kind: "top-git" as const, repoId, updateId: task.id };
  const conciseTitle = deriveConciseTopGitTitle(task.title, task.conciseTitle);
  const entry: PullRequestListEntry = {
    provider: providerKind,
    host: TOP_GIT_HOST,
    projectId,
    projectTitle: task.projectLabel,
    repository: task.projectLabel,
    number: task.number,
    title: task.title,
    ...(conciseTitle ? { conciseTitle } : {}),
    author,
    headBranch: task.branch,
    baseBranch: task.baseBranch,
    state: task.state,
    isDraft: false,
    mergeability: "mergeable",
    additions: task.diffStats.additions,
    deletions: task.diffStats.deletions,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    viewerReviewRequested: task.kind === "product-decision" || task.kind === "release",
    labels,
    checksState,
    local,
  };
  const summary: PullRequestSummary = {
    provider: providerKind,
    projectId,
    repository: task.projectLabel,
    number: task.number,
    title: task.title,
    ...(conciseTitle ? { conciseTitle } : {}),
    state: task.state,
    isDraft: false,
    headBranch: task.branch,
    baseBranch: task.baseBranch,
    updatedAt: task.updatedAt,
    author,
    checksState,
    mergeability: "mergeable",
    headSha,
    local,
  };
  const preview: PullRequestPreview = {
    projectId,
    repository: task.projectLabel,
    number: task.number,
    title: task.title,
    ...(conciseTitle ? { conciseTitle } : {}),
    author,
    state: task.state,
    isDraft: false,
    createdAt: task.createdAt,
    local,
  };
  return { entry, checks: { state: task.state, checks }, summary, preview };
}

function presentTaskBody(root: string, loaded: LoadedTopGitTask): string {
  const { task, headSha } = loaded;
  const requestMd = gitOptional(root, ["show", `${headSha}:tasks/${task.id}/request.md`]);
  const sections: string[] = [];
  if (requestMd !== null && requestMd.trim().length > 0) {
    sections.push(requestMd.trim());
  } else {
    sections.push(`# ${task.title}`);
  }
  if (task.relatedTasks.length > 0) {
    const lines = task.relatedTasks.map((rel) => `- **${rel.taskId}**: ${rel.reason}`);
    sections.push(`### Related / Overlapping Tasks\n${lines.join("\n")}`);
  }
  return sections.join("\n\n");
}

function hydrateTaskDetail(
  root: string,
  loaded: LoadedTopGitTask,
  allTasks: readonly LoadedTopGitTask[],
  repoId: string,
): {
  readonly detail: PullRequestDetail;
  readonly activity: PullRequestActivity;
  readonly diff: PullRequestDiffResult;
} {
  const { task, headSha } = loaded;
  const basePresented = presentTaskEntry(loaded, allTasks, repoId);
  const author = basePresented.entry.author;
  const labels = basePresented.entry.labels;
  const local = { kind: "top-git" as const, repoId, updateId: task.id };
  const range = taskComparisonRange(root, loaded);
  const humanPaths = taskHumanPaths(task.id);
  const patch =
    gitOptional(root, ["diff", "--no-ext-diff", range.base, range.head, "--", ...humanPaths]) ?? "";
  const detail: PullRequestDetail = {
    provider: providerKind,
    capabilities: taskCapabilities,
    viewerPermissions: taskViewerPermissions,
    projectId,
    projectTitle: task.projectLabel,
    workspaceRoot: NodePath.resolve(root),
    repository: task.projectLabel,
    number: task.number,
    title: task.title,
    ...(basePresented.entry.conciseTitle ? { conciseTitle: basePresented.entry.conciseTitle } : {}),
    body: presentTaskBody(root, loaded),
    author,
    state: task.state,
    isDraft: false,
    mergeability: "mergeable",
    additions: task.diffStats.additions,
    deletions: task.diffStats.deletions,
    changedFiles: task.diffStats.changedFiles,
    headBranch: task.branch,
    headSha,
    baseBranch: task.baseBranch,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    mergedAt: task.state === "merged" ? (task.approval?.approvedAt ?? task.updatedAt) : null,
    closedAt: task.state === "closed" ? task.updatedAt : null,
    reviewers: [],
    labels,
    checks: basePresented.checks.checks,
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
    commits: taskCommits(root, range.base, range.head),
  };
  return {
    detail,
    activity,
    diff: { patch, truncated: false, nextCursor: null },
  };
}

type ResolvedTopGitTarget =
  | {
      readonly kind: "task";
      readonly loaded: LoadedTopGitTask;
      readonly allTasks: readonly LoadedTopGitTask[];
      readonly repoId: string;
    }
  | {
      readonly kind: "update";
      readonly head: TopGitHead;
      readonly summary: PresentedUpdateSummary;
    };

function resolveTarget(root: string, ref: TopGitRefInput): ResolvedTopGitTarget {
  const repoId = topGitRepoId(root);
  const allTasks = loadAllTopGitTasks(root);
  const matchedTask =
    ref.local?.updateId !== undefined
      ? allTasks.find((item) => item.task.id === ref.local?.updateId)
      : allTasks.find((item) => item.task.number === ref.number);
  if (matchedTask !== undefined) {
    return { kind: "task", loaded: matchedTask, allTasks, repoId };
  }
  const head = readHeadOrThrow(root);
  const match =
    ref.local?.updateId !== undefined
      ? head.updates.find((item) => item.id === ref.local?.updateId)
      : head.updates.find((item) => item.number === ref.number);
  if (match === undefined) {
    throw new TopGitUnavailableError({ message: "Top Git is not available." });
  }
  const fallbackStamp = git(root, ["log", "-1", "--format=%cI", head.revisionSha]).trim();
  return {
    kind: "update",
    head,
    summary: summarizeUpdate(root, head, match, repoId, fallbackStamp, head.baseBranch),
  };
}

export function listTopGitPullRequests(
  settings: TopGitSettings,
  state: PullRequestListState,
): PullRequestListResult {
  const root = boundRoot(settings);
  const head = readTopGitHead(root);
  const allTasks = loadAllTopGitTasks(root);
  if (head.revisionSha.length === 0 && allTasks.length === 0) {
    throw new TopGitUnavailableError({ message: "Top Git is not available." });
  }
  const repoId = topGitRepoId(root);
  const taskEntries = allTasks
    .filter((item) => state === "all" || item.task.state === state)
    .map((item) => presentTaskEntry(item, allTasks, repoId).entry);

  const updateEntries =
    head.updates.length === 0
      ? []
      : (() => {
          const fallbackStamp = git(root, ["log", "-1", "--format=%cI", head.revisionSha]).trim();
          return head.updates
            .filter((update) => state === "all" || update.state === state)
            .map(
              (update) =>
                summarizeUpdate(root, head, update, repoId, fallbackStamp, head.baseBranch).entry,
            );
        })();

  const entries = [...taskEntries, ...updateEntries].toSorted((a, b) => a.number - b.number);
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
  const resolved = resolveTarget(root, ref);
  if (resolved.kind === "task") {
    return hydrateTaskDetail(root, resolved.loaded, resolved.allTasks, resolved.repoId).detail;
  }
  return hydrateUpdateDetail(root, resolved.head, resolved.summary).detail;
}

export function checksTopGit(settings: TopGitSettings, ref: TopGitRefInput): PullRequestChecks {
  const root = boundRoot(settings);
  assertRepo(root, ref);
  const resolved = resolveTarget(root, ref);
  if (resolved.kind === "task") {
    return presentTaskEntry(resolved.loaded, resolved.allTasks, resolved.repoId).checks;
  }
  return resolved.summary.checks;
}

export function activityTopGit(settings: TopGitSettings, ref: TopGitRefInput): PullRequestActivity {
  const root = boundRoot(settings);
  assertRepo(root, ref);
  const resolved = resolveTarget(root, ref);
  if (resolved.kind === "task") {
    return hydrateTaskDetail(root, resolved.loaded, resolved.allTasks, resolved.repoId).activity;
  }
  return hydrateUpdateDetail(root, resolved.head, resolved.summary).activity;
}

export function summaryTopGit(settings: TopGitSettings, ref: TopGitRefInput): PullRequestSummary {
  const root = boundRoot(settings);
  assertRepo(root, ref);
  const resolved = resolveTarget(root, ref);
  if (resolved.kind === "task") {
    return presentTaskEntry(resolved.loaded, resolved.allTasks, resolved.repoId).summary;
  }
  return resolved.summary.summary;
}

export function previewTopGit(settings: TopGitSettings, ref: TopGitRefInput): PullRequestPreview {
  const root = boundRoot(settings);
  assertRepo(root, ref);
  const resolved = resolveTarget(root, ref);
  if (resolved.kind === "task") {
    return presentTaskEntry(resolved.loaded, resolved.allTasks, resolved.repoId).preview;
  }
  return resolved.summary.preview;
}

export function diffTopGit(settings: TopGitSettings, ref: TopGitRefInput): PullRequestDiffResult {
  const root = boundRoot(settings);
  assertRepo(root, ref);
  const resolved = resolveTarget(root, ref);
  if (resolved.kind === "task") {
    return hydrateTaskDetail(root, resolved.loaded, resolved.allTasks, resolved.repoId).diff;
  }
  return hydrateUpdateDetail(root, resolved.head, resolved.summary).diff;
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
  const resolved = resolveTarget(root, input);
  const range =
    input.commit !== undefined && /^[0-9a-f]{7,64}$/i.test(input.commit)
      ? {
          base:
            gitOptional(root, ["rev-parse", "--verify", `${input.commit}^`])?.trim() ??
            EMPTY_TREE_SHA,
          head: input.commit,
        }
      : resolved.kind === "task"
        ? taskComparisonRange(root, resolved.loaded)
        : scopedCommitRange(root, resolved.head.revisionSha, resolved.summary.scopePaths);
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

export function listTopGitTasksForThread(
  settings: TopGitSettings,
  threadId: string,
): readonly TopGitTaskRecord[] {
  const root = boundRoot(settings);
  return loadAllTopGitTasks(root)
    .filter(
      (item) =>
        item.task.sourceThreadId === threadId || item.task.executingThreadIds.includes(threadId),
    )
    .map((item) => item.task);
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
  const fallbackStamp = git(root, ["log", "-1", "--format=%cI", head.revisionSha]).trim();
  return hydrateUpdateDetail(
    root,
    head,
    summarizeUpdate(root, head, match, repoId, fallbackStamp, head.baseBranch),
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
  const fallbackStamp = git(root, ["log", "-1", "--format=%cI", head.revisionSha]).trim();
  return hydrateUpdateDetail(
    root,
    head,
    summarizeUpdate(root, head, match, repoId, fallbackStamp, head.baseBranch),
  );
}

export function submitTopGitReview(input: {
  readonly settings: TopGitSettings;
  readonly ref: TopGitRefInput;
  readonly verdict: "approve" | "request-changes" | "comment";
  readonly body: string;
  readonly hasInlineComments: boolean;
  readonly expectedHeadSha?: string | undefined;
  readonly callerThreadId: string | null;
  readonly authorName: string;
  readonly isOwner?: boolean;
  readonly now: string;
}): PullRequestSummary {
  if (input.hasInlineComments) {
    throw new TopGitBlockedError({
      message: "Top Git does not support inline review comments yet.",
    });
  }
  const root = boundRoot(input.settings);
  assertRepo(root, input.ref);
  const resolved = resolveTarget(root, input.ref);
  if (resolved.kind !== "task") {
    throw new TopGitBlockedError({
      message: "Reviews and outcomes are supported on Top Git task branches.",
    });
  }
  const targetHead = input.expectedHeadSha ?? resolved.loaded.headSha;
  if (input.verdict === "comment") {
    const isOwnerOnlyKind =
      resolved.loaded.task.kind === "product-decision" || resolved.loaded.task.kind === "release";
    const hasOwnerVerdictOnHead =
      resolved.loaded.verdict !== null &&
      resolved.loaded.verdict.reviewedHeadSha === resolved.loaded.headSha &&
      resolved.loaded.verdict.verifierThreadId === "owner";
    if ((isOwnerOnlyKind || hasOwnerVerdictOnHead) && input.isOwner !== true) {
      throw new TopGitBlockedError({
        message: "Non-owner review comments cannot advance a revision gated by owner review.",
      });
    }
    const summaryText = input.body.trim();
    if (summaryText.length === 0) {
      throw new TopGitBlockedError({ message: "Outcome summary cannot be empty." });
    }
    appendTopGitOutcome({
      root,
      taskId: resolved.loaded.task.id,
      turnId: `review-${input.now.replace(/[^0-9]/g, "")}`,
      authorName: input.authorName,
      threadId: input.callerThreadId,
      status: "done",
      summary: summaryText,
      now: input.now,
    });
  } else {
    recordTopGitVerdict({
      root,
      taskId: resolved.loaded.task.id,
      reviewedHeadSha: targetHead,
      status: input.verdict === "approve" ? "success" : "failure",
      verifierThreadId: input.callerThreadId,
      verifierActor: input.authorName,
      isOwner: input.isOwner === true,
      summary:
        input.body.trim() || (input.verdict === "approve" ? "Verified" : "Changes requested"),
      now: input.now,
    });
  }
  return summaryTopGit(input.settings, input.ref);
}

export function runTopGitAction(input: {
  readonly settings: TopGitSettings;
  readonly ref: TopGitRefInput;
  readonly action: "merge" | "close" | "reopen";
  readonly expectedHeadSha?: string | undefined;
  readonly approver: string;
  readonly callerThreadId?: string | null;
  readonly isOwner?: boolean;
  readonly now: string;
}): PullRequestSummary {
  const root = boundRoot(input.settings);
  assertRepo(root, input.ref);
  const resolved = resolveTarget(root, input.ref);
  const isOwner = input.isOwner === true;
  const callerThreadId = input.callerThreadId ?? null;
  if (resolved.kind === "task") {
    if (input.action === "merge") {
      if (input.expectedHeadSha === undefined) {
        throw new TopGitBlockedError({ message: "The Top Git record changed." });
      }
      mergeTopGitTask({
        root,
        taskId: resolved.loaded.task.id,
        expectedHeadSha: input.expectedHeadSha,
        callerThreadId,
        approver: input.approver,
        isOwner,
        now: input.now,
      });
    } else {
      setTopGitTaskState({
        root,
        taskId: resolved.loaded.task.id,
        state: input.action === "close" ? "closed" : "open",
        ...(input.expectedHeadSha !== undefined ? { expectedHeadSha: input.expectedHeadSha } : {}),
        now: input.now,
      });
    }
    return summaryTopGit(input.settings, input.ref);
  }
  const { head, summary } = resolved;
  if (input.action === "merge") {
    if (input.expectedHeadSha === undefined || input.expectedHeadSha !== head.revisionSha) {
      throw new TopGitBlockedError({ message: "The Top Git record changed." });
    }
    if (!isOwner && (callerThreadId === null || callerThreadId.trim().length === 0)) {
      throw new TopGitBlockedError({
        message: "Non-owner merges require a concrete caller thread id.",
      });
    }
    if (callerThreadId !== null) {
      const requestIds = new Set(topGitUpdateRequestIds(summary.update));
      const isExecutor = head.requests.some(
        (req) => requestIds.has(req.id) && req.executingThreadIds.includes(callerThreadId),
      );
      if (isExecutor) {
        throw new TopGitBlockedError({
          message: "The executing thread cannot merge its own update.",
        });
      }
    }
    if (
      (summary.update.approvalKind === "product-decision" ||
        summary.update.approvalKind === "release") &&
      !isOwner
    ) {
      throw new TopGitBlockedError({
        message: "Product decisions and releases require owner approval.",
      });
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

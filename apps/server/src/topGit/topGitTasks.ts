// @effect-diagnostics nodeBuiltinImport:off - local Top Git task branch engine.
import { gitOptional, gitRaw } from "./git.ts";
import type {
  TopGitApprovalKind,
  TopGitDiffCounts,
  TopGitOutcomeStatus,
  TopGitRelatedTask,
  TopGitTaskRecord,
  TopGitTaskVerdict,
} from "./records.ts";
import {
  commitTopGitFiles,
  defaultBaseBranch,
  defaultBaseRef,
  ensureTopGitRepository,
  mergeTopGitBranch,
  readTopGitHead,
  readTopGitTaskBranches,
  readTopGitVerdicts,
  resolveRef,
  TopGitRevisionError,
  writeTopGitVerdict,
  type TopGitBranchTaskSnapshot,
} from "./topGitRepository.ts";
import * as Schema from "effect/Schema";

import { TopGitBlockedError, TopGitUnavailableError } from "./errors.ts";

const EMPTY_TREE_SHA = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const isTopGitRevisionError = Schema.is(TopGitRevisionError);

function sanitizeSegment(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 64) : "turn";
}

function dedupeStrings(values: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function countLines(text: string): number {
  if (text.length === 0) return 0;
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line, idx, arr) => idx < arr.length - 1 || line.length > 0).length;
}

function ensureBaseBranchExists(
  root: string,
  now: string,
): {
  readonly baseRef: string;
  readonly baseBranch: string;
  readonly baseSha: string;
} {
  ensureTopGitRepository(root);
  const baseRef = defaultBaseRef(root);
  const baseBranch = defaultBaseBranch(root);
  const existing = resolveRef(root, baseRef);
  if (existing !== null) {
    return { baseRef, baseBranch, baseSha: existing };
  }
  const init = commitTopGitFiles({
    root,
    ref: baseRef,
    expectedOldSha: null,
    files: [],
    message: "Initialize Top Git repository",
    date: now,
  });
  return { baseRef, baseBranch, baseSha: init.revisionSha };
}

export interface LoadedTopGitTask {
  readonly task: TopGitTaskRecord;
  readonly headSha: string;
  readonly ref: string | null;
  readonly verdict: TopGitTaskVerdict | null;
}

export function loadAllTopGitTasks(root: string): readonly LoadedTopGitTask[] {
  const head = readTopGitHead(root);
  const verdicts = readTopGitVerdicts(root);
  const byId = new Map<string, LoadedTopGitTask>();
  for (const merged of head.mergedTasks) {
    byId.set(merged.id, {
      task: merged,
      headSha: merged.frozenComparison?.headSha ?? merged.approval?.mergeSha ?? head.revisionSha,
      ref: null,
      verdict: verdicts[merged.id] ?? null,
    });
  }
  for (const branchSnap of readTopGitTaskBranches(root)) {
    const existing = byId.get(branchSnap.task.id);
    if (existing !== undefined && existing.task.state === "merged" && head.revisionSha.length > 0) {
      const ancestor = gitRaw(root, [
        "merge-base",
        "--is-ancestor",
        branchSnap.headSha,
        head.revisionSha,
      ]);
      if (ancestor.status === 0) {
        continue;
      }
    }
    byId.set(branchSnap.task.id, {
      task: branchSnap.task,
      headSha: branchSnap.headSha,
      ref: branchSnap.ref,
      verdict: verdicts[branchSnap.task.id] ?? null,
    });
  }
  const loaded = [...byId.values()].toSorted((a, b) => a.task.number - b.task.number);
  // Derive reciprocal links on read so creating one task never mutates or invalidates another branch.
  const incomingLinks = new Map<string, TopGitRelatedTask[]>();
  for (const item of loaded) {
    for (const rel of item.task.relatedTasks) {
      if (rel.taskId === item.task.id) continue;
      const list = incomingLinks.get(rel.taskId) ?? [];
      list.push({ taskId: item.task.id, reason: rel.reason });
      incomingLinks.set(rel.taskId, list);
    }
  }
  return loaded.map((item) => {
    const incoming = incomingLinks.get(item.task.id);
    if (incoming === undefined || incoming.length === 0) return item;
    const seen = new Set(item.task.relatedTasks.map((rel) => rel.taskId));
    const extras = incoming.filter((rel) => {
      if (seen.has(rel.taskId)) return false;
      seen.add(rel.taskId);
      return true;
    });
    if (extras.length === 0) return item;
    return {
      ...item,
      task: {
        ...item.task,
        relatedTasks: [...item.task.relatedTasks, ...extras],
      },
    };
  });
}

function nextPullRequestNumber(root: string): number {
  const head = readTopGitHead(root);
  const branches = readTopGitTaskBranches(root);
  let maxNumber = 0;
  for (const update of head.updates) {
    if (update.number > maxNumber) maxNumber = update.number;
  }
  for (const task of head.mergedTasks) {
    if (task.number > maxNumber) maxNumber = task.number;
  }
  for (const snap of branches) {
    if (snap.task.number > maxNumber) maxNumber = snap.task.number;
  }
  return maxNumber + 1;
}

export function computeOverlappingTasks(input: {
  readonly projectLabel: string;
  readonly touchedPaths: readonly string[];
  readonly existingOpen: readonly TopGitBranchTaskSnapshot[];
  readonly excludeTaskId?: string;
}): readonly TopGitRelatedTask[] {
  const normalizedProject = input.projectLabel.trim().toLowerCase();
  if (normalizedProject.length === 0) return [];
  const normalizedPaths = new Set(
    input.touchedPaths.map((p) => p.replaceAll("\\", "/").toLowerCase()),
  );
  if (normalizedPaths.size === 0) return [];
  const links: TopGitRelatedTask[] = [];
  for (const snap of input.existingOpen) {
    if (snap.task.state !== "open" || snap.task.id === input.excludeTaskId) continue;
    const otherProject = snap.task.projectLabel.trim().toLowerCase();
    if (otherProject.length === 0 || otherProject !== normalizedProject) {
      continue;
    }
    const otherPaths = snap.task.touchedPaths.map((p) => p.replaceAll("\\", "/").toLowerCase());
    const shared = otherPaths.filter((p) => normalizedPaths.has(p));
    if (shared.length > 0) {
      const sample = shared.slice(0, 3).join(", ");
      links.push({
        taskId: snap.task.id,
        reason: `Also touches ${sample}`,
      });
    }
  }
  return links;
}

function renderRequestMarkdown(input: {
  readonly id: string;
  readonly title: string;
  readonly projectLabel: string;
  readonly kind: TopGitApprovalKind;
  readonly owner: string;
  readonly sourceMessageLink: string;
  readonly executingThreadIds: readonly string[];
  readonly relatedTasks: readonly TopGitRelatedTask[];
  readonly requestText: string;
  readonly includedTaskIds?: readonly string[];
  readonly excludedTaskReasons?: readonly { readonly taskId: string; readonly reason: string }[];
  readonly testedSha?: string;
}): string {
  const lines: string[] = [
    `# ${input.title}`,
    "",
    `- **Task:** ${input.id}`,
    `- **Project:** ${input.projectLabel}`,
    `- **Type:** ${input.kind}`,
    `- **Owner:** ${input.owner}`,
    ...(input.sourceMessageLink.trim().length > 0
      ? [`- **Source:** ${input.sourceMessageLink.trim()}`]
      : []),
    ...(input.executingThreadIds.length > 0
      ? [`- **Working threads:** ${input.executingThreadIds.join(", ")}`]
      : []),
    ...(input.testedSha ? [`- **Candidate commit:** ${input.testedSha.slice(0, 12)}`] : []),
    "",
    "## Request",
    "",
    input.requestText.trim(),
  ];
  if (input.includedTaskIds && input.includedTaskIds.length > 0) {
    lines.push("", "## Included Tasks", "");
    for (const taskId of input.includedTaskIds) {
      lines.push(`- ${taskId}`);
    }
  }
  if (input.excludedTaskReasons && input.excludedTaskReasons.length > 0) {
    lines.push("", "## Excluded Tasks", "");
    for (const item of input.excludedTaskReasons) {
      lines.push(`- ${item.taskId}: ${item.reason}`);
    }
  }
  if (input.relatedTasks.length > 0) {
    lines.push("", "## Related Tasks", "");
    for (const rel of input.relatedTasks) {
      lines.push(`- **${rel.taskId}:** ${rel.reason}`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

function renderOutcomeMarkdown(input: {
  readonly authorName: string;
  readonly threadId: string | null;
  readonly turnId: string;
  readonly status: TopGitOutcomeStatus;
  readonly summary: string;
  readonly sourceMessageLink?: string;
  readonly testedSha?: string;
  readonly touchedPaths?: readonly string[];
}): string {
  const lines: string[] = [
    `# Outcome (${input.status}): ${input.authorName}`,
    "",
    `- **Status:** ${input.status}`,
    ...(input.threadId ? [`- **Thread:** ${input.threadId}`] : []),
    `- **Turn:** ${input.turnId}`,
    ...(input.sourceMessageLink ? [`- **Source:** ${input.sourceMessageLink}`] : []),
    ...(input.testedSha ? [`- **Bottom Git SHA:** ${input.testedSha.slice(0, 12)}`] : []),
    ...(input.touchedPaths && input.touchedPaths.length > 0
      ? [`- **Touched areas:** ${input.touchedPaths.join(", ")}`]
      : []),
    "",
    "## Summary",
    "",
    input.summary.trim(),
    "",
  ];
  return lines.join("\n");
}

function computeHumanDiffStats(
  root: string,
  baseSha: string,
  headSha: string,
  taskId: string,
): TopGitDiffCounts {
  const numstat =
    gitOptional(root, [
      "diff",
      "--numstat",
      "--no-ext-diff",
      baseSha,
      headSha,
      "--",
      `tasks/${taskId}/request.md`,
      `tasks/${taskId}/outcomes`,
    ]) ?? "";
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

export function deriveConciseTopGitTitle(
  originalTitle: string,
  explicit?: string,
): string | undefined {
  const cleanedExplicit = explicit?.trim();
  const normalizedOriginal = originalTitle.trim().replace(/\s+/g, " ");
  if (cleanedExplicit !== undefined && cleanedExplicit.length > 0) {
    return cleanedExplicit;
  }
  if (normalizedOriginal.length === 0) {
    return undefined;
  }
  // Strip common conversational lead-ins in English and Hebrew without losing the core intent.
  const stripped = normalizedOriginal
    .replace(
      /^(?:please\s+|can you\s+|could you\s+|i want(?: to)?\s+|we need(?: to)?\s+|let's\s+|תוכל\s+|אפשר\s+|אני רוצה\s+|צריך\s+|בוא\s+|תעשה\s+|תבנה\s+)/i,
      "",
    )
    .trim();
  const candidate = stripped.length >= 6 ? stripped : normalizedOriginal;
  if (candidate.length <= 52) {
    return candidate !== normalizedOriginal ? candidate : undefined;
  }
  const firstClause = candidate.split(/[.!?;:\n]/)[0]?.trim() ?? candidate;
  const shortened =
    firstClause.length >= 10 && firstClause.length <= 56
      ? firstClause
      : `${candidate.slice(0, 52).trimEnd()}...`;
  return shortened !== normalizedOriginal ? shortened : undefined;
}

export function createTopGitTask(input: {
  readonly root: string;
  readonly title: string;
  readonly conciseTitle?: string;
  readonly requestText: string;
  readonly projectLabel: string;
  readonly kind: TopGitApprovalKind;
  readonly owner: string;
  readonly sourceMessageLink: string;
  readonly sourceThreadId: string | null;
  readonly sourceEventId?: string;
  readonly decisionId?: string;
  readonly worktreePath?: string;
  readonly baseRef?: string;
  readonly executingThreadIds?: readonly string[];
  readonly touchedPaths?: readonly string[];
  readonly relatedTasks?: readonly TopGitRelatedTask[];
  readonly bottomGitRoot?: string;
  readonly testedSha?: string;
  readonly includedTaskIds?: readonly string[];
  readonly excludedTaskReasons?: readonly { readonly taskId: string; readonly reason: string }[];
  readonly now: string;
}): LoadedTopGitTask {
  const { baseBranch, baseSha } = ensureBaseBranchExists(input.root, input.now);

  const executingThreadIds = dedupeStrings(input.executingThreadIds ?? []);
  const touchedPaths = dedupeStrings(input.touchedPaths ?? []);
  const normalizedProjectLabel = input.projectLabel.trim() || "Top Git";
  const conciseTitle = deriveConciseTopGitTitle(input.title, input.conciseTitle);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (input.sourceEventId !== undefined && input.sourceEventId.trim().length > 0) {
      const existing = loadAllTopGitTasks(input.root).find(
        (item) => item.task.sourceEventId === input.sourceEventId,
      );
      if (existing !== undefined) {
        return existing;
      }
    }

    const number = nextPullRequestNumber(input.root) + attempt;
    const prefix = input.kind === "release" ? "R" : "T";
    const id = `${prefix}-${number}`;
    const branch = input.kind === "release" ? `release/${id}` : `task/${id}`;
    const ref = `refs/heads/${branch}`;
    const openBranches = readTopGitTaskBranches(input.root);
    const autoLinks = computeOverlappingTasks({
      projectLabel: normalizedProjectLabel,
      touchedPaths,
      existingOpen: openBranches,
      excludeTaskId: id,
    });
    const relatedMap = new Map<string, TopGitRelatedTask>();
    for (const link of [...(input.relatedTasks ?? []), ...autoLinks]) {
      if (link.taskId !== id && !relatedMap.has(link.taskId)) {
        relatedMap.set(link.taskId, link);
      }
    }
    const relatedTasks = [...relatedMap.values()];

    const requestMd = renderRequestMarkdown({
      id,
      title: input.title,
      projectLabel: normalizedProjectLabel,
      kind: input.kind,
      owner: input.owner,
      sourceMessageLink: input.sourceMessageLink,
      executingThreadIds,
      relatedTasks,
      requestText: input.requestText,
      ...(input.includedTaskIds ? { includedTaskIds: input.includedTaskIds } : {}),
      ...(input.excludedTaskReasons ? { excludedTaskReasons: input.excludedTaskReasons } : {}),
      ...(input.testedSha ? { testedSha: input.testedSha } : {}),
    });

    const task: TopGitTaskRecord = {
      id,
      number,
      title: input.title,
      ...(conciseTitle ? { conciseTitle } : {}),
      projectLabel: normalizedProjectLabel,
      kind: input.kind,
      state: "open",
      owner: input.owner.trim() || "elias",
      branch,
      baseBranch,
      sourceMessageLink: input.sourceMessageLink,
      sourceThreadId: input.sourceThreadId,
      ...(input.sourceEventId ? { sourceEventId: input.sourceEventId } : {}),
      ...(input.decisionId ? { decisionId: input.decisionId } : {}),
      ...(input.worktreePath ? { worktreePath: input.worktreePath } : {}),
      ...(input.baseRef ? { baseRef: input.baseRef } : {}),
      executingThreadIds,
      touchedPaths,
      relatedTasks,
      ...(input.bottomGitRoot ? { bottomGitRoot: input.bottomGitRoot } : {}),
      ...(input.testedSha ? { testedSha: input.testedSha } : {}),
      ...(input.includedTaskIds ? { includedTaskIds: input.includedTaskIds } : {}),
      ...(input.excludedTaskReasons ? { excludedTaskReasons: input.excludedTaskReasons } : {}),
      createdAt: input.now,
      updatedAt: input.now,
      diffStats: {
        additions: countLines(requestMd),
        deletions: 0,
        changedFiles: 1,
      },
    };

    const trailers = [
      `Task-Id: ${id}`,
      ...(input.sourceThreadId ? [`Thread-Id: ${input.sourceThreadId}`] : []),
      ...(input.decisionId ? [`Decision-Id: ${input.decisionId}`] : []),
      ...(input.sourceMessageLink ? [`Source-Message: ${input.sourceMessageLink}`] : []),
    ];
    const message = `${input.title}\n\n${trailers.join("\n")}`;

    try {
      const { revisionSha } = commitTopGitFiles({
        root: input.root,
        ref,
        expectedOldSha: null,
        baseSha,
        files: [
          { path: `tasks/${id}/request.md`, content: requestMd },
          { path: `tasks/${id}/task.json`, content: `${JSON.stringify(task, null, 2)}\n` },
        ],
        author: { name: task.owner, email: `${sanitizeSegment(task.owner)}@top-git.local` },
        message,
        date: input.now,
      });
      return {
        task,
        headSha: revisionSha,
        ref,
        verdict: null,
      };
    } catch (error) {
      if (isTopGitRevisionError(error) && attempt < 4) {
        continue;
      }
      throw error;
    }
  }
  throw new TopGitRevisionError({ message: "Failed to allocate a unique Top Git task number." });
}

export function appendTopGitOutcome(input: {
  readonly root: string;
  readonly taskId: string;
  readonly turnId: string;
  readonly authorName: string;
  readonly threadId: string | null;
  readonly status: TopGitOutcomeStatus;
  readonly summary: string;
  readonly sourceMessageLink?: string;
  readonly touchedPaths?: readonly string[];
  readonly testedSha?: string;
  readonly bottomGitRoot?: string;
  readonly now: string;
}): LoadedTopGitTask {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const loaded = loadAllTopGitTasks(input.root).find((item) => item.task.id === input.taskId);
    if (loaded === undefined || loaded.ref === null) {
      throw new TopGitUnavailableError({ message: `Open Top Git task ${input.taskId} not found.` });
    }
    if (loaded.task.state !== "open") {
      throw new TopGitBlockedError({
        message: `Task ${input.taskId} is ${loaded.task.state} and cannot accept outcomes.`,
      });
    }
    const baseSha =
      resolveRef(input.root, `refs/heads/${loaded.task.baseBranch}`) ??
      resolveRef(input.root, defaultBaseRef(input.root)) ??
      EMPTY_TREE_SHA;
    const mergeBase =
      gitOptional(input.root, ["merge-base", baseSha, loaded.headSha])?.trim() || EMPTY_TREE_SHA;

    const safeTurn = sanitizeSegment(input.turnId);
    const outcomePath = `tasks/${input.taskId}/outcomes/${safeTurn}.md`;
    const outcomeMd = renderOutcomeMarkdown({
      authorName: input.authorName,
      threadId: input.threadId,
      turnId: input.turnId,
      status: input.status,
      summary: input.summary,
      ...(input.sourceMessageLink ? { sourceMessageLink: input.sourceMessageLink } : {}),
      ...(input.testedSha ? { testedSha: input.testedSha } : {}),
      ...(input.touchedPaths ? { touchedPaths: input.touchedPaths } : {}),
    });

    const executingThreadIds = dedupeStrings([
      ...loaded.task.executingThreadIds,
      ...(input.threadId ? [input.threadId] : []),
    ]);
    const touchedPaths = dedupeStrings([
      ...loaded.task.touchedPaths,
      ...(input.touchedPaths ?? []),
    ]);
    const autoLinks = computeOverlappingTasks({
      projectLabel: loaded.task.projectLabel,
      touchedPaths,
      existingOpen: readTopGitTaskBranches(input.root),
      excludeTaskId: input.taskId,
    });
    const relatedMap = new Map(loaded.task.relatedTasks.map((rel) => [rel.taskId, rel] as const));
    for (const rel of autoLinks) {
      if (!relatedMap.has(rel.taskId)) relatedMap.set(rel.taskId, rel);
    }

    const priorStats = computeHumanDiffStats(input.root, mergeBase, loaded.headSha, input.taskId);
    const existingOutcome = gitOptional(input.root, ["show", `${loaded.headSha}:${outcomePath}`]);
    const nextStats: TopGitDiffCounts = {
      additions:
        priorStats.additions +
        countLines(outcomeMd) -
        (existingOutcome ? countLines(existingOutcome) : 0),
      deletions: priorStats.deletions,
      changedFiles: priorStats.changedFiles + (existingOutcome === null ? 1 : 0),
    };

    const nextTask: TopGitTaskRecord = {
      ...loaded.task,
      executingThreadIds,
      touchedPaths,
      relatedTasks: [...relatedMap.values()],
      ...(input.testedSha ? { testedSha: input.testedSha } : {}),
      ...(input.bottomGitRoot ? { bottomGitRoot: input.bottomGitRoot } : {}),
      updatedAt: input.now,
      diffStats: nextStats,
    };

    const trailers = [
      `Task-Id: ${input.taskId}`,
      ...(input.threadId ? [`Thread-Id: ${input.threadId}`] : []),
      `Turn-Id: ${input.turnId}`,
      `Outcome-Status: ${input.status}`,
      ...(input.sourceMessageLink ? [`Source-Message: ${input.sourceMessageLink}`] : []),
    ];
    const headline = `${input.authorName}: ${input.status} (${input.turnId})`;
    try {
      const { revisionSha } = commitTopGitFiles({
        root: input.root,
        ref: loaded.ref,
        expectedOldSha: loaded.headSha,
        files: [
          { path: outcomePath, content: outcomeMd },
          {
            path: `tasks/${input.taskId}/task.json`,
            content: `${JSON.stringify(nextTask, null, 2)}\n`,
          },
        ],
        author: {
          name: input.authorName,
          email: `${sanitizeSegment(input.authorName)}@top-git.local`,
        },
        message: `${headline}\n\n${trailers.join("\n")}`,
        date: input.now,
      });
      return {
        task: nextTask,
        headSha: revisionSha,
        ref: loaded.ref,
        verdict: readTopGitVerdicts(input.root)[input.taskId] ?? null,
      };
    } catch (error) {
      if (isTopGitRevisionError(error) && attempt === 0) {
        continue;
      }
      throw error;
    }
  }
  throw new TopGitRevisionError({ message: "The Top Git task changed concurrently." });
}

function isParticipatingThread(task: TopGitTaskRecord, threadId: string): boolean {
  return task.executingThreadIds.includes(threadId) || task.sourceThreadId === threadId;
}

export function isValidVerifierThreadId(threadId: string | null): threadId is string {
  return threadId !== null && threadId.trim().length > 0 && !threadId.startsWith("session:");
}

export function recordTopGitVerdict(input: {
  readonly root: string;
  readonly taskId: string;
  readonly reviewedHeadSha: string;
  readonly status: TopGitTaskVerdict["status"];
  readonly verifierThreadId: string | null;
  readonly verifierActor: string;
  readonly isOwner?: boolean;
  readonly summary: string;
  readonly bottomGitRoot?: string;
  readonly bottomGitSha?: string;
  readonly now: string;
}): TopGitTaskVerdict {
  const loaded = loadAllTopGitTasks(input.root).find((item) => item.task.id === input.taskId);
  if (loaded === undefined || loaded.ref === null) {
    throw new TopGitUnavailableError({ message: `Open Top Git task ${input.taskId} not found.` });
  }
  if (
    (loaded.task.kind === "product-decision" || loaded.task.kind === "release") &&
    input.isOwner !== true
  ) {
    throw new TopGitBlockedError({
      message: "Product decisions and releases require owner review.",
    });
  }
  const effectiveVerifierThreadId =
    input.isOwner === true &&
    (input.verifierThreadId === null || input.verifierThreadId.trim().length === 0)
      ? "owner"
      : input.verifierThreadId;
  if (!isValidVerifierThreadId(effectiveVerifierThreadId)) {
    throw new TopGitBlockedError({
      message: "Neutral verification requires a concrete verifier thread id.",
    });
  }
  if (input.isOwner !== true && isParticipatingThread(loaded.task, effectiveVerifierThreadId)) {
    throw new TopGitBlockedError({
      message: "The executing or originating thread cannot verify its own task.",
    });
  }
  if (input.reviewedHeadSha !== loaded.headSha) {
    throw new TopGitBlockedError({
      message: "The Top Git task changed before the verdict was recorded.",
    });
  }
  if (
    input.isOwner !== true &&
    loaded.verdict !== null &&
    loaded.verdict.reviewedHeadSha === loaded.headSha &&
    loaded.verdict.verifierThreadId === "owner"
  ) {
    throw new TopGitBlockedError({
      message: "A non-owner review cannot overwrite an existing owner verdict for this revision.",
    });
  }
  const verdict: TopGitTaskVerdict = {
    taskId: input.taskId,
    reviewedHeadSha: input.reviewedHeadSha,
    status: input.status,
    verifierThreadId: effectiveVerifierThreadId,
    verifierActor:
      input.verifierActor.trim() || (input.isOwner === true ? "elias" : "neutral-judge"),
    summary: input.summary.trim() || input.status,
    ...(input.bottomGitRoot ? { bottomGitRoot: input.bottomGitRoot } : {}),
    ...(input.bottomGitSha ? { bottomGitSha: input.bottomGitSha } : {}),
    recordedAt: input.now,
  };
  writeTopGitVerdict(input.root, verdict);
  return verdict;
}

export function mergeTopGitTask(input: {
  readonly root: string;
  readonly taskId: string;
  readonly expectedHeadSha: string;
  readonly callerThreadId: string | null;
  readonly approver: string;
  readonly isOwner: boolean;
  readonly now: string;
}): LoadedTopGitTask & { readonly mergeSha: string } {
  const loaded = loadAllTopGitTasks(input.root).find((item) => item.task.id === input.taskId);
  if (loaded === undefined || loaded.ref === null) {
    throw new TopGitUnavailableError({ message: `Open Top Git task ${input.taskId} not found.` });
  }
  if (loaded.task.state !== "open") {
    throw new TopGitBlockedError({ message: `Task ${input.taskId} is not open.` });
  }
  if (input.expectedHeadSha !== loaded.headSha) {
    throw new TopGitBlockedError({ message: "The Top Git record changed." });
  }
  if (!input.isOwner && !isValidVerifierThreadId(input.callerThreadId)) {
    throw new TopGitBlockedError({
      message: "Non-owner merges require a concrete caller thread id.",
    });
  }
  if (
    !input.isOwner &&
    input.callerThreadId !== null &&
    isParticipatingThread(loaded.task, input.callerThreadId)
  ) {
    throw new TopGitBlockedError({
      message: "The executing or originating thread cannot merge its own task.",
    });
  }
  const requiresOwner = loaded.task.kind === "product-decision" || loaded.task.kind === "release";
  if (requiresOwner && !input.isOwner) {
    throw new TopGitBlockedError({
      message: "Product decisions and releases require owner approval.",
    });
  }
  if (loaded.task.kind === "technical") {
    const verdict = loaded.verdict;
    if (
      verdict === null ||
      verdict.status !== "success" ||
      verdict.reviewedHeadSha !== loaded.headSha
    ) {
      throw new TopGitBlockedError({
        message: "Required neutral verification has not passed for the current revision.",
      });
    }
    if (
      !isValidVerifierThreadId(verdict.verifierThreadId) ||
      (verdict.verifierThreadId !== "owner" &&
        isParticipatingThread(loaded.task, verdict.verifierThreadId))
    ) {
      throw new TopGitBlockedError({
        message: "Verification must come from a neutral thread.",
      });
    }
  }
  if (loaded.task.kind === "release") {
    if (!loaded.task.testedSha || loaded.task.testedSha.trim().length === 0) {
      throw new TopGitBlockedError({
        message: "Release PR requires a pinned Bottom Git testedSha.",
      });
    }
    const allTasks = loadAllTopGitTasks(input.root);
    const excludedIds = new Set(
      (loaded.task.excludedTaskReasons ?? [])
        .filter((item) => item.reason.trim().length > 0)
        .map((item) => item.taskId),
    );
    for (const includedId of loaded.task.includedTaskIds ?? []) {
      if (excludedIds.has(includedId)) continue;
      const dep = allTasks.find((item) => item.task.id === includedId);
      if (dep === undefined || dep.task.state !== "merged") {
        throw new TopGitBlockedError({
          message: `Included task ${includedId} is not merged yet.`,
        });
      }
    }
  }

  const baseRef = `refs/heads/${loaded.task.baseBranch}`;
  const expectedBaseSha = resolveRef(input.root, baseRef);
  if (expectedBaseSha === null) {
    throw new TopGitUnavailableError({
      message: `Base branch ${loaded.task.baseBranch} not found.`,
    });
  }
  const mergeBase =
    gitOptional(input.root, ["merge-base", expectedBaseSha, loaded.headSha])?.trim() ||
    expectedBaseSha;
  const diffStats = computeHumanDiffStats(input.root, mergeBase, loaded.headSha, input.taskId);

  const mergedTask: TopGitTaskRecord = {
    ...loaded.task,
    state: "merged",
    updatedAt: input.now,
    diffStats,
    frozenComparison: {
      baseSha: mergeBase,
      headSha: loaded.headSha,
    },
    approval: {
      approver: input.approver,
      approverThreadId: input.callerThreadId,
      approvedAt: input.now,
      ...(loaded.task.testedSha ? { testedSha: loaded.task.testedSha } : {}),
    },
  };

  const merged = mergeTopGitBranch({
    root: input.root,
    baseRef,
    expectedBaseSha,
    taskSha: loaded.headSha,
    deleteRef: { ref: loaded.ref, expectedSha: loaded.headSha },
    author: {
      name: input.approver,
      email: `${sanitizeSegment(input.approver)}@top-git.local`,
    },
    message: `Merge ${loaded.task.branch}: ${loaded.task.title}\n\nTask-Id: ${loaded.task.id}\nApprover: ${input.approver}${
      input.callerThreadId ? `\nApprover-Thread: ${input.callerThreadId}` : ""
    }${loaded.task.testedSha ? `\nTested-Sha: ${loaded.task.testedSha}` : ""}`,
    extraFiles: [
      {
        path: `tasks/${loaded.task.id}/task.json`,
        content: `${JSON.stringify(mergedTask, null, 2)}\n`,
      },
    ],
    date: input.now,
  });

  if (merged.status === "conflict") {
    throw new TopGitBlockedError({ message: `Top Git merge conflict: ${merged.detail}` });
  }

  return {
    task: mergedTask,
    headSha: merged.headSha,
    ref: null,
    verdict: loaded.verdict,
    mergeSha: merged.mergeSha,
  };
}

export function setTopGitTaskState(input: {
  readonly root: string;
  readonly taskId: string;
  readonly state: "open" | "closed";
  readonly expectedHeadSha?: string;
  readonly now: string;
}): LoadedTopGitTask {
  const loaded = loadAllTopGitTasks(input.root).find((item) => item.task.id === input.taskId);
  if (loaded === undefined || loaded.ref === null) {
    throw new TopGitUnavailableError({ message: `Top Git task ${input.taskId} not found.` });
  }
  if (input.expectedHeadSha !== undefined && input.expectedHeadSha !== loaded.headSha) {
    throw new TopGitBlockedError({ message: "The Top Git record changed." });
  }
  const nextTask: TopGitTaskRecord = {
    ...loaded.task,
    state: input.state,
    updatedAt: input.now,
  };
  const { revisionSha } = commitTopGitFiles({
    root: input.root,
    ref: loaded.ref,
    expectedOldSha: loaded.headSha,
    files: [
      {
        path: `tasks/${loaded.task.id}/task.json`,
        content: `${JSON.stringify(nextTask, null, 2)}\n`,
      },
    ],
    message: `${input.state === "closed" ? "Close" : "Reopen"} ${loaded.task.id}`,
    date: input.now,
  });
  return {
    task: nextTask,
    headSha: revisionSha,
    ref: loaded.ref,
    verdict: loaded.verdict,
  };
}

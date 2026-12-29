// oxlint-disable effecttsgo/node-builtin-import -- local Top Git thread graph store and builder.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

import * as Schema from "effect/Schema";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  TopGitGraphOperationError,
  type ThreadGraphEdgeKind,
  type TopGitGraphSnapshot,
  type TopGitGraphTaskNode,
  type TopGitHiddenLinkSuggestion,
  type TopGitThreadEdge,
  type TopGitThreadNode,
} from "@t3tools/contracts/topGitGraph";

import type { TopGitThreadEdgeRecord } from "./records.ts";
import {
  commitTopGitFiles,
  defaultBaseRef,
  ensureTopGitRepository,
  readTopGitHead,
  resolveRef,
  TopGitRevisionError,
} from "./topGitRepository.ts";
import { deriveConciseTopGitTitle, loadAllTopGitTasks } from "./topGitTasks.ts";

const isTopGitRevisionError = Schema.is(TopGitRevisionError);
const SAFE_EDGE_ID_RE = /^[A-Za-z0-9._-]+$/;
const DEFAULT_BRANCH_NAMES = new Set(["main", "master", "develop", "dev", "trunk"]);
const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "into",
  "when",
  "then",
  "thread",
  "task",
  "fix",
  "add",
  "update",
  "על",
  "את",
  "של",
  "עם",
  "זה",
  "לא",
  "גם",
  "או",
  "כל",
  "אבל",
  "כמו",
  "רק",
  "יותר",
]);

export interface TopGitGraphThreadInput {
  readonly id: string;
  readonly projectId: string;
  readonly projectTitle: string;
  readonly title: string;
  readonly summary: string | null;
  readonly status: string;
  readonly model: string | null;
  readonly tags: readonly string[];
  readonly archived: boolean;
  readonly parentThreadId: string | null;
  readonly forkedFromThreadId?: string | null;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly baseRef?: string | null;
  readonly commitSha?: string | null;
  readonly prUrl: string | null;
  readonly updatedAt: string;
}

function deterministicEdgeId(
  sourceThreadId: string,
  targetThreadId: string,
  kind: ThreadGraphEdgeKind,
): string {
  const pair =
    kind === "related_to"
      ? [sourceThreadId, targetThreadId].toSorted().join("|")
      : `${sourceThreadId}->${targetThreadId}`;
  const digest = NodeCrypto.createHash("sha256")
    .update(`${kind}:${pair}`)
    .digest("hex")
    .slice(0, 12);
  return `edge-${digest}`;
}

export function readTopGitThreadEdges(root: string): readonly TopGitThreadEdgeRecord[] {
  const trimmed = root.trim();
  if (trimmed.length === 0 || !NodeFS.existsSync(trimmed)) {
    return [];
  }
  return readTopGitHead(trimmed).graphEdges;
}

function edgePath(edgeId: string): string {
  return `graph/edges/${edgeId}.json`;
}

function toContractEdge(record: TopGitThreadEdgeRecord): TopGitThreadEdge {
  return {
    id: record.id,
    sourceThreadId: ThreadId.make(record.sourceThreadId),
    targetThreadId: ThreadId.make(record.targetThreadId),
    kind: record.kind,
    layer: "semantic",
    reason: record.reason ?? null,
    ...(record.decisionId ? { decisionId: record.decisionId } : {}),
    ...(record.confidence !== undefined ? { confidence: record.confidence } : {}),
    explicit: true,
    createdAt: record.createdAt,
  };
}

/**
 * Atomically writes an explicit typed thread edge into `graph/edges/<edgeId>.json` on the Top Git
 * base branch via Git plumbing. Idempotent for identical `(source, target, kind)`.
 */
export function linkTopGitThreads(input: {
  readonly root: string;
  readonly sourceThreadId: string;
  readonly targetThreadId: string;
  readonly kind: ThreadGraphEdgeKind;
  readonly reason?: string;
  readonly decisionId?: string;
  readonly confidence?: number;
  readonly now: string;
}): TopGitThreadEdge {
  const sourceThreadId = input.sourceThreadId.trim();
  const targetThreadId = input.targetThreadId.trim();
  if (sourceThreadId.length === 0 || targetThreadId.length === 0) {
    throw new TopGitGraphOperationError({
      message: "Both source and target thread IDs are required.",
    });
  }
  if (sourceThreadId === targetThreadId) {
    throw new TopGitGraphOperationError({ message: "A thread cannot be linked to itself." });
  }
  ensureTopGitRepository(input.root);
  const id = deterministicEdgeId(sourceThreadId, targetThreadId, input.kind);
  const record: TopGitThreadEdgeRecord = {
    id,
    sourceThreadId,
    targetThreadId,
    kind: input.kind,
    ...(input.reason && input.reason.trim().length > 0 ? { reason: input.reason.trim() } : {}),
    ...(input.decisionId && input.decisionId.trim().length > 0
      ? { decisionId: input.decisionId.trim() }
      : {}),
    ...(input.confidence !== undefined && Number.isFinite(input.confidence)
      ? { confidence: input.confidence }
      : {}),
    createdAt: input.now,
  };

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const baseRef = defaultBaseRef(input.root);
    const currentSha = resolveRef(input.root, baseRef);
    try {
      commitTopGitFiles({
        root: input.root,
        ref: baseRef,
        expectedOldSha: currentSha,
        files: [
          {
            path: edgePath(id),
            content: `${JSON.stringify(record, null, 2)}\n`,
          },
        ],
        message: `Link threads (${input.kind}): ${sourceThreadId} -> ${targetThreadId}`,
        date: input.now,
      });
      return toContractEdge(record);
    } catch (error) {
      if (!isTopGitRevisionError(error) || attempt === 2) {
        throw new TopGitGraphOperationError({
          message: error instanceof Error ? error.message : "Failed to persist thread link.",
        });
      }
    }
  }
  return toContractEdge(record);
}

/**
 * Atomically removes an explicit thread edge from `graph/edges/<edgeId>.json`.
 */
export function unlinkTopGitThreads(input: {
  readonly root: string;
  readonly edgeId: string;
  readonly now: string;
}): { readonly removed: boolean } {
  const edgeId = input.edgeId.trim();
  if (!SAFE_EDGE_ID_RE.test(edgeId)) {
    throw new TopGitGraphOperationError({ message: "Invalid thread edge ID." });
  }
  const trimmedRoot = input.root.trim();
  if (trimmedRoot.length === 0 || !NodeFS.existsSync(trimmedRoot)) {
    return { removed: false };
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const head = readTopGitHead(trimmedRoot);
    const exists = head.graphEdges.some((edge) => edge.id === edgeId);
    if (!exists || head.revisionSha.length === 0) {
      return { removed: false };
    }
    try {
      commitTopGitFiles({
        root: trimmedRoot,
        ref: head.baseRef,
        expectedOldSha: head.revisionSha,
        files: [],
        deletedPaths: [edgePath(edgeId)],
        message: `Unlink thread edge ${edgeId}`,
        date: input.now,
      });
      return { removed: true };
    } catch (error) {
      if (!isTopGitRevisionError(error) || attempt === 2) {
        throw new TopGitGraphOperationError({
          message: error instanceof Error ? error.message : "Failed to remove thread link.",
        });
      }
    }
  }
  return { removed: false };
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function tokenize(text: string): ReadonlySet<string> {
  const cleaned = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, " ")
    .split(/\s+/)
    .filter((token) => token.length >= 3 && !STOP_WORDS.has(token));
  return new Set(cleaned);
}

function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) {
    if (b.has(token)) shared += 1;
  }
  if (shared === 0) return 0;
  return shared / (a.size + b.size - shared);
}

function dedupeStrings(values: readonly string[]): string[] {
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

/** Builds the multi-layer Top Git thread graph snapshot and ranked hidden-link suggestions. */
export function buildTopGitThreadGraph(input: {
  readonly root: string;
  readonly threads: readonly TopGitGraphThreadInput[];
  readonly excludedThreadIds?: ReadonlySet<string>;
  readonly projectFilterActive?: boolean;
  readonly knownOnly?: boolean;
  readonly now: string;
}): TopGitGraphSnapshot {
  const excludedThreadIds = input.excludedThreadIds ?? new Set<string>();
  const projectFilterActive = input.projectFilterActive === true;
  const knownOnly = input.knownOnly === true;
  const hasRoot = input.root.trim().length > 0 && NodeFS.existsSync(input.root.trim());
  const loadedTasks = hasRoot ? loadAllTopGitTasks(input.root) : [];
  const explicitRecords = hasRoot ? readTopGitThreadEdges(input.root) : [];

  const taskNodes: TopGitGraphTaskNode[] = loadedTasks.map(({ task }) => {
    const conciseTitle = deriveConciseTopGitTitle(task.title, task.conciseTitle);
    return {
      id: task.id,
      number: task.number,
      title: task.title,
      ...(conciseTitle ? { conciseTitle } : {}),
      projectLabel: task.projectLabel,
      kind: task.kind,
      state: task.state,
      branch: task.branch,
      baseBranch: task.baseBranch,
      ...(task.decisionId ? { decisionId: task.decisionId } : {}),
      sourceThreadId: task.sourceThreadId ? ThreadId.make(task.sourceThreadId) : null,
      executingThreadIds: task.executingThreadIds.map((id) => ThreadId.make(id)),
      touchedPaths: [...task.touchedPaths],
      updatedAt: task.updatedAt,
    };
  });

  // Index tasks and touched paths per threadId.
  const tasksByThread = new Map<string, TopGitGraphTaskNode[]>();
  for (const task of taskNodes) {
    const threadIds = dedupeStrings([
      ...(task.sourceThreadId ? [task.sourceThreadId] : []),
      ...task.executingThreadIds,
    ]);
    for (const threadId of threadIds) {
      const list = tasksByThread.get(threadId) ?? [];
      list.push(task);
      tasksByThread.set(threadId, list);
    }
  }

  const nodeMap = new Map<string, TopGitThreadNode>();
  for (const thread of input.threads) {
    const linkedTasks = tasksByThread.get(thread.id) ?? [];
    const touchedPaths = dedupeStrings(linkedTasks.flatMap((t) => t.touchedPaths));
    const primaryTask = linkedTasks[0];
    const parentId = thread.parentThreadId ?? thread.forkedFromThreadId ?? null;
    nodeMap.set(thread.id, {
      id: ThreadId.make(thread.id),
      projectId: ProjectId.make(thread.projectId),
      projectTitle: thread.projectTitle,
      title: thread.title.trim().length > 0 ? thread.title : thread.id,
      summary: thread.summary,
      status: thread.status,
      model: thread.model,
      tags: [...thread.tags],
      archived: thread.archived,
      parentThreadId: parentId ? ThreadId.make(parentId) : null,
      branch: thread.branch ?? primaryTask?.branch ?? null,
      worktreePath: thread.worktreePath,
      baseRef: thread.baseRef ?? primaryTask?.baseBranch ?? null,
      commitSha: thread.commitSha ?? null,
      prUrl: thread.prUrl,
      taskIds: linkedTasks.map((t) => t.id),
      touchedPaths,
      updatedAt: thread.updatedAt,
    });
  }

  // Ensure endpoints of explicit edges always have a node so persisted links never disappear.
  const ensureStubNode = (threadId: string) => {
    if (nodeMap.has(threadId)) return;
    const linkedTasks = tasksByThread.get(threadId) ?? [];
    const primaryTask = linkedTasks[0];
    nodeMap.set(threadId, {
      id: ThreadId.make(threadId),
      projectId: ProjectId.make("top-git"),
      projectTitle: primaryTask?.projectLabel ?? "External",
      title: primaryTask?.title ?? threadId,
      summary: null,
      status: "idle",
      model: null,
      tags: [],
      archived: false,
      parentThreadId: null,
      branch: primaryTask?.branch ?? null,
      worktreePath: null,
      baseRef: primaryTask?.baseBranch ?? null,
      commitSha: null,
      prUrl: null,
      taskIds: linkedTasks.map((t) => t.id),
      touchedPaths: dedupeStrings(linkedTasks.flatMap((t) => t.touchedPaths)),
      updatedAt: primaryTask?.updatedAt ?? input.now,
    });
  };

  const edges: TopGitThreadEdge[] = [];
  const semanticPairs = new Set<string>();
  const seenDerived = new Set<string>();

  for (const record of explicitRecords) {
    if (record.sourceThreadId === record.targetThreadId) continue;
    if (
      excludedThreadIds.has(record.sourceThreadId) ||
      excludedThreadIds.has(record.targetThreadId)
    ) {
      continue;
    }
    if (
      (projectFilterActive || knownOnly) &&
      (!nodeMap.has(record.sourceThreadId) || !nodeMap.has(record.targetThreadId))
    ) {
      continue;
    }
    ensureStubNode(record.sourceThreadId);
    ensureStubNode(record.targetThreadId);
    edges.push(toContractEdge(record));
    semanticPairs.add(pairKey(record.sourceThreadId, record.targetThreadId));
  }

  // Subagent & fork lineage layer.
  for (const thread of input.threads) {
    const parentId = thread.parentThreadId ?? thread.forkedFromThreadId ?? null;
    if (!parentId || parentId === thread.id || !nodeMap.has(parentId)) continue;
    const isFork = thread.forkedFromThreadId === parentId && thread.parentThreadId !== parentId;
    const kind: ThreadGraphEdgeKind = isFork ? "split_from" : "related_to";
    const edgeId = `subagent:${parentId}->${thread.id}`;
    if (seenDerived.has(edgeId)) continue;
    seenDerived.add(edgeId);
    edges.push({
      id: edgeId,
      sourceThreadId: ThreadId.make(thread.id),
      targetThreadId: ThreadId.make(parentId),
      kind,
      layer: "subagents",
      reason: isFork ? "Forked from parent thread" : "Delegated subagent thread",
      explicit: false,
      createdAt: thread.updatedAt,
    });
  }

  const nodes = [...nodeMap.values()];

  // Git overlap layer: connect threads sharing a Top Git task, non-default branch, or touched paths.
  const addGitEdge = (a: TopGitThreadNode, b: TopGitThreadNode, reason: string) => {
    const key = `git:${pairKey(a.id, b.id)}`;
    if (seenDerived.has(key)) return;
    seenDerived.add(key);
    edges.push({
      id: key,
      sourceThreadId: a.id,
      targetThreadId: b.id,
      kind: "related_to",
      layer: "git",
      reason,
      explicit: false,
      createdAt: a.updatedAt > b.updatedAt ? a.updatedAt : b.updatedAt,
    });
  };

  const suggestions: TopGitHiddenLinkSuggestion[] = [];
  const tokenCache = new Map<string, ReadonlySet<string>>();
  for (const node of nodes) {
    tokenCache.set(node.id, tokenize(`${node.title} ${node.summary ?? ""} ${node.tags.join(" ")}`));
  }

  // Cap pairwise scan to the most recently updated 200 nodes to keep graph builds O(N^2) fast.
  const scanNodes = nodes.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 200);

  for (let i = 0; i < scanNodes.length; i += 1) {
    const a = scanNodes[i]!;
    const aPaths = new Set(a.touchedPaths.map((p) => p.replaceAll("\\", "/").toLowerCase()));
    const aTasks = new Set(a.taskIds);
    const aBranch = a.branch?.trim().toLowerCase() ?? "";
    const aNonDefaultBranch = aBranch.length > 0 && !DEFAULT_BRANCH_NAMES.has(aBranch);

    for (let j = i + 1; j < scanNodes.length; j += 1) {
      const b = scanNodes[j]!;
      const pKey = pairKey(a.id, b.id);
      const sameProject = a.projectId === b.projectId;
      const sharedTask = b.taskIds.find((taskId) => aTasks.has(taskId));
      const sharedPaths = sameProject
        ? b.touchedPaths.filter((p) => aPaths.has(p.replaceAll("\\", "/").toLowerCase()))
        : [];
      const bBranch = b.branch?.trim().toLowerCase() ?? "";
      const sharedBranch = sameProject && aNonDefaultBranch && bBranch === aBranch;

      if (sharedTask !== undefined) {
        addGitEdge(a, b, `Shared Top Git task ${sharedTask}`);
      } else if (sharedPaths.length > 0) {
        addGitEdge(a, b, `Touches ${sharedPaths.slice(0, 3).join(", ")}`);
      } else if (sharedBranch) {
        addGitEdge(a, b, `Same branch (${a.branch})`);
      }

      if (semanticPairs.has(pKey)) continue;
      if (a.parentThreadId === b.id || b.parentThreadId === a.id) continue;

      if (sharedPaths.length > 0) {
        suggestions.push({
          sourceThreadId: a.id,
          targetThreadId: b.id,
          suggestedKind: "related_to",
          reason: `Both touch ${sharedPaths.slice(0, 2).join(", ")}`,
          score: Math.min(0.98, 0.85 + sharedPaths.length * 0.03),
          sharedPaths: sharedPaths.slice(0, 5),
        });
        continue;
      }

      if (sharedBranch || (a.worktreePath !== null && a.worktreePath === b.worktreePath)) {
        suggestions.push({
          sourceThreadId: a.id,
          targetThreadId: b.id,
          suggestedKind: "related_to",
          reason: sharedBranch
            ? `Active on the same branch (${a.branch})`
            : "Sharing the same worktree",
          score: 0.82,
          sharedPaths: [],
        });
        continue;
      }

      const sim = jaccard(tokenCache.get(a.id) ?? new Set(), tokenCache.get(b.id) ?? new Set());
      const weighted = sameProject ? sim + 0.12 : sim;
      if (sim >= 0.22 && weighted >= 0.34) {
        suggestions.push({
          sourceThreadId: a.id,
          targetThreadId: b.id,
          suggestedKind: "related_to",
          reason: sameProject ? `Similar topic in ${a.projectTitle}` : "Overlapping topic keywords",
          score: Math.min(0.8, Number(weighted.toFixed(2))),
          sharedPaths: [],
        });
      }
    }
  }

  suggestions.sort((a, b) => b.score - a.score);

  const filteredTasks = taskNodes.filter((task) => {
    const linkedIds = dedupeStrings([
      ...(task.sourceThreadId ? [task.sourceThreadId] : []),
      ...task.executingThreadIds,
    ]);
    if (projectFilterActive) {
      return linkedIds.some((threadId) => nodeMap.has(threadId));
    }
    if (knownOnly && linkedIds.length > 0 && !linkedIds.some((threadId) => nodeMap.has(threadId))) {
      return false;
    }
    if (linkedIds.length > 0 && linkedIds.every((threadId) => excludedThreadIds.has(threadId))) {
      return false;
    }
    return true;
  });

  return {
    nodes,
    tasks: filteredTasks,
    edges,
    suggestions: suggestions.slice(0, 25),
    generatedAt: input.now,
  };
}

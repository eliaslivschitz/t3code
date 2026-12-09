import {
  buildWorkItemSections,
  type WorkItemTreeNode,
} from "@t3tools/client-runtime/state/work-item-tree";
import type {
  EnvironmentId,
  ProjectId,
  ThreadId,
  WorkItemHome,
  WorkItemStatus,
  WorkItemSummary,
  WorkItemVerification,
  WorkItemVerificationGap,
  WorkItemVerificationVerdict,
} from "@t3tools/contracts";

export type WorkItemFilter = "open" | "all" | "done";

export interface WorkItemsProjectRef {
  readonly id: ProjectId;
  readonly title: string;
}

export interface WorkItemsThreadRef {
  readonly id: ThreadId;
  readonly title: string;
  readonly projectId: ProjectId | null;
  /** The thread has an active run right now. */
  readonly running?: boolean | undefined;
}

/** The thread an in-progress task is being worked on in, when the client knows that thread. */
export interface WorkItemWorkingThread {
  readonly id: ThreadId;
  readonly title: string;
  readonly running: boolean;
}

export type WorkItemReviewState =
  | { readonly kind: "awaiting_confirmation" }
  | { readonly kind: "judge_rejected"; readonly gap: WorkItemVerificationGap | null }
  | null;

export interface WorkItemsDetailState {
  readonly verifications: ReadonlyArray<WorkItemVerification>;
  readonly isPending: boolean;
  readonly error: string | null;
}

export interface WorkItemsEnvironmentInput {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly canWrite: boolean;
  readonly items: ReadonlyArray<WorkItemSummary>;
  readonly projects: ReadonlyArray<WorkItemsProjectRef>;
  readonly threads: ReadonlyArray<WorkItemsThreadRef>;
}

export interface WorkItemsTreeRow {
  readonly environmentId: EnvironmentId;
  readonly item: WorkItemSummary;
  readonly canWrite: boolean;
  readonly isClosed: boolean;
  readonly dimmedContext: boolean;
  readonly workingThread: WorkItemWorkingThread | null;
  readonly review: WorkItemReviewState;
  readonly children: ReadonlyArray<WorkItemsTreeRow>;
}

export interface WorkItemsSectionView {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string | null;
  readonly home: WorkItemHome;
  readonly label: string;
  readonly projectBadge: string | null;
  readonly openCount: number;
  readonly totalCount: number;
  readonly roots: ReadonlyArray<WorkItemsTreeRow>;
}

export interface WorkItemsBoardModel {
  readonly sections: ReadonlyArray<WorkItemsSectionView>;
  readonly counts: {
    readonly open: number;
    readonly done: number;
    readonly all: number;
    readonly toConfirm: number;
  };
}

export function isClosedStatus(status: WorkItemStatus): boolean {
  return status === "done" || status === "canceled";
}

export function nextToggleStatus(status: WorkItemStatus): WorkItemStatus {
  return isClosedStatus(status) ? "todo" : "done";
}

/** The judge could not settle an in-progress task's completion claim, or found it not done. */
export function workItemReviewState(
  item: Pick<WorkItemSummary, "status" | "review">,
): WorkItemReviewState {
  if (item.status !== "in_progress" || item.review === null) return null;
  if (item.review.verdict === "needs_owner") return { kind: "awaiting_confirmation" };
  if (item.review.verdict === "rejected") return { kind: "judge_rejected", gap: item.review.gap };
  return null;
}

export function isAwaitingConfirmation(item: Pick<WorkItemSummary, "status" | "review">): boolean {
  return workItemReviewState(item)?.kind === "awaiting_confirmation";
}

const GAP_LABELS: Record<WorkItemVerificationGap, string> = {
  partial: "partial",
  no_evidence: "no evidence",
  unrelated: "unrelated",
};

export function verificationGapLabel(gap: WorkItemVerificationGap): string {
  return GAP_LABELS[gap];
}

export function judgeRejectedLabel(gap: WorkItemVerificationGap | null): string {
  return gap === null ? "Judge: not done" : `Judge: not done (${GAP_LABELS[gap]})`;
}

const VERDICT_LABELS: Record<WorkItemVerificationVerdict, string> = {
  accepted: "Accepted",
  rejected: "Not done",
  needs_owner: "Needs your confirmation",
};

export function verificationVerdictLabel(verdict: WorkItemVerificationVerdict): string {
  return VERDICT_LABELS[verdict];
}

/** Judge probability (0–1) that the task is done, as a whole percent. */
export function formatVerificationProbability(probability: number | null): string | null {
  if (probability === null || !Number.isFinite(probability)) return null;
  return `${Math.round(Math.min(1, Math.max(0, probability)) * 100)}%`;
}

export function workingThreadStateLabel(running: boolean): string {
  return running ? "Running" : "Stopped";
}

export function resolveWorkingThread(
  item: Pick<WorkItemSummary, "status" | "activeThreadId">,
  findThread: (id: ThreadId) => WorkItemsThreadRef | undefined,
): WorkItemWorkingThread | null {
  if (item.status !== "in_progress" || item.activeThreadId === null) return null;
  const thread = findThread(item.activeThreadId);
  if (thread === undefined) return null;
  return {
    id: thread.id,
    title: thread.title.trim() || "Untitled thread",
    running: thread.running === true,
  };
}

/** Trigger status for a thread's Task control, such as "2 open · 1 to confirm". */
export function formatTaskControlStatus(
  items: ReadonlyArray<Pick<WorkItemSummary, "status" | "review">>,
): string | null {
  let open = 0;
  let toConfirm = 0;
  for (const item of items) {
    if (isClosedStatus(item.status)) continue;
    open += 1;
    if (isAwaitingConfirmation(item)) toConfirm += 1;
  }
  if (open === 0) return null;
  return toConfirm > 0 ? `${open} open · ${toConfirm} to confirm` : `${open} open`;
}

function matchesFilter(status: WorkItemStatus, filter: WorkItemFilter): boolean {
  if (filter === "all") return true;
  const closed = isClosedStatus(status);
  return filter === "done" ? closed : !closed;
}

function filterTreeNodes(
  nodes: ReadonlyArray<WorkItemTreeNode>,
  environmentId: EnvironmentId,
  canWrite: boolean,
  filter: WorkItemFilter,
  findThread: (id: ThreadId) => WorkItemsThreadRef | undefined,
): ReadonlyArray<WorkItemsTreeRow> {
  const result: Array<WorkItemsTreeRow> = [];
  for (const node of nodes) {
    const filteredChildren = filterTreeNodes(
      node.children,
      environmentId,
      canWrite,
      filter,
      findThread,
    );
    const selfMatches = matchesFilter(node.item.status, filter);
    if (!selfMatches && filteredChildren.length === 0) continue;
    result.push({
      environmentId,
      item: node.item,
      canWrite,
      isClosed: isClosedStatus(node.item.status),
      dimmedContext: !selfMatches,
      workingThread: resolveWorkingThread(node.item, findThread),
      review: workItemReviewState(node.item),
      children: filteredChildren,
    });
  }
  return result;
}

function countTreeNodes(nodes: ReadonlyArray<WorkItemTreeNode>): {
  readonly open: number;
  readonly total: number;
} {
  let open = 0;
  let total = 0;
  for (const node of nodes) {
    total += 1;
    if (!isClosedStatus(node.item.status)) open += 1;
    const sub = countTreeNodes(node.children);
    open += sub.open;
    total += sub.total;
  }
  return { open, total };
}

function sectionHomeKey(home: WorkItemHome): string {
  switch (home._tag) {
    case "environment":
      return "environment";
    case "project":
      return `project:${home.projectId}`;
    case "thread":
      return `thread:${home.threadId}`;
  }
}

export function buildWorkItemsBoard(
  environments: ReadonlyArray<WorkItemsEnvironmentInput>,
  filter: WorkItemFilter,
): WorkItemsBoardModel {
  const showEnvironmentLabel = environments.length > 1;

  const sections: Array<WorkItemsSectionView> = [];
  let openCount = 0;
  let doneCount = 0;
  let toConfirmCount = 0;

  for (const env of environments) {
    const projectTitleById = new Map<ProjectId, string>();
    for (const project of env.projects) {
      projectTitleById.set(project.id, project.title.trim() || project.id);
    }
    const threadById = new Map<ThreadId, WorkItemsThreadRef>();
    for (const thread of env.threads) {
      threadById.set(thread.id, thread);
    }

    for (const item of env.items) {
      if (isClosedStatus(item.status)) {
        doneCount += 1;
      } else {
        openCount += 1;
        if (isAwaitingConfirmation(item)) toConfirmCount += 1;
      }
    }
    const findThread = (id: ThreadId) => threadById.get(id);

    const rawSections = buildWorkItemSections(env.items, {
      projectOrder: env.projects.map((project) => project.id),
      threadOrder: env.threads.map((thread) => thread.id),
    });

    for (const section of rawSections) {
      const filteredRoots = filterTreeNodes(
        section.roots,
        env.environmentId,
        env.canWrite,
        filter,
        findThread,
      );
      if (filteredRoots.length === 0) continue;
      const counts = countTreeNodes(section.roots);
      let label = "General";
      let projectBadge: string | null = null;
      if (section.home._tag === "project") {
        label = projectTitleById.get(section.home.projectId) ?? section.home.projectId;
      } else if (section.home._tag === "thread") {
        const thread = threadById.get(section.home.threadId);
        label = thread?.title.trim() || "Thread";
        const ownerProjectId = section.resolvedProjectId ?? thread?.projectId ?? null;
        if (ownerProjectId !== null) {
          projectBadge = projectTitleById.get(ownerProjectId) ?? null;
        }
      }
      sections.push({
        key: `${env.environmentId}::${sectionHomeKey(section.home)}`,
        environmentId: env.environmentId,
        environmentLabel: showEnvironmentLabel ? env.environmentLabel : null,
        home: section.home,
        label,
        projectBadge,
        openCount: counts.open,
        totalCount: counts.total,
        roots: filteredRoots,
      });
    }
  }

  return {
    sections,
    counts: {
      open: openCount,
      done: doneCount,
      all: openCount + doneCount,
      toConfirm: toConfirmCount,
    },
  };
}

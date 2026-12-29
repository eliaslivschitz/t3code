import {
  beadSettledState,
  type BeadsBranchLink,
  type BeadsBranchState,
  type BeadsProjectTasks,
  type BeadsTask,
} from "@t3tools/contracts/beads";
import type { ProjectTaskLabels } from "@t3tools/shared/projectTasksCopy";

export const PROJECT_WORK_VIEWS = ["topics", "tasks"] as const;
/** A project page lists its work by topic (threads) or by task (Beads issues). */
export type ProjectWorkView = (typeof PROJECT_WORK_VIEWS)[number];

/** What the owner asked to change about one task's link to one branch. */
export type BranchActionRequest =
  | {
      readonly action: "abandon";
      readonly issueId: string;
      readonly branch: string;
      readonly reason: string;
    }
  | { readonly action: "restore"; readonly issueId: string; readonly branch: string };

/** Not closed; closed with a linked branch still open; closed lately with every branch settled. */
export type TaskLane = "open" | "waiting" | "done";

export interface TaskBranch {
  readonly branch: string;
  /** This task's link to the branch: abandoning is per task, so tasks sharing it can differ. */
  readonly state: BeadsBranchState;
  readonly abandonReason: string | null;
  /** The other tasks linked to this branch. */
  readonly sharedWith: ReadonlyArray<string>;
  /** Of those, the ones whose link is still open, so the branch holds them too. */
  readonly alsoWaiting: ReadonlyArray<string>;
}

export interface TaskBranchCounts {
  readonly linked: number;
  readonly merged: number;
  readonly open: number;
  readonly gone: number;
  readonly abandoned: number;
}

export interface TaskRow {
  readonly task: BeadsTask;
  readonly lane: TaskLane;
  readonly branches: ReadonlyArray<TaskBranch>;
  readonly counts: TaskBranchCounts;
}

export interface TaskBoard {
  readonly open: ReadonlyArray<TaskRow>;
  readonly waiting: ReadonlyArray<TaskRow>;
  readonly done: ReadonlyArray<TaskRow>;
}

/**
 * The project's tasks by lane, in the order the server listed them. A branch linked to more than
 * one task is shared, counting links to tasks that were not listed. A closed task's lane needs its
 * branches, so while they are unread it has none.
 */
export function projectTaskBoard(
  tasks: ReadonlyArray<BeadsTask>,
  links: ReadonlyArray<BeadsBranchLink>,
  branchesKnown: boolean,
): TaskBoard {
  const byBranch = new Map<string, BeadsBranchLink[]>();
  const byTask = new Map<string, BeadsBranchLink[]>();
  for (const link of links) {
    byBranch.set(link.branch, [...(byBranch.get(link.branch) ?? []), link]);
    byTask.set(link.issueId, [...(byTask.get(link.issueId) ?? []), link]);
  }
  const board: Record<TaskLane, TaskRow[]> = { open: [], waiting: [], done: [] };
  for (const task of tasks) {
    if (task.status === "closed" && !branchesKnown) continue;
    const own = byTask.get(task.id) ?? [];
    const branches = own.map((link): TaskBranch => {
      const others = (byBranch.get(link.branch) ?? []).filter((other) => other.issueId !== task.id);
      return {
        branch: link.branch,
        state: link.state,
        abandonReason: link.abandonReason,
        sharedWith: others.map((other) => other.issueId),
        alsoWaiting: others.filter((other) => other.state === "open").map((other) => other.issueId),
      };
    });
    const count = (state: BeadsBranchState) => own.filter((link) => link.state === state).length;
    const lane: TaskLane =
      task.status !== "closed"
        ? "open"
        : beadSettledState(task.status, own).done
          ? "done"
          : "waiting";
    board[lane].push({
      task,
      lane,
      branches,
      counts: {
        linked: own.length,
        merged: count("merged"),
        open: count("open"),
        gone: count("gone"),
        abandoned: count("abandoned"),
      },
    });
  }
  return board;
}

export const taskStatusWord = (status: string, labels: ProjectTaskLabels) => {
  switch (status) {
    case "in_progress":
      return labels.statusInProgress;
    case "blocked":
      return labels.statusBlocked;
    case "deferred":
      return labels.statusDeferred;
    case "closed":
      return labels.statusClosed;
    case "open":
      return labels.statusOpen;
    default:
      return status;
  }
};

export const branchWord = (state: BeadsBranchState, labels: ProjectTaskLabels) => {
  switch (state) {
    case "open":
      return labels.branchOpen;
    case "merged":
      return labels.branchMerged;
    case "gone":
      return labels.branchGone;
    case "abandoned":
      return labels.branchAbandoned;
  }
};

export const laneWord = (lane: TaskLane, labels: ProjectTaskLabels) =>
  lane === "open" ? labels.openLane : lane === "waiting" ? labels.waitingLane : labels.doneLane;

/** The copy is English in every locale, and reaches the app's page as plain strings. */
export const branchesWord = (count: number, labels: ProjectTaskLabels) =>
  count === 1 ? labels.branchOne : labels.branchOther;

/** The read when it lists tasks: Beads running and the open beads read. */
export const listedTasks = (data: BeadsProjectTasks | null) =>
  data?.state === "running" && data.error === null ? data : null;

/** Why a read lists no tasks: Beads off, not set up or down, or a read that failed. */
export const tasksBlocked = (data: BeadsProjectTasks | null, labels: ProjectTaskLabels) =>
  data === null || listedTasks(data)
    ? null
    : data.state === "off"
      ? labels.beadsOff
      : data.state === "not-initialized"
        ? labels.beadsNotSetUp
        : data.error || labels.beadsUnavailable;

/** A typed abandon reason as the server takes it: one line, trimmed. Empty means none. */
export const abandonReason = (text: string) => text.replace(/\p{Cc}/gu, " ").trim();

import {
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ThreadId,
  WorkItemId,
  type WorkItemSummary,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildWorkItemsBoard,
  formatTaskControlStatus,
  formatVerificationProbability,
  isAwaitingConfirmation,
  isClosedStatus,
  judgeRejectedLabel,
  nextToggleStatus,
  resolveWorkingThread,
  workItemReviewState,
  type WorkItemsEnvironmentInput,
} from "./workItemsViewModel.ts";

const makeItem = (
  id: string,
  overrides: Partial<Omit<WorkItemSummary, "id">> = {},
): WorkItemSummary => ({
  id: WorkItemId.make(id),
  title: `Task ${id}`,
  status: "todo",
  home: { _tag: "environment" },
  resolvedProjectId: null,
  parentId: null,
  sortKey: "a0",
  origin: { createdBy: "user", creationSource: "web", threadId: null },
  children: { total: 0, closed: 0 },
  revision: 1,
  createdAt: IsoDateTime.make("2026-12-09T10:00:00.000Z"),
  updatedAt: IsoDateTime.make("2026-12-09T10:00:00.000Z"),
  completedAt: null,
  activeThreadId: null,
  review: null,
  ...overrides,
});

describe("workItemsViewModel", () => {
  it("toggles open statuses to done and closed statuses back to todo", () => {
    expect(isClosedStatus("todo")).toBe(false);
    expect(isClosedStatus("in_progress")).toBe(false);
    expect(isClosedStatus("done")).toBe(true);
    expect(isClosedStatus("canceled")).toBe(true);

    expect(nextToggleStatus("todo")).toBe("done");
    expect(nextToggleStatus("in_progress")).toBe("done");
    expect(nextToggleStatus("done")).toBe("todo");
    expect(nextToggleStatus("canceled")).toBe("todo");
  });

  it("groups items by General, project, and thread homes and keeps closed parents for open subtasks", () => {
    const envId = EnvironmentId.make("env:local");
    const projectId = ProjectId.make("project:alpha");
    const threadId = ThreadId.make("thread:1");

    const env: WorkItemsEnvironmentInput = {
      environmentId: envId,
      environmentLabel: "Local",
      canWrite: true,
      projects: [{ id: projectId, title: "Alpha" }],
      threads: [{ id: threadId, title: "Fix auth", projectId }],
      items: [
        makeItem("wi:gen", { title: "General open", sortKey: "a0" }),
        makeItem("wi:done-leaf", { title: "Finished leaf", status: "done", sortKey: "a1" }),
        makeItem("wi:parent-done", {
          title: "Parent closed",
          status: "done",
          home: { _tag: "project", projectId },
          resolvedProjectId: projectId,
          children: { total: 1, closed: 0 },
          sortKey: "a0",
        }),
        makeItem("wi:child-open", {
          title: "Open subtask",
          status: "in_progress",
          home: { _tag: "project", projectId },
          resolvedProjectId: projectId,
          parentId: WorkItemId.make("wi:parent-done"),
          sortKey: "a0",
        }),
        makeItem("wi:thread-task", {
          title: "Thread task",
          home: { _tag: "thread", threadId },
          resolvedProjectId: projectId,
          sortKey: "a0",
        }),
      ],
    };

    const openBoard = buildWorkItemsBoard([env], "open");
    expect(openBoard.counts).toEqual({ open: 3, done: 2, all: 5, toConfirm: 0 });
    expect(openBoard.sections.map((section) => section.label)).toEqual([
      "General",
      "Alpha",
      "Fix auth",
    ]);
    expect(openBoard.sections[0]?.roots.map((row) => row.item.id)).toEqual([
      WorkItemId.make("wi:gen"),
    ]);
    expect(openBoard.sections[1]?.roots[0]).toMatchObject({
      item: { id: WorkItemId.make("wi:parent-done") },
      dimmedContext: true,
      children: [{ item: { id: WorkItemId.make("wi:child-open") }, dimmedContext: false }],
    });
    expect(openBoard.sections[2]?.projectBadge).toBe("Alpha");

    const doneBoard = buildWorkItemsBoard([env], "done");
    expect(doneBoard.sections.map((section) => section.label)).toEqual(["General", "Alpha"]);
    expect(doneBoard.sections[0]?.roots.map((row) => row.item.id)).toEqual([
      WorkItemId.make("wi:done-leaf"),
    ]);
    expect(doneBoard.sections[1]?.roots[0]?.children).toEqual([]);
  });

  it("prefixes section badges when multiple environments are connected", () => {
    const envA = EnvironmentId.make("env:a");
    const envB = EnvironmentId.make("env:b");
    const board = buildWorkItemsBoard(
      [
        {
          environmentId: envA,
          environmentLabel: "Desktop",
          canWrite: true,
          projects: [],
          threads: [],
          items: [makeItem("wi:a")],
        },
        {
          environmentId: envB,
          environmentLabel: "VPS",
          canWrite: false,
          projects: [],
          threads: [],
          items: [makeItem("wi:b")],
        },
      ],
      "all",
    );

    expect(board.sections.map((section) => section.environmentLabel)).toEqual(["Desktop", "VPS"]);
    expect(board.sections[1]?.roots[0]?.canWrite).toBe(false);
  });

  it("derives awaiting confirmation and judge hints only for in-progress tasks", () => {
    const at = IsoDateTime.make("2026-12-09T11:00:00.000Z");
    const needsOwner = makeItem("wi:a", {
      status: "in_progress",
      review: { verdict: "needs_owner", gap: "partial", at },
    });
    const rejected = makeItem("wi:b", {
      status: "in_progress",
      review: { verdict: "rejected", gap: "no_evidence", at },
    });
    const accepted = makeItem("wi:c", {
      status: "done",
      review: { verdict: "accepted", gap: null, at },
    });
    const reopened = makeItem("wi:d", {
      status: "todo",
      review: { verdict: "needs_owner", gap: null, at },
    });

    expect(workItemReviewState(needsOwner)).toEqual({ kind: "awaiting_confirmation" });
    expect(isAwaitingConfirmation(needsOwner)).toBe(true);
    expect(workItemReviewState(rejected)).toEqual({ kind: "judge_rejected", gap: "no_evidence" });
    expect(workItemReviewState(accepted)).toBeNull();
    expect(workItemReviewState(reopened)).toBeNull();
    expect(judgeRejectedLabel("no_evidence")).toBe("Judge: not done (no evidence)");
    expect(judgeRejectedLabel(null)).toBe("Judge: not done");
    expect(formatTaskControlStatus([needsOwner, rejected, accepted])).toBe("2 open · 1 to confirm");
    expect(formatTaskControlStatus([rejected])).toBe("1 open");
    expect(formatTaskControlStatus([accepted])).toBeNull();
    expect(formatVerificationProbability(0.823)).toBe("82%");
    expect(formatVerificationProbability(null)).toBeNull();
  });

  it("resolves the working thread from known threads and omits unknown ones", () => {
    const envId = EnvironmentId.make("env:local");
    const runningThread = ThreadId.make("thread:running");
    const stoppedThread = ThreadId.make("thread:stopped");
    const unknownThread = ThreadId.make("thread:unknown");
    const threads = [
      { id: runningThread, title: "Build release", projectId: null, running: true },
      { id: stoppedThread, title: "  ", projectId: null, running: false },
    ];
    const find = (id: ThreadId) => threads.find((thread) => thread.id === id);

    expect(
      resolveWorkingThread(
        makeItem("wi:a", { status: "in_progress", activeThreadId: runningThread }),
        find,
      ),
    ).toEqual({ id: runningThread, title: "Build release", running: true });
    expect(
      resolveWorkingThread(
        makeItem("wi:b", { status: "in_progress", activeThreadId: stoppedThread }),
        find,
      ),
    ).toEqual({ id: stoppedThread, title: "Untitled thread", running: false });
    expect(
      resolveWorkingThread(
        makeItem("wi:c", { status: "in_progress", activeThreadId: unknownThread }),
        find,
      ),
    ).toBeNull();
    expect(
      resolveWorkingThread(
        makeItem("wi:d", { status: "done", activeThreadId: runningThread }),
        find,
      ),
    ).toBeNull();

    const board = buildWorkItemsBoard(
      [
        {
          environmentId: envId,
          environmentLabel: "Local",
          canWrite: true,
          projects: [],
          threads,
          items: [
            makeItem("wi:a", {
              status: "in_progress",
              activeThreadId: runningThread,
              review: {
                verdict: "needs_owner",
                gap: null,
                at: IsoDateTime.make("2026-12-09T11:00:00.000Z"),
              },
            }),
          ],
        },
      ],
      "open",
    );
    expect(board.counts.toConfirm).toBe(1);
    expect(board.sections[0]?.roots[0]).toMatchObject({
      workingThread: { id: runningThread, title: "Build release", running: true },
      review: { kind: "awaiting_confirmation" },
    });
  });
});

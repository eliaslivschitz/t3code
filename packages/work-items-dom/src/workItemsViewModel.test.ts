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
  isClosedStatus,
  isValidWorkItemTitle,
  nextToggleStatus,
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
  ...overrides,
});

describe("workItemsViewModel", () => {
  it("validates titles consistently with WorkItemTitle rules", () => {
    expect(isValidWorkItemTitle("Ship Phase 1B")).toBe(true);
    expect(isValidWorkItemTitle("לבדוק את מסך המשימות")).toBe(true);
    expect(isValidWorkItemTitle("   ")).toBe(false);
    expect(isValidWorkItemTitle("line1\tline2")).toBe(false);
    expect(isValidWorkItemTitle("line1\nline2")).toBe(false);
    expect(isValidWorkItemTitle("\u200B\uFEFF")).toBe(false);
    expect(isValidWorkItemTitle("abc\u202Edef")).toBe(false);
    expect(isValidWorkItemTitle("a".repeat(241))).toBe(false);
  });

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
    expect(openBoard.counts).toEqual({ open: 3, done: 2, all: 5 });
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
    expect(openBoard.homeOptions.map((option) => option.label)).toEqual(["General", "Alpha"]);

    const doneBoard = buildWorkItemsBoard([env], "done");
    expect(doneBoard.sections.map((section) => section.label)).toEqual(["General", "Alpha"]);
    expect(doneBoard.sections[0]?.roots.map((row) => row.item.id)).toEqual([
      WorkItemId.make("wi:done-leaf"),
    ]);
    expect(doneBoard.sections[1]?.roots[0]?.children).toEqual([]);
  });

  it("prefixes home options and section badges when multiple environments are connected", () => {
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
    expect(board.homeOptions.map((option) => option.label)).toEqual(["General"]);
    expect(board.sections[1]?.roots[0]?.canWrite).toBe(false);
  });
});

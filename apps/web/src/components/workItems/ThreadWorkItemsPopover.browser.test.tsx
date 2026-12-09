import {
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ThreadId,
  WorkItemId,
  type WorkItemHome,
  type WorkItemStatus,
  type WorkItemSummary,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const ENV_ID = EnvironmentId.make("env-1");
const THREAD_ID = ThreadId.make("thread-1");
const PROJECT_ID = ProjectId.make("project-1");
const NOW = IsoDateTime.make("2026-12-09T14:00:00.000Z");

const state = vi.hoisted(() => ({
  canRead: true,
  canWrite: true,
  items: [] as Array<WorkItemSummary>,
  threadRefs: [] as Array<{
    id: ThreadId;
    title: string;
    projectId: ProjectId;
    running: boolean;
  }>,
  updateSpy: vi.fn(),
  removeSpy: vi.fn(),
  restoreSpy: vi.fn(),
}));

vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: (_environmentId: unknown, scope: string) =>
    scope.includes("read") ? state.canRead : state.canWrite,
}));

vi.mock(import("../../state/workItems"), async (importOriginal) => ({
  ...(await importOriginal()),
  useThreadWorkItems: () => ({
    items: state.items,
    error: null,
    isPending: false,
    truncated: false,
    totalCount: state.items.length,
    retry: vi.fn(),
  }),
  useWorkItemThreadRefs: () => state.threadRefs,
}));

vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: ((_command: unknown, label: string) => {
    if (label === "update task") {
      return async (args: unknown) => {
        state.updateSpy(args);
        return { _tag: "Success", value: {} };
      };
    }
    if (label === "delete task") {
      return async (args: { input: { id: WorkItemId } }) => {
        state.removeSpy(args);
        const target = state.items.find((item) => item.id === args.input.id);
        return {
          _tag: "Success",
          value: {
            removedIds: [args.input.id],
            removedItems: target ? [target] : [],
          },
        };
      };
    }
    if (label === "restore task") {
      return async (args: unknown) => {
        state.restoreSpy(args);
        return { _tag: "Success", value: { items: [] } };
      };
    }
    return async () => ({ _tag: "Success", value: {} });
  }) as never,
}));

import { render } from "../../../test/render";
import { ThreadWorkItemsPopover } from "./ThreadWorkItemsPopover";

function makeItem(input: {
  id: string;
  title: string;
  status?: WorkItemStatus;
  home?: WorkItemHome;
  originThreadId?: ThreadId | null;
  activeThreadId?: ThreadId | null;
  review?: WorkItemSummary["review"];
}): WorkItemSummary {
  return {
    id: WorkItemId.make(input.id),
    title: input.title,
    status: input.status ?? "todo",
    home: input.home ?? { _tag: "thread", threadId: THREAD_ID },
    resolvedProjectId: PROJECT_ID,
    parentId: null,
    sortKey: "a0",
    origin: {
      createdBy: "agent",
      creationSource: "mcp",
      threadId: input.originThreadId ?? THREAD_ID,
    },
    children: { total: 0, closed: 0 },
    revision: 1,
    createdAt: NOW,
    updatedAt: NOW,
    completedAt: input.status === "done" ? NOW : null,
    activeThreadId: input.activeThreadId ?? null,
    review: input.review ?? null,
  };
}

it("shows thread tasks in a popover with toggle, delete/undo, and no manual add-task input", async () => {
  state.canRead = true;
  state.canWrite = true;
  state.updateSpy.mockClear();
  state.removeSpy.mockClear();
  state.restoreSpy.mockClear();
  state.items = [
    makeItem({ id: "w1", title: "Verify mobile menu", status: "in_progress" }),
    makeItem({
      id: "w2",
      title: "Update release notes",
      home: { _tag: "project", projectId: PROJECT_ID },
      originThreadId: THREAD_ID,
    }),
    makeItem({ id: "w3", title: "Already shipped", status: "done" }),
  ];

  await using screen = await render(
    <ThreadWorkItemsPopover environmentId={ENV_ID} threadId={THREAD_ID} />,
  );

  const trigger = screen.getByRole("button", { name: "Task control (2 open)" });
  await expect.element(trigger).toBeVisible();
  await trigger.click();

  await expect.element(page.getByText("Verify mobile menu")).toBeVisible();
  await expect.element(page.getByText("Created here")).toBeVisible();
  await expect.element(page.getByText("Update release notes")).toBeVisible();
  await expect.element(page.getByRole("textbox")).not.toBeInTheDocument();

  await userEvent.click(page.getByRole("button", { name: "Mark Verify mobile menu done" }));
  expect(state.updateSpy).toHaveBeenCalledWith({
    environmentId: ENV_ID,
    input: { id: WorkItemId.make("w1"), status: "done" },
  });

  await userEvent.click(page.getByRole("button", { name: "Delete Update release notes" }));
  expect(state.removeSpy).toHaveBeenCalledWith({
    environmentId: ENV_ID,
    input: { id: WorkItemId.make("w2") },
  });
  await expect.element(page.getByRole("button", { name: "Undo" })).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Undo" }));
  expect(state.restoreSpy).toHaveBeenCalledWith({
    environmentId: ENV_ID,
    input: { id: WorkItemId.make("w2") },
  });

  await userEvent.click(page.getByRole("button", { name: "Completed (1)" }));
  await expect.element(page.getByText("Already shipped")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Reopen Already shipped" }));
  expect(state.updateSpy).toHaveBeenCalledWith({
    environmentId: ENV_ID,
    input: { id: WorkItemId.make("w3"), status: "todo" },
  });
});

it("hides itself when the session lacks read access", async () => {
  state.canRead = false;
  state.items = [];
  await using screen = await render(
    <ThreadWorkItemsPopover environmentId={ENV_ID} threadId={THREAD_ID} />,
  );
  await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
});

it("counts tasks to confirm in the trigger, confirms one as done, and links the working thread", async () => {
  const otherThread = ThreadId.make("thread-2");
  state.canRead = true;
  state.canWrite = true;
  state.updateSpy.mockClear();
  state.threadRefs = [
    { id: THREAD_ID, title: "This thread", projectId: PROJECT_ID, running: false },
    { id: otherThread, title: "Docs pass", projectId: PROJECT_ID, running: true },
  ];
  state.items = [
    makeItem({
      id: "w1",
      title: "Ship the fix",
      status: "in_progress",
      activeThreadId: THREAD_ID,
      review: { verdict: "needs_owner", gap: null, at: NOW },
    }),
    makeItem({
      id: "w2",
      title: "Write docs",
      status: "in_progress",
      activeThreadId: otherThread,
      review: { verdict: "rejected", gap: "partial", at: NOW },
    }),
  ];

  await using screen = await render(
    <ThreadWorkItemsPopover environmentId={ENV_ID} threadId={THREAD_ID} />,
  );

  const trigger = screen.getByRole("button", { name: "Task control (2 open · 1 to confirm)" });
  await expect.element(trigger).toBeVisible();
  await trigger.click();

  await expect.element(page.getByText("Awaiting your confirmation")).toBeVisible();
  await expect.element(page.getByText("Stopped here")).toBeVisible();
  await expect.element(page.getByText("Judge: not done (partial)")).toBeVisible();
  await expect.element(page.getByText("Running", { exact: true })).toBeVisible();

  await userEvent.click(page.getByRole("button", { name: "Confirm Ship the fix done" }));
  expect(state.updateSpy).toHaveBeenCalledWith({
    environmentId: ENV_ID,
    input: { id: WorkItemId.make("w1"), status: "done" },
  });

  await userEvent.click(page.getByRole("button", { name: "Open thread Docs pass" }));
  await expect.poll(() => screen.router?.state.location.pathname).toBe(`/${ENV_ID}/${otherThread}`);
});

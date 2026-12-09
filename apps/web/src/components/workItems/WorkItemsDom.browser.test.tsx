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
import { WorkItemsDom } from "@t3tools/work-items-dom";
import "@t3tools/work-items-dom/style.css";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";

const ENV_ID = EnvironmentId.make("env-1");
const PROJECT_A = ProjectId.make("proj-a");
const THREAD_1 = ThreadId.make("thread-1");
const NOW = IsoDateTime.make("2026-12-09T12:00:00.000Z");

function makeItem(input: {
  id: string;
  title: string;
  status?: WorkItemStatus;
  home?: WorkItemHome;
  resolvedProjectId?: ProjectId | null;
  parentId?: WorkItemId | null;
  sortKey?: string;
  children?: { total: number; closed: number };
  createdBy?: "user" | "agent";
  activeThreadId?: ThreadId | null;
  review?: WorkItemSummary["review"];
}): WorkItemSummary {
  return {
    id: WorkItemId.make(input.id),
    title: input.title,
    status: input.status ?? "todo",
    home: input.home ?? { _tag: "environment" },
    resolvedProjectId: input.resolvedProjectId ?? null,
    parentId: input.parentId ?? null,
    sortKey: input.sortKey ?? "a0",
    origin: {
      createdBy: input.createdBy ?? "user",
      creationSource: "web",
      threadId: null,
    },
    children: input.children ?? { total: 0, closed: 0 },
    revision: 1,
    createdAt: NOW,
    updatedAt: NOW,
    completedAt: input.status === "done" ? NOW : null,
    activeThreadId: input.activeThreadId ?? null,
    review: input.review ?? null,
  };
}

it("renders grouped tasks without a manual task-creation input", async () => {
  const onToggleStatus = vi.fn();
  const onDelete = vi.fn();

  await using screen = await render(
    <WorkItemsDom
      environments={[
        {
          environmentId: ENV_ID,
          environmentLabel: "Local",
          canWrite: true,
          items: [
            makeItem({ id: "w1", title: "Buy milk", sortKey: "a0" }),
            makeItem({
              id: "w2",
              title: "Ship Phase 1B",
              home: { _tag: "project", projectId: PROJECT_A },
              resolvedProjectId: PROJECT_A,
              sortKey: "a1",
              createdBy: "agent",
            }),
            makeItem({
              id: "w3",
              title: "Fix flaky test",
              home: { _tag: "thread", threadId: THREAD_1 },
              resolvedProjectId: PROJECT_A,
              sortKey: "a2",
            }),
          ],
          projects: [{ id: PROJECT_A, title: "T3 Code" }],
          threads: [{ id: THREAD_1, title: "Release prep", projectId: PROJECT_A }],
        },
      ]}
      isPending={false}
      error={null}
      truncated={false}
      totalCount={3}
      onToggleStatus={onToggleStatus}
      onDelete={onDelete}
    />,
  );

  await expect.element(screen.getByRole("heading", { name: "General" })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "T3 Code" })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Release prep" })).toBeVisible();
  await expect.element(screen.getByText("Buy milk")).toBeVisible();
  await expect.element(screen.getByText("Ship Phase 1B")).toBeVisible();
  await expect.element(screen.getByText("Fix flaky test")).toBeVisible();
  await expect.element(screen.getByRole("textbox")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Add" })).not.toBeInTheDocument();
});

it("toggles status, confirms parent deletion, and supports Undo restore", async () => {
  const onToggleStatus = vi.fn();
  const onDelete = vi.fn();
  const onRestore = vi.fn();

  const parentId = WorkItemId.make("parent");
  await using screen = await render(
    <WorkItemsDom
      environments={[
        {
          environmentId: ENV_ID,
          environmentLabel: "Local",
          canWrite: true,
          items: [
            makeItem({
              id: "parent",
              title: "Release checklist",
              status: "todo",
              children: { total: 1, closed: 0 },
              sortKey: "a0",
            }),
            makeItem({
              id: "child",
              title: "Verify Android APK",
              parentId,
              sortKey: "a1",
            }),
            makeItem({
              id: "done-item",
              title: "Old task",
              status: "done",
              sortKey: "a2",
            }),
          ],
          projects: [],
          threads: [],
        },
      ]}
      isPending={false}
      error={null}
      truncated={false}
      totalCount={3}
      lastDeleted={{
        environmentId: ENV_ID,
        id: WorkItemId.make("deleted-1"),
        title: "Removed note",
        removedCount: 1,
      }}
      onToggleStatus={onToggleStatus}
      onDelete={onDelete}
      onRestore={onRestore}
    />,
  );

  // Toggle open task -> done
  await userEvent.click(screen.getByRole("button", { name: "Mark Verify Android APK done" }));
  expect(onToggleStatus).toHaveBeenCalledWith({
    environmentId: ENV_ID,
    id: WorkItemId.make("child"),
    status: "done",
  });

  // Leaf delete calls onDelete immediately
  await userEvent.click(screen.getByRole("button", { name: "Delete Verify Android APK" }));
  expect(onDelete).toHaveBeenCalledWith({
    environmentId: ENV_ID,
    id: WorkItemId.make("child"),
  });

  // Parent delete opens inline confirmation first
  onDelete.mockClear();
  await userEvent.click(screen.getByRole("button", { name: "Delete Release checklist" }));
  expect(onDelete).not.toHaveBeenCalled();
  await expect.element(screen.getByText("Delete with subtasks?")).toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "Delete", exact: true }));
  expect(onDelete).toHaveBeenCalledWith({
    environmentId: ENV_ID,
    id: parentId,
  });

  // Undo restores deleted task
  await userEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(onRestore).toHaveBeenCalledWith({
    environmentId: ENV_ID,
    id: WorkItemId.make("deleted-1"),
  });

  // Switch filter to Done and verify completed item can be reopened
  await userEvent.click(screen.getByRole("button", { name: /Done/ }));
  await userEvent.click(screen.getByRole("button", { name: "Reopen Old task" }));
  expect(onToggleStatus).toHaveBeenCalledWith({
    environmentId: ENV_ID,
    id: WorkItemId.make("done-item"),
    status: "todo",
  });
});

it("hides write controls on read-only environments", async () => {
  await using screen = await render(
    <WorkItemsDom
      environments={[
        {
          environmentId: ENV_ID,
          environmentLabel: "Shared Host",
          canWrite: false,
          items: [makeItem({ id: "r1", title: "Inspect logs" })],
          projects: [],
          threads: [],
        },
      ]}
      isPending={false}
      error={null}
      truncated={false}
      totalCount={1}
      onToggleStatus={vi.fn()}
      onDelete={vi.fn()}
    />,
  );

  await expect.element(screen.getByText("Inspect logs")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Mark Inspect logs done" }))
    .toBeDisabled();
  await expect
    .element(screen.getByRole("button", { name: "Delete Inspect logs" }))
    .not.toBeInTheDocument();
});

it("shows agent-directed empty guidance when no tasks exist", async () => {
  await using screen = await render(
    <WorkItemsDom
      environments={[
        {
          environmentId: ENV_ID,
          environmentLabel: "Local",
          canWrite: true,
          items: [],
          projects: [],
          threads: [],
        },
      ]}
      isPending={false}
      error={null}
      truncated={false}
      totalCount={0}
      onToggleStatus={vi.fn()}
      onDelete={vi.fn()}
    />,
  );

  await expect.element(screen.getByText("No tasks yet")).toBeVisible();
  await expect
    .element(screen.getByText("Ask an agent in any thread to track a task for you."))
    .toBeVisible();
  await expect.element(screen.getByRole("textbox")).not.toBeInTheDocument();
});

it("shows the working thread, an awaiting-confirmation badge with Confirm, and judge hints", async () => {
  const onToggleStatus = vi.fn();
  const onOpenThread = vi.fn();
  const STOPPED_THREAD = ThreadId.make("thread-2");

  await using screen = await render(
    <WorkItemsDom
      environments={[
        {
          environmentId: ENV_ID,
          environmentLabel: "Local",
          canWrite: true,
          items: [
            makeItem({
              id: "w1",
              title: "Ship the fix",
              status: "in_progress",
              sortKey: "a0",
              activeThreadId: THREAD_1,
              review: { verdict: "needs_owner", gap: null, at: NOW },
            }),
            makeItem({
              id: "w2",
              title: "Write docs",
              status: "in_progress",
              sortKey: "a1",
              activeThreadId: STOPPED_THREAD,
              review: { verdict: "rejected", gap: "no_evidence", at: NOW },
            }),
            makeItem({
              id: "w3",
              title: "Orphan task",
              status: "in_progress",
              sortKey: "a2",
              activeThreadId: ThreadId.make("thread-unknown"),
            }),
          ],
          projects: [],
          threads: [
            { id: THREAD_1, title: "Release prep", projectId: null, running: true },
            { id: STOPPED_THREAD, title: "Docs pass", projectId: null, running: false },
          ],
        },
      ]}
      isPending={false}
      error={null}
      truncated={false}
      totalCount={3}
      onToggleStatus={onToggleStatus}
      onDelete={vi.fn()}
      onOpenThread={onOpenThread}
    />,
  );

  await expect.element(screen.getByText("Awaiting your confirmation")).toBeVisible();
  await expect.element(screen.getByText("1 awaiting your confirmation")).toBeVisible();
  await expect.element(screen.getByText("Running")).toBeVisible();
  await expect.element(screen.getByText("Stopped")).toBeVisible();
  await expect.element(screen.getByText("Judge: not done (no evidence)")).toBeVisible();
  await expect.element(screen.getByText("Orphan task")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Open thread thread-unknown" }))
    .not.toBeInTheDocument();

  await userEvent.click(screen.getByRole("button", { name: "Open thread Release prep" }));
  expect(onOpenThread).toHaveBeenCalledWith({ environmentId: ENV_ID, threadId: THREAD_1 });

  await userEvent.click(screen.getByRole("button", { name: "Confirm Ship the fix done" }));
  expect(onToggleStatus).toHaveBeenCalledWith({
    environmentId: ENV_ID,
    id: WorkItemId.make("w1"),
    status: "done",
  });
  await expect
    .element(screen.getByRole("button", { name: "Confirm Write docs done" }))
    .not.toBeInTheDocument();
});

it("toggles and renders a task's verification history", async () => {
  const onToggleExpanded = vi.fn();
  const longClaim = `Implemented the change and ran the suite. ${"Every check passed. ".repeat(20)}`;
  const item = makeItem({
    id: "w1",
    title: "Ship the fix",
    status: "in_progress",
    review: { verdict: "needs_owner", gap: "partial", at: NOW },
  });
  const environments = [
    {
      environmentId: ENV_ID,
      environmentLabel: "Local",
      canWrite: true,
      items: [item, makeItem({ id: "w2", title: "Unreviewed task", sortKey: "a1" })],
      projects: [],
      threads: [],
    },
  ];

  await using screen = await render(
    <WorkItemsDom
      environments={environments}
      isPending={false}
      error={null}
      truncated={false}
      totalCount={2}
      onToggleStatus={vi.fn()}
      onDelete={vi.fn()}
      onToggleExpanded={onToggleExpanded}
    />,
  );

  await expect.element(screen.getByRole("button", { name: "Verifications" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Verifications" }));
  expect(onToggleExpanded).toHaveBeenCalledWith({ environmentId: ENV_ID, id: item.id });

  await screen.rerender(
    <WorkItemsDom
      environments={environments}
      isPending={false}
      error={null}
      truncated={false}
      totalCount={2}
      onToggleStatus={vi.fn()}
      onDelete={vi.fn()}
      onToggleExpanded={onToggleExpanded}
      expanded={{ environmentId: ENV_ID, id: item.id }}
      expandedDetail={{
        isPending: false,
        error: null,
        verifications: [
          {
            id: "v2",
            verdict: "needs_owner",
            gap: "partial",
            claim: longClaim,
            probability: 0.55,
            engine: "decision-engine",
            model: null,
            threadId: THREAD_1,
            createdAt: NOW,
          },
          {
            id: "v1",
            verdict: "rejected",
            gap: "no_evidence",
            claim: "Done.",
            probability: 0.12,
            engine: null,
            model: null,
            threadId: THREAD_1,
            createdAt: IsoDateTime.make("2026-12-09T11:00:00.000Z"),
          },
        ],
      }}
    />,
  );

  const history = screen.getByRole("region", { name: "Verification history" });
  await expect.element(history).toBeVisible();
  await expect.element(history.getByText("Needs your confirmation")).toBeVisible();
  await expect.element(history.getByText("Not done")).toBeVisible();
  await expect.element(history.getByText("no evidence")).toBeVisible();
  await expect.element(history.getByText("55% likely done")).toBeVisible();
  await expect.element(history.getByText("12% likely done")).toBeVisible();
  await expect.element(history.getByText("Done.")).toBeVisible();

  await userEvent.click(history.getByRole("button", { name: "Show more" }));
  await expect.element(history.getByRole("button", { name: "Show less" })).toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "Hide verifications" }));
  expect(onToggleExpanded).toHaveBeenLastCalledWith(null);
});

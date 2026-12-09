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
  };
}

it("renders grouped tasks and creates a task in a chosen home", async () => {
  const onCreate = vi.fn();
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
      onCreate={onCreate}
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

  await userEvent.selectOptions(
    screen.getByRole("combobox", { name: "Task destination" }),
    `${ENV_ID}::project::${PROJECT_A}`,
  );
  await userEvent.fill(screen.getByRole("textbox", { name: "New task title" }), "Write docs");
  await userEvent.click(screen.getByRole("button", { name: "Add" }));

  expect(onCreate).toHaveBeenCalledWith({
    environmentId: ENV_ID,
    title: "Write docs",
    home: { _tag: "project", projectId: PROJECT_A },
  });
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
      onCreate={vi.fn()}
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
      onCreate={vi.fn()}
      onToggleStatus={vi.fn()}
      onDelete={vi.fn()}
    />,
  );

  await expect.element(screen.getByText("Inspect logs")).toBeVisible();
  await expect
    .element(screen.getByRole("textbox", { name: "New task title" }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Mark Inspect logs done" }))
    .toBeDisabled();
  await expect
    .element(screen.getByRole("button", { name: "Delete Inspect logs" }))
    .not.toBeInTheDocument();
});

it("rejects invisible titles and restores draft text on failed create", async () => {
  const onCreate = vi.fn();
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
      restoreDraft={{ id: 1, title: "Saved draft" }}
      onCreate={onCreate}
      onToggleStatus={vi.fn()}
      onDelete={vi.fn()}
    />,
  );

  const input = screen.getByRole("textbox", { name: "New task title" });
  await expect.element(input).toHaveValue("Saved draft");

  await userEvent.clear(input);
  await userEvent.fill(input, "\u200B\uFEFF");
  await expect.element(screen.getByRole("button", { name: "Add" })).toBeDisabled();
  expect(onCreate).not.toHaveBeenCalled();
});

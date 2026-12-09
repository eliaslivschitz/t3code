import {
  IsoDateTime,
  ProjectId,
  ThreadId,
  WorkItemId,
  type WorkItemHome,
  type WorkItemStatus,
  type WorkItemSummary,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import type { AppBarMenu } from "../../components/ui/AppBar.types";
import { buildThreadWorkItemsMenu } from "./thread-work-items-menu";

const THREAD_ID = ThreadId.make("thread-1");
const PROJECT_ID = ProjectId.make("project-1");
const NOW = IsoDateTime.make("2026-12-09T14:00:00.000Z");

function makeItem(input: {
  id: string;
  title: string;
  status?: WorkItemStatus;
  home?: WorkItemHome;
  originThreadId?: ThreadId | null;
  sortKey?: string;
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
    sortKey: input.sortKey ?? "a0",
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

const sampleGitMenu: AppBarMenu = {
  title: "Git controls",
  icon: "point.topleft.down.curvedto.point.bottomright.up",
  separateBackground: false,
  items: [
    {
      id: "git-review",
      title: "Review changes",
      icon: "text.bubble",
      onPress: vi.fn(),
    },
  ],
};

describe("buildThreadWorkItemsMenu", () => {
  it("lists open thread tasks, supports toggling, omits manual creation, and preserves Git as a nested submenu", () => {
    const onToggle = vi.fn();
    const onOpenAllTasks = vi.fn();

    const menu = buildThreadWorkItemsMenu({
      items: [
        makeItem({ id: "w1", title: "Ship thread tasks", status: "in_progress", sortKey: "a0" }),
        makeItem({
          id: "w2",
          title: "Follow up on APK",
          home: { _tag: "project", projectId: PROJECT_ID },
          originThreadId: THREAD_ID,
          sortKey: "a1",
        }),
        makeItem({ id: "w3", title: "Finished task", status: "done", sortKey: "a2" }),
      ],
      threadId: THREAD_ID,
      canWrite: true,
      isPending: false,
      error: null,
      gitMenu: sampleGitMenu,
      onToggle,
      onRetry: vi.fn(),
      onOpenAllTasks,
    });

    expect(menu.title).toBe("Task control");
    expect(menu.icon).toBe("checklist");
    expect(menu.status).toBe("2 open");

    const ids = menu.items.map((item) => item.id);
    expect(ids).toEqual([
      "work-item-toggle:w1",
      "work-item-toggle:w2",
      "work-items-open-all",
      "thread-git-submenu",
    ]);

    const first = menu.items[0];
    expect(first && !("items" in first)).toBe(true);
    if (first && !("items" in first)) {
      expect(first.subtitle).toBe("In progress");
      first.onPress();
      expect(onToggle).toHaveBeenCalledWith(expect.objectContaining({ id: WorkItemId.make("w1") }));
    }

    const second = menu.items[1];
    if (second && !("items" in second)) {
      expect(second.subtitle).toBe("Created here");
    }

    const allTasks = menu.items[2];
    if (allTasks && !("items" in allTasks)) {
      allTasks.onPress();
      expect(onOpenAllTasks).toHaveBeenCalledOnce();
    }

    const gitSubmenu = menu.items[3];
    expect(gitSubmenu && "items" in gitSubmenu).toBe(true);
    if (gitSubmenu && "items" in gitSubmenu) {
      expect(gitSubmenu.title).toBe("Git controls");
      expect(gitSubmenu.inline).toBeUndefined();
      expect(gitSubmenu.items).toEqual(sampleGitMenu.items);
    }
  });

  it("shows empty guidance without manual task creation and disables toggles when read-only", () => {
    const emptyMenu = buildThreadWorkItemsMenu({
      items: [],
      threadId: THREAD_ID,
      canWrite: false,
      isPending: false,
      error: null,
      gitMenu: sampleGitMenu,
      onToggle: vi.fn(),
      onRetry: vi.fn(),
      onOpenAllTasks: vi.fn(),
    });
    expect(emptyMenu.items.map((item) => item.id)).toEqual([
      "work-items-empty",
      "work-items-open-all",
      "thread-git-submenu",
    ]);

    const readOnlyMenu = buildThreadWorkItemsMenu({
      items: [makeItem({ id: "w1", title: "Inspect logs" })],
      threadId: THREAD_ID,
      canWrite: false,
      isPending: false,
      error: null,
      gitMenu: null,
      onToggle: vi.fn(),
      onRetry: vi.fn(),
      onOpenAllTasks: vi.fn(),
    });
    const row = readOnlyMenu.items[0];
    expect(row && !("items" in row) && row.disabled).toBe(true);
  });

  it("caps visible open tasks at 8 and links overflow to All tasks", () => {
    const items = Array.from({ length: 10 }, (_, idx) =>
      makeItem({ id: `w${idx}`, title: `Task ${idx}`, sortKey: `a${idx}` }),
    );
    const onOpenAllTasks = vi.fn();
    const menu = buildThreadWorkItemsMenu({
      items,
      threadId: THREAD_ID,
      canWrite: true,
      isPending: false,
      error: null,
      gitMenu: sampleGitMenu,
      onToggle: vi.fn(),
      onRetry: vi.fn(),
      onOpenAllTasks,
    });

    const more = menu.items.find((item) => item.id === "work-items-more-open");
    expect(more && !("items" in more) ? more.title : null).toBe("+2 more open tasks");
    if (more && !("items" in more)) {
      more.onPress();
      expect(onOpenAllTasks).toHaveBeenCalledOnce();
    }
  });

  it("leads with tasks awaiting confirmation, counts them in the status, and notes the working thread", () => {
    const onToggle = vi.fn();
    const otherThread = ThreadId.make("thread-2");
    const menu = buildThreadWorkItemsMenu({
      items: [
        makeItem({
          id: "w1",
          title: "Write docs",
          status: "in_progress",
          sortKey: "a0",
          activeThreadId: otherThread,
          review: { verdict: "rejected", gap: "partial", at: NOW },
        }),
        makeItem({
          id: "w2",
          title: "Ship fix",
          status: "in_progress",
          sortKey: "a1",
          activeThreadId: THREAD_ID,
          review: { verdict: "needs_owner", gap: null, at: NOW },
        }),
      ],
      threadId: THREAD_ID,
      threadRefs: [
        { id: THREAD_ID, title: "This thread", projectId: PROJECT_ID, running: false },
        { id: otherThread, title: "Docs pass", projectId: PROJECT_ID, running: true },
      ],
      canWrite: true,
      isPending: false,
      error: null,
      gitMenu: null,
      onToggle,
      onRetry: vi.fn(),
      onOpenAllTasks: vi.fn(),
    });

    expect(menu.status).toBe("2 open · 1 to confirm");
    expect(menu.items.slice(0, 2).map((item) => item.id)).toEqual([
      "work-item-toggle:w2",
      "work-item-toggle:w1",
    ]);
    const [confirm, rejected] = menu.items;
    if (confirm && !("items" in confirm)) {
      expect(confirm.subtitle).toBe(
        "Awaiting your confirmation · Tap to confirm done · Stopped here",
      );
      confirm.onPress();
      expect(onToggle).toHaveBeenCalledWith(expect.objectContaining({ id: WorkItemId.make("w2") }));
    }
    if (rejected && !("items" in rejected)) {
      expect(rejected.subtitle).toBe(
        "In progress · Running in Docs pass · Judge: not done (partial)",
      );
    }
  });
});

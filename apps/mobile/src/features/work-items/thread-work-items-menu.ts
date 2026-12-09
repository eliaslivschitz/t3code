/* oxlint-disable t3code/no-untranslated-copy -- English-only work-item labels per owner decision */
import { partitionThreadWorkItems } from "@t3tools/client-runtime/state/work-item-tree";
import type { ThreadId, WorkItemSummary } from "@t3tools/contracts";
import { isClosedStatus } from "@t3tools/work-items-dom/model";

import type { AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";

const MAX_OPEN_ITEMS = 8;
const MAX_DONE_FALLBACK_ITEMS = 4;

export interface BuildThreadWorkItemsMenuOptions {
  readonly items: ReadonlyArray<WorkItemSummary>;
  readonly threadId: ThreadId;
  readonly canWrite: boolean;
  readonly isPending: boolean;
  readonly error: string | null;
  readonly gitMenu: AppBarMenu | null;
  readonly onToggle: (item: WorkItemSummary) => void;
  readonly onRetry: () => void;
  readonly onOpenAllTasks: () => void;
}

function itemSubtitle(item: WorkItemSummary, threadId: ThreadId): string | undefined {
  const parts: Array<string> = [];
  if (item.status === "in_progress") parts.push("In progress");
  else if (item.status === "done") parts.push("Done");
  else if (item.status === "canceled") parts.push("Canceled");
  if (item.home._tag !== "thread" || item.home.threadId !== threadId) {
    parts.push("Created here");
  }
  if (item.children.total > 0) {
    parts.push(`${item.children.closed}/${item.children.total} subtasks`);
  }
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

function taskMenuItem(
  item: WorkItemSummary,
  threadId: ThreadId,
  canWrite: boolean,
  onToggle: (item: WorkItemSummary) => void,
): AppBarMenuItem {
  const closed = isClosedStatus(item.status);
  return {
    id: `work-item-toggle:${item.id}`,
    title: item.title,
    icon: closed
      ? "checkmark.circle.fill"
      : item.status === "in_progress"
        ? "circle.inset.filled"
        : "circle",
    subtitle: itemSubtitle(item, threadId),
    selected: closed,
    disabled: !canWrite,
    onPress: () => onToggle(item),
  };
}

/**
 * Builds the Thread AppBar Tasks menu that replaces Git controls in saved threads,
 * preserving full Git controls as a nested submenu at the bottom.
 */
export function buildThreadWorkItemsMenu(options: BuildThreadWorkItemsMenuOptions): AppBarMenu {
  const { owned, createdForElsewhere } = partitionThreadWorkItems(options.items, options.threadId);
  const openTasks = [
    ...owned.filter((item) => !isClosedStatus(item.status)),
    ...createdForElsewhere.filter((item) => !isClosedStatus(item.status)),
  ];
  const closedTasks = [
    ...owned.filter((item) => isClosedStatus(item.status)),
    ...createdForElsewhere.filter((item) => isClosedStatus(item.status)),
  ];

  const menuItems: Array<AppBarMenuItem> = [];

  if (options.error !== null && options.items.length === 0) {
    menuItems.push({
      id: "work-items-error",
      title: "Could not load tasks",
      subtitle: options.error,
      icon: "exclamationmark.triangle",
      onPress: options.onRetry,
    });
  } else if (options.isPending && options.items.length === 0) {
    menuItems.push({
      id: "work-items-loading",
      title: "Loading tasks…",
      disabled: true,
      onPress: () => {},
    });
  } else if (openTasks.length > 0) {
    for (const item of openTasks.slice(0, MAX_OPEN_ITEMS)) {
      menuItems.push(taskMenuItem(item, options.threadId, options.canWrite, options.onToggle));
    }
    if (openTasks.length > MAX_OPEN_ITEMS) {
      menuItems.push({
        id: "work-items-more-open",
        title: `+${openTasks.length - MAX_OPEN_ITEMS} more open tasks`,
        subtitle: "Open All tasks to view all",
        icon: "checklist",
        onPress: options.onOpenAllTasks,
      });
    }
  } else if (closedTasks.length > 0) {
    for (const item of closedTasks.slice(0, MAX_DONE_FALLBACK_ITEMS)) {
      menuItems.push(taskMenuItem(item, options.threadId, options.canWrite, options.onToggle));
    }
  } else {
    menuItems.push({
      id: "work-items-empty",
      title: "No tasks for this thread",
      subtitle: "Ask this thread to track a task",
      disabled: true,
      onPress: () => {},
    });
  }

  menuItems.push({
    id: "work-items-open-all",
    title: "All tasks",
    icon: "checklist",
    onPress: options.onOpenAllTasks,
  });

  if (options.gitMenu !== null) {
    menuItems.push({
      id: "thread-git-submenu",
      title: options.gitMenu.title,
      icon:
        typeof options.gitMenu.icon === "string" ? options.gitMenu.icon : options.gitMenu.icon.ios,
      items: options.gitMenu.items,
    });
  }

  const status =
    openTasks.length > 0
      ? `${openTasks.length} open`
      : closedTasks.length > 0
        ? `All ${closedTasks.length} done`
        : "Tasks";

  return {
    title: "Tasks",
    icon: "checklist",
    status,
    separateBackground: false,
    items: menuItems,
  };
}

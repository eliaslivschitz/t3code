/* oxlint-disable t3code/no-untranslated-copy -- English-only work-item labels per owner decision */
import { partitionThreadWorkItems } from "@t3tools/client-runtime/state/work-item-tree";
import type { ThreadId, WorkItemSummary } from "@t3tools/contracts";
import {
  formatTaskControlStatus,
  isAwaitingConfirmation,
  isClosedStatus,
  judgeRejectedLabel,
  resolveWorkingThread,
  workingThreadStateLabel,
  workItemReviewState,
  type WorkItemsThreadRef,
} from "@t3tools/work-items-dom/model";

import type { AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";

const MAX_OPEN_ITEMS = 8;
const MAX_DONE_FALLBACK_ITEMS = 4;

export interface BuildThreadWorkItemsMenuOptions {
  readonly items: ReadonlyArray<WorkItemSummary>;
  readonly threadId: ThreadId;
  /** Threads working on these tasks, for the "Running in …" note. */
  readonly threadRefs?: ReadonlyArray<WorkItemsThreadRef> | undefined;
  readonly canWrite: boolean;
  readonly isPending: boolean;
  readonly error: string | null;
  readonly gitMenu: AppBarMenu | null;
  readonly onToggle: (item: WorkItemSummary) => void;
  readonly onRetry: () => void;
  readonly onOpenAllTasks: () => void;
}

function itemSubtitle(
  item: WorkItemSummary,
  threadId: ThreadId,
  threadRefs: ReadonlyArray<WorkItemsThreadRef>,
  canWrite: boolean,
): string | undefined {
  const parts: Array<string> = [];
  const review = workItemReviewState(item);
  const workingThread = resolveWorkingThread(item, (id) => threadRefs.find((ref) => ref.id === id));
  if (review?.kind === "awaiting_confirmation") {
    parts.push(
      canWrite ? "Awaiting your confirmation · Tap to confirm done" : "Awaiting your confirmation",
    );
  } else if (item.status === "in_progress") parts.push("In progress");
  else if (item.status === "done") parts.push("Done");
  else if (item.status === "canceled") parts.push("Canceled");
  if (workingThread !== null) {
    const state = workingThreadStateLabel(workingThread.running);
    parts.push(
      workingThread.id === threadId ? `${state} here` : `${state} in ${workingThread.title}`,
    );
  }
  if (review?.kind === "judge_rejected") parts.push(judgeRejectedLabel(review.gap));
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
  options: BuildThreadWorkItemsMenuOptions,
): AppBarMenuItem {
  const { threadId, canWrite, onToggle } = options;
  const closed = isClosedStatus(item.status);
  return {
    id: `work-item-toggle:${item.id}`,
    title: item.title,
    icon: closed
      ? "checkmark.circle.fill"
      : item.status === "in_progress"
        ? "circle.inset.filled"
        : "circle",
    subtitle: itemSubtitle(item, threadId, options.threadRefs ?? [], canWrite),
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
  // Tasks awaiting confirmation lead, so the menu cap never hides one.
  const openTasks = [
    ...owned.filter((item) => !isClosedStatus(item.status)),
    ...createdForElsewhere.filter((item) => !isClosedStatus(item.status)),
  ].sort(
    (left, right) => Number(isAwaitingConfirmation(right)) - Number(isAwaitingConfirmation(left)),
  );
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
      menuItems.push(taskMenuItem(item, options));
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
      menuItems.push(taskMenuItem(item, options));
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
      ? (formatTaskControlStatus(openTasks) ?? `${openTasks.length} open`)
      : closedTasks.length > 0
        ? `All ${closedTasks.length} done`
        : "Tasks";

  return {
    title: "Task control",
    icon: "checklist",
    status,
    separateBackground: false,
    items: menuItems,
  };
}

import type { ThreadFeedEntry } from "../work-log/threadFeed.ts";
import { resolveUserMessagePresentation } from "../userMessage.ts";
import { isThreadMoveMessage } from "@t3tools/contracts/orchestratorMcp";
import type { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import type { RunFolds } from "../work-log/runFolds.ts";
import type { LiveScreenAction } from "./liveScreenActions.ts";

type Fold =
  | { kind: "question"; key: MessageId }
  | { kind: "work"; key: RunId }
  | { kind: "group"; key: string }
  | { kind: "row"; key: string; groupId?: string | undefined };

export type LiveThreadItem = {
  id: string;
  label: string;
  messageId?: MessageId;
  fold?: Fold & { open: boolean };
};

type DisclosureState = {
  questionChoices: ReadonlyMap<MessageId, boolean>;
  revealedMessageId: MessageId | null;
  runFolds: RunFolds;
  expandedWorkGroups: Record<string, boolean>;
  expandedWorkRows: Record<string, boolean>;
};

export function setThreadFolds<T extends DisclosureState>(
  state: T,
  folds: readonly Fold[],
  open: boolean,
): T {
  // A single disclosure must not invalidate the list's other memoized row groups.
  let questions: Map<MessageId, boolean> | undefined;
  let runs: Set<RunId> | undefined;
  let groups: Record<string, boolean> | undefined;
  let rows: Record<string, boolean> | undefined;
  let auto = state.runFolds.autoExpandedRunId;
  for (const fold of folds) {
    switch (fold.kind) {
      case "question":
        questions ??= new Map(state.questionChoices);
        questions.set(fold.key, open);
        break;
      case "work":
        runs ??= new Set(state.runFolds.expandedRunIds);
        if (open) runs.add(fold.key);
        else runs.delete(fold.key);
        if (!open && auto === fold.key) auto = null;
        break;
      case "group":
        groups ??= { ...state.expandedWorkGroups };
        groups[fold.key] = open;
        break;
      case "row":
        rows ??= { ...state.expandedWorkRows };
        rows[fold.key] = open;
        if (fold.groupId !== undefined) {
          groups ??= { ...state.expandedWorkGroups };
          groups[fold.groupId] = open;
        }
        break;
    }
  }
  return {
    ...state,
    questionChoices: questions ?? state.questionChoices,
    revealedMessageId: questions ? null : state.revealedMessageId,
    runFolds: runs ? { expandedRunIds: runs, autoExpandedRunId: auto } : state.runFolds,
    expandedWorkRows: rows ?? state.expandedWorkRows,
    expandedWorkGroups: groups ?? state.expandedWorkGroups,
  };
}

export function liveThreadItemActions(
  read: () => readonly LiveThreadItem[],
  apply: (folds: readonly Fold[], open: boolean) => Promise<void>,
  jump: (id: MessageId) => void,
): LiveScreenAction[] {
  const shown = read();
  if (!shown.length) return [];
  const find = (id?: string) => {
    const item = read().find((entry) => entry.id === id);
    if (!item) throw new Error("Item unavailable. List thread items again.");
    return item;
  };
  const change = async (open: boolean, all: boolean, id?: string) => {
    if (!all && !find(id).fold) throw new Error("That item has no disclosure control.");
    let changed = 0;
    // Opening a question reveals work, then groups, then their individual rows.
    for (let step = 0; step < 4; step++) {
      const items = all ? read() : [find(id)];
      const folds = items.flatMap((item) =>
        item.fold && item.fold.open !== open ? [item.fold] : [],
      );
      if (!folds.length) break;
      await apply(folds, open);
      changed += folds.length;
      if (!all || !open) break;
    }
    const current = all ? read() : [find(id)];
    if (current.some((item) => item.fold && item.fold.open !== open))
      throw new Error("Some controls changed. Check list_thread_items.");
    return `${open ? "Expanded" : "Collapsed"} ${changed} controls in the loaded conversation.`;
  };
  /* oxlint-disable t3code/no-untranslated-copy -- model-facing action descriptions */
  const actions: LiveScreenAction[] = [
    {
      id: "list_thread_items",
      description:
        "List shown messages and work with IDs and expanded state, newest first. Hidden children appear after expanding their parent.",
      value: "optional last item ID of the previous page",
      run(cursor) {
        const items = [...read()].reverse();
        const start = cursor ? items.findIndex((item) => item.id === cursor) + 1 : 0;
        if (cursor && !start) throw new Error("Stale cursor. Start again.");
        const page = items.slice(start, start + 20);
        return JSON.stringify({
          items: page.map(({ id, label, fold, messageId }) => ({
            id,
            label: label.slice(0, 100),
            expanded: fold?.open,
            message: !!messageId,
          })),
          next: start + page.length < items.length ? page.at(-1)?.id : undefined,
        });
      },
    },
    {
      id: "jump_to_message",
      description: "Scroll to a listed message",
      value: "message item ID",
      run(value) {
        const item = find(value);
        if (!item.messageId) throw new Error("Choose a message.");
        jump(item.messageId);
        return "Requested scroll to message.";
      },
    },
    ...[false, true].flatMap((open) =>
      [false, true].map((all) => ({
        id: (open ? "expand" : "collapse") + (all ? "_all" : "_item"),
        description:
          (open ? "Expand" : "Collapse") +
          (all
            ? " all loaded foldable items in this thread"
            : " one listed question with its answer, message or work item"),
        value: all ? undefined : "exact ID from list_thread_items with an expanded state",
        run: (value?: string) => change(open, all, value),
      })),
    ),
  ];
  /* oxlint-enable t3code/no-untranslated-copy */
  const messages = shown.some((item) => item.messageId);
  const foldable = shown.some((item) => item.fold);
  return actions.filter(
    (action) =>
      action.id === "list_thread_items" || (action.id === "jump_to_message" ? messages : foldable),
  );
}

export function shownThreadItems(
  presentedFeed: readonly ThreadFeedEntry[],
  expandedWorkRows: Readonly<Record<string, boolean>>,
  measuredFolds: ReadonlyMap<string, boolean | null>,
  openingId?: string,
) {
  const items: LiveThreadItem[] = [];
  for (const entry of presentedFeed) {
    if (entry.type === "message") {
      const { message } = entry;
      if (openingId === message.id || isThreadMoveMessage(message)) continue;
      const { text, attribution } = resolveUserMessagePresentation(message);
      const item: LiveThreadItem = {
        id: "message:" + message.id,
        messageId: message.id,
        label: message.role + ": " + text.slice(0, 100),
      };
      if (entry.questionExpanded !== undefined) {
        item.fold = { kind: "question", key: message.id, open: entry.questionExpanded };
      } else if (message.role === "user") {
        const key =
          attribution === "automation" || attribution === "agent"
            ? attribution + ":" + message.id
            : item.id;
        if (key !== item.id || measuredFolds.get(message.id) != null)
          item.fold = { kind: "row", key, open: expandedWorkRows[key] === true };
      }
      items.push(item);
    } else if (
      entry.type === "run-fold" &&
      !entry.agentsOnly &&
      (!entry.workingSince || entry.agents || entry.collapsibleWhileWorking)
    ) {
      items.push({
        id: entry.id,
        label: entry.label,
        fold: { kind: "work", key: entry.runId, open: entry.expanded },
      });
    } else if (
      entry.type === "work-toggle" ||
      (entry.type === "activity-group" && entry.agentToggle)
    ) {
      const group = entry.type === "work-toggle" ? entry : entry.agentToggle!;
      items.push({
        id: entry.id,
        label: group.summary,
        fold: { kind: "group", key: group.groupId, open: group.expanded },
      });
    } else if (entry.type === "activity-group") {
      for (const row of entry.activities) {
        const type = row.projectedItem.item.type;
        if (
          !row.canExpand ||
          type === "system_notice" ||
          type === "notification" ||
          type === "subagent" ||
          type === "proposed_plan"
        )
          continue;
        items.push({
          id: "row:" + row.id,
          label: row.summary,
          fold: {
            kind: "row",
            key: row.id,
            groupId: row.groupStandIn?.groupId,
            open: expandedWorkRows[row.id] === true,
          },
        });
      }
    }
  }
  return items;
}

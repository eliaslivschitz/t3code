import { MessageId } from "@t3tools/contracts/baseSchemas";
import {
  terminalAnswerIds,
  type ThreadFeedEntry,
} from "@t3tools/client-runtime/work-log/thread-feed";
import Storage from "expo-sqlite/kv-store";
import { createContext, useContext, useEffect, useState } from "react";
import { useAppForeground } from "../../lib/appState";
import { useStableCallback } from "../../lib/useStableCallback";
import { liteEnvironmentId, liteThreadId } from "../connection/lite";

export type AssistantFoldControl = { readonly expanded: boolean; readonly toggle: () => void };
export const AssistantFoldContext = createContext<{
  readonly control: AssistantFoldControl | null;
  readonly publish: (control: AssistantFoldControl | null) => void;
} | null>(null);

const key = JSON.stringify(["assistant-folds", liteEnvironmentId, liteThreadId]);

// Freeze the pre-upgrade visit once. Later visits must not mark off-screen answers read.
function readHistory(lastVisitedAt: string | null) {
  try {
    const raw = Storage.getItemSync(key);
    if (raw) {
      const saved = JSON.parse(raw);
      if (
        Array.isArray(saved.seen) &&
        saved.seen.every((id: unknown) => typeof id === "string") &&
        Array.isArray(saved.closed) &&
        saved.closed.every((id: unknown) => typeof id === "string")
      ) {
        return {
          before: typeof saved.before === "string" ? saved.before : null,
          closed: new Set<MessageId>(saved.closed),
          seen: new Set<MessageId>(saved.seen),
        };
      }
    }
  } catch {
    // A damaged preference must not keep the inbox from opening.
  }
  return { before: lastVisitedAt, closed: new Set<MessageId>(), seen: new Set<MessageId>() };
}

function saveHistory(history: ReturnType<typeof readHistory>) {
  try {
    Storage.setItemSync(
      key,
      JSON.stringify({
        before: history.before,
        closed: [...history.closed],
        seen: [...history.seen],
      }),
    );
  } catch {
    // Keep the current visit usable when the device is out of storage.
  }
}

function openHistory(lastVisitedAt: string | null) {
  const state = readHistory(lastVisitedAt);
  return {
    snapshot: () => ({ ...state, closed: new Set(state.closed), seen: new Set(state.seen) }),
    save: () => saveHistory(state),
    record(ids: readonly MessageId[], action: boolean | "seen") {
      const target = action === "seen" ? state.seen : state.closed;
      const open = action === true;
      let changed = false;
      for (const id of ids) {
        if (target.has(id) !== open) continue;
        if (open) target.delete(id);
        else target.add(id);
        changed = true;
      }
      if (changed) saveHistory(state);
      return changed;
    },
  };
}

export function useAssistantHistory(
  inbox: boolean,
  focused: boolean,
  lastVisitedAt: string | null,
  reset: () => void,
) {
  const scope = useContext(AssistantFoldContext);
  const foreground = useAppForeground();
  const active = inbox && focused && foreground;
  const [history] = useState(() => (inbox ? openHistory(lastVisitedAt) : null));
  const [visit, setVisit] = useState(() => history?.snapshot() ?? null);
  const [seenNow, setSeenNow] = useState<ReadonlySet<MessageId>>(() => new Set());
  const [wasActive, setWasActive] = useState(active);
  if (active !== wasActive) {
    setWasActive(active);
    if (active && history) {
      setVisit(history.snapshot());
      reset();
    }
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Persist the migration cutoff even if no row becomes visible.
  useEffect(() => {
    history?.save();
  }, [history]);
  const record = useStableCallback((ids: readonly MessageId[], open: boolean | "seen") => {
    if (history?.record(ids, open) && open === "seen") {
      setSeenNow((current) => new Set([...current, ...ids]));
    }
  });
  return { visit, seenNow, active, record, publish: inbox ? scope?.publish : undefined };
}

export function assistantDisclosure(
  rows: readonly ThreadFeedEntry[],
  chats: readonly {
    readonly id: string;
    readonly latestRun?: { readonly completedAt?: string | null } | null;
  }[],
  visit: ReturnType<typeof readHistory> | null,
  choices: ReadonlyMap<MessageId, boolean>,
) {
  if (!visit) return { choices, replies: null, unread: null };
  const unread = new Set<MessageId>();
  const defaults = new Map<MessageId, boolean>();
  const replies = new Map<MessageId, MessageId>();
  const terminal = terminalAnswerIds(rows);
  let question: Extract<ThreadFeedEntry, { type: "message" }> | undefined;
  for (const row of rows) {
    if (row.type !== "message") continue;
    const message = row.message;
    if (message.role === "user") {
      question = message.createdBy === "user" ? row : undefined;
      if (visit.closed.has(message.id) || visit.seen.has(message.id))
        defaults.set(message.id, false);
    } else if (
      question &&
      message.runId === question.message.runId &&
      terminal.has(message.id) &&
      !message.streaming
    ) {
      replies.set(message.id, question.message.id);
      if (visit.before && message.updatedAt <= visit.before)
        defaults.set(question.message.id, false);
      else if (!visit.seen.has(question.message.id)) unread.add(question.message.id);
    }
  }
  for (const chat of chats) {
    const id = MessageId.make("side:" + chat.id);
    const completed = chat.latestRun?.completedAt;
    const seen = visit.seen.has(id) || (visit.before && completed && completed <= visit.before);
    if (visit.closed.has(id) || seen) defaults.set(id, false);
    if (completed && !seen) unread.add(id);
  }
  for (const [id, open] of choices) defaults.set(id, open);
  return { choices: defaults, replies, unread };
}

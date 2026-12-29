// oxlint-disable effecttsgo/global-date -- A run's elapsed time is read on demand by a voice socket, outside an Effect runtime.
import type { RunId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2RuntimeRequest,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { resolveActiveThreadRun } from "../state/threadWorkflows.ts";
import { terminalRunStatus, type ThreadStructureTurnItem } from "../state/models.ts";
import { liveQueueEntries, type LiveQueueEntry } from "./liveControl.ts";
import {
  liveMessageAuthor,
  visibleLiveMessage,
  type LiveThreadReader,
} from "./geminiLiveVisibleThread.ts";

export type LiveThreadProjection = {
  runs: readonly OrchestrationV2Run[];
  messages: readonly OrchestrationV2ConversationMessage[];
  turnItems: readonly ThreadStructureTurnItem[];
  runtimeRequests: readonly OrchestrationV2RuntimeRequest[];
};

/** What a call may say about the thread right now; small enough to hand a voice model per question. */
export type LiveThreadState = {
  status: "idle" | OrchestrationV2Run["status"];
  runId: string | null;
  userMessageId: string | null;
  /** Seconds since the latest run started, while it is not finished. */
  runningFor: number | null;
  /** The newest step of the latest run, such as a command or an edited file. */
  step: string | null;
  /** Requests the agent asked for and nobody answered yet. */
  waitingFor: string | null;
  /** The pending request it describes, so a request is announced once even as its text fills in. */
  waitingId: string | null;
  /** The newest finished reply of the agent, as the screen shows it. */
  reply: string | null;
  queued: number;
};

/** True while the agent has work in hand, which is when a caller wants to hear how it is going. */
export function liveThreadBusy(state: LiveThreadState | null) {
  return state !== null && state.status !== "idle" && !terminalRunStatus(state.status);
}

export function liveThreadState(
  projection: LiveThreadProjection | null | undefined,
  now = Date.now(),
): LiveThreadState {
  const empty: LiveThreadState = {
    status: "idle",
    runId: null,
    userMessageId: null,
    runningFor: null,
    step: null,
    waitingFor: null,
    waitingId: null,
    reply: null,
    queued: 0,
  };
  if (!projection) return empty;
  const queued = projection.runs.filter((run) => run.status === "queued").length;
  const latest = projection.runs
    .filter((run) => run.status !== "queued")
    .reduce<OrchestrationV2Run | undefined>(
      (best, run) => (!best || run.ordinal > best.ordinal ? run : best),
      undefined,
    );
  if (!latest) return { ...empty, queued };
  // Only this run's reply: a run stopped before it answered must not repeat the previous one.
  const final = projection.messages.findLast(
    (message) => message.role === "assistant" && !message.streaming && message.runId === latest.id,
  );
  const reply = final ? visibleLiveMessage(final, "open").slice(0, 600) || null : null;
  const finished = terminalRunStatus(latest.status);
  const started = latest.startedAt ? DateTime.toEpochMillis(latest.startedAt) : NaN;
  const pending = projection.runtimeRequests.filter((request) => request.status === "pending");
  const items = projection.turnItems.filter((item) => item.runId === latest.id);
  const approval = items.findLast(
    (item) =>
      item.type === "approval_request" && pending.some((request) => request.id === item.requestId),
  );
  return {
    status: latest.status,
    runId: latest.id,
    userMessageId: latest.userMessageId,
    runningFor:
      finished || Number.isNaN(started) ? null : Math.max(0, Math.round((now - started) / 1000)),
    step: describeStep(items),
    waitingFor: pending.length
      ? (
          (approval?.type === "approval_request" && (approval.prompt || approval.title)) ||
          pending[0]!.kind
        ).slice(0, 240)
      : null,
    waitingId:
      approval?.type === "approval_request" ? approval.requestId : (pending[0]?.id ?? null),
    reply: finished ? reply : null,
    queued,
  };
}

function describeStep(items: readonly ThreadStructureTurnItem[]): string | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    const failed = item.status === "failed" ? " (failed)" : "";
    switch (item.type) {
      case "command_execution":
        return "Ran " + firstLine(item.input) + failed;
      case "file_change":
        return "Edited " + item.fileName + failed;
      case "file_search":
        return "Searched files" + (item.pattern ? " for " + firstLine(item.pattern) : "");
      case "web_search":
        return (
          "Searched the web" + (item.patterns?.[0] ? " for " + firstLine(item.patterns[0]) : "")
        );
      case "error":
        return "Error: " + firstLine(item.title ?? "");
      case "todo_list":
      case "proposed_plan":
        return item.title ? firstLine(item.title) : null;
      default:
        if (item.title && item.type !== "assistant_message" && item.type !== "user_message")
          return firstLine(item.title) + failed;
    }
  }
  return null;
}

function firstLine(text: string) {
  return text.trim().split("\n", 1)[0]!.slice(0, 160);
}

/**
 * The one sentence a call should hear when the thread changes under it, or null to stay quiet.
 * Only moments a person would want to be told about out loud: a run ending, or the agent waiting.
 */
export function liveThreadNote(
  previous: LiveThreadState,
  next: LiveThreadState,
): { kind: "waiting" | "ended"; text: string } | null {
  if (next.waitingId && next.waitingId !== previous.waitingId)
    return {
      kind: "waiting",
      text:
        "T3 thread update: the agent is waiting for the user to answer: " +
        next.waitingFor +
        (next.step ? ". Its latest step: " + next.step : ""),
    };
  if (!next.runId || next.status === "idle" || !terminalRunStatus(next.status)) return null;
  if (previous.runId === next.runId && previous.status === next.status) return null;
  return {
    kind: "ended",
    text:
      "T3 thread update: the agent's run " +
      next.status +
      "." +
      (next.reply ? " Its reply: " + JSON.stringify(next.reply) : ""),
  };
}

/** The last finished exchange and the caller's last words, for a call whose thread is not on screen. */
function liveThreadRows(projection: LiveThreadProjection | null | undefined): readonly string[] {
  const messages = projection?.messages.filter((message) => !message.streaming) ?? [];
  const last = [
    messages.findLast((message) => liveMessageAuthor(message) === "user"),
    messages.findLast((message) => message.role === "user"),
    messages.findLast((message) => message.role === "assistant"),
  ];
  return messages
    .filter((message) => last.includes(message))
    .map(
      (message) => liveMessageAuthor(message) + ": " + visibleLiveMessage(message, "unmeasured"),
    );
}

export type LiveThreadFeed = {
  read: () => LiveThreadState;
  rows: LiveThreadReader;
  /** The messages waiting in the thread's queue, in the order they run. */
  queue: () => readonly LiveQueueEntry[];
  /** Calls back with each changed state until the signal aborts. */
  subscribe: (listener: (state: LiveThreadState) => void, signal: AbortSignal) => void;
};

export function liveThreadFeed<T extends { projection: LiveThreadProjection } | null>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<T>,
): LiveThreadFeed & { queueSteerTarget: () => RunId } {
  const read = () => liveThreadState(registry.get(atom)?.projection);
  return {
    read,
    rows: () => liveThreadRows(registry.get(atom)?.projection),
    queue: () => liveQueueEntries(registry.get(atom)?.projection),
    queueSteerTarget: () => {
      const activeRun = resolveActiveThreadRun(registry.get(atom)?.projection ?? { runs: [] });
      if (activeRun === null) throw new Error("Nothing is running, so there is no run to steer.");
      return activeRun.id;
    },
    subscribe(listener, signal) {
      if (signal.aborted) return;
      let last = JSON.stringify({ ...read(), runningFor: null });
      const stop = registry.subscribe(atom, (thread) => {
        const state = liveThreadState(thread?.projection);
        const key = JSON.stringify({ ...state, runningFor: null });
        if (key === last) return;
        last = key;
        listener(state);
      });
      signal.addEventListener("abort", stop, { once: true });
    },
  };
}

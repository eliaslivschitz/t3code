import type { LiveCallEvent } from "./geminiLive.ts";
import type { LiveThreadState } from "./liveThreadFeed.ts";

/** What a call's caption strip shows: the latest line, the latest action and the agent's state. */
export type LiveCaptions = {
  readonly speaker: "user" | "model" | null;
  readonly text: string;
  readonly action: Extract<LiveCallEvent, { type: "action" }> | null;
  readonly thread: LiveThreadState | null;
  readonly reconnecting: boolean;
};

const emptyLiveCaptions: LiveCaptions = {
  speaker: null,
  text: "",
  action: null,
  thread: null,
  reconnecting: false,
};

const CAPTION_CHARS = 220;

function reduceLiveCaptions(state: LiveCaptions, event: LiveCallEvent): LiveCaptions {
  switch (event.type) {
    case "caption": {
      const text =
        event.text.length > CAPTION_CHARS ? "…" + event.text.slice(-CAPTION_CHARS) : event.text;
      if (!text) return state;
      // The caller starting a new line retires the last action; the reply that follows keeps it.
      const action = event.speaker === "user" && state.speaker !== "user" ? null : state.action;
      return { ...state, speaker: event.speaker, text, action };
    }
    case "action":
      return { ...state, action: event };
    case "thread":
      return { ...state, thread: event.state };
    case "connection":
      return { ...state, reconnecting: event.state === "reconnecting" };
  }
}

/** Holds one call's captions so only the strip that shows them re-renders per spoken chunk. */
export type LiveCaptionsStore = {
  readonly get: () => LiveCaptions;
  readonly subscribe: (listener: () => void) => () => void;
  readonly apply: (event: LiveCallEvent) => void;
};

export function createLiveCaptionsStore(): LiveCaptionsStore {
  let state = emptyLiveCaptions;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    apply(event) {
      const next = reduceLiveCaptions(state, event);
      if (next === state) return;
      state = next;
      for (const listener of listeners) listener();
    },
  };
}

/** True while the agent has work in hand, which is when a caller wants to hear how it is going. */
export function liveThreadBusy(state: LiveThreadState | null) {
  return (
    state !== null &&
    ["preparing", "queued", "starting", "running", "waiting"].includes(state.status)
  );
}

/** The one status a caption strip shows, so web and mobile word the same moments. */
export type LiveCaptionStatus =
  | { kind: "reconnecting" }
  | { kind: "sent" }
  | { kind: "notSent" }
  | { kind: "stopped" }
  | { kind: "notStopped" }
  | { kind: "update" }
  | { kind: "checked" }
  | { kind: "notChecked" }
  | { kind: "waiting"; request: string }
  | { kind: "working"; step: string | null };

export function liveCaptionStatus(captions: LiveCaptions): LiveCaptionStatus | null {
  if (captions.reconnecting) return { kind: "reconnecting" };
  const { action, thread } = captions;
  if (action) {
    const done = action.state === "done";
    switch (action.action) {
      case "send":
        return done ? { kind: "sent" } : { kind: "notSent" };
      case "stop":
        return done ? { kind: "stopped" } : { kind: "notStopped" };
      case "update":
        return { kind: "update" };
      default:
        return done ? { kind: "checked" } : { kind: "notChecked" };
    }
  }
  if (thread?.waitingFor) return { kind: "waiting", request: thread.waitingFor };
  return liveThreadBusy(thread) ? { kind: "working", step: thread?.step ?? null } : null;
}

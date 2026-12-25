import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";
import type { LiveCallEvent } from "./geminiLive.ts";
import { liveThreadBusy, type LiveThreadState } from "./liveThreadFeed.ts";

/** What a call's caption strip shows: the latest line, the latest action and the agent's state. */
export type LiveCaptions = {
  readonly speaker: "user" | "model" | null;
  readonly text: string;
  readonly action: Extract<LiveCallEvent, { type: "action" }> | null;
  readonly thread: LiveThreadState | null;
  readonly connection: "connecting" | "live" | "reconnecting";
  /** Another app has the microphone, so nobody can hear the call. */
  readonly held: boolean;
};

const emptyLiveCaptions: LiveCaptions = {
  speaker: null,
  text: "",
  action: null,
  thread: null,
  connection: "connecting",
  held: false,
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
      return { ...state, connection: event.state };
    case "hold":
      return { ...state, held: event.held };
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

/** The one status a caption strip shows, so web and mobile word the same moments. */
export type LiveCaptionStatus =
  | { kind: "held" }
  | { kind: "reconnecting" }
  | { kind: "sent" }
  | { kind: "notSent" }
  | { kind: "stopped" }
  | { kind: "notStopped" }
  | { kind: "acted" }
  | { kind: "notActed" }
  | { kind: "update" }
  | { kind: "checked" }
  | { kind: "notChecked" }
  | { kind: "waiting"; request: string }
  | { kind: "working"; step: string | null };

export function liveCaptionStatus(captions: LiveCaptions): LiveCaptionStatus | null {
  if (captions.held) return { kind: "held" };
  if (captions.connection === "reconnecting") return { kind: "reconnecting" };
  const { action, thread } = captions;
  if (action) {
    const done = action.state === "done";
    switch (action.action) {
      case "send":
        return done ? { kind: "sent" } : { kind: "notSent" };
      case "stop":
        return done ? { kind: "stopped" } : { kind: "notStopped" };
      case "queue":
      case "ui":
      case "agent":
        return done ? { kind: "acted" } : { kind: "notActed" };
      case "update":
        return { kind: "update" };
      default:
        return done ? { kind: "checked" } : { kind: "notChecked" };
    }
  }
  if (thread?.waitingFor) return { kind: "waiting", request: thread.waitingFor };
  return liveThreadBusy(thread) ? { kind: "working", step: thread?.step ?? null } : null;
}

/** What the strip says before anyone has spoken. */
export function liveCaptionPlaceholder(captions: LiveCaptions, resolve: M = mSource): string {
  return captions.connection === "connecting"
    ? resolve(msg`Connecting…`)
    : resolve(msg`Listening…`);
}

export function liveCaptionStatusText(
  status: LiveCaptionStatus | null,
  resolve: M = mSource,
): string | null {
  if (!status) return null;
  switch (status.kind) {
    case "held":
      return resolve(msg`On hold while another app uses the microphone`);
    case "reconnecting":
      return resolve(msg`Reconnecting…`);
    case "sent":
      return resolve(msg`Sent to the thread`);
    case "notSent":
      return resolve(msg`Not sent to the thread`);
    case "stopped":
      return resolve(msg`Stopped the agent`);
    case "notStopped":
      return resolve(msg`Could not stop the agent`);
    case "acted":
      return resolve(msg`Done in T3 Code`);
    case "notActed":
      return resolve(msg`Could not do that in T3 Code`);
    case "update":
      return resolve(msg`Update from the thread`);
    case "checked":
      return resolve(msg`Checked the thread`);
    case "notChecked":
      return resolve(msg`Could not read the thread`);
    case "waiting":
      return resolve(msg`Agent is waiting: ${{ request: status.request }}`);
    case "working":
      return status.step
        ? resolve(msg`Agent is working: ${{ step: status.step }}`)
        : resolve(msg`Agent is working`);
  }
}

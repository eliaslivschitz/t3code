import {
  assistantCallOptions,
  createLiveCaptionsStore,
  createLiveLevels,
  liveCallRequests,
  type LiveCallFailure,
  type LiveCallOptions,
  type LiveCaptionsStore,
  type LiveLevels,
  type LiveProvider,
} from "@t3tools/client-runtime/voice-input";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useSyncExternalStore } from "react";

import { resolveLiveComposerDraftTarget, type ComposerThreadTarget } from "../composerDraftStore";
import { readPreparedConnection } from "../state/session";
import { openGeminiLive, shareGeminiScreen } from "./geminiLive";
import { webLiveNotebook } from "./geminiLiveNotebook";
import { openWebAssistantInput, webAssistantPipelines } from "./assistantPipeline";
import { runEnvironmentSpeech } from "./runEnvironmentSpeech";

/** How the composer that shows the call tells the window's pill, which shows it otherwise. */
export const LIVE_CALL_PRESENTER = "live-call";

/** The composer a call began in. */
export type LiveCallOwner = {
  readonly target: ComposerThreadTarget;
  readonly environmentId: EnvironmentId;
  readonly open: () => void;
};

export type LiveCallProblem =
  | LiveCallFailure
  | "microphone-blocked"
  | "microphone-missing"
  | "microphone-failed"
  | "microphone-lost";

type LiveCall = {
  /** Connecting also while a call that lost its line looks for a new one. */
  readonly phase: "connecting" | "active";
  readonly provider: LiveProvider;
  readonly owner: LiveCallOwner;
  readonly title: string;
  readonly captions: LiveCaptionsStore | null;
  readonly levels: LiveLevels;
  readonly sharing: "camera" | "screen" | null;
};

type Run = {
  readonly abort: AbortController;
  sendFrame: Awaited<ReturnType<typeof openGeminiLive>> | null;
  share: AbortController | null;
};

// The computer has one microphone, so the app has one call, and the call outlives any one screen.
let call: LiveCall | null = null;
let run: Run | null = null;
let otherWindows: BroadcastChannel | undefined;
const listeners = new Set<() => void>();

function publish(next: LiveCall | null) {
  call = next;
  for (const listener of listeners) listener();
}

export const readLiveCall = () => call;

export function useLiveCall() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => call,
  );
}

/** The machine that hosts the thread. A draft can move to another one before it is sent. */
function hostOf({ target, environmentId }: LiveCallOwner): EnvironmentId {
  const live = resolveLiveComposerDraftTarget(target);
  return live === null || typeof live === "string" ? environmentId : live.environmentId;
}

function microphoneProblem(error: unknown): LiveCallProblem {
  const name = typeof error === "object" && error !== null && "name" in error ? error.name : "";
  if (name === "NotAllowedError") return "microphone-blocked";
  return name === "NotFoundError" ? "microphone-missing" : "microphone-failed";
}

export function endLiveCall() {
  const ended = run;
  if (!ended) return;
  run = null;
  publish(null);
  ended.share?.abort();
  ended.abort.abort();
}

function endCallsInOtherWindows() {
  if (typeof BroadcastChannel === "undefined") return;
  if (!otherWindows) {
    otherWindows = new BroadcastChannel("t3-live-call");
    otherWindows.onmessage = endLiveCall;
  }
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel is scoped to the origin
  otherWindows.postMessage(null);
}

/** Calls the provider chosen on this device. A call that is already running ends first. */
export function startLiveCall(
  owner: LiveCallOwner,
  options: LiveCallOptions,
  onProblem: (problem: LiveCallProblem, provider: LiveProvider, machine: string) => void,
) {
  endLiveCall();
  endCallsInOtherWindows();
  const book = webLiveNotebook();
  let session;
  try {
    session = assistantCallOptions(options, book, webAssistantPipelines, openWebAssistantInput);
  } catch {
    onProblem("pipeline", book.provider(), "");
    return;
  }
  const { provider, preferences } = session;
  const captions = preferences.captions ? createLiveCaptionsStore() : null;
  const levels = createLiveLevels();
  const prepared = () => readPreparedConnection(hostOf(owner));
  const machine = prepared()?.label ?? "";
  const current: Run = { abort: new AbortController(), sendFrame: null, share: null };
  const { signal } = current.abort;
  run = current;
  const title = options.thread ?? "";
  publish({ phase: "connecting", provider, owner, title, captions, levels, sharing: null });
  const update = (next: Partial<LiveCall>) => {
    if (run === current && call) publish({ ...call, ...next });
  };
  const close = (problem: LiveCallProblem | null) => {
    if (run !== current) return;
    endLiveCall();
    if (problem) onProblem(problem, provider, prepared()?.label ?? machine);
  };
  openGeminiLive(
    {
      ...session,
      ...liveCallRequests(session, prepared, (effect) => runEnvironmentSpeech(effect, { signal })),
      onRecord: book.saveCall,
      onLevel: levels.set,
      onEvent(event) {
        captions?.apply(event);
        if (event.type === "connection")
          update({ phase: event.state === "live" ? "active" : "connecting" });
      },
    },
    signal,
    close,
  ).then(
    (sendFrame) => {
      current.sendFrame = sendFrame;
    },
    (error: unknown) => close(microphoneProblem(error)),
  );
}

export function stopLiveSharing() {
  if (!run?.share || !call) return;
  run.share.abort();
  run.share = null;
  publish({ ...call, sharing: null });
}

/** Shows the model the camera or the screen. Rejects when the browser refuses to share it. */
export async function shareLiveVideo(source: "camera" | "screen") {
  const current = run;
  if (!current || !call) return;
  stopLiveSharing();
  const share = new AbortController();
  current.share = share;
  publish({ ...call, sharing: source });
  try {
    await shareGeminiScreen(share.signal, (jpeg) => sendLiveImage(jpeg), stopLiveSharing, source);
  } catch (error) {
    if (share.signal.aborted) return;
    stopLiveSharing();
    throw error;
  }
}

/** False when the line is down or no call runs. */
export function sendLiveImage(jpegBase64: string, force = false) {
  return run?.sendFrame?.(jpegBase64, force) ?? false;
}

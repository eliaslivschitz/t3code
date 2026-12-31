import { voiceInputBlocksSubmission } from "@t3tools/client-runtime/voice-input";
import { useSyncExternalStore } from "react";

import type { HexLiveSession, HexLiveTarget } from "./hexLiveSession";

/** The live dictation and the draft it writes into, wherever the editor that started it went. */
export type RunningHexDictation = {
  readonly session: HexLiveSession;
  readonly target: HexLiveTarget;
  readonly label: string | null;
  readonly open: (() => void) | null;
};

let running: RunningHexDictation | null = null;
const listeners = new Set<() => void>();

function publish(next: RunningHexDictation | null) {
  running = next;
  for (const listener of listeners) listener();
}

export function startHexDictation(dictation: RunningHexDictation): Promise<void> {
  const { session } = dictation;
  publish(dictation);
  const isRunning = () => running?.session === session;
  const settle = () => {
    if (session.state.phase !== "idle" && isRunning()) return;
    unsubscribe();
    if (isRunning()) publish(null);
  };
  const started = session.start(dictation.target);
  const unsubscribe = session.subscribe(settle);
  settle();
  return started;
}

/** The editor is about to go, or to show another draft. */
export function leaveHexEditor(ownerKey: string): void {
  if (running?.target.ownerKey === ownerKey) running.session.leaveEditor(false);
}

/** The editor shows another draft. A draft that is stored outside of it goes on listening. */
export function leaveHexDictation(ownerKey: string): void {
  if (running?.target.ownerKey !== ownerKey) return;
  if (running.target.readDraftText() === null) running.session.onOwnerChanged(ownerKey);
}

/** An editor shows the draft again. */
export function adoptHexDictation(target: HexLiveTarget): void {
  if (running?.target.ownerKey !== target.ownerKey) return;
  running.session.adopt(target);
  publish({ ...running, target });
}

/** The live dictation that holds the microphone. */
export function activeHexDictation(): RunningHexDictation | null {
  return running && voiceInputBlocksSubmission(running.session.state) ? running : null;
}

export function useRunningHexDictation(): RunningHexDictation | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => running,
  );
}

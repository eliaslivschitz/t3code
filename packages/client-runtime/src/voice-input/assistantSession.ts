import type { VoiceInputPhase } from "./controller.ts";

export type AssistantSessionStep =
  | "call"
  | "stop-dictation"
  | "ask"
  | "offline"
  | "start"
  | "wait"
  | "unavailable";

/**
 * What the assistant's own window does next. Only "start" opens the microphone, and only after the
 * user asked to talk: with the phone's assistant gesture, or with a tap in the window.
 */
export function assistantSessionStep(state: {
  readonly asked: boolean;
  readonly inCall: boolean;
  readonly dictation: readonly VoiceInputPhase[];
  /** The assistant's thread is known and its machine is connected. */
  readonly ready: boolean;
  readonly offline: boolean;
  /** A press may open the microphone only soon after it. */
  readonly tooLate: boolean;
}): AssistantSessionStep {
  if (state.inCall) return "call";
  if (!state.asked) return "ask";
  if (state.tooLate) return state.offline ? "offline" : "unavailable";
  // A second recording never starts beside the first. The gesture ends the one that runs.
  if (state.dictation.some((phase) => phase !== "idle" && phase !== "error"))
    return "stop-dictation";
  // The thread and its machine can still look ready from before the connection went.
  if (state.offline) return "offline";
  return state.ready ? "start" : "wait";
}

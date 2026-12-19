import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";

/**
 * Whether the dictation level floats above the composer. The editor always stays readable. Hex
 * live writes into it as it hears and only shows the level while recording: Hex's own
 * "Finishing…" note takes that spot afterwards.
 */
export function resolveDictationLayout(input: {
  phase: VoiceInputState["phase"];
  hexLiveMode: boolean;
}): { levelFloats: boolean } {
  const { phase } = input;
  return {
    levelFloats: phase === "recording" || (phase === "transcribing" && !input.hexLiveMode),
  };
}

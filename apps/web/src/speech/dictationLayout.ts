import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";

/**
 * Where the dictation level goes. The built-in recorder holds the transcript back, so an empty
 * draft is covered by a level row. Hex live writes into the editor as it hears, so the draft always
 * stays readable and its level floats above the composer, only while recording: Hex's own "Finishing…"
 * note takes that spot afterwards.
 */
export function resolveDictationLayout(input: {
  phase: VoiceInputState["phase"];
  draftHadText: boolean;
  hexLiveMode: boolean;
}): { coversDraft: boolean; levelFloats: boolean } {
  const { phase } = input;
  const covers = phase === "recording" || phase === "transcribing" || phase === "post-processing";
  const floats = phase === "recording" || (phase === "transcribing" && !input.hexLiveMode);
  return {
    coversDraft: !input.hexLiveMode && !input.draftHadText && covers,
    levelFloats: (input.draftHadText || input.hexLiveMode) && floats,
  };
}

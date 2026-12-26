import { recordingTranscripts } from "@t3tools/client-runtime/voice-input";

const key = "t3.recording-transcripts";
export const webTranscripts = recordingTranscripts({
  read: () => localStorage.getItem(key),
  write: (value) => localStorage.setItem(key, value),
});

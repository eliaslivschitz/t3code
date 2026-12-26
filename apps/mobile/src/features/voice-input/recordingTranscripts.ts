import { recordingTranscripts } from "@t3tools/client-runtime/voice-input";
import Storage from "expo-sqlite/kv-store";

const key = "t3.recording-transcripts";
export const mobileTranscripts = recordingTranscripts({
  read: () => Storage.getItemSync(key),
  write: (value) => Storage.setItem(key, value),
});

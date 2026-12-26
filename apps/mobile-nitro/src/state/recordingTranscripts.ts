import { recordingTranscripts } from "@t3tools/client-runtime/voice-input";
import { t3Platform } from "../platform/native.ts";

const file = "recording-transcripts.json";
export const nitroTranscripts = recordingTranscripts({
  read: () => t3Platform().readCacheFileSync(file),
  write: (value) => t3Platform().writeCacheFile(file, value),
});

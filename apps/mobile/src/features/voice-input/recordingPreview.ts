import { replayRecording } from "@t3tools/client-runtime/voice-input";
import { appAtomRegistry } from "../../state/atom-registry";
import { uuidv4 } from "../../lib/uuid";
import { localRecordingStepsAtom, phoneSteps } from "./phoneSteps";
import { decodeRecording } from "./voiceDestination";
import { Directory, File, Paths } from "expo-file-system";
import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";
import { encodeSpeechWav } from "@t3tools/shared/speech";

type Recording = { readonly name: string; readonly sizeBytes: number };
const directory = () => new Directory(Paths.cache, "recognition-previews");

export async function recordingPreviewFile(environmentId: string, recording: Recording) {
  const key = JSON.stringify([environmentId, recording.name, recording.sizeBytes]);
  const id = await digestStringAsync(CryptoDigestAlgorithm.SHA256, key);
  return new File(directory(), id + ".wav");
}

export async function cacheRecordingPreview(
  environmentId: string,
  recording: Recording,
  pcm: Uint8Array,
) {
  const file = await recordingPreviewFile(environmentId, recording);
  const cache = directory();
  cache.create({ idempotent: true });
  // Private, evictable and bounded independently of drafts and uploads.
  let total = pcm.byteLength + 44;
  for (const old of cache
    .list()
    .filter((entry): entry is File => entry instanceof File && entry.uri !== file.uri)
    .sort((a, b) => (b.modificationTime ?? 0) - (a.modificationTime ?? 0))) {
    total += old.size;
    if (total > 64 * 1024 * 1024) old.delete();
  }
  // Publish only after the entire WAV is readable.
  const pending = new File(cache, uuidv4() + ".part");
  try {
    await pending.write(encodeSpeechWav({ s16le: pcm }));
    await pending.move(file);
  } catch (error) {
    if (pending.exists) pending.delete();
    throw error;
  }
}

export async function replayOnPhone(uri: string, signal: AbortSignal) {
  const download = /^https?:/.test(uri) ? new File(Paths.cache, uuidv4() + ".audio") : null;
  try {
    if (download) await File.downloadFileAsync(uri, download, { signal });
    signal.throwIfAborted();
    const pcm = await decodeRecording(download?.uri ?? uri);
    const steps = appAtomRegistry.get(localRecordingStepsAtom);
    if (!steps) throw new Error("Studio pipeline unavailable");
    const result = await replayRecording(pcm, steps, signal, (input) =>
      phoneSteps.open({ ...input, localOnly: true }),
    );
    const file = new File(Paths.cache, uuidv4() + ".wav");
    const dispose = () => {
      if (file.exists) file.delete();
    };
    try {
      await file.write(encodeSpeechWav({ s16le: result.pcm }));
      signal.throwIfAborted();
    } catch (error) {
      dispose();
      throw error;
    }
    signal.addEventListener("abort", dispose, { once: true });
    return { uri: file.uri, text: result.text };
  } finally {
    if (download?.exists) download.delete();
  }
}

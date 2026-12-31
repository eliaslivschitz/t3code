import { createKeptRecordings, type KeptRecording } from "@t3tools/client-runtime/voice-input";
import { Directory, File, Paths } from "expo-file-system";
import Storage from "expo-sqlite/kv-store";

import type { HexPcmRecorderHandle } from "../../native/hexPcmRecorder";
import { uuidv4 } from "../../lib/uuid";

const KEY = "t3.kept-recordings";
/** Half a second. Less than that is a microphone that was opened and closed. */
const SMALLEST_BYTES = 4_000;

// Only the name is stored, because iOS moves the app's folder on every update.
const folder = () => new Directory(Paths.document, "kept-recordings");
const fileOf = (name: string) => new File(folder(), name);

export const keptRecordings = createKeptRecordings({
  read: () => Storage.getItemSync(KEY),
  write: (value) => Storage.setItemSync(KEY, value),
  deleteFile: (name) => {
    const file = fileOf(name);
    if (file.exists) file.delete();
  },
});

export const keptRecordingUri = (recording: KeptRecording) => fileOf(recording.uri).uri;
export const keptRecordingOf = (uri: string) => keptRecordings.byUri(uri.split("/").at(-1) ?? "");

type Owner = { readonly ownerKey: string; readonly label?: string | null | undefined };

function begin(owner: Owner, extension: string) {
  const id = uuidv4();
  const name = `${id}.${extension}`;
  keptRecordings.begin({
    id,
    ownerKey: owner.ownerKey,
    label: owner.label ?? null,
    uri: name,
    startedAt: Date.now(),
  });
  return { id, uri: fileOf(name).uri };
}

/** Starts the copy that stays readable if Android stops the app. Null where that is not possible. */
export function beginSafetyCopy(recorder: HexPcmRecorderHandle, owner: Owner): string | null {
  if (!recorder.keepCopy) return null;
  const { id, uri } = begin(owner, "aac");
  try {
    recorder.keepCopy(uri);
    return id;
  } catch {
    keptRecordings.drop(id);
    return null;
  }
}

export function keepSafetyCopy(id: string, fromMillis = 0) {
  if (hasSound(id)) keptRecordings.keep(id, fromMillis);
  else keptRecordings.drop(id);
}

function hasSound(id: string) {
  const entry = keptRecordings.byId(id);
  if (!entry) return false;
  const file = fileOf(entry.uri);
  return file.exists && (file.size ?? 0) >= SMALLEST_BYTES;
}

/** What the listed recordings take up, in bytes. */
export const keptRecordingsSize = (recordings: ReadonlyArray<KeptRecording>) =>
  recordings.reduce((sum, { uri }) => sum + (fileOf(uri).size ?? 0), 0);

/** Below this the phone itself starts to fail, and a recording could end in the middle of a write. */
const LOWEST_FREE_BYTES = 200 * 1024 ** 2;
export function isStorageLow() {
  try {
    return Paths.availableDiskSpace < LOWEST_FREE_BYTES;
  } catch {
    return false;
  }
}

/** Takes over a finished recording that has no safety copy. */
export function keepRecordingFile(uri: string, owner: Owner) {
  folder().create({ idempotent: true, intermediates: true });
  const kept = begin(owner, uri.split(".").at(-1) ?? "m4a");
  void new File(uri).move(new File(kept.uri)).then(
    () => keepSafetyCopy(kept.id),
    () => keptRecordings.drop(kept.id),
  );
}

/** Recordings of an app that Android stopped in the middle, without the ones that never began. */
export function dropEmptyRecordings() {
  for (const { id } of keptRecordings.list()) if (!hasSound(id)) keptRecordings.drop(id);
}

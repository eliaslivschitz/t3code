import { storedValue } from "./storedValue";

/** An on/off camera preference kept on the phone. */
function cameraToggle(key: string, fallback: boolean) {
  const store = storedValue({
    key,
    fallback,
    read: (saved) => saved === "1",
    write: (on) => (on ? "1" : "0"),
  });
  return { ...store, save: (next: boolean) => store.update(() => next) };
}

/** Off: a tap records a single take and holding the shutter records a clip. On: every tap starts or stops a clip. */
export const clipTapMode = cameraToggle("t3code.camera.clip-tap-mode.v1", false);

/** On: a take's video leaves the phone once the computer proves it holds the same bytes. */
export const deleteAfterUpload = cameraToggle("t3code.camera.delete-after-upload.v1", true);

const downloadsSince = storedValue<number | null>({
  key: "t3code.camera.auto-download.v1",
  fallback: null,
  read: (saved) => Number(saved) || null,
  write: (since) => String(since ?? 0),
});

/** On: an edit that is finished from then on comes to the phone by itself. */
export const autoDownload = {
  load: async () => {
    const since = await downloadsSince.load();
    return since === undefined ? undefined : since !== null;
  },
  snapshot: () => downloadsSince.snapshot() !== null,
  subscribe: downloadsSince.subscribe,
  save: (next: boolean) => downloadsSince.update((since) => (next ? (since ?? Date.now()) : null)),
  since: () => downloadsSince.snapshot() ?? Infinity,
};

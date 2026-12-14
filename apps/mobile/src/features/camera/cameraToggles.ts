import * as SecureStore from "expo-secure-store";

/** An on/off camera preference kept on the phone; reads come from memory after the first load. */
function cameraToggle(key: string, fallback: boolean) {
  let cached: boolean | undefined;
  return {
    async load(): Promise<boolean> {
      if (cached === undefined) {
        cached = await SecureStore.getItemAsync(key).then(
          (value) => (value === null ? fallback : value === "1"),
          () => fallback,
        );
      }
      return cached;
    },
    snapshot: (): boolean => cached ?? fallback,
    save(next: boolean): void {
      cached = next;
      void SecureStore.setItemAsync(key, next ? "1" : "0").catch(() => undefined);
    },
  };
}

/** Off: a tap records a single take and holding the shutter records a clip. On: every tap starts or stops a clip. */
export const clipTapMode = cameraToggle("t3code.camera.clip-tap-mode.v1", false);

/** On: a take's video leaves the phone once the computer proves it holds the same bytes. */
export const deleteAfterUpload = cameraToggle("t3code.camera.delete-after-upload.v1", true);

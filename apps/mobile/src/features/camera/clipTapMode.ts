import * as SecureStore from "expo-secure-store";

const key = "t3code.camera.clip-tap-mode.v1";
let cached: boolean | undefined;

/** Off: a tap records a single take and holding the shutter records a clip. On: every tap starts or stops a clip. */
export async function loadClipTapMode(): Promise<boolean> {
  if (cached === undefined) {
    cached = await SecureStore.getItemAsync(key).then(
      (value) => value === "1",
      () => false,
    );
  }
  return cached;
}

export function clipTapModeSnapshot(): boolean {
  return cached ?? false;
}

export function saveClipTapMode(next: boolean): void {
  cached = next;
  void SecureStore.setItemAsync(key, next ? "1" : "0").catch(() => undefined);
}

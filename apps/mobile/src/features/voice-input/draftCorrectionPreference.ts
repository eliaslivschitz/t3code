import * as SecureStore from "expo-secure-store";

const key = "t3code.voice.draft-correction.v1";
let enabled = false;

export function draftCorrectionEnabled(): boolean {
  return enabled;
}

export async function loadDraftCorrectionEnabled(): Promise<boolean> {
  try {
    enabled = (await SecureStore.getItemAsync(key)) === "1";
  } catch {
    enabled = false;
  }
  return enabled;
}

export function chooseDraftCorrection(next: boolean): void {
  enabled = next;
  void SecureStore.setItemAsync(key, next ? "1" : "0").catch(() => undefined);
}

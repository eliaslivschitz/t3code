import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";
import { File, Paths } from "expo-file-system";
import { Platform } from "react-native";
import { useSyncExternalStore } from "react";

type DocumentRelease = { id: string; html: string };
let applied: DocumentRelease | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const useWhatsAppDocument = () => useSyncExternalStore(subscribe, () => applied);
export const useAppliedWhatsAppDocumentId = () =>
  useSyncExternalStore(subscribe, () => applied?.id ?? null);

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// The caller passes Expo's downloaded manifest after the signed archive has been accepted.
export async function applyWhatsAppDocument(manifest: unknown): Promise<boolean> {
  if (Platform.OS !== "android" || !record(manifest) || typeof manifest.id !== "string")
    return false;
  const extra = manifest.extra;
  if (!record(extra) || extra.t3Plugin !== "whatsapp" || !record(extra.t3Document)) return false;
  const { key, sha256 } = extra.t3Document;
  if (
    typeof key !== "string" ||
    !/^[a-f0-9]{32}$/.test(key) ||
    typeof sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    !Array.isArray(manifest.assets) ||
    !manifest.assets.some(
      (asset: unknown) =>
        record(asset) &&
        asset.key === key &&
        asset.fileExtension === ".html" &&
        asset.url === `https://updates.t3plus.invalid/assets/${sha256}`,
    )
  ) {
    throw new Error("Invalid WhatsApp document release");
  }
  if (applied?.id === manifest.id) return true;
  // Expo Android's FileDownloader names downloaded assets <key><extension>. Verify the
  // exact text we hand to WebView; shared files and mutable local pointers are never loaded.
  const file = new File(Paths.document, ".expo-internal", `${key}.html`);
  if (!file.exists) return false;
  if (file.size < 1 || file.size > 16 * 1024 * 1024)
    throw new Error("Invalid WhatsApp document size");
  const html = await file.text();
  if ((await digestStringAsync(CryptoDigestAlgorithm.SHA256, html)) !== sha256) {
    throw new Error("WhatsApp document integrity check failed");
  }
  applied = { id: manifest.id, html };
  for (const listener of listeners) listener();
  return true;
}

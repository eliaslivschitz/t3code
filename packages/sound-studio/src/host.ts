import { pcm16, wavHeader, type Track } from "./store.ts";
import { SR } from "./types.ts";

interface Bridge {
  postMessage(message: string): void;
  onmessage: ((e: MessageEvent<string>) => void) | null;
}
const bridge = (globalThis as unknown as { t3plusAndroid?: Bridge }).t3plusAndroid;
/** True inside T3Code+ on the phone, where the page may save files and vibrate. */
export const onPhone = bridge !== undefined;

let calls = 0;
const waiting = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
if (bridge)
  bridge.onmessage = (e) => {
    const m = JSON.parse(e.data) as { id?: string; ok?: boolean; result?: unknown; error?: string },
      w = m.id ? waiting.get(m.id) : undefined;
    if (!w) return;
    waiting.delete(m.id!);
    if (m.ok === false) w.reject(new Error(m.error ?? "הטלפון סירב לפעולה"));
    else w.resolve(m.result);
  };
const call = (method: string, params: Record<string, unknown>) =>
  new Promise<unknown>((resolve, reject) => {
    const id = `studio-${++calls}`;
    waiting.set(id, { resolve, reject });
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a WebMessageListener port takes no origin.
    bridge!.postMessage(JSON.stringify({ id, method, params }));
  });

const base64 = (b: Uint8Array) => {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};
const FOLDER = "/sdcard/Download/אולפן קול";
const safe = (name: string) =>
  name
    .replace(/[\\/:*?"<>|\n]/g, " ")
    .trim()
    .slice(0, 80) || "הקלטה";

function browserSave(name: string, parts: BlobPart[], type: string) {
  const url = URL.createObjectURL(new Blob(parts, { type })),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return "הקובץ ירד";
}
export async function saveText(name: string, text: string) {
  const file = `${safe(name)}.txt`;
  if (!bridge) return browserSave(file, [text], "text/plain;charset=utf-8");
  await call("files", {
    action: "write",
    path: `${FOLDER}/${file}`,
    base64: base64(new TextEncoder().encode(text)),
  });
  return "נשמר בתיקייה הורדות, אולפן קול";
}
/** Writes in pieces, so a recording of several hours never sits in memory as a whole. */
export async function saveWav(name: string, track: Track, onShare: (share: number) => void) {
  const file = `${safe(name)}.wav`,
    step = 30 * SR,
    parts: BlobPart[] = [wavHeader(track.samples)];
  if (bridge)
    await call("files", {
      action: "write",
      path: `${FOLDER}/${file}`,
      base64: base64(wavHeader(track.samples)),
    });
  for (let at = 0; at < track.samples; at += step) {
    const bytes = pcm16(await track.read(at, at + step));
    if (bridge)
      await call("files", {
        action: "write",
        path: `${FOLDER}/${file}`,
        base64: base64(bytes),
        append: true,
      });
    else parts.push(bytes);
    onShare(Math.min(1, (at + step) / track.samples));
  }
  return bridge ? "נשמר בתיקייה הורדות, אולפן קול" : browserSave(file, parts, "audio/wav");
}
export const vibrate = (pattern: number[]) => {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    // Not allowed before the first touch.
  }
};

interface Gpu {
  requestAdapter(): Promise<{ readonly features: { has(name: string): boolean } } | null>;
}
const adapter = async () => {
  try {
    return await (navigator as unknown as { gpu?: Gpu }).gpu?.requestAdapter();
  } catch {
    return undefined;
  }
};
export const hasGpu = async () => Boolean(await adapter());
/** Half-precision models need a graphics chip that can count that way. */
export const hasHalfGpu = async () => (await adapter())?.features.has("shader-f16") ?? false;

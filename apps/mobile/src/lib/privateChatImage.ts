import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { threadPageCacheFileStem } from "@t3tools/client-runtime/thread-page-cache";
import { readImageDimensions } from "@t3tools/shared/imageDimensions";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { writeFileAtomically } from "./atomic-file";

const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const MAX_CHAT_IMAGE_BYTES = 256 * 1024 * 1024;
let pendingWriteBytes = 0;

type ImageResponse = Pick<Response, "status" | "headers" | "arrayBuffer">;

export function downloadChatImage(load: () => Promise<ImageResponse | null>, signal: AbortSignal) {
  const attempt = Effect.tryPromise({
    try: async () => {
      if (signal.aborted) return null;
      const response = await load();
      if (!response || response.status === 408 || response.status === 429 || response.status >= 500)
        throw new Error("Chat image temporarily unavailable");
      if (response.status !== 200) return null;
      const length = response.headers.get("content-length");
      const expected = length === null ? null : Number(length);
      if (
        expected !== null &&
        (!Number.isSafeInteger(expected) || expected <= 0 || expected > MAX_IMAGE_BYTES)
      )
        return null;
      const bytes = new Uint8Array(await response.arrayBuffer());
      const encoding = response.headers.get("content-encoding");
      // fetch returns decoded bytes, while a compressed response reports its encoded length.
      if (
        expected !== null &&
        (!encoding || encoding === "identity") &&
        bytes.byteLength !== expected
      )
        throw new Error("Incomplete chat image");
      return bytes;
    },
    catch: () => "ChatImageDownloadFailed" as const,
  });
  return Effect.runPromise(
    attempt.pipe(
      Effect.retry({ times: 2, schedule: Schedule.exponential(1000) }),
      Effect.orElseSucceed(() => null),
    ),
    { signal },
  );
}

const directory = async (environmentId: EnvironmentId) => {
  const { Directory, Paths } = await import("expo-file-system");
  return new Directory(Paths.document, "chat-images", threadPageCacheFileStem(environmentId));
};

export async function clearChatImages(environmentId: EnvironmentId) {
  try {
    const dir = await directory(environmentId);
    if (dir.exists) dir.delete();
  } catch {}
}

export async function privateChatImage(
  environmentId: EnvironmentId,
  id: string,
  name: string,
  load: () => Promise<Uint8Array | null>,
  signal: AbortSignal,
) {
  const { File, Directory, Paths } = await import("expo-file-system");
  const extension = /\.(?:png|jpe?g|webp|gif)$/i.exec(name)?.[0];
  if (!extension || signal.aborted) return null;
  const file = new File(await directory(environmentId), threadPageCacheFileStem(id) + extension);
  if (file.exists && file.size > 0) return file.uri;
  const root = new Directory(Paths.document, "chat-images");
  const spaceLeft = () =>
    MAX_CHAT_IMAGE_BYTES -
    (root.exists ? (root.size ?? MAX_CHAT_IMAGE_BYTES) : 0) -
    pendingWriteBytes;
  if (spaceLeft() <= 0) return null;
  const bytes = await load();
  if (
    !bytes ||
    signal.aborted ||
    bytes.byteLength > MAX_IMAGE_BYTES ||
    bytes.byteLength > spaceLeft() ||
    !readImageDimensions(bytes)
  )
    return null;
  // Reserve capacity across concurrently mounted feeds. Keep existing offline copies intact.
  pendingWriteBytes += bytes.byteLength;
  try {
    await writeFileAtomically(file, bytes);
    return file.uri;
  } finally {
    pendingWriteBytes -= bytes.byteLength;
  }
}

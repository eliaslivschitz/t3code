import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { threadPageCacheFileStem } from "@t3tools/client-runtime/thread-page-cache";
import { readImageDimensions } from "@t3tools/shared/imageDimensions";
import { writeFileAtomically } from "./atomic-file";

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
  const { File } = await import("expo-file-system");
  const extension = /\.(?:png|jpe?g|webp|gif)$/i.exec(name)?.[0];
  if (!extension || signal.aborted) return null;
  const file = new File(await directory(environmentId), threadPageCacheFileStem(id) + extension);
  if (file.exists && file.size > 0) return file.uri;
  const bytes = await load();
  if (
    !bytes ||
    signal.aborted ||
    bytes.byteLength > 16 * 1024 * 1024 ||
    !readImageDimensions(bytes)
  )
    return null;
  await writeFileAtomically(file, bytes);
  return file.uri;
}

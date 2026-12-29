import { threadPageCacheFileStem } from "@t3tools/client-runtime/thread-page-cache";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { writeFileAtomically } from "./atomic-file";

const THREAD_PAGES_DIR = "thread-pages";

// Lazy so Node unit tests importing EnvironmentCacheStore never load expo-file-system.
const loadFileSystem = () => import("expo-file-system");

const threadPageLocation = async (ref: ScopedThreadRef) => {
  const { Directory, File, Paths } = await loadFileSystem();
  const dir = new Directory(
    new Directory(Paths.document, THREAD_PAGES_DIR),
    threadPageCacheFileStem(ref.environmentId),
  );
  return new File(dir, `${threadPageCacheFileStem(ref.threadId)}.html`);
};

export async function readThreadPageFile(ref: ScopedThreadRef): Promise<string | null> {
  try {
    const file = await threadPageLocation(ref);
    if (!file.exists) return null;
    return await file.text();
  } catch {
    return null;
  }
}

export async function threadPageFileExists(ref: ScopedThreadRef): Promise<boolean> {
  try {
    return (await threadPageLocation(ref)).exists;
  } catch {
    return false;
  }
}

export async function writeThreadPageFile(ref: ScopedThreadRef, html: string): Promise<void> {
  const file = await threadPageLocation(ref);
  await writeFileAtomically(file, html);
}

export async function deleteThreadPageFile(ref: ScopedThreadRef): Promise<void> {
  try {
    const file = await threadPageLocation(ref);
    if (file.exists) file.delete();
  } catch {}
}

export async function clearEnvironmentThreadPageFiles(environmentId: EnvironmentId): Promise<void> {
  try {
    const { Directory, Paths } = await loadFileSystem();
    const dir = new Directory(
      new Directory(Paths.document, THREAD_PAGES_DIR),
      threadPageCacheFileStem(environmentId),
    );
    if (dir.exists) dir.delete();
  } catch {}
}

export async function clearAllThreadPageFiles(): Promise<void> {
  try {
    const { Directory, Paths } = await loadFileSystem();
    const dir = new Directory(Paths.document, THREAD_PAGES_DIR);
    if (dir.exists) dir.delete();
  } catch {}
}

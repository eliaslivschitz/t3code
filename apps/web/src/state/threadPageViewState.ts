import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  createThreadPageViewStore,
  MAX_THREAD_PAGE_VIEWS,
} from "@t3tools/client-runtime/thread-page-view-state";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { readThreadPageStoredView } from "@t3tools/shared/threadPage";

import { resolveStorage } from "~/lib/storage";

const PREFIX = "t3code:thread-page-view:v1:";
// The app's other saved state shares the browser's five megabytes with these.
const MAX_STORED_CHARS = 1024 * 1024;

/** Reading the property already fails where the browser blocks it. */
function deviceStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

const storage = resolveStorage(deviceStorage());
const storageName = (ref: ScopedThreadRef) => PREFIX + scopedThreadKey(ref);

const storedNames = (prefix: string) => {
  try {
    return Object.keys(deviceStorage() ?? {}).filter((name) => name.startsWith(prefix));
  } catch {
    return [];
  }
};

function readRaw(name: string): string {
  try {
    return deviceStorage()?.getItem(name) ?? "";
  } catch {
    return "";
  }
}

function dropOldest() {
  const views = storedNames(PREFIX).map((name) => {
    const payload = readRaw(name);
    return { name, size: payload.length, savedAt: readThreadPageStoredView(payload)?.savedAt ?? 0 };
  });
  views.sort((left, right) => right.savedAt - left.savedAt);
  let size = 0;
  for (const [index, view] of views.entries()) {
    size += view.size;
    if (index >= MAX_THREAD_PAGE_VIEWS || size > MAX_STORED_CHARS) {
      storage.removeItem(view.name);
      written.delete(view.name);
    }
  }
}

const written = new Set<string>();

const store = createThreadPageViewStore({
  load: (ref) => storage.getItem(storageName(ref)),
  save: (ref, payload) => {
    const name = storageName(ref);
    storage.setItem(name, payload);
    // Reading them all back is work, so only a thread that may be new to the storage asks for it.
    if (written.has(name)) return;
    written.add(name);
    dropOldest();
  },
});

/** Keeps the view of a thread page as it opens, and gives back the one from before. */
export const openThreadPageView = store.open;

/** The thread is deleted, so nothing will open its page again. */
export function forgetThreadPageView(ref: ScopedThreadRef) {
  const name = storageName(ref);
  store.remove(ref);
  written.delete(name);
  storage.removeItem(name);
}

/** The environment is removed from this device. */
export function forgetEnvironmentThreadPageViews(environmentId: EnvironmentId) {
  store.clear(environmentId);
  for (const name of storedNames(`${PREFIX}${environmentId}:`)) {
    written.delete(name);
    storage.removeItem(name);
  }
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("pagehide", store.flush);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") store.flush();
  });
}

import { createHotThreadKeepAliveTracker } from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts";

import { appAtomRegistry } from "./registry.ts";

export const nitroHotThreadTracker = createHotThreadKeepAliveTracker(
  "nitro:hot-thread-keep-alive:tracker",
);

export function recordNitroHotThreadViewed(ref: ScopedThreadRef): void {
  nitroHotThreadTracker.recordThreadViewed(appAtomRegistry, ref);
}

export function recordNitroHotThreadLeft(ref: ScopedThreadRef): void {
  nitroHotThreadTracker.recordThreadLeft(appAtomRegistry, ref);
}

export function recordNitroHotThreadSent(ref: ScopedThreadRef): void {
  nitroHotThreadTracker.recordThreadSent(appAtomRegistry, ref);
}

export function forgetNitroHotThread(ref: ScopedThreadRef): void {
  nitroHotThreadTracker.forgetThread(appAtomRegistry, ref);
}

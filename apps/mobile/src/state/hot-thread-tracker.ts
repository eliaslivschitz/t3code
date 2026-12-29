import { createHotThreadKeepAliveTracker } from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { appAtomRegistry } from "./atom-registry";

export const mobileHotThreadTracker = createHotThreadKeepAliveTracker(
  "mobile-hot-thread-keep-alive:tracker",
);

export function recordMobileHotThreadViewed(ref: ScopedThreadRef): void {
  mobileHotThreadTracker.recordThreadViewed(appAtomRegistry, ref);
}

export function recordMobileHotThreadLeft(ref: ScopedThreadRef): void {
  mobileHotThreadTracker.recordThreadLeft(appAtomRegistry, ref);
}

export function recordMobileHotThreadSent(ref: ScopedThreadRef): void {
  mobileHotThreadTracker.recordThreadSent(appAtomRegistry, ref);
}

export function forgetMobileHotThread(ref: ScopedThreadRef): void {
  mobileHotThreadTracker.forgetThread(appAtomRegistry, ref);
}

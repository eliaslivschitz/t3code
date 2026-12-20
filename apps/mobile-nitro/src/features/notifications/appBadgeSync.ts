import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { summarizeDoneThreadsForBadge } from "@t3tools/client-runtime/state/thread-status";
import { Atom } from "effect/reactivity";
import { Platform } from "nitro-ui-core";

import { t3Platform } from "../../platform/native.ts";
import { environmentCatalog, environmentShell } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentThreadShells } from "../../state/threads.ts";

const MAX_TIMEOUT_MS = 2_147_483_647;

const readyAtom = Atom.make((get) => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  if (!catalog.isReady) return false;
  let hasEnabled = false;
  for (const environmentId of enabledEnvironmentIds(catalog)) {
    hasEnabled = true;
    if (get(environmentShell.stateValueAtom(environmentId)).status !== "empty") {
      return true;
    }
  }
  return !hasEnabled;
});

function setIosBadgeCount(count: number): void {
  try {
    t3Platform().setNotificationBadgeCount(count);
  } catch {
    // Non-fatal on stub runtimes.
  }
}

export function installDoneThreadAppBadge(): () => void {
  if (Platform.OS !== "ios") {
    return () => {};
  }

  let disposed = false;
  let lastCount: number | null = null;
  let snoozeTimer: ReturnType<typeof setTimeout> | null = null;

  const clearSnoozeTimer = () => {
    if (snoozeTimer === null) return;
    clearTimeout(snoozeTimer);
    snoozeTimer = null;
  };

  const sync = () => {
    if (disposed) return;
    clearSnoozeTimer();
    if (!appAtomRegistry.get(readyAtom)) return;
    const nowMs = Date.now();
    const { count, nextSnoozeWakeMs } = summarizeDoneThreadsForBadge(
      appAtomRegistry.get(environmentThreadShells.navigationThreadShellsAtom),
      nowMs,
    );
    if (nextSnoozeWakeMs !== null) {
      const delayMs = Math.min(Math.max(1, nextSnoozeWakeMs - nowMs), MAX_TIMEOUT_MS);
      snoozeTimer = setTimeout(() => {
        snoozeTimer = null;
        sync();
      }, delayMs);
    }
    if (count !== lastCount) {
      lastCount = count;
      setIosBadgeCount(count);
    }
  };

  const unsubscribes = [
    appAtomRegistry.subscribe(readyAtom, sync, { immediate: true }),
    appAtomRegistry.subscribe(environmentThreadShells.navigationThreadShellsAtom, sync, {
      immediate: true,
    }),
  ];

  return () => {
    if (disposed) return;
    disposed = true;
    clearSnoozeTimer();
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}

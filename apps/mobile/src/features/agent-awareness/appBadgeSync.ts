import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import {
  summarizeDoneThreadsForBadge,
  type ThreadDoneBadgeInput,
} from "@t3tools/client-runtime/state/thread-status";
import * as Notifications from "expo-notifications";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { Platform } from "react-native";

import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentShell } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";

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

export interface DoneThreadAppBadgeSyncDependencies<T extends ThreadDoneBadgeInput> {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly readyAtom: Atom.Atom<boolean>;
  readonly threadsAtom: Atom.Atom<ReadonlyArray<T>>;
  readonly setBadgeCount: (count: number) => void;
  readonly now?: () => number;
}

export function createDoneThreadAppBadgeSync<T extends ThreadDoneBadgeInput>(
  deps: DoneThreadAppBadgeSyncDependencies<T>,
): () => void {
  const now = deps.now ?? Date.now;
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
    if (!deps.registry.get(deps.readyAtom)) return;
    const nowMs = now();
    const { count, nextSnoozeWakeMs } = summarizeDoneThreadsForBadge(
      deps.registry.get(deps.threadsAtom),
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
      deps.setBadgeCount(count);
    }
  };

  const unsubscribes = [
    deps.registry.subscribe(deps.readyAtom, sync, { immediate: true }),
    deps.registry.subscribe(deps.threadsAtom, sync, { immediate: true }),
  ];

  return () => {
    if (disposed) return;
    disposed = true;
    clearSnoozeTimer();
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}

export function installDoneThreadAppBadge(): () => void {
  if (Platform.OS !== "ios") {
    // expo-notifications's setBadgeCountAsync(0) calls NotificationManager.cancelAll() on Android
    // (wiping ongoing Live Updates / T3+ notifications), and Android 8+ derives badges from active notifications.
    return () => {};
  }
  return createDoneThreadAppBadgeSync({
    registry: appAtomRegistry,
    readyAtom,
    threadsAtom: environmentThreadShells.navigationThreadShellsAtom,
    setBadgeCount: (count) => {
      void Notifications.setBadgeCountAsync(count).catch(() => undefined);
    },
  });
}

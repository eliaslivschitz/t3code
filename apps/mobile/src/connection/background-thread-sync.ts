import {
  enabledEnvironmentIds,
  type EnvironmentCatalogState,
} from "@t3tools/client-runtime/state/connections";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { AppRegistry, AppState, Platform } from "react-native";

import {
  isAndroidBatterySaverOn,
  isThreadSyncControlAvailable,
  isThreadSyncEnabled,
  isThreadSyncHolding,
  setThreadSyncEnabled,
  subscribeAndroidThreadSync,
} from "../lib/native/android-control";
import { appAtomRegistry } from "../state/atom-registry";
import { refreshHotThreadKeepAliveMode } from "../state/hot-thread-keep-alive";
import { environmentThreads } from "../state/threads";
import { environmentCatalog } from "./catalog";

const TASK_KEY = "T3ThreadSync";

// Keeps React Native timers eligible while the activity is paused. The service drives them.
if (Platform.OS === "android" && typeof AppRegistry.registerHeadlessTask === "function") {
  AppRegistry.registerHeadlessTask(TASK_KEY, () => async () => {
    await new Promise<void>(() => {});
  });
}

let installed = false;
let catalog: EnvironmentCatalogState | null = null;
const shellHolds = new Map<EnvironmentId, () => void>();

function releaseShells(): void {
  for (const unsubscribe of shellHolds.values()) unsubscribe();
  shellHolds.clear();
}

function reconcile(): void {
  if (
    !installed ||
    !catalog?.isReady ||
    !isThreadSyncEnabled() ||
    isAndroidBatterySaverOn() ||
    (AppState.currentState === "background" && !isThreadSyncHolding())
  ) {
    releaseShells();
    refreshHotThreadKeepAliveMode();
    return;
  }
  const wanted = new Set(enabledEnvironmentIds(catalog));
  for (const [environmentId, unsubscribe] of shellHolds) {
    if (!wanted.has(environmentId)) {
      unsubscribe();
      shellHolds.delete(environmentId);
    }
  }
  for (const environmentId of wanted) {
    if (shellHolds.has(environmentId)) continue;
    // The service outlives the activity. Its cache worker owns the shell subscription too.
    shellHolds.set(
      environmentId,
      appAtomRegistry.mount(environmentThreads.syncCacheAtom(environmentId)),
    );
  }
  refreshHotThreadKeepAliveMode();
}

export function readBackgroundThreadSyncEnabled(): boolean {
  return isThreadSyncEnabled();
}

export async function setBackgroundThreadSyncEnabled(enabled: boolean): Promise<void> {
  await setThreadSyncEnabled(enabled);
  reconcile();
}

/** Whether this device keeps a copy of every thread the environment lists. */
export const savesEveryThread = (environmentId: EnvironmentId): boolean =>
  shellHolds.has(environmentId);

/** Saves every thread again. A running sync only follows changes, so it misses cleared copies. */
export function restartBackgroundThreadSync(): void {
  for (const environmentId of shellHolds.keys()) {
    appAtomRegistry.refresh(environmentThreads.syncCacheAtom(environmentId));
  }
}

export function installBackgroundThreadSync(): () => void {
  if (!isThreadSyncControlAvailable()) return () => {};
  installed = true;
  const unsubscribeSync = subscribeAndroidThreadSync(reconcile);
  const appState = AppState.addEventListener("change", reconcile);
  const unsubscribe = appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, (next) => {
    catalog = next;
    reconcile();
  });
  catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
  reconcile();
  return () => {
    installed = false;
    appState.remove();
    unsubscribeSync();
    unsubscribe();
    catalog = null;
    releaseShells();
  };
}

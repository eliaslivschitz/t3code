import {
  enabledEnvironmentIds,
  type EnvironmentCatalogState,
} from "@t3tools/client-runtime/state/connections";
import type { EnvironmentId } from "@t3tools/contracts";
import { AppRegistry, Platform } from "react-native";

import {
  isThreadSyncControlAvailable,
  isThreadSyncEnabled,
  setThreadSyncEnabled,
} from "../lib/native/android-control";
import { appAtomRegistry } from "../state/atom-registry";
import { refreshHotThreadKeepAliveMode } from "../state/hot-thread-keep-alive";
import { environmentShell } from "../state/shell";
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
  if (!installed || catalog === null || !catalog.isReady || !isThreadSyncEnabled()) {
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
    // The activity's React tree unmounts when the app is swiped away. This subscription
    // keeps the shell stream alive in the process the sync service holds open.
    shellHolds.set(
      environmentId,
      appAtomRegistry.subscribe(environmentShell.stateValueAtom(environmentId), () => {}),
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

export function installBackgroundThreadSync(): () => void {
  if (!isThreadSyncControlAvailable()) return () => {};
  installed = true;
  const unsubscribe = appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, (next) => {
    catalog = next;
    reconcile();
  });
  catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
  reconcile();
  if (isThreadSyncEnabled()) void setThreadSyncEnabled(true);
  return () => {
    installed = false;
    unsubscribe();
    catalog = null;
    releaseShells();
  };
}

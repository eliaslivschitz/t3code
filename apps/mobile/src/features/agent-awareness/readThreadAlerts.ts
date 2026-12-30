import {
  hasUnseenCompletion,
  resolveThreadRequest,
} from "@t3tools/client-runtime/state/thread-status";
import * as Atom from "effect/reactivity/Atom";

import { subscribeAppActive } from "../../lib/appState";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentShell } from "../../state/shell";
import { environmentThreadShells } from "../../state/threads";
import { androidThreadAlertPaths, cancelAndroidThreadAlerts } from "./androidNotifications";
import { clearAlertOfThreadOnScreen } from "./notificationNavigation";
import { encodeThreadDeepLink } from "./notificationPayload";

/** Visited threads with nothing left to see. A cached list can predate the alert, so it has none. */
const readThreadsAtom = Atom.make((get) =>
  [
    ...get(environmentThreadShells.navigationThreadShellsAtom),
    // Listed in Settings or on their project's page, but they alert like any thread.
    ...get(environmentThreadShells.markedThreadsAtom),
  ].filter(
    (shell) =>
      shell.lastVisitedAt &&
      resolveThreadRequest(shell) === null &&
      !hasUnseenCompletion(shell) &&
      get(environmentShell.stateValueAtom(shell.environmentId)).status === "live",
  ),
);

/** Removes a thread's Android alert once the thread was read, here or on another device. */
export function installReadThreadAlertCleanup(): () => void {
  let visits = new Map<string, string>();
  const sync = () => {
    const previous = visits;
    visits = new Map();
    const read: string[] = [];
    for (const shell of appAtomRegistry.get(readThreadsAtom)) {
      const path = encodeThreadDeepLink({ environmentId: shell.environmentId, threadId: shell.id });
      if (path === null || !shell.lastVisitedAt) continue;
      visits.set(path, shell.lastVisitedAt);
      if (previous.get(path) !== shell.lastVisitedAt) read.push(path);
    }
    if (read.length === 0) return;
    const alerts = new Set(androidThreadAlertPaths());
    for (const path of read) if (alerts.has(path)) cancelAndroidThreadAlerts(path);
  };
  const stops = [
    appAtomRegistry.subscribe(readThreadsAtom, sync, { immediate: true }),
    subscribeAppActive(clearAlertOfThreadOnScreen),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}

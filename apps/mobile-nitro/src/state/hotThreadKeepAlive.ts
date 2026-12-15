import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  createHotThreadKeepAlive,
  type HotThreadKeepAliveMode,
} from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { currentAppState, onAppStateChange } from "../platform/deviceSignals.ts";
import { environmentCatalog, environmentPresentations } from "./environments.ts";
import {
  forgetNitroHotThread,
  nitroHotThreadTracker,
  recordNitroHotThreadLeft,
  recordNitroHotThreadSent,
  recordNitroHotThreadViewed,
} from "./hotThreadTracker.ts";
import { appAtomRegistry } from "./registry.ts";
import { serverEnvironment } from "./server.ts";
import { threadOutboxAtom } from "./threadOutbox.ts";
import {
  acknowledgedThreadMessagesAtom,
  environmentThreadShells,
  inFlightDirectSendThreadsAtom,
  pruneCaughtUpAcknowledgedMessages,
  threadStateAtom,
  undeliveredThreadKeysAtom,
} from "./threads.ts";

export {
  forgetNitroHotThread,
  recordNitroHotThreadLeft,
  recordNitroHotThreadSent,
  recordNitroHotThreadViewed,
};

function resolveKeepAliveMode(
  state: string,
  previous: HotThreadKeepAliveMode,
): HotThreadKeepAliveMode {
  if (state === "active") return "foreground";
  if (state === "background") return "background";
  return previous;
}

const keepAliveModeAtom = Atom.make<HotThreadKeepAliveMode>(
  resolveKeepAliveMode(currentAppState(), "foreground"),
).pipe(Atom.keepAlive, Atom.withLabel("nitro:hot-thread-keep-alive:mode"));

const inFlightSendThreadsAtom = Atom.make((get): ReadonlyArray<ScopedThreadRef> => {
  const seen = new Set<string>();
  const refs: Array<ScopedThreadRef> = [];
  const push = (ref: ScopedThreadRef) => {
    const key = scopedThreadKey(ref);
    if (seen.has(key)) return;
    seen.add(key);
    refs.push(ref);
  };
  for (const chat of get(threadOutboxAtom)) {
    if (chat.failure === undefined) {
      push({ environmentId: chat.environmentId, threadId: chat.threadId });
    }
  }
  for (const ref of get(inFlightDirectSendThreadsAtom)) {
    push(ref);
  }
  for (const message of get(acknowledgedThreadMessagesAtom)) {
    push({ environmentId: message.environmentId, threadId: message.threadId });
  }
  return refs;
}).pipe(Atom.withLabel("nitro:hot-thread-keep-alive:in-flight"));

const excludedThreadsAtom = Atom.make((get): ReadonlyArray<ScopedThreadRef> => {
  const refs: Array<ScopedThreadRef> = [];
  for (const key of get(undeliveredThreadKeysAtom)) {
    const ref = parseScopedThreadKey(key);
    if (ref !== null) refs.push(ref);
  }
  return refs;
}).pipe(Atom.withLabel("nitro:hot-thread-keep-alive:excluded"));

const hotThreadKeepAlive = createHotThreadKeepAlive({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  connectionPhaseAtom: environmentPresentations.connectionPhaseAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
  threadsAtom: environmentThreadShells.environmentThreadsAtom,
  inFlightSendThreadsAtom,
  excludedThreadsAtom,
  stateAtom: threadStateAtom,
  modeAtom: keepAliveModeAtom,
  trackerAtom: nitroHotThreadTracker.trackerAtom,
  onInFlightThreadState: pruneCaughtUpAcknowledgedMessages,
  labelPrefix: "nitro:hot-thread-keep-alive",
});

export function installHotThreadKeepAlive(): () => void {
  appAtomRegistry.update(keepAliveModeAtom, (current) =>
    resolveKeepAliveMode(currentAppState(), current),
  );
  const unmountPool = appAtomRegistry.mount(hotThreadKeepAlive.keepAliveAtom);
  const stopAppState = onAppStateChange((state) => {
    appAtomRegistry.update(keepAliveModeAtom, (current) => resolveKeepAliveMode(state, current));
  });
  return () => {
    stopAppState();
    unmountPool();
  };
}

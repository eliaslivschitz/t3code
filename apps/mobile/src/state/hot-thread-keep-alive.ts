import {
  createHotThreadKeepAlive,
  type HotThreadKeepAliveMode,
} from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import { AppState } from "react-native";

import { environmentCatalog } from "../connection/catalog";
import { isThreadSyncHolding } from "../lib/native/android-control";
import { scopedThreadKey } from "../lib/scopedEntities";
import {
  acknowledgedThreadMessagesAtom,
  pruneCaughtUpAcknowledgedThreadMessagesFromState,
} from "./acknowledged-thread-messages";
import { appAtomRegistry } from "./atom-registry";
import {
  forgetMobileHotThread,
  mobileHotThreadTracker,
  recordMobileHotThreadLeft,
  recordMobileHotThreadSent,
  recordMobileHotThreadViewed,
} from "./hot-thread-tracker";
import {
  pendingThreadCreationOutcomesAtom,
  selectThreadCreationDetail,
} from "./pending-thread-creation";
import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";
import { threadOutboxManager } from "./thread-outbox";
import { environmentThreads, environmentThreadShells } from "./threads";

export {
  forgetMobileHotThread,
  recordMobileHotThreadLeft,
  recordMobileHotThreadSent,
  recordMobileHotThreadViewed,
};

function resolveKeepAliveMode(
  state: string | null | undefined,
  previous: HotThreadKeepAliveMode,
): HotThreadKeepAliveMode {
  if (state === "active") return "foreground";
  if (state === "background") return isThreadSyncHolding() ? "background-held" : "background";
  return previous;
}

const keepAliveModeAtom = Atom.make<HotThreadKeepAliveMode>(
  resolveKeepAliveMode(AppState?.currentState, "foreground"),
).pipe(Atom.keepAlive, Atom.withLabel("mobile-hot-thread-keep-alive:mode"));

const inFlightSendThreadsAtom = Atom.make((get): ReadonlyArray<ScopedThreadRef> => {
  const seen = new Set<string>();
  const refs: Array<ScopedThreadRef> = [];
  const push = (ref: ScopedThreadRef) => {
    const key = scopedThreadKey(ref.environmentId, ref.threadId);
    if (seen.has(key)) return;
    seen.add(key);
    refs.push(ref);
  };
  for (const messages of Object.values(get(threadOutboxManager.queuedMessagesByThreadKeyAtom))) {
    const first = messages[0];
    if (first !== undefined) {
      push({ environmentId: first.environmentId, threadId: first.threadId });
    }
  }
  for (const message of get(acknowledgedThreadMessagesAtom)) {
    push({ environmentId: message.environmentId, threadId: message.threadId });
  }
  return refs;
}).pipe(Atom.withLabel("mobile-hot-thread-keep-alive:in-flight"));

// Mirrors selectThreadCreationDetail so pending and failed creation ids never mount a cold 404.
const excludedThreadsAtom = Atom.make((get): ReadonlyArray<ScopedThreadRef> => {
  const queuedMessagesByThreadKey = get(threadOutboxManager.queuedMessagesByThreadKeyAtom);
  const outcomes = get(pendingThreadCreationOutcomesAtom);
  const candidates = new Map<string, ScopedThreadRef>();
  for (const [key, messages] of Object.entries(queuedMessagesByThreadKey)) {
    const creation = messages.find((message) => message.creation !== undefined);
    if (creation !== undefined) {
      candidates.set(key, { environmentId: creation.environmentId, threadId: creation.threadId });
    }
  }
  for (const [key, outcome] of Object.entries(outcomes)) {
    if (!candidates.has(key)) {
      candidates.set(key, {
        environmentId: outcome.message.environmentId,
        threadId: outcome.message.threadId,
      });
    }
  }
  const refs: Array<ScopedThreadRef> = [];
  for (const [key, ref] of candidates) {
    const { detailRef } = selectThreadCreationDetail({
      threadRef: ref,
      threadKey: key,
      queuedMessagesByThreadKey,
      outcomes,
    });
    if (detailRef === null) refs.push(ref);
  }
  return refs;
}).pipe(Atom.withLabel("mobile-hot-thread-keep-alive:excluded"));

const hotThreadKeepAlive = createHotThreadKeepAlive({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  connectionPhaseAtom: environmentPresentations.connectionPhaseAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
  threadsAtom: environmentThreadShells.environmentThreadsAtom,
  inFlightSendThreadsAtom,
  excludedThreadsAtom,
  stateAtom: environmentThreads.stateAtom,
  modeAtom: keepAliveModeAtom,
  trackerAtom: mobileHotThreadTracker.trackerAtom,
  onInFlightThreadState: pruneCaughtUpAcknowledgedThreadMessagesFromState,
  labelPrefix: "mobile-hot-thread-keep-alive",
});

export function refreshHotThreadKeepAliveMode(): void {
  appAtomRegistry.update(keepAliveModeAtom, (current) =>
    resolveKeepAliveMode(AppState?.currentState, current),
  );
}

export function installHotThreadKeepAlive(): () => void {
  refreshHotThreadKeepAliveMode();
  const unmountPool = appAtomRegistry.mount(hotThreadKeepAlive.keepAliveAtom);
  const appStateSub = AppState.addEventListener("change", (state) => {
    appAtomRegistry.update(keepAliveModeAtom, (current) => resolveKeepAliveMode(state, current));
  });
  const memorySub = AppState.addEventListener("memoryWarning", () => {
    hotThreadKeepAlive.evictForMemoryPressure(appAtomRegistry);
  });
  return () => {
    appStateSub.remove();
    memorySub.remove();
    unmountPool();
  };
}

// oxlint-disable effecttsgo/global-timers -- The settle-grace timer runs in web and native clients, outside an Effect runtime.
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";
import { type EnvironmentCatalogState, enabledEnvironmentIds } from "./connections.ts";
import { arrayElementsEqual, parseThreadKey, threadKey, threadRefsEqual } from "./entities.ts";
import type { EnvironmentThreadState } from "./threadState.ts";

const HOT_THREAD_RECENT_LIMIT = 3;
const HOT_THREAD_FOREGROUND_CAP = 6;
const HOT_THREAD_BACKGROUND_HELD_CAP = 3;
export const HOT_THREAD_SETTLE_GRACE_MS = 30_000;

const MAX_RECENT_HISTORY = 32;
const MAX_ENGAGED_HISTORY = 64;
const NO_THREADS: ReadonlyArray<ScopedThreadRef> = Object.freeze([]);
const NO_KEYS: ReadonlySet<string> = new Set();

export type HotThreadKeepAliveMode = "foreground" | "background-held" | "background";

export interface HotThreadKeepAliveTracker {
  /** Currently open threads, most recently opened last. */
  readonly openThreadKeys: ReadonlyArray<string>;
  /** Most recently viewed threads, newest first. */
  readonly recentThreadKeys: ReadonlyArray<string>;
  /** Threads the user opened or sent to in this session, newest first. */
  readonly engagedThreadKeys: ReadonlyArray<string>;
  /** Set on memory pressure until the next user view or send. */
  readonly memoryEvicted: boolean;
  /** Bumped on memory pressure so internal settle timers reset. */
  readonly evictionEpoch: number;
}

export interface HotThreadSettleState {
  readonly evictionEpoch: number;
  readonly activeKeys: ReadonlySet<string>;
  readonly settlingUntilByKey: ReadonlyMap<string, number>;
  readonly sentKeys: ReadonlySet<string>;
}

export const EMPTY_HOT_THREAD_KEEP_ALIVE_TRACKER: HotThreadKeepAliveTracker = {
  openThreadKeys: [],
  recentThreadKeys: [],
  engagedThreadKeys: [],
  memoryEvicted: false,
  evictionEpoch: 0,
};

export const EMPTY_HOT_THREAD_SETTLE_STATE: HotThreadSettleState = {
  evictionEpoch: 0,
  activeKeys: NO_KEYS,
  settlingUntilByKey: new Map(),
  sentKeys: NO_KEYS,
};

function pushFrontUnique(
  list: ReadonlyArray<string>,
  key: string,
  limit: number,
): ReadonlyArray<string> {
  if (list[0] === key) return list;
  const next = [key];
  for (const item of list) {
    if (item === key) continue;
    next.push(item);
    if (next.length >= limit) break;
  }
  return next;
}

function pushBackUnique(list: ReadonlyArray<string>, key: string): ReadonlyArray<string> {
  if (list.at(-1) === key) return list;
  return [...list.filter((item) => item !== key), key];
}

function recordHotThreadViewed(
  tracker: HotThreadKeepAliveTracker,
  ref: ScopedThreadRef,
): HotThreadKeepAliveTracker {
  const key = threadKey(ref);
  return {
    openThreadKeys: pushBackUnique(tracker.openThreadKeys, key),
    recentThreadKeys: pushFrontUnique(tracker.recentThreadKeys, key, MAX_RECENT_HISTORY),
    engagedThreadKeys: pushFrontUnique(tracker.engagedThreadKeys, key, MAX_ENGAGED_HISTORY),
    memoryEvicted: false,
    evictionEpoch: tracker.evictionEpoch,
  };
}

function recordHotThreadLeft(
  tracker: HotThreadKeepAliveTracker,
  ref: ScopedThreadRef,
): HotThreadKeepAliveTracker {
  const key = threadKey(ref);
  if (!tracker.openThreadKeys.includes(key)) return tracker;
  return {
    ...tracker,
    openThreadKeys: tracker.openThreadKeys.filter((item) => item !== key),
  };
}

function recordHotThreadSent(
  tracker: HotThreadKeepAliveTracker,
  ref: ScopedThreadRef,
): HotThreadKeepAliveTracker {
  const key = threadKey(ref);
  return {
    ...tracker,
    engagedThreadKeys: pushFrontUnique(tracker.engagedThreadKeys, key, MAX_ENGAGED_HISTORY),
    memoryEvicted: false,
  };
}

function forgetHotThread(
  tracker: HotThreadKeepAliveTracker,
  ref: ScopedThreadRef,
): HotThreadKeepAliveTracker {
  const key = threadKey(ref);
  const inOpen = tracker.openThreadKeys.includes(key);
  const inRecent = tracker.recentThreadKeys.includes(key);
  const inEngaged = tracker.engagedThreadKeys.includes(key);
  if (!inOpen && !inRecent && !inEngaged) return tracker;
  return {
    ...tracker,
    openThreadKeys: inOpen
      ? tracker.openThreadKeys.filter((item) => item !== key)
      : tracker.openThreadKeys,
    recentThreadKeys: inRecent
      ? tracker.recentThreadKeys.filter((item) => item !== key)
      : tracker.recentThreadKeys,
    engagedThreadKeys: inEngaged
      ? tracker.engagedThreadKeys.filter((item) => item !== key)
      : tracker.engagedThreadKeys,
  };
}

function evictHotThreadsForMemoryPressure(
  tracker: HotThreadKeepAliveTracker,
): HotThreadKeepAliveTracker {
  return {
    openThreadKeys: [],
    recentThreadKeys: [],
    engagedThreadKeys: [],
    memoryEvicted: true,
    evictionEpoch: tracker.evictionEpoch + 1,
  };
}

export function shellThreadHasActiveRun(
  thread: Pick<OrchestrationV2ThreadShell, "status" | "activityRunStatus">,
): boolean {
  const status = thread.activityRunStatus ?? thread.status;
  return (
    status === "preparing" ||
    status === "queued" ||
    status === "starting" ||
    status === "running" ||
    status === "waiting"
  );
}

export interface StepHotThreadKeepAliveInput {
  readonly mode: HotThreadKeepAliveMode;
  readonly eligibleEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly activeRunThreadKeys: ReadonlySet<string>;
  readonly inFlightSendThreadKeys: ReadonlySet<string>;
  readonly excludedThreadKeys?: ReadonlySet<string> | undefined;
}

export interface StepHotThreadKeepAliveResult {
  readonly keptThreads: ReadonlyArray<ScopedThreadRef>;
  readonly settleState: HotThreadSettleState;
  readonly nextWakeAt: number | null;
}

export function stepHotThreadKeepAlive(
  tracker: HotThreadKeepAliveTracker,
  previousSettle: HotThreadSettleState,
  input: StepHotThreadKeepAliveInput,
  now: number,
): StepHotThreadKeepAliveResult {
  if (tracker.memoryEvicted) {
    return {
      keptThreads: NO_THREADS,
      settleState: {
        evictionEpoch: tracker.evictionEpoch,
        activeKeys: NO_KEYS,
        settlingUntilByKey: new Map(),
        sentKeys: NO_KEYS,
      },
      nextWakeAt: null,
    };
  }

  const baseSettle =
    previousSettle.evictionEpoch === tracker.evictionEpoch
      ? previousSettle
      : {
          evictionEpoch: tracker.evictionEpoch,
          activeKeys: NO_KEYS,
          settlingUntilByKey: new Map<string, number>(),
          sentKeys: NO_KEYS,
        };

  const isEligible = (key: string): boolean => {
    if (input.excludedThreadKeys?.has(key) === true) return false;
    const ref = parseThreadKey(key);
    return input.eligibleEnvironmentIds.has(ref.environmentId);
  };

  const candidateSentKeys = new Set<string>();
  for (const key of baseSettle.sentKeys) {
    if (isEligible(key)) {
      candidateSentKeys.add(key);
    }
  }
  for (const key of input.inFlightSendThreadKeys) {
    if (isEligible(key)) {
      candidateSentKeys.delete(key);
      candidateSentKeys.add(key);
    }
  }

  const engagedSet = new Set<string>(tracker.engagedThreadKeys);
  for (const key of candidateSentKeys) engagedSet.add(key);

  const busyKeys = new Set<string>();
  for (const key of input.inFlightSendThreadKeys) {
    if (isEligible(key)) busyKeys.add(key);
  }
  for (const key of engagedSet) {
    if (isEligible(key) && input.activeRunThreadKeys.has(key)) {
      busyKeys.add(key);
    }
  }

  const settlingUntilByKey = new Map<string, number>();
  for (const [key, until] of baseSettle.settlingUntilByKey) {
    if (until > now && isEligible(key) && !busyKeys.has(key)) {
      settlingUntilByKey.set(key, until);
    }
  }
  for (const key of baseSettle.activeKeys) {
    if (!busyKeys.has(key) && isEligible(key) && engagedSet.has(key)) {
      settlingUntilByKey.set(key, now + HOT_THREAD_SETTLE_GRACE_MS);
    }
  }

  // Drop sent keys once their send, run, and settle grace have all ended, and cap history.
  const retainedSentKeys: Array<string> = [];
  for (const key of candidateSentKeys) {
    if (input.inFlightSendThreadKeys.has(key) || busyKeys.has(key) || settlingUntilByKey.has(key)) {
      retainedSentKeys.push(key);
    }
  }
  const sentKeys = new Set<string>(
    retainedSentKeys.length > MAX_ENGAGED_HISTORY
      ? retainedSentKeys.slice(-MAX_ENGAGED_HISTORY)
      : retainedSentKeys,
  );

  const settleState: HotThreadSettleState = {
    evictionEpoch: tracker.evictionEpoch,
    activeKeys: busyKeys,
    settlingUntilByKey,
    sentKeys,
  };

  if (input.mode === "background") {
    return { keptThreads: NO_THREADS, settleState, nextWakeAt: null };
  }

  const keptKeys: string[] = [];
  const keptSet = new Set<string>();
  const addKey = (key: string, cap: number): boolean => {
    if (keptKeys.length >= cap || keptSet.has(key) || !isEligible(key)) return false;
    keptSet.add(key);
    keptKeys.push(key);
    return true;
  };

  if (input.mode === "background-held") {
    const currentOpen = tracker.openThreadKeys.at(-1);
    if (currentOpen !== undefined) addKey(currentOpen, HOT_THREAD_BACKGROUND_HELD_CAP);
    for (const key of input.inFlightSendThreadKeys) {
      if (keptKeys.length >= HOT_THREAD_BACKGROUND_HELD_CAP) break;
      addKey(key, HOT_THREAD_BACKGROUND_HELD_CAP);
    }
    return {
      keptThreads: keptKeys.map(parseThreadKey),
      settleState,
      nextWakeAt: null,
    };
  }

  // Foreground priority: currently open thread, in-flight user sends, active engaged runs,
  // up to 3 most recently viewed threads, then recently settled threads within their 30s grace.
  for (let index = tracker.openThreadKeys.length - 1; index >= 0; index -= 1) {
    addKey(tracker.openThreadKeys[index]!, HOT_THREAD_FOREGROUND_CAP);
  }
  for (const key of input.inFlightSendThreadKeys) {
    addKey(key, HOT_THREAD_FOREGROUND_CAP);
  }
  for (const key of tracker.engagedThreadKeys) {
    if (busyKeys.has(key)) addKey(key, HOT_THREAD_FOREGROUND_CAP);
  }
  for (const key of busyKeys) {
    addKey(key, HOT_THREAD_FOREGROUND_CAP);
  }
  let recentEligible = 0;
  for (const key of tracker.recentThreadKeys) {
    if (!isEligible(key)) continue;
    addKey(key, HOT_THREAD_FOREGROUND_CAP);
    recentEligible += 1;
    if (recentEligible >= HOT_THREAD_RECENT_LIMIT) break;
  }
  const settlingNewestFirst = [...settlingUntilByKey.entries()].sort(
    ([, leftUntil], [, rightUntil]) => rightUntil - leftUntil,
  );
  for (const [key] of settlingNewestFirst) {
    addKey(key, HOT_THREAD_FOREGROUND_CAP);
  }

  let nextWakeAt: number | null = null;
  for (const until of settlingUntilByKey.values()) {
    if (nextWakeAt === null || until < nextWakeAt) {
      nextWakeAt = until;
    }
  }

  return {
    keptThreads: keptKeys.map(parseThreadKey),
    settleState,
    nextWakeAt,
  };
}

export function createHotThreadKeepAliveTracker(label = "hot-thread-keep-alive:tracker") {
  const trackerAtom = Atom.make<HotThreadKeepAliveTracker>(
    EMPTY_HOT_THREAD_KEEP_ALIVE_TRACKER,
  ).pipe(Atom.keepAlive, Atom.withLabel(label));
  return {
    trackerAtom,
    recordThreadViewed: (registry: AtomRegistry.AtomRegistry, ref: ScopedThreadRef) => {
      registry.update(trackerAtom, (current) => recordHotThreadViewed(current, ref));
    },
    recordThreadLeft: (registry: AtomRegistry.AtomRegistry, ref: ScopedThreadRef) => {
      registry.update(trackerAtom, (current) => recordHotThreadLeft(current, ref));
    },
    recordThreadSent: (registry: AtomRegistry.AtomRegistry, ref: ScopedThreadRef) => {
      registry.update(trackerAtom, (current) => recordHotThreadSent(current, ref));
    },
    forgetThread: (registry: AtomRegistry.AtomRegistry, ref: ScopedThreadRef) => {
      registry.update(trackerAtom, (current) => forgetHotThread(current, ref));
    },
    evictForMemoryPressure: (registry: AtomRegistry.AtomRegistry) => {
      registry.update(trackerAtom, evictHotThreadsForMemoryPressure);
    },
  };
}

/**
 * Keeps a bounded set of existing thread detail atoms mounted so switching back to hot threads
 * stays live without duplicate streams, screen effects, read receipts, or history expansion.
 */
export function createHotThreadKeepAlive<E>(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly connectionPhaseAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<EnvironmentConnectionPhase | undefined>;
  readonly serverConfigValueAtom: (environmentId: EnvironmentId) => Atom.Atom<ServerConfig | null>;
  readonly threadsAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<
    ReadonlyArray<Pick<OrchestrationV2ThreadShell, "id" | "status" | "activityRunStatus">>
  >;
  readonly inFlightSendThreadsAtom: Atom.Atom<ReadonlyArray<ScopedThreadRef>>;
  readonly excludedThreadsAtom?: Atom.Atom<ReadonlyArray<ScopedThreadRef>>;
  readonly stateAtom: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentThreadState, E>>;
  readonly modeAtom: Atom.Atom<HotThreadKeepAliveMode>;
  readonly trackerAtom?: Atom.Writable<HotThreadKeepAliveTracker>;
  /** Called when an in-flight kept thread's mounted raw state updates, e.g. to prune caught-up writes offscreen. */
  readonly onInFlightThreadState?: (ref: ScopedThreadRef, state: EnvironmentThreadState) => void;
  readonly labelPrefix?: string;
}) {
  const prefix = input.labelPrefix ?? "hot-thread-keep-alive";
  const now = () => {
    // oxlint-disable-next-line effecttsgo/global-date -- The post-settle grace window is wall-clock time.
    return Date.now();
  };
  const trackerAtom =
    input.trackerAtom ??
    Atom.make<HotThreadKeepAliveTracker>(EMPTY_HOT_THREAD_KEEP_ALIVE_TRACKER).pipe(
      Atom.keepAlive,
      Atom.withLabel(`${prefix}:tracker`),
    );

  // Config pushes arrive every few minutes; alwaysOn changes rarely.
  const alwaysOnAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(input.serverConfigValueAtom(environmentId))?.environment.alwaysOn),
  );

  // Memoize active thread ids per environment so unrelated shell updates do not rebuild the pool.
  const runningThreadIdsAtom = Atom.family((environmentId: EnvironmentId) => {
    let previous: ReadonlyArray<ThreadId> = [];
    return Atom.make((get): ReadonlyArray<ThreadId> => {
      const next = get(input.threadsAtom(environmentId)).flatMap((thread) =>
        shellThreadHasActiveRun(thread) ? [thread.id] : [],
      );
      if (arrayElementsEqual(previous, next)) return previous;
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`${prefix}:running:${environmentId}`));
  });

  let settleState = EMPTY_HOT_THREAD_SETTLE_STATE;
  const keepAliveAtom = Atom.make((get): ReadonlyArray<ScopedThreadRef> => {
    const mode = get(input.modeAtom);
    const tracker = get(trackerAtom);
    const catalog = get(input.catalogValueAtom);

    const eligibleEnvironmentIds = new Set<EnvironmentId>();
    const activeRunThreadKeys = new Set<string>();
    for (const environmentId of enabledEnvironmentIds(catalog)) {
      const alwaysOn = get(alwaysOnAtom(environmentId)) !== false;
      if (!alwaysOn && get(input.connectionPhaseAtom(environmentId)) !== "connected") {
        continue;
      }
      eligibleEnvironmentIds.add(environmentId);
      for (const threadId of get(runningThreadIdsAtom(environmentId))) {
        activeRunThreadKeys.add(threadKey({ environmentId, threadId }));
      }
    }

    const inFlightSendThreadKeys = new Set(get(input.inFlightSendThreadsAtom).map(threadKey));
    const excludedThreadKeys =
      input.excludedThreadsAtom === undefined
        ? undefined
        : new Set(get(input.excludedThreadsAtom).map(threadKey));

    const stepped = stepHotThreadKeepAlive(
      tracker,
      settleState,
      {
        mode,
        eligibleEnvironmentIds,
        activeRunThreadKeys,
        inFlightSendThreadKeys,
        excludedThreadKeys,
      },
      now(),
    );
    settleState = stepped.settleState;

    let active = true;
    get.addFinalizer(() => {
      active = false;
    });
    let inEval = true;
    for (const ref of stepped.keptThreads) {
      const atom = input.stateAtom(ref.environmentId, ref.threadId);
      const key = threadKey(ref);
      const isInFlight = inFlightSendThreadKeys.has(key);
      get.mount(atom);
      get.subscribe(
        atom,
        (result) => {
          if (!active || !AsyncResult.isSuccess(result)) return;
          const value = result.value;
          const isConfirmedDeleted = value.status === "deleted" && value.deletedConfirmed !== false;
          let hadSettleEntry = false;
          if (isConfirmedDeleted) {
            hadSettleEntry =
              settleState.activeKeys.has(key) ||
              settleState.settlingUntilByKey.has(key) ||
              settleState.sentKeys.has(key);
            if (hadSettleEntry) {
              const activeKeys = new Set(settleState.activeKeys);
              activeKeys.delete(key);
              const settlingUntilByKey = new Map(settleState.settlingUntilByKey);
              settlingUntilByKey.delete(key);
              const sentKeys = new Set(settleState.sentKeys);
              sentKeys.delete(key);
              settleState = {
                ...settleState,
                activeKeys,
                settlingUntilByKey,
                sentKeys,
              };
            }
          }
          if (isInFlight) {
            input.onInFlightThreadState?.(ref, value);
          }
          if (isConfirmedDeleted) {
            const beforeTracker = get.registry.get(trackerAtom);
            const afterTracker = forgetHotThread(beforeTracker, ref);
            if (afterTracker !== beforeTracker) {
              get.registry.set(trackerAtom, afterTracker);
            } else if (active && hadSettleEntry && !inEval) {
              get.refreshSelf();
            }
          }
        },
        { immediate: true },
      );
    }
    inEval = false;

    if (stepped.nextWakeAt !== null) {
      const timer = setTimeout(() => get.refreshSelf(), Math.max(0, stepped.nextWakeAt - now()));
      get.addFinalizer(() => clearTimeout(timer));
    }

    const previous = Option.getOrNull(get.self<ReadonlyArray<ScopedThreadRef>>());
    return previous !== null && threadRefsEqual(previous, stepped.keptThreads)
      ? previous
      : stepped.keptThreads;
  }).pipe(Atom.withLabel(prefix));

  return {
    keepAliveAtom,
    recordThreadViewed: (registry: AtomRegistry.AtomRegistry, ref: ScopedThreadRef) => {
      registry.update(trackerAtom, (current) => recordHotThreadViewed(current, ref));
    },
    recordThreadLeft: (registry: AtomRegistry.AtomRegistry, ref: ScopedThreadRef) => {
      registry.update(trackerAtom, (current) => recordHotThreadLeft(current, ref));
    },
    recordThreadSent: (registry: AtomRegistry.AtomRegistry, ref: ScopedThreadRef) => {
      registry.update(trackerAtom, (current) => recordHotThreadSent(current, ref));
    },
    forgetThread: (registry: AtomRegistry.AtomRegistry, ref: ScopedThreadRef) => {
      registry.update(trackerAtom, (current) => forgetHotThread(current, ref));
    },
    evictForMemoryPressure: (registry: AtomRegistry.AtomRegistry) => {
      registry.update(trackerAtom, evictHotThreadsForMemoryPressure);
    },
  };
}

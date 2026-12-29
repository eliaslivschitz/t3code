import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { PrimaryConnectionTarget } from "../connection/model.ts";
import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";
import { createAcknowledgedThreadMessagesStore } from "./acknowledgedMessages.ts";
import type { EnvironmentCatalogState } from "./connections.ts";
import { threadKey } from "./entities.ts";
import {
  createHotThreadKeepAlive,
  EMPTY_HOT_THREAD_KEEP_ALIVE_TRACKER,
  EMPTY_HOT_THREAD_SETTLE_STATE,
  HOT_THREAD_SETTLE_GRACE_MS,
  type HotThreadKeepAliveMode,
  stepHotThreadKeepAlive,
} from "./threadKeepAlive.ts";
import { EMPTY_ENVIRONMENT_THREAD_STATE, type EnvironmentThreadState } from "./threadState.ts";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");
const ref = (environmentId: EnvironmentId, id: string): ScopedThreadRef => ({
  environmentId,
  threadId: ThreadId.make(id),
});

function catalogEntry(environmentId: EnvironmentId, enabled = true) {
  return {
    target: new PrimaryConnectionTarget({
      environmentId,
      label: environmentId,
      httpBaseUrl: "https://example.test",
      wsBaseUrl: "wss://example.test",
    }),
    enabled,
    profile: Option.none(),
  };
}

function threadRow(
  id: string,
  status: OrchestrationV2ThreadShell["status"] = "idle",
  activityRunStatus: OrchestrationV2ThreadShell["activityRunStatus"] = null,
): Pick<OrchestrationV2ThreadShell, "id" | "status" | "activityRunStatus"> {
  return { id: ThreadId.make(id), status, activityRunStatus };
}

function makeHarness() {
  const catalog = Atom.make<EnvironmentCatalogState>({
    isReady: true,
    entries: new Map([
      [ENV_A, catalogEntry(ENV_A, true)],
      [ENV_B, catalogEntry(ENV_B, true)],
    ]),
  });
  const phases = Atom.family((_: EnvironmentId) =>
    Atom.make<EnvironmentConnectionPhase>("connected"),
  );
  const configs = Atom.family((_: EnvironmentId) => Atom.make<ServerConfig | null>(null));
  const threads = Atom.family((_: EnvironmentId) =>
    Atom.make<
      ReadonlyArray<Pick<OrchestrationV2ThreadShell, "id" | "status" | "activityRunStatus">>
    >([]),
  );
  const inFlight = Atom.make<ReadonlyArray<ScopedThreadRef>>([]);
  const excluded = Atom.make<ReadonlyArray<ScopedThreadRef>>([]);
  const mode = Atom.make<HotThreadKeepAliveMode>("foreground");

  const mounted = new Set<string>();
  const mountCounts = new Map<string, number>();
  const stateAtomFamily = Atom.family((key: string) =>
    Atom.make((get) => {
      mounted.add(key);
      mountCounts.set(key, (mountCounts.get(key) ?? 0) + 1);
      get.addFinalizer(() => {
        mounted.delete(key);
      });
      return AsyncResult.success<EnvironmentThreadState>(EMPTY_ENVIRONMENT_THREAD_STATE);
    }).pipe(Atom.setIdleTTL(0)),
  );

  const tasks: Array<() => void> = [];
  const registry = AtomRegistry.make({
    defaultIdleTTL: 0,
    scheduleTask: (task) => {
      tasks.push(task);
      return () => {};
    },
  });
  const flush = () => {
    for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) task();
  };
  const stateAtom = (environmentId: EnvironmentId, threadId: ThreadId) =>
    stateAtomFamily(`${environmentId}:${threadId}`);
  const pool = createHotThreadKeepAlive({
    catalogValueAtom: catalog,
    connectionPhaseAtom: phases,
    serverConfigValueAtom: configs,
    threadsAtom: threads,
    inFlightSendThreadsAtom: inFlight,
    excludedThreadsAtom: excluded,
    stateAtom,
    modeAtom: mode,
  });
  const release = registry.mount(pool.keepAliveAtom);
  return {
    catalog,
    phases,
    configs,
    threads,
    inFlight,
    excluded,
    mode,
    stateAtom,
    mounted,
    mountCounts,
    pool,
    registry,
    openStreams: () => {
      flush();
      return [...mounted].toSorted();
    },
    dispose: () => {
      release();
      flush();
      registry.dispose();
    },
  };
}

describe("createHotThreadKeepAlive", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("retains the 3 most recently viewed threads in foreground without duplicating existing mounts", () => {
    const h = makeHarness();
    const t1 = ref(ENV_A, "t1");
    const t2 = ref(ENV_A, "t2");
    const t3 = ref(ENV_A, "t3");
    const t4 = ref(ENV_A, "t4");

    const screenMountT2 = h.registry.mount(h.stateAtom(t2.environmentId, t2.threadId));
    expect(h.mountCounts.get("env-a:t2")).toBe(1);

    h.pool.recordThreadViewed(h.registry, t1);
    h.pool.recordThreadLeft(h.registry, t1);
    h.pool.recordThreadViewed(h.registry, t2);
    h.pool.recordThreadLeft(h.registry, t2);
    screenMountT2();
    h.pool.recordThreadViewed(h.registry, t3);
    h.pool.recordThreadLeft(h.registry, t3);
    expect(h.openStreams()).toEqual(["env-a:t1", "env-a:t2", "env-a:t3"]);

    h.pool.recordThreadViewed(h.registry, t4);
    expect(h.openStreams()).toEqual(["env-a:t2", "env-a:t3", "env-a:t4"]);
    expect(h.mountCounts.get("env-a:t2")).toBe(1);
    expect(h.mountCounts.get("env-a:t3")).toBe(1);

    h.dispose();
  });

  it("keeps engaged active runs and in-flight sends up to cap 6 and releases 30s after settle", () => {
    const h = makeHarness();
    // Unopened running thread on another device must NOT be retained.
    h.registry.set(h.threads(ENV_A), [
      threadRow("t1", "running", "running"),
      threadRow("unopened", "running", "running"),
    ]);

    const t1 = ref(ENV_A, "t1");
    const t2 = ref(ENV_A, "t2");
    const t3 = ref(ENV_A, "t3");
    const t4 = ref(ENV_A, "t4");

    h.pool.recordThreadViewed(h.registry, t1);
    h.pool.recordThreadLeft(h.registry, t1);
    h.pool.recordThreadViewed(h.registry, t2);
    h.pool.recordThreadLeft(h.registry, t2);
    h.pool.recordThreadViewed(h.registry, t3);
    h.pool.recordThreadLeft(h.registry, t3);
    h.pool.recordThreadViewed(h.registry, t4);
    expect(h.openStreams()).toEqual(["env-a:t1", "env-a:t2", "env-a:t3", "env-a:t4"]);
    expect(h.mounted.has("env-a:unopened")).toBe(false);

    // t1 settles: stays mounted for 30s grace, then releases.
    h.registry.set(h.threads(ENV_A), [
      threadRow("t1", "completed", null),
      threadRow("unopened", "running", "running"),
    ]);
    expect(h.openStreams()).toContain("env-a:t1");
    vi.advanceTimersByTime(HOT_THREAD_SETTLE_GRACE_MS - 1);
    expect(h.openStreams()).toContain("env-a:t1");
    vi.advanceTimersByTime(1);
    expect(h.openStreams()).not.toContain("env-a:t1");

    // Cap 6 even when more than 6 engaged threads are active/in-flight.
    const extra = ["e1", "e2", "e3", "e4", "e5", "e6", "e7"].map((id) => ref(ENV_A, id));
    h.registry.set(
      h.threads(ENV_A),
      extra.map((item) => threadRow(item.threadId, "running", "running")),
    );
    for (const item of extra) h.pool.recordThreadSent(h.registry, item);
    expect(h.openStreams()).toHaveLength(6);

    h.dispose();
  });

  it("restricts background-held mode to open thread plus in-flight sends (cap 3) and releases all in background", () => {
    const h = makeHarness();
    const open = ref(ENV_A, "open");
    const recent = ref(ENV_A, "recent");
    const running = ref(ENV_A, "running");
    const send1 = ref(ENV_A, "send1");
    const send2 = ref(ENV_A, "send2");
    const send3 = ref(ENV_A, "send3");

    h.registry.set(h.threads(ENV_A), [threadRow("running", "running", "running")]);
    h.pool.recordThreadViewed(h.registry, recent);
    h.pool.recordThreadLeft(h.registry, recent);
    h.pool.recordThreadViewed(h.registry, running);
    h.pool.recordThreadLeft(h.registry, running);
    h.pool.recordThreadViewed(h.registry, open);
    h.registry.set(h.inFlight, [send1, send2, send3]);

    // Foreground keeps open + sends + running (cap 6).
    expect(h.openStreams()).toHaveLength(6);

    // Android background sync holding keeps only open + in-flight sends (cap 3).
    h.registry.set(h.mode, "background-held");
    expect(h.openStreams()).toEqual(["env-a:open", "env-a:send1", "env-a:send2"]);

    // Plain background releases all pool holds.
    h.registry.set(h.mode, "background");
    expect(h.openStreams()).toEqual([]);

    h.dispose();
  });

  it("releases on environment disable/removal, disconnected alwaysOn:false hosts, excluded creations, and memory pressure", () => {
    const h = makeHarness();
    const a1 = ref(ENV_A, "a1");
    const b1 = ref(ENV_B, "b1");
    const undelivered = ref(ENV_A, "queued-new");

    h.registry.set(h.excluded, [undelivered]);
    h.pool.recordThreadViewed(h.registry, undelivered);
    h.pool.recordThreadLeft(h.registry, undelivered);
    h.pool.recordThreadViewed(h.registry, a1);
    h.pool.recordThreadLeft(h.registry, a1);
    h.pool.recordThreadViewed(h.registry, b1);
    expect(h.openStreams()).toEqual(["env-a:a1", "env-b:b1"]);

    // alwaysOn: false disconnects -> released immediately.
    h.registry.set(h.configs(ENV_B), { environment: { alwaysOn: false } } as ServerConfig);
    expect(h.openStreams()).toContain("env-b:b1");
    h.registry.set(h.phases(ENV_B), "reconnecting");
    expect(h.openStreams()).not.toContain("env-b:b1");
    h.registry.set(h.phases(ENV_B), "connected");
    expect(h.openStreams()).toContain("env-b:b1");

    // Environment disable releases immediately.
    h.registry.set(h.catalog, {
      isReady: true,
      entries: new Map([
        [ENV_A, catalogEntry(ENV_A, true)],
        [ENV_B, catalogEntry(ENV_B, false)],
      ]),
    });
    expect(h.openStreams()).not.toContain("env-b:b1");

    // Memory pressure releases all pool holds immediately.
    h.pool.evictForMemoryPressure(h.registry);
    expect(h.openStreams()).toEqual([]);

    // Next user view resumes pooling normally.
    h.pool.recordThreadViewed(h.registry, a1);
    expect(h.openStreams()).toEqual(["env-a:a1"]);

    // Memory pressure again: recordThreadSent also re-arms the pool.
    h.pool.evictForMemoryPressure(h.registry);
    expect(h.openStreams()).toEqual([]);
    h.registry.set(h.threads(ENV_A), [threadRow("a1", "running", "running")]);
    h.pool.recordThreadSent(h.registry, a1);
    expect(h.openStreams()).toEqual(["env-a:a1"]);

    // Forgetting an abandoned thread removes it from open/recent/engaged so un-excluding never mounts it.
    const failedCreation = ref(ENV_A, "failed-new");
    h.registry.set(h.excluded, [failedCreation]);
    h.pool.recordThreadViewed(h.registry, failedCreation);
    h.pool.forgetThread(h.registry, failedCreation);
    h.registry.set(h.excluded, []);
    expect(h.openStreams()).not.toContain("env-a:failed-new");

    h.dispose();
  });

  it("bounds sentKeys by dropping settled sends after grace and capping at 64 entries", () => {
    const eligibleEnvironmentIds = new Set([ENV_A]);
    const t1 = threadKey(ref(ENV_A, "t1"));
    const base = EMPTY_HOT_THREAD_KEEP_ALIVE_TRACKER;

    // Step 1: t1 is in-flight -> tracked in sentKeys.
    const step1 = stepHotThreadKeepAlive(
      base,
      EMPTY_HOT_THREAD_SETTLE_STATE,
      {
        mode: "foreground",
        eligibleEnvironmentIds,
        activeRunThreadKeys: new Set(),
        inFlightSendThreadKeys: new Set([t1]),
      },
      1_000,
    );
    expect(step1.settleState.sentKeys.has(t1)).toBe(true);

    // Step 2: send completes, enters 30s settle grace -> stays in sentKeys during grace.
    const step2 = stepHotThreadKeepAlive(
      base,
      step1.settleState,
      {
        mode: "foreground",
        eligibleEnvironmentIds,
        activeRunThreadKeys: new Set(),
        inFlightSendThreadKeys: new Set(),
      },
      2_000,
    );
    expect(step2.settleState.sentKeys.has(t1)).toBe(true);

    // Step 3: grace expires -> dropped from sentKeys.
    const step3 = stepHotThreadKeepAlive(
      base,
      step2.settleState,
      {
        mode: "foreground",
        eligibleEnvironmentIds,
        activeRunThreadKeys: new Set(),
        inFlightSendThreadKeys: new Set(),
      },
      2_000 + HOT_THREAD_SETTLE_GRACE_MS,
    );
    expect(step3.settleState.sentKeys.size).toBe(0);

    // Cap at 64 even when >64 sends are simultaneously in flight.
    const many = new Set(
      Array.from({ length: 80 }, (_, index) => threadKey(ref(ENV_A, `m-${index}`))),
    );
    const capped = stepHotThreadKeepAlive(
      base,
      EMPTY_HOT_THREAD_SETTLE_STATE,
      {
        mode: "foreground",
        eligibleEnvironmentIds,
        activeRunThreadKeys: new Set(),
        inFlightSendThreadKeys: many,
      },
      5_000,
    );
    expect(capped.settleState.sentKeys.size).toBe(64);
    expect(capped.settleState.sentKeys.has(threadKey(ref(ENV_A, "m-79")))).toBe(true);
    expect(capped.settleState.sentKeys.has(threadKey(ref(ENV_A, "m-0")))).toBe(false);
  });

  it("prunes offscreen acknowledged messages from the mounted raw thread state so settled sends free slots", () => {
    const catalog = Atom.make<EnvironmentCatalogState>({
      isReady: true,
      entries: new Map([[ENV_A, catalogEntry(ENV_A, true)]]),
    });
    const phases = Atom.family((_: EnvironmentId) =>
      Atom.make<EnvironmentConnectionPhase>("connected"),
    );
    const configs = Atom.family((_: EnvironmentId) => Atom.make<ServerConfig | null>(null));
    const threads = Atom.family((_: EnvironmentId) =>
      Atom.make<
        ReadonlyArray<Pick<OrchestrationV2ThreadShell, "id" | "status" | "activityRunStatus">>
      >([]),
    );
    const mode = Atom.make<HotThreadKeepAliveMode>("foreground");
    const rawStates = Atom.family((_key: string) =>
      Atom.make(
        AsyncResult.success<EnvironmentThreadState>({
          ...EMPTY_ENVIRONMENT_THREAD_STATE,
          status: "live",
          sequence: 5,
        }),
      ).pipe(Atom.setIdleTTL(0)),
    );
    const stateAtom = (environmentId: EnvironmentId, threadId: ThreadId) =>
      rawStates(`${environmentId}:${threadId}`);

    const tasks: Array<() => void> = [];
    const registry = AtomRegistry.make({
      defaultIdleTTL: 0,
      scheduleTask: (task) => {
        tasks.push(task);
        return () => {};
      },
    });
    const flush = () => {
      for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) task();
    };

    const ackStore = createAcknowledgedThreadMessagesStore({
      rawStateAtom: stateAtom,
      label: "test-acknowledged",
    });
    const inFlight = Atom.make((get): ReadonlyArray<ScopedThreadRef> =>
      get(ackStore.messagesAtom).map((entry) => ({
        environmentId: entry.environmentId,
        threadId: entry.threadId,
      })),
    );
    const pool = createHotThreadKeepAlive({
      catalogValueAtom: catalog,
      connectionPhaseAtom: phases,
      serverConfigValueAtom: configs,
      threadsAtom: threads,
      inFlightSendThreadsAtom: inFlight,
      stateAtom,
      modeAtom: mode,
      onInFlightThreadState: (target, state) => ackStore.pruneFromState(registry, target, state),
    });
    const release = registry.mount(pool.keepAliveAtom);

    const t1 = ref(ENV_A, "offscreen-1");
    ackStore.retain(registry, {
      environmentId: t1.environmentId,
      threadId: t1.threadId,
      messageId: MessageId.make("msg-1"),
      sequence: 8,
    });
    expect(registry.get(pool.keepAliveAtom)).toEqual([t1]);

    // While offscreen (no composer mounted), the raw mounted state reaches sequence 8 -> pruned automatically.
    registry.set(
      stateAtom(t1.environmentId, t1.threadId),
      AsyncResult.success({
        ...EMPTY_ENVIRONMENT_THREAD_STATE,
        status: "live",
        sequence: 8,
      }),
    );
    expect(registry.get(ackStore.messagesAtom)).toEqual([]);

    // After the 30s settle grace expires, the thread leaves the pool completely.
    vi.advanceTimersByTime(HOT_THREAD_SETTLE_GRACE_MS);
    flush();
    expect(registry.get(pool.keepAliveAtom)).toEqual([]);

    // Confirmed deletion retires a known-sequence acknowledgment and immediately frees the pool slot.
    const tDeleted = ref(ENV_A, "deleted-thread");
    registry.set(
      stateAtom(tDeleted.environmentId, tDeleted.threadId),
      AsyncResult.success({
        ...EMPTY_ENVIRONMENT_THREAD_STATE,
        status: "synchronizing",
        sequence: 0,
      }),
    );
    ackStore.retain(registry, {
      environmentId: tDeleted.environmentId,
      threadId: tDeleted.threadId,
      messageId: MessageId.make("msg-deleted"),
      sequence: 42,
    });
    pool.recordThreadSent(registry, tDeleted);
    expect(registry.get(pool.keepAliveAtom)).toEqual([tDeleted]);

    // Unconfirmed cold 404 (temporary creation miss) must NOT retire the write or drop the slot.
    registry.set(
      stateAtom(tDeleted.environmentId, tDeleted.threadId),
      AsyncResult.success({
        ...EMPTY_ENVIRONMENT_THREAD_STATE,
        status: "deleted",
        deletedConfirmed: false,
        sequence: 0,
      }),
    );
    expect(registry.get(ackStore.messagesAtom)).toHaveLength(1);
    expect(registry.get(pool.keepAliveAtom)).toEqual([tDeleted]);

    // Confirmed deletion retires the acknowledgment and drops the pool slot immediately with no 30s grace.
    registry.set(
      stateAtom(tDeleted.environmentId, tDeleted.threadId),
      AsyncResult.success({
        ...EMPTY_ENVIRONMENT_THREAD_STATE,
        status: "deleted",
        deletedConfirmed: true,
        sequence: 0,
      }),
    );
    flush();
    expect(registry.get(ackStore.messagesAtom)).toEqual([]);
    expect(registry.get(pool.keepAliveAtom)).toEqual([]);

    release();
    flush();
    registry.dispose();
  });
});

import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ThreadId,
  WS_METHODS,
  type WorkItemCreateInput,
  type WorkItemFeedEvent,
  WorkItemId,
  type WorkItemSubscribeInput,
  type WorkItemSummary,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import {
  createMergedWorkItemListAtoms,
  createWorkItemEnvironmentAtoms,
  createWorkItemThreadRefsAtoms,
  workItemDetailView,
} from "./workItems.ts";
import { EMPTY_WORK_ITEM_FEED_STATE, applyWorkItemFeedEvent } from "./workItemTree.ts";

const grantedSessions = Atom.family((_id: EnvironmentId) =>
  Atom.make(
    AsyncResult.success({
      authenticated: true,
      auth: {
        policy: "remote-reachable" as const,
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "test",
      },
      scopes: [AuthOrchestrationOperateScope],
    }),
  ),
);

vi.mock("./session.ts", () => ({
  createEnvironmentSessionAtoms: () => ({ sessionStateAtom: grantedSessions }),
}));

const makeItem = (id: string, sortKey: string): WorkItemSummary => ({
  id: WorkItemId.make(id),
  title: `Task ${id}`,
  status: "todo",
  home: { _tag: "environment" },
  resolvedProjectId: null,
  parentId: null,
  sortKey,
  origin: { createdBy: "user", creationSource: "web", threadId: null },
  children: { total: 0, closed: 0 },
  revision: 1,
  createdAt: IsoDateTime.make("2026-06-01T00:00:00.000Z"),
  updatedAt: IsoDateTime.make("2026-06-01T00:00:00.000Z"),
  completedAt: null,
  activeThreadId: null,
  review: null,
});

describe("createMergedWorkItemListAtoms", () => {
  it("merges live feeds across environments while isolating a single failing environment", () => {
    const envA = EnvironmentId.make("env:a");
    const envB = EnvironmentId.make("env:b");
    const stateA = applyWorkItemFeedEvent(EMPTY_WORK_ITEM_FEED_STATE, {
      _tag: "snapshot",
      items: [makeItem("wi:a1", "m")],
      truncated: true,
    });
    let liveReads = 0;
    let failedReads = 0;
    const atomA = Atom.make(() => {
      liveReads += 1;
      return AsyncResult.success<typeof stateA, string>(stateA);
    });
    const atomB = Atom.make(() => {
      failedReads += 1;
      return AsyncResult.failure<typeof stateA, string>(Cause.fail("Environment offline"));
    });

    const merged = createMergedWorkItemListAtoms(
      {
        feed: (target) => (target.environmentId === envA ? atomA : atomB),
      },
      (cause) => Cause.pretty(cause),
    );

    const registry = AtomRegistry.make();
    expect(registry.get(merged.atom([]))).toEqual({
      entries: [],
      byEnvironment: [],
      error: null,
      isPending: false,
      truncated: false,
      totalCount: 0,
    });

    const targets = [
      { environmentId: envA, input: { scope: { _tag: "all" as const } } },
      { environmentId: envB, input: { scope: { _tag: "all" as const } } },
    ];
    const view = registry.get(merged.atom(targets));
    expect(view.entries.map((entry) => [entry.environmentId, entry.item.id])).toEqual([
      [envA, WorkItemId.make("wi:a1")],
    ]);
    expect(view.byEnvironment).toHaveLength(1);
    expect(view.error).toContain("Environment offline");
    expect(view.isPending).toBe(false);
    expect(view.truncated).toBe(true);

    // Retry refreshes only failed non-waiting environments, leaving healthy streams alone.
    const liveBefore = liveReads;
    const failedBefore = failedReads;
    merged.retry(registry, targets);
    registry.get(merged.atom(targets));
    expect(liveReads).toBe(liveBefore);
    expect(failedReads).toBe(failedBefore + 1);
  });
});

describe("createWorkItemEnvironmentAtoms", () => {
  it.effect("folds snapshot, upsert, remove, and reconnect snapshot events cleanly", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const environmentId = EnvironmentId.make("env:work-items");
        const target = new PrimaryConnectionTarget({
          environmentId,
          label: "Test environment",
          httpBaseUrl: "https://work-items.example.test",
          wsBaseUrl: "wss://work-items.example.test",
        });
        const events = yield* Queue.unbounded<WorkItemFeedEvent>();
        let detailNotes = "Detail notes";
        let detailRevision = 1;
        let detailChildren = { total: 0, closed: 0 };
        let detailReads = 0;
        const client = {
          [WS_METHODS.workItemsSubscribe]: () => Stream.fromQueue(events),
          [WS_METHODS.workItemsGet]: ({ id }: { readonly id: WorkItemId }) =>
            Effect.sync(() => {
              detailReads += 1;
              return {
                item: {
                  ...makeItem(id, "m"),
                  notes: detailNotes,
                  revision: detailRevision,
                  children: detailChildren,
                },
              };
            }),
          [WS_METHODS.workItemsUpdate]: ({
            id,
            notes,
          }: {
            readonly id: WorkItemId;
            readonly notes?: string;
          }) =>
            Effect.sync(() => {
              if (notes !== undefined) detailNotes = notes;
              detailRevision = 2;
              return {
                item: {
                  ...makeItem(id, "m"),
                  notes: detailNotes,
                  revision: detailRevision,
                  children: detailChildren,
                },
              };
            }),
        };
        const rpcSession = {
          client,
          initialConfig: Effect.never,
          subscribeServerConfig: () => Stream.never,
          ready: Effect.void,
          probe: Effect.void,
          closed: Effect.never,
        } as unknown as RpcSession;
        const supervisor = EnvironmentSupervisor.of({
          target,
          state: yield* SubscriptionRef.make<SupervisorConnectionState>({
            ...AVAILABLE_CONNECTION_STATE,
            phase: "connected",
            network: "online",
            desired: true,
            generation: 1,
          }),
          session: yield* SubscriptionRef.make(Option.some(rpcSession)),
          prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none()),
          connect: Effect.void,
          disconnect: Effect.void,
          retryNow: Effect.void,
        });
        const environment = EnvironmentRegistry.of({
          run: (_id, effect) => Effect.provideService(effect, EnvironmentSupervisor, supervisor),
          followStream: (_id, stream) =>
            Stream.provideService(stream, EnvironmentSupervisor, supervisor),
        } as Pick<
          EnvironmentRegistry["Service"],
          "run" | "followStream"
        > as EnvironmentRegistry["Service"]);

        const runtime = Atom.runtime(Layer.succeed(EnvironmentRegistry, environment));
        const atoms = createWorkItemEnvironmentAtoms(runtime);
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));

        const feedAtom = atoms.feed({ environmentId, input: { scope: { _tag: "all" } } });
        const observed = yield* Queue.unbounded<ReadonlyArray<WorkItemId>>();
        const unsubscribe = registry.subscribe(feedAtom, (result) => {
          const value = Option.getOrUndefined(AsyncResult.value(result));
          if (value !== undefined) {
            Queue.offerUnsafe(
              observed,
              value.items.map((item) => item.id),
            );
          }
        });
        yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
        const unmount = registry.mount(feedAtom);
        yield* Effect.addFinalizer(() => Effect.sync(unmount));

        const a = makeItem("wi:1", "m");
        const b = makeItem("wi:2", "t");
        const c = makeItem("wi:3", "g");

        yield* Queue.offer(events, { _tag: "snapshot", items: [a] });
        expect(yield* Queue.take(observed)).toEqual([a.id]);

        yield* Queue.offer(events, { _tag: "upsert", items: [b] });
        expect(yield* Queue.take(observed)).toEqual([a.id, b.id]);

        yield* Queue.offer(events, { _tag: "remove", ids: [a.id] });
        expect(yield* Queue.take(observed)).toEqual([b.id]);

        // A reconnect snapshot replaces the entire map rather than leaking previously seen items.
        yield* Queue.offer(events, { _tag: "snapshot", items: [c] });
        expect(yield* Queue.take(observed)).toEqual([c.id]);

        // A live stream with a snapshot is no longer pending in createMergedWorkItemListAtoms.
        const merged = createMergedWorkItemListAtoms({ feed: () => feedAtom }, (cause) =>
          Cause.pretty(cause),
        );
        expect(
          registry.get(merged.atom([{ environmentId, input: { scope: { _tag: "all" } } }]))
            .isPending,
        ).toBe(false);

        const detailAtom = atoms.detail({ environmentId, input: { id: c.id } });
        const detailValues = yield* Queue.unbounded<{
          readonly notes: string;
          readonly childrenTotal: number;
        }>();
        const unsubscribeDetail = registry.subscribe(
          detailAtom,
          (result) => {
            const value = Option.getOrUndefined(AsyncResult.value(result));
            if (value !== undefined && !result.waiting) {
              Queue.offerUnsafe(detailValues, {
                notes: value.item.notes,
                childrenTotal: value.item.children.total,
              });
            }
          },
          { immediate: true },
        );
        yield* Effect.addFinalizer(() => Effect.sync(unsubscribeDetail));
        const unmountDetail = registry.mount(detailAtom);
        yield* Effect.addFinalizer(() => Effect.sync(unmountDetail));
        expect(yield* Queue.take(detailValues)).toEqual({
          notes: "Detail notes",
          childrenTotal: 0,
        });
        expect(detailReads).toBe(1);

        // Successful update seeds the item's detail atom directly without a redundant workItemsGet RPC.
        const updated = yield* atoms.update.run(registry, {
          environmentId,
          input: { id: c.id, notes: "Updated notes" },
        });
        expect(updated.item.notes).toBe("Updated notes");
        expect(yield* Queue.take(detailValues)).toEqual({
          notes: "Updated notes",
          childrenTotal: 0,
        });
        expect(detailReads).toBe(1);

        // A later refresh at the SAME revision with updated derived server fields (e.g. children counts)
        // clears the local seed and surfaces the fresher server answer.
        detailChildren = { total: 1, closed: 0 };
        registry.refresh(detailAtom);
        expect(yield* Queue.take(detailValues)).toEqual({
          notes: "Updated notes",
          childrenTotal: 1,
        });
        expect(detailReads).toBe(2);
      }),
    ),
  );

  it.effect(
    "serializes mutations per item, runs distinct items concurrently, and applies optimistic overlays with rollback",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const environmentId = EnvironmentId.make("env:serial-work-items");
          const target = new PrimaryConnectionTarget({
            environmentId,
            label: "Serial env",
            httpBaseUrl: "https://serial.example.test",
            wsBaseUrl: "wss://serial.example.test",
          });
          const events = yield* Queue.unbounded<WorkItemFeedEvent>();
          const firstStarted = yield* Deferred.make<void>();
          const releaseFirst = yield* Deferred.make<void>();
          const createStarted = yield* Deferred.make<void>();
          const releaseCreate = yield* Deferred.make<void>();
          const log: Array<string> = [];

          const client = {
            [WS_METHODS.workItemsSubscribe]: () => Stream.fromQueue(events),
            [WS_METHODS.workItemsCreate]: ({
              id,
              title,
            }: {
              readonly id?: WorkItemId;
              readonly title: string;
            }) =>
              Effect.gen(function* () {
                const resolvedId = id ?? WorkItemId.make("wi:fallback");
                if (title === "optimistic-fail") {
                  yield* Deferred.succeed(createStarted, undefined);
                  yield* Deferred.await(releaseCreate);
                  return yield* Effect.fail("Create failed");
                }
                return {
                  item: {
                    ...makeItem(resolvedId, "a2"),
                    title,
                    notes: "",
                    revision: 1,
                  },
                };
              }),
            [WS_METHODS.workItemsRestore]: ({ id }: { readonly id: WorkItemId }) =>
              Effect.succeed({
                items: [{ ...makeItem(id, "a0"), title: "Restored task", notes: "Undo notes" }],
              }),
            [WS_METHODS.workItemsUpdate]: ({
              id,
              title,
              status,
            }: {
              readonly id: WorkItemId;
              readonly title?: string;
              readonly status?: WorkItemSummary["status"];
            }) =>
              Effect.gen(function* () {
                log.push(`start:${id}:${title ?? status}`);
                if (title === "first-fail") {
                  yield* Deferred.succeed(firstStarted, undefined);
                  yield* Deferred.await(releaseFirst);
                  log.push(`fail:${id}:first-fail`);
                  return yield* Effect.fail("Conflict");
                }
                log.push(`done:${id}:${title ?? status}`);
                return {
                  item: {
                    ...makeItem(id, "m"),
                    notes: "",
                    title: title ?? `Item ${id}`,
                    status: status ?? "todo",
                    revision: 2,
                  },
                };
              }),
          };
          const rpcSession = {
            client,
            initialConfig: Effect.never,
            subscribeServerConfig: () => Stream.never,
            ready: Effect.void,
            probe: Effect.void,
            closed: Effect.never,
          } as unknown as RpcSession;
          const supervisor = EnvironmentSupervisor.of({
            target,
            state: yield* SubscriptionRef.make<SupervisorConnectionState>({
              ...AVAILABLE_CONNECTION_STATE,
              phase: "connected",
              network: "online",
              desired: true,
              generation: 1,
            }),
            session: yield* SubscriptionRef.make(Option.some(rpcSession)),
            prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none()),
            connect: Effect.void,
            disconnect: Effect.void,
            retryNow: Effect.void,
          });
          const environment = EnvironmentRegistry.of({
            run: (_id, effect) => Effect.provideService(effect, EnvironmentSupervisor, supervisor),
            followStream: (_id, stream) =>
              Stream.provideService(stream, EnvironmentSupervisor, supervisor),
          } as Pick<
            EnvironmentRegistry["Service"],
            "run" | "followStream"
          > as EnvironmentRegistry["Service"]);

          const runtime = Atom.runtime(Layer.succeed(EnvironmentRegistry, environment));
          const atoms = createWorkItemEnvironmentAtoms(runtime);
          const registry = AtomRegistry.make();
          yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
          const itemA = WorkItemId.make("wi:serial-a");
          const itemB = WorkItemId.make("wi:serial-b");

          const feedAtom = atoms.feed({ environmentId, input: { scope: { _tag: "all" } } });
          const unmountFeed = registry.mount(feedAtom);
          yield* Effect.addFinalizer(() => Effect.sync(unmountFeed));
          yield* Queue.offer(events, {
            _tag: "snapshot",
            items: [makeItem(itemA, "a0"), makeItem(itemB, "a1")],
            totalCount: 2,
          });
          yield* Effect.yieldNow;

          const firstFiber = yield* atoms.update
            .run(registry, {
              environmentId,
              input: { id: itemA, title: "first-fail", status: "done" },
            })
            .pipe(Effect.flip, Effect.forkScoped);
          yield* Deferred.await(firstStarted);

          // Optimistic patch shows itemA as "done" immediately while the RPC is still in-flight.
          const inFlightState = Option.getOrUndefined(AsyncResult.value(registry.get(feedAtom)));
          expect(inFlightState?.byId.get(itemA)?.status).toBe("done");

          // Same-item update waits behind firstFiber; different-item update runs immediately in parallel.
          const queuedSameItemFiber = yield* atoms.update
            .run(registry, { environmentId, input: { id: itemA, title: "second-ok" } })
            .pipe(Effect.forkScoped);
          const parallelOtherItem = yield* atoms.update.run(registry, {
            environmentId,
            input: { id: itemB, status: "done" },
          });
          expect(parallelOtherItem.item.status).toBe("done");
          expect(log).toEqual([
            `start:${itemA}:first-fail`,
            `start:${itemB}:done`,
            `done:${itemB}:done`,
          ]);

          // Once firstFiber fails, itemA rolls back its failed optimistic patch and runs queuedSameItemFiber.
          yield* Deferred.succeed(releaseFirst, undefined);
          yield* Fiber.join(firstFiber);
          const secondResult = yield* Fiber.join(queuedSameItemFiber);
          expect(secondResult.item.title).toBe("second-ok");
          const settledState = Option.getOrUndefined(AsyncResult.value(registry.get(feedAtom)));
          expect(settledState?.byId.get(itemA)?.title).toBe("second-ok");
          expect(settledState?.byId.get(itemB)?.status).toBe("done");
          expect(log).toEqual([
            `start:${itemA}:first-fail`,
            `start:${itemB}:done`,
            `done:${itemB}:done`,
            `fail:${itemA}:first-fail`,
            `start:${itemA}:second-ok`,
            `done:${itemA}:second-ok`,
          ]);

          // Optimistic create shows immediately before RPC resolves and rolls back on failure.
          const optimisticId = WorkItemId.make("wi:optimistic-create");
          const failingCreateFiber = yield* atoms.create
            .run(registry, {
              environmentId,
              input: { id: optimisticId, title: "optimistic-fail" },
            })
            .pipe(Effect.flip, Effect.forkScoped);
          yield* Deferred.await(createStarted);
          expect(
            Option.getOrUndefined(AsyncResult.value(registry.get(feedAtom)))?.byId.get(optimisticId)
              ?.title,
          ).toBe("optimistic-fail");
          yield* Deferred.succeed(releaseCreate, undefined);
          yield* Fiber.join(failingCreateFiber);
          expect(
            Option.getOrUndefined(AsyncResult.value(registry.get(feedAtom)))?.byId.has(
              optimisticId,
            ),
          ).toBe(false);

          // Optimistic create without an explicit id generates a client id and settles immediately.
          const created = yield* atoms.create.run(registry, {
            environmentId,
            input: { title: "Auto-id task" },
          });
          expect(
            Option.getOrUndefined(AsyncResult.value(registry.get(feedAtom)))?.byId.get(
              created.item.id,
            )?.title,
          ).toBe("Auto-id task");

          // Restore command reinserts removed items into feed and seeds details immediately.
          const restoredId = WorkItemId.make("wi:restored");
          const restored = yield* atoms.restore.run(registry, {
            environmentId,
            input: { id: restoredId },
          });
          expect(restored.items.map((item) => item.id)).toEqual([restoredId]);
          expect(
            Option.getOrUndefined(AsyncResult.value(registry.get(feedAtom)))?.byId.get(restoredId)
              ?.title,
          ).toBe("Restored task");
        }),
      ),
  );

  it.effect(
    "clears settled overlays on cascade deletes, remote deletes/restores, scope exits, reconnects, and inherits parent home for optimistic subtasks (S1-S5)",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const environmentId = EnvironmentId.make("env:overlay-reconcile");
          const projectId = ProjectId.make("proj:overlay");
          const threadId = ThreadId.make("thr:overlay");
          const target = new PrimaryConnectionTarget({
            environmentId,
            label: "Overlay env",
            httpBaseUrl: "https://overlay.example.test",
            wsBaseUrl: "wss://overlay.example.test",
          });
          const allEvents = yield* Queue.unbounded<WorkItemFeedEvent>();
          const threadEvents = yield* Queue.unbounded<WorkItemFeedEvent>();
          const subscribeInputs: Array<WorkItemSubscribeInput> = [];
          const holdSubtaskReply = yield* Deferred.make<void>();
          const subtaskStarted = yield* Deferred.make<void>();
          const holdRaceReply = yield* Deferred.make<void>();
          const raceStarted = yield* Deferred.make<void>();

          const serverItems = new Map<WorkItemId, WorkItemSummary>();
          let seq = 0;

          const client = {
            [WS_METHODS.workItemsSubscribe]: (input: WorkItemSubscribeInput) => {
              subscribeInputs.push(input);
              return Stream.fromQueue(input.scope._tag === "all" ? allEvents : threadEvents);
            },
            [WS_METHODS.workItemsCreate]: (input: WorkItemCreateInput) =>
              Effect.gen(function* () {
                const id = input.id ?? WorkItemId.make(`wi:srv-${++seq}`);
                const parent = input.parentId != null ? serverItems.get(input.parentId) : undefined;
                const home = input.home ?? parent?.home ?? { _tag: "environment" as const };
                const resolvedProjectId =
                  home._tag === "project"
                    ? home.projectId
                    : home._tag === "thread"
                      ? projectId
                      : null;
                const summary: WorkItemSummary = {
                  ...makeItem(id, `b${String(++seq).padStart(3, "0")}`),
                  title: input.title,
                  home,
                  resolvedProjectId,
                  parentId: input.parentId ?? null,
                };
                if (input.title === "Subtask TC") {
                  yield* Deferred.succeed(subtaskStarted, undefined);
                  yield* Deferred.await(holdSubtaskReply);
                }
                if (input.title === "Race W") {
                  yield* Deferred.succeed(raceStarted, undefined);
                  yield* Deferred.await(holdRaceReply);
                }
                serverItems.set(id, summary);
                return { item: { ...summary, notes: "" } };
              }),
            [WS_METHODS.workItemsDelete]: ({ id }: { readonly id: WorkItemId }) =>
              Effect.sync(() => {
                const removedIds: Array<WorkItemId> = [];
                const removedItems = [];
                const queue: Array<WorkItemId> = [id];
                while (queue.length > 0) {
                  const cur = queue.shift()!;
                  const existing = serverItems.get(cur);
                  if (existing === undefined) continue;
                  serverItems.delete(cur);
                  removedIds.push(cur);
                  removedItems.push({ ...existing, notes: "" });
                  for (const candidate of serverItems.values()) {
                    if (candidate.parentId === cur) queue.push(candidate.id);
                  }
                }
                return { removedIds, removedItems };
              }),
            [WS_METHODS.workItemsGet]: ({ id }: { readonly id: WorkItemId }) =>
              Effect.sync(() => ({
                item: { ...(serverItems.get(id) ?? makeItem(id, "a0")), notes: "" },
              })),
          };
          const rpcSession = {
            client,
            initialConfig: Effect.never,
            subscribeServerConfig: () => Stream.never,
            ready: Effect.void,
            probe: Effect.void,
            closed: Effect.never,
          } as unknown as RpcSession;
          const sessionRef = yield* SubscriptionRef.make(Option.some(rpcSession));
          const supervisor = EnvironmentSupervisor.of({
            target,
            state: yield* SubscriptionRef.make<SupervisorConnectionState>({
              ...AVAILABLE_CONNECTION_STATE,
              phase: "connected",
              network: "online",
              desired: true,
              generation: 1,
            }),
            session: sessionRef,
            prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none()),
            connect: Effect.void,
            disconnect: Effect.void,
            retryNow: Effect.void,
          });
          const environment = EnvironmentRegistry.of({
            run: (_id, effect) => Effect.provideService(effect, EnvironmentSupervisor, supervisor),
            followStream: (_id, stream) =>
              Stream.provideService(stream, EnvironmentSupervisor, supervisor),
          } as Pick<
            EnvironmentRegistry["Service"],
            "run" | "followStream"
          > as EnvironmentRegistry["Service"]);

          const runtime = Atom.runtime(Layer.succeed(EnvironmentRegistry, environment));
          const atoms = createWorkItemEnvironmentAtoms(runtime);
          const registry = AtomRegistry.make();
          yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));

          const allFeed = atoms.feed({ environmentId, input: { scope: { _tag: "all" } } });
          const threadFeed = atoms.feed({
            environmentId,
            input: { scope: { _tag: "thread", threadId } },
          });
          const allObserved = yield* Queue.unbounded<ReadonlyArray<WorkItemId>>();
          const threadObserved = yield* Queue.unbounded<ReadonlyArray<WorkItemId>>();
          const unsubAll = registry.subscribe(allFeed, (result) => {
            const value = Option.getOrUndefined(AsyncResult.value(result));
            if (value !== undefined) {
              Queue.offerUnsafe(
                allObserved,
                value.items.map((item) => item.id),
              );
            }
          });
          const unsubThread = registry.subscribe(threadFeed, (result) => {
            const value = Option.getOrUndefined(AsyncResult.value(result));
            if (value !== undefined) {
              Queue.offerUnsafe(
                threadObserved,
                value.items.map((item) => item.id),
              );
            }
          });
          const unmountAll = registry.mount(allFeed);
          const unmountThread = registry.mount(threadFeed);
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              unsubAll();
              unsubThread();
              unmountAll();
              unmountThread();
            }),
          );

          const readIds = (atom: typeof allFeed) =>
            Option.getOrUndefined(AsyncResult.value(registry.get(atom)))?.items.map(
              (item) => item.id,
            ) ?? [];
          const drainUntil = Effect.fnUntraced(function* (
            queue: Queue.Queue<ReadonlyArray<WorkItemId>>,
            expected: ReadonlyArray<WorkItemId>,
          ) {
            let latest = yield* Queue.take(queue);
            while (JSON.stringify(latest) !== JSON.stringify(expected)) {
              latest = yield* Queue.take(queue);
            }
            return latest;
          });

          yield* Queue.offer(allEvents, { _tag: "snapshot", items: [], cursor: "boot:0" });
          yield* Queue.offer(threadEvents, { _tag: "snapshot", items: [], cursor: "boot:0" });
          expect(yield* drainUntil(allObserved, [])).toEqual([]);
          expect(yield* drainUntil(threadObserved, [])).toEqual([]);

          // S1: Create P, create subtask C under P, delete P -> server sends remove [P, C] -> list holds 0 tasks.
          const { item: p } = yield* atoms.create.run(registry, {
            environmentId,
            input: { title: "Parent P" },
          });
          yield* Queue.offer(allEvents, { _tag: "upsert", items: [p], cursor: "boot:1" });
          const { item: c } = yield* atoms.create.run(registry, {
            environmentId,
            input: { title: "Child C", parentId: p.id },
          });
          yield* Queue.offer(allEvents, { _tag: "upsert", items: [c], cursor: "boot:2" });
          expect(yield* drainUntil(allObserved, [p.id, c.id])).toEqual([p.id, c.id]);

          yield* atoms.remove.run(registry, { environmentId, input: { id: p.id } });
          yield* Queue.offer(allEvents, { _tag: "remove", ids: [p.id, c.id], cursor: "boot:3" });
          expect(yield* drainUntil(allObserved, [])).toEqual([]);
          expect(readIds(allFeed)).toEqual([]);

          // S2: Create X locally, then another device deletes X -> list holds 0 tasks.
          const { item: x } = yield* atoms.create.run(registry, {
            environmentId,
            input: { title: "Remote delete X" },
          });
          yield* Queue.offer(allEvents, { _tag: "upsert", items: [x], cursor: "boot:4" });
          expect(yield* drainUntil(allObserved, [x.id])).toEqual([x.id]);
          yield* Queue.offer(allEvents, { _tag: "remove", ids: [x.id], cursor: "boot:5" });
          expect(yield* drainUntil(allObserved, [])).toEqual([]);
          expect(readIds(allFeed)).toEqual([]);

          // S3: Delete Y locally, then another device restores Y -> list shows Y immediately.
          const y = makeItem("wi:y", "a9");
          serverItems.set(y.id, y);
          yield* Queue.offer(allEvents, { _tag: "upsert", items: [y], cursor: "boot:6" });
          expect(yield* drainUntil(allObserved, [y.id])).toEqual([y.id]);

          yield* atoms.remove.run(registry, { environmentId, input: { id: y.id } });
          yield* Queue.offer(allEvents, { _tag: "remove", ids: [y.id], cursor: "boot:7" });
          expect(yield* drainUntil(allObserved, [])).toEqual([]);

          serverItems.set(y.id, y);
          yield* Queue.offer(allEvents, { _tag: "upsert", items: [y], cursor: "boot:8" });
          expect(yield* drainUntil(allObserved, [y.id])).toEqual([y.id]);
          yield* Queue.offer(allEvents, { _tag: "remove", ids: [y.id], cursor: "boot:9" });
          expect(yield* drainUntil(allObserved, [])).toEqual([]);

          // S4: On thread feed, create Z in threadId, then an agent moves Z to project -> thread feed receives remove [Z].
          const { item: z } = yield* atoms.create.run(registry, {
            environmentId,
            input: { title: "Thread task Z", home: { _tag: "thread", threadId } },
          });
          yield* Queue.offer(threadEvents, { _tag: "upsert", items: [z], cursor: "boot:10" });
          yield* Queue.offer(allEvents, { _tag: "upsert", items: [z], cursor: "boot:10" });
          expect(yield* drainUntil(threadObserved, [z.id])).toEqual([z.id]);
          expect(yield* drainUntil(allObserved, [z.id])).toEqual([z.id]);
          yield* Queue.offer(threadEvents, { _tag: "remove", ids: [z.id], cursor: "boot:11" });
          expect(yield* drainUntil(threadObserved, [])).toEqual([]);
          expect(readIds(threadFeed)).toEqual([]);

          // S5 (F7): Creating subtask TC with only parentId under thread-homed parent TP shows TC
          // immediately in the thread feed while the RPC reply is still held.
          const tp: WorkItemSummary = {
            ...makeItem("wi:tp", "a001"),
            title: "Thread parent TP",
            home: { _tag: "thread", threadId },
            resolvedProjectId: projectId,
          };
          serverItems.set(tp.id, tp);
          yield* Queue.offer(threadEvents, { _tag: "upsert", items: [tp], cursor: "boot:12" });
          expect(yield* drainUntil(threadObserved, [tp.id])).toEqual([tp.id]);

          const tcId = WorkItemId.make("wi:tc");
          const tcFiber = yield* atoms.create
            .run(registry, {
              environmentId,
              input: { id: tcId, title: "Subtask TC", parentId: tp.id },
            })
            .pipe(Effect.forkScoped);
          yield* Deferred.await(subtaskStarted);
          expect(readIds(threadFeed)).toEqual([tp.id, tcId]);
          const tcOptimistic = Option.getOrUndefined(
            AsyncResult.value(registry.get(threadFeed)),
          )?.byId.get(tcId);
          expect(tcOptimistic?.home).toEqual({ _tag: "thread", threadId });
          expect(tcOptimistic?.resolvedProjectId).toBe(projectId);
          yield* Deferred.succeed(holdSubtaskReply, undefined);
          const { item: tc } = yield* Fiber.join(tcFiber);
          yield* Queue.offer(threadEvents, { _tag: "upsert", items: [tc], cursor: "boot:13" });
          yield* Queue.offer(allEvents, { _tag: "upsert", items: [tc], cursor: "boot:13" });
          expect(yield* drainUntil(threadObserved, [tp.id, tc.id])).toEqual([tp.id, tc.id]);
          expect(yield* drainUntil(allObserved, [z.id, tc.id])).toEqual([z.id, tc.id]);

          // Broadcast-before-RPC-reply race: W is created, then remotely deleted before create's RPC reply lands.
          const raceId = WorkItemId.make("wi:race-w");
          const raceFiber = yield* atoms.create
            .run(registry, {
              environmentId,
              input: { id: raceId, title: "Race W" },
            })
            .pipe(Effect.forkScoped);
          yield* Deferred.await(raceStarted);
          expect(readIds(allFeed)).toContain(raceId);
          yield* Queue.offer(allEvents, {
            _tag: "upsert",
            items: [makeItem(raceId, "c000")],
            cursor: "boot:14",
          });
          yield* Queue.offer(allEvents, { _tag: "remove", ids: [raceId], cursor: "boot:15" });
          const raceSentinel = makeItem("wi:race-sentinel", "c001");
          yield* Queue.offer(allEvents, {
            _tag: "upsert",
            items: [raceSentinel],
            cursor: "boot:16",
          });
          yield* drainUntil(allObserved, [raceSentinel.id, raceId, z.id, tc.id]);
          yield* Deferred.succeed(holdRaceReply, undefined);
          yield* Fiber.join(raceFiber);
          expect(readIds(allFeed)).not.toContain(raceId);
          expect(readIds(allFeed)).toContain(raceSentinel.id);

          // Reconnect snapshot clears any prior settled state and passes last afterCursor on new session.
          yield* Queue.offer(allEvents, { _tag: "snapshot", items: [], cursor: "boot:17" });
          expect(yield* drainUntil(allObserved, [])).toEqual([]);

          const reconnected = yield* Deferred.make<WorkItemSubscribeInput>();
          const nextSession = {
            ...rpcSession,
            client: {
              ...client,
              [WS_METHODS.workItemsSubscribe]: (input: WorkItemSubscribeInput) => {
                subscribeInputs.push(input);
                const base = Stream.fromQueue(
                  input.scope._tag === "all" ? allEvents : threadEvents,
                );
                return input.scope._tag === "all"
                  ? Stream.fromEffect(Deferred.succeed(reconnected, input)).pipe(
                      Stream.drain,
                      Stream.concat(base),
                    )
                  : base;
              },
            },
          } as unknown as RpcSession;
          yield* SubscriptionRef.set(sessionRef, Option.none());
          yield* SubscriptionRef.set(sessionRef, Option.some(nextSession));
          const reconnectInput = yield* Deferred.await(reconnected);
          expect(reconnectInput.afterCursor).toBe("boot:17");
        }),
      ),
  );
});

describe("workItemDetailView", () => {
  const reviewAt = IsoDateTime.make("2026-06-01T01:00:00.000Z");
  const detail = (revision: number, review: WorkItemSummary["review"]) =>
    AsyncResult.success({
      item: {
        ...makeItem("wi:a", "m"),
        revision,
        review,
        notes: "",
        verifications: [],
      },
    });

  it("asks for a refetch only when the live summary moved past the detail", () => {
    const review = { verdict: "needs_owner", gap: null, at: reviewAt } as const;
    const format = () => "failed";
    expect(workItemDetailView(detail(2, null), { revision: 2, review: null }, format).stale).toBe(
      false,
    );
    expect(workItemDetailView(detail(2, null), { revision: 3, review }, format).stale).toBe(true);
    expect(workItemDetailView(detail(2, null), { revision: 2, review }, format).stale).toBe(true);
    // A feed lagging behind a fresher detail must not loop refetches.
    expect(workItemDetailView(detail(3, review), { revision: 2, review: null }, format).stale).toBe(
      false,
    );
    expect(workItemDetailView(AsyncResult.initial(), undefined, format)).toMatchObject({
      isPending: true,
      stale: false,
    });
  });
});

describe("createWorkItemThreadRefsAtoms", () => {
  it("reads only the named threads and keeps its value while their names and run state hold", () => {
    const environmentId = EnvironmentId.make("env:a");
    const shellAtoms = new Map<string, Atom.Writable<EnvironmentThreadShell | null>>();
    const shellAtom = (ref: { readonly threadId: string }) => {
      let atom = shellAtoms.get(ref.threadId);
      if (atom === undefined) {
        atom = Atom.make<EnvironmentThreadShell | null>(null);
        shellAtoms.set(ref.threadId, atom);
      }
      return atom;
    };
    const shell = (id: string, title: string, status: "running" | "idle") =>
      ({
        id: ThreadId.make(id),
        title,
        projectId: ProjectId.make("project:a"),
        runtime: { status },
      }) as unknown as EnvironmentThreadShell;
    const registry = AtomRegistry.make();
    const refs = createWorkItemThreadRefsAtoms(shellAtom);
    const atom = refs(environmentId, [ThreadId.make("t:2"), ThreadId.make("t:1")]);

    registry.set(shellAtom({ threadId: "t:1" }), shell("t:1", "First", "running"));
    const first = registry.get(atom);
    expect(first).toEqual([{ id: "t:1", title: "First", projectId: "project:a", running: true }]);

    registry.set(shellAtom({ threadId: "t:1" }), shell("t:1", "First", "running"));
    expect(registry.get(atom)).toBe(first);

    registry.set(shellAtom({ threadId: "t:1" }), shell("t:1", "First", "idle"));
    expect(registry.get(atom)).toEqual([
      { id: "t:1", title: "First", projectId: "project:a", running: false },
    ]);
    expect(refs(environmentId, [])).not.toBe(atom);
  });
});

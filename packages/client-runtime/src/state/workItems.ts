import {
  IsoDateTime,
  WS_METHODS,
  type EnvironmentId,
  type ProjectId,
  type ScopedThreadRef,
  type ThreadId,
  type WorkItemCreateInput,
  type WorkItemDetail,
  type WorkItemGetResult,
  WorkItemId,
  type WorkItemSubscribeInput,
  type WorkItemSummary,
  type WorkItemUpdateInput,
  type WorkItemVerification,
} from "@t3tools/contracts";
import type * as Cause from "effect/Cause";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { threadRuntimeIsActive, type EnvironmentThreadShell } from "./models.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { subscribeDynamic } from "../rpc/client.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentSubscriptionAtomFamily,
} from "./runtime.ts";
import {
  EMPTY_TRACKED_WORK_ITEM_FEED_STATE,
  applyWorkItemOverlays,
  buildOptimisticWorkItemSummary,
  foldTrackedWorkItemFeedEvent,
  pruneSupersededWorkItemOverlays,
  resolveOptimisticWorkItemHome,
  type ActiveWorkItemFeedView,
  type PendingWorkItemOverlay,
} from "./workItemOverlays.ts";
import type { WorkItemFeedState } from "./workItemTree.ts";

export interface WorkItemListTarget {
  readonly environmentId: EnvironmentId;
  readonly input: WorkItemSubscribeInput;
}

export interface MergedWorkItemEntry {
  readonly environmentId: EnvironmentId;
  readonly item: WorkItemSummary;
}

export interface MergedWorkItemList {
  readonly entries: ReadonlyArray<MergedWorkItemEntry>;
  readonly byEnvironment: ReadonlyArray<readonly [EnvironmentId, WorkItemFeedState]>;
  readonly error: string | null;
  readonly isPending: boolean;
  readonly truncated: boolean;
  readonly totalCount: number;
}

const EMPTY_MERGED_WORK_ITEMS: MergedWorkItemList = {
  entries: [],
  byEnvironment: [],
  error: null,
  isPending: false,
  truncated: false,
  totalCount: 0,
};

let optimisticIdSeq = 0;

export function createWorkItemEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const commandScheduler = createAtomCommandScheduler();
  const serialPerItem = {
    mode: "serial",
    key: ({
      environmentId,
      input,
    }: {
      readonly environmentId: string;
      readonly input: { readonly id?: string | undefined };
    }) => `${environmentId}:${input.id ?? "new"}`,
  } as const;
  let detailVersion = 0;
  let overlayOpSeq = 0;
  let overlayClock = 0;
  let feedStreamSeq = 0;
  const nextOverlayClock = () => {
    overlayClock += 1;
    return overlayClock;
  };
  const answerVersionByResult = new WeakMap<WorkItemGetResult, number>();
  const activeFeedsByEnv = new Map<EnvironmentId, Map<number, ActiveWorkItemFeedView>>();
  const getEnvFeeds = (environmentId: EnvironmentId) => {
    let envFeeds = activeFeedsByEnv.get(environmentId);
    if (envFeeds === undefined) {
      envFeeds = new Map();
      activeFeedsByEnv.set(environmentId, envFeeds);
    }
    return envFeeds;
  };
  const getActiveFeedViews = (
    environmentId: EnvironmentId,
  ): ReadonlyArray<ActiveWorkItemFeedView> => [
    ...(activeFeedsByEnv.get(environmentId)?.values() ?? []),
  ];

  const seededDetails = Atom.family((key: string) =>
    Atom.make<{ readonly item: WorkItemDetail; readonly version: number } | null>(null).pipe(
      Atom.setIdleTTL(5 * 60_000),
      Atom.withLabel(`environment-data:work-items:detail-seed:${key}`),
    ),
  );
  const pendingOverlays = Atom.family((environmentId: EnvironmentId) =>
    Atom.make<ReadonlyMap<WorkItemId, PendingWorkItemOverlay>>(new Map()).pipe(
      Atom.setIdleTTL(5 * 60_000),
      Atom.withLabel(`environment-data:work-items:overlays:${environmentId}`),
    ),
  );
  const updateOverlays = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    mutate: (next: Map<WorkItemId, PendingWorkItemOverlay>) => void,
  ) => {
    const atom = pendingOverlays(environmentId);
    const current = registry.get(atom);
    const next = new Map(current);
    mutate(next);
    const pruned = pruneSupersededWorkItemOverlays(next, getActiveFeedViews(environmentId));
    registry.set(atom, pruned);
  };
  const clearOverlayIfToken = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    ids: ReadonlyArray<WorkItemId>,
    token: number,
  ) => {
    updateOverlays(registry, environmentId, (next) => {
      for (const id of ids) {
        if (next.get(id)?.token === token) {
          next.delete(id);
        }
      }
    });
  };
  const clearRemoveOverlaysFor = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    targetId: WorkItemId,
  ) => {
    updateOverlays(registry, environmentId, (next) => {
      for (const [id, overlay] of next) {
        if (overlay.kind === "remove" && id === targetId) {
          next.delete(id);
        } else if (
          overlay.kind === "settled-remove" &&
          (id === targetId || overlay.removedIds.includes(targetId))
        ) {
          next.delete(id);
        }
      }
    });
  };

  const seedKey = (environmentId: EnvironmentId, id: WorkItemId) =>
    `${JSON.stringify(environmentId)}:${id}`;
  const detailQuery = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:work-items:detail",
    tag: WS_METHODS.workItemsGet,
    // Stamp each server answer with a monotonic version without clearing the seed mid-refresh so
    // non-revision-bumping changes (children counts, resolvedProjectId, sortKey) replace the seed
    // atomically once the query commits.
    onAnswer: (_target, value) =>
      Effect.sync(() => {
        detailVersion += 1;
        answerVersionByResult.set(value, detailVersion);
      }),
  });
  const detailWrapperByQuery = new WeakMap<object, unknown>();
  const detail = (
    target: { readonly environmentId: EnvironmentId; readonly input: { readonly id: WorkItemId } },
    mountScope?: string,
  ) => {
    const queryAtom = detailQuery(target, mountScope);
    type QueryAtom = typeof queryAtom;
    const cached = detailWrapperByQuery.get(queryAtom) as QueryAtom | undefined;
    if (cached !== undefined) return cached;
    const seedAtom = seededDetails(seedKey(target.environmentId, target.input.id));
    const wrapped: QueryAtom = Atom.transform(
      queryAtom,
      (get) => {
        const result = get(queryAtom);
        const seeded = get(seedAtom);
        if (seeded === null) return result;
        const queryValue = Option.getOrUndefined(AsyncResult.value(result));
        if (queryValue !== undefined) {
          const answerVersion = answerVersionByResult.get(queryValue) ?? 0;
          if (
            queryValue.item.revision > seeded.item.revision ||
            (answerVersion > seeded.version && queryValue.item.revision >= seeded.item.revision)
          ) {
            return result;
          }
        }
        return AsyncResult.success(
          { item: seeded.item },
          result.waiting ? { waiting: true } : undefined,
        );
      },
      { initialValueTarget: queryAtom },
    );
    detailWrapperByQuery.set(queryAtom, wrapped);
    return wrapped;
  };
  const seedDetailFromResult = (
    { environmentId }: { readonly environmentId: EnvironmentId },
    registry: AtomRegistry.AtomRegistry,
    result: { readonly item: WorkItemDetail },
  ) =>
    Effect.sync(() => {
      clearRemoveOverlaysFor(registry, environmentId, result.item.id);
      detailVersion += 1;
      registry.set(seededDetails(seedKey(environmentId, result.item.id)), {
        item: result.item,
        version: detailVersion,
      });
    });
  const clearRemovedDetails = (
    { environmentId }: { readonly environmentId: EnvironmentId },
    registry: AtomRegistry.AtomRegistry,
    result: { readonly removedIds: ReadonlyArray<WorkItemId> },
  ) =>
    Effect.sync(() => {
      for (const id of result.removedIds) {
        registry.set(seededDetails(seedKey(environmentId, id)), null);
        registry.refresh(detailQuery({ environmentId, input: { id } }));
      }
    });

  const rawFeed = createEnvironmentSubscriptionAtomFamily(runtime, {
    label: "environment-data:work-items:feed",
    subscribe: (input: WorkItemSubscribeInput) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          const environmentId = supervisor.target.environmentId;
          const streamKey = ++feedStreamSeq;
          let lastCursor: string | undefined = input.afterCursor;
          const envFeeds = getEnvFeeds(environmentId);
          envFeeds.set(streamKey, {
            scope: input.scope,
            tracked: EMPTY_TRACKED_WORK_ITEM_FEED_STATE,
          });
          return subscribeDynamic(WS_METHODS.workItemsSubscribe, () =>
            Effect.succeed(
              lastCursor === undefined ? input : { ...input, afterCursor: lastCursor },
            ),
          ).pipe(
            Stream.mapAccum(
              () => EMPTY_TRACKED_WORK_ITEM_FEED_STATE,
              (tracked, event) => {
                if (event.cursor !== undefined) lastCursor = event.cursor;
                const next = foldTrackedWorkItemFeedEvent(tracked, event, nextOverlayClock());
                envFeeds.set(streamKey, { scope: input.scope, tracked: next });
                return [next, [next]] as const;
              },
            ),
            Stream.ensuring(
              Effect.sync(() => {
                envFeeds.delete(streamKey);
                if (envFeeds.size === 0) activeFeedsByEnv.delete(environmentId);
              }),
            ),
          );
        }),
      ),
  });
  type RawFeedError =
    ReturnType<typeof rawFeed> extends Atom.Atom<AsyncResult.AsyncResult<unknown, infer FE>>
      ? FE
      : never;
  const feedWrapperByRaw = new WeakMap<
    object,
    Atom.Atom<AsyncResult.AsyncResult<WorkItemFeedState, RawFeedError>>
  >();
  const feed = (
    target: WorkItemListTarget,
  ): Atom.Atom<AsyncResult.AsyncResult<WorkItemFeedState, RawFeedError>> => {
    const baseAtom = rawFeed(target);
    const cached = feedWrapperByRaw.get(baseAtom);
    if (cached !== undefined) return cached;
    const overlaysAtom = pendingOverlays(target.environmentId);
    const wrapped = Atom.transform(baseAtom, (get) => {
      const result = get(baseAtom);
      const overlays = get(overlaysAtom);
      return AsyncResult.map(result, (tracked) =>
        applyWorkItemOverlays(tracked, overlays, target.input.scope),
      );
    });
    feedWrapperByRaw.set(baseAtom, wrapped);
    return wrapped;
  };

  const createCommand = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:work-items:create",
    tag: WS_METHODS.workItemsCreate,
    scheduler: commandScheduler,
    concurrency: serialPerItem,
    onSuccess: seedDetailFromResult,
  });
  const updateCommand = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:work-items:update",
    tag: WS_METHODS.workItemsUpdate,
    scheduler: commandScheduler,
    concurrency: serialPerItem,
    onSuccess: seedDetailFromResult,
  });
  const removeCommand = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:work-items:delete",
    tag: WS_METHODS.workItemsDelete,
    scheduler: commandScheduler,
    concurrency: serialPerItem,
    onSuccess: clearRemovedDetails,
  });
  const restoreCommand = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:work-items:restore",
    tag: WS_METHODS.workItemsRestore,
    scheduler: commandScheduler,
    concurrency: serialPerItem,
    onSuccess: ({ environmentId }, registry, result) =>
      Effect.sync(() => {
        for (const item of result.items) {
          clearRemoveOverlaysFor(registry, environmentId, item.id);
          detailVersion += 1;
          registry.set(seededDetails(seedKey(environmentId, item.id)), {
            item,
            version: detailVersion,
          });
        }
      }),
  });

  const create = {
    label: createCommand.label,
    run: Effect.fnUntraced(function* (
      registry: AtomRegistry.AtomRegistry,
      target: { readonly environmentId: EnvironmentId; readonly input: WorkItemCreateInput },
    ) {
      const now = yield* DateTime.now;
      const nowIso = IsoDateTime.make(DateTime.formatIso(now));
      let id = target.input.id;
      if (id === undefined) {
        const maybeRandom = yield* Effect.serviceOption(SecureRandom.SecureRandom);
        if (Option.isSome(maybeRandom)) {
          id = WorkItemId.make(yield* maybeRandom.value.uuidV4());
        } else {
          optimisticIdSeq += 1;
          id = WorkItemId.make(`wi-${DateTime.toEpochMillis(now)}-${optimisticIdSeq}`);
        }
      }
      const inputWithId: WorkItemCreateInput = { ...target.input, id };
      const startSeq = nextOverlayClock();
      const token = ++overlayOpSeq;
      const resolvedHome = resolveOptimisticWorkItemHome(
        inputWithId,
        registry.get(pendingOverlays(target.environmentId)),
        getActiveFeedViews(target.environmentId),
      );
      updateOverlays(registry, target.environmentId, (next) => {
        next.set(id, {
          kind: "create",
          token,
          startSeq,
          item: buildOptimisticWorkItemSummary(id, inputWithId, nowIso, resolvedHome),
        });
      });
      return yield* createCommand
        .run(registry, { environmentId: target.environmentId, input: inputWithId })
        .pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (Exit.isSuccess(exit)) {
                updateOverlays(registry, target.environmentId, (next) => {
                  if (next.get(id)?.token === token) {
                    next.set(id, {
                      kind: "settled",
                      token,
                      startSeq,
                      item: exit.value.item,
                    });
                  }
                });
              } else {
                clearOverlayIfToken(registry, target.environmentId, [id], token);
              }
            }),
          ),
        );
    }),
  };

  const update = {
    label: updateCommand.label,
    run: (
      registry: AtomRegistry.AtomRegistry,
      target: { readonly environmentId: EnvironmentId; readonly input: WorkItemUpdateInput },
    ) =>
      Effect.suspend(() => {
        const startSeq = nextOverlayClock();
        const token = ++overlayOpSeq;
        const inferredHome =
          target.input.home !== undefined ||
          (target.input.parentId !== undefined && target.input.parentId !== null)
            ? resolveOptimisticWorkItemHome(
                { home: target.input.home, parentId: target.input.parentId },
                registry.get(pendingOverlays(target.environmentId)),
                getActiveFeedViews(target.environmentId),
              )
            : undefined;
        updateOverlays(registry, target.environmentId, (next) => {
          next.set(target.input.id, {
            kind: "patch",
            token,
            startSeq,
            patch: {
              title: target.input.title,
              status: target.input.status,
              home: inferredHome?.home,
              resolvedProjectId: inferredHome?.resolvedProjectId,
              parentId: target.input.parentId,
            },
          });
        });
        return updateCommand.run(registry, target).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (Exit.isSuccess(exit)) {
                updateOverlays(registry, target.environmentId, (next) => {
                  if (next.get(target.input.id)?.token === token) {
                    next.set(target.input.id, {
                      kind: "settled",
                      token,
                      startSeq,
                      item: exit.value.item,
                    });
                  }
                });
              } else {
                clearOverlayIfToken(registry, target.environmentId, [target.input.id], token);
              }
            }),
          ),
        );
      }),
  };

  const remove = {
    label: removeCommand.label,
    run: (
      registry: AtomRegistry.AtomRegistry,
      target: {
        readonly environmentId: EnvironmentId;
        readonly input: { readonly id: WorkItemId };
      },
    ) =>
      Effect.suspend(() => {
        const startSeq = nextOverlayClock();
        const token = ++overlayOpSeq;
        updateOverlays(registry, target.environmentId, (next) => {
          next.set(target.input.id, {
            kind: "remove",
            token,
            startSeq,
          });
        });
        return removeCommand.run(registry, target).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (Exit.isSuccess(exit)) {
                updateOverlays(registry, target.environmentId, (next) => {
                  for (const removedId of exit.value.removedIds) {
                    const existing = next.get(removedId);
                    if (
                      existing !== undefined &&
                      (existing.kind === "settled" || existing.kind === "settled-remove")
                    ) {
                      next.delete(removedId);
                    }
                  }
                  if (next.get(target.input.id)?.token === token) {
                    next.set(target.input.id, {
                      kind: "settled-remove",
                      token,
                      startSeq,
                      removedIds: exit.value.removedIds,
                    });
                  }
                });
              } else {
                clearOverlayIfToken(registry, target.environmentId, [target.input.id], token);
              }
            }),
          ),
        );
      }),
  };

  const restore = {
    label: restoreCommand.label,
    run: (
      registry: AtomRegistry.AtomRegistry,
      target: {
        readonly environmentId: EnvironmentId;
        readonly input: { readonly id: WorkItemId };
      },
    ) =>
      Effect.suspend(() => {
        const startSeq = nextOverlayClock();
        const token = ++overlayOpSeq;
        clearRemoveOverlaysFor(registry, target.environmentId, target.input.id);
        return restoreCommand.run(registry, target).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (Exit.isSuccess(exit)) {
                updateOverlays(registry, target.environmentId, (next) => {
                  for (const item of exit.value.items) {
                    next.set(item.id, {
                      kind: "settled",
                      token,
                      startSeq,
                      item,
                    });
                  }
                });
              }
            }),
          ),
        );
      }),
  };

  return {
    feed,
    detail,
    create,
    update,
    remove,
    restore,
  };
}

/**
 * Fans out live work-item feeds across all targeted environments in one derived atom.
 * A failing environment reports an error without hiding items already loaded from other environments.
 */
export function createMergedWorkItemListAtoms<E>(
  {
    feed,
  }: {
    readonly feed: (
      target: WorkItemListTarget,
    ) => Atom.Atom<AsyncResult.AsyncResult<WorkItemFeedState, E>>;
  },
  formatError: (cause: Cause.Cause<E>) => string,
) {
  const empty = Atom.make(EMPTY_MERGED_WORK_ITEMS).pipe(
    Atom.withLabel("work-items:merged-list:empty"),
  );
  const family = Atom.family((key: string) =>
    Atom.make((get): MergedWorkItemList => {
      const entries: Array<MergedWorkItemEntry> = [];
      const byEnvironment: Array<readonly [EnvironmentId, WorkItemFeedState]> = [];
      let error: string | null = null;
      let isPending = false;
      let truncated = false;
      let totalCount = 0;
      for (const target of JSON.parse(key) as ReadonlyArray<WorkItemListTarget>) {
        const result = get(feed(target));
        const value = Option.getOrNull(AsyncResult.value(result));
        // Live subscriptions stay `waiting: true` while open, so only an unseeded feed is pending.
        isPending ||= result._tag === "Initial" || (result.waiting && value === null);
        if (result._tag === "Failure" && error === null) {
          error = formatError(result.cause);
        }
        if (value !== null) {
          truncated ||= value.truncated;
          totalCount += value.totalCount;
          byEnvironment.push([target.environmentId, value]);
          for (const item of value.items) {
            entries.push({ environmentId: target.environmentId, item });
          }
        }
      }
      return { entries, byEnvironment, error, isPending, truncated, totalCount };
    }).pipe(Atom.withLabel(`work-items:merged-list:${key}`)),
  );

  return {
    atom: (targets: ReadonlyArray<WorkItemListTarget>) =>
      targets.length === 0 ? empty : family(JSON.stringify(targets)),
    /** Retries only failed, non-waiting environment feeds without interrupting healthy streams. */
    retry: (registry: AtomRegistry.AtomRegistry, targets: ReadonlyArray<WorkItemListTarget>) => {
      for (const target of targets) {
        const atom = feed(target);
        const result = registry.get(atom);
        if (result._tag === "Failure" && !result.waiting) {
          registry.refresh(atom);
        }
      }
    },
  };
}

/** What task rows need from the thread working on a task: a name, and whether it is running now. */
export interface WorkItemThreadRef {
  readonly id: ThreadId;
  readonly title: string;
  readonly projectId: ProjectId;
  readonly running: boolean;
}

export function workItemThreadRefFromShell(
  shell: Pick<EnvironmentThreadShell, "id" | "title" | "projectId" | "runtime">,
): WorkItemThreadRef {
  return {
    id: shell.id,
    title: shell.title,
    projectId: shell.projectId,
    running: threadRuntimeIsActive(shell.runtime),
  };
}

function sameThreadRefs(
  left: ReadonlyArray<WorkItemThreadRef>,
  right: ReadonlyArray<WorkItemThreadRef>,
): boolean {
  if (left.length !== right.length) return false;
  return left.every((ref, index) => {
    const other = right[index];
    return (
      other !== undefined &&
      ref.id === other.id &&
      ref.title === other.title &&
      ref.projectId === other.projectId &&
      ref.running === other.running
    );
  });
}

/**
 * Thread refs for just the threads a task list names, so a thread-scoped list reads a few shells
 * instead of every shell, and re-renders only when a name or running state changes.
 */
export function createWorkItemThreadRefsAtoms(
  quietThreadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>,
) {
  const empty = Atom.make<ReadonlyArray<WorkItemThreadRef>>([]).pipe(
    Atom.withLabel("work-items:thread-refs:empty"),
  );
  const family = Atom.family((key: string) => {
    let previous: ReadonlyArray<WorkItemThreadRef> = [];
    return Atom.make((get) => {
      const [environmentId, threadIds] = JSON.parse(key) as [EnvironmentId, Array<ThreadId>];
      const next: Array<WorkItemThreadRef> = [];
      for (const threadId of threadIds) {
        const shell = get(quietThreadShellAtom({ environmentId, threadId }));
        if (shell !== null) next.push(workItemThreadRefFromShell(shell));
      }
      if (sameThreadRefs(previous, next)) return previous;
      previous = next;
      return next;
    }).pipe(Atom.withLabel(`work-items:thread-refs:${key}`));
  });
  return (environmentId: EnvironmentId, threadIds: Iterable<ThreadId>) => {
    const ids = [...new Set(threadIds)].sort();
    return ids.length === 0 ? empty : family(JSON.stringify([environmentId, ids]));
  };
}

/** Threads named as a task's working thread, for resolving titles and running state. */
export function collectActiveWorkItemThreadIds(
  items: ReadonlyArray<Pick<WorkItemSummary, "status" | "activeThreadId">>,
): Array<ThreadId> {
  const ids: Array<ThreadId> = [];
  for (const item of items) {
    if (item.status === "in_progress" && item.activeThreadId !== null)
      ids.push(item.activeThreadId);
  }
  return ids;
}

export interface WorkItemDetailView {
  readonly verifications: ReadonlyArray<WorkItemVerification>;
  readonly isPending: boolean;
  readonly error: string | null;
  /** The live feed shows a newer revision or review than this detail; refetch it. */
  readonly stale: boolean;
}

const EMPTY_VERIFICATIONS: ReadonlyArray<WorkItemVerification> = [];

export function workItemDetailView<E>(
  result: AsyncResult.AsyncResult<WorkItemGetResult, E>,
  summary: Pick<WorkItemSummary, "revision" | "review"> | undefined,
  formatError: (cause: Cause.Cause<E>) => string,
): WorkItemDetailView {
  const value = Option.getOrUndefined(AsyncResult.value(result));
  const item = value?.item;
  return {
    verifications: item?.verifications ?? EMPTY_VERIFICATIONS,
    isPending: result._tag === "Initial" || (result.waiting && item === undefined),
    error: result._tag === "Failure" ? formatError(result.cause) : null,
    stale:
      item !== undefined &&
      summary !== undefined &&
      !result.waiting &&
      (summary.revision > item.revision ||
        (summary.revision === item.revision &&
          (summary.review?.at ?? null) !== (item.review?.at ?? null))),
  };
}

const NO_WORK_ITEM_DETAIL_ATOM = Atom.make(AsyncResult.initial<WorkItemGetResult, unknown>()).pipe(
  Atom.withLabel("work-items:detail:none"),
);

/**
 * Builds the `useWorkItemDetail` hook both apps use. The React hooks are passed in so this package
 * stays free of React; each app supplies its own atom registry and error formatter.
 */
export function createUseWorkItemDetail<R, E>(options: {
  readonly workItemEnvironment: ReturnType<typeof createWorkItemEnvironmentAtoms<R, E>>;
  readonly formatError: (cause: Cause.Cause<unknown>) => string;
  readonly registry: Pick<AtomRegistry.AtomRegistry, "refresh">;
  readonly useAtomValue: <A>(atom: Atom.Atom<A>) => A;
  readonly useEffect: (effect: () => void, deps: ReadonlyArray<unknown>) => void;
}) {
  const { workItemEnvironment, formatError, registry, useAtomValue, useEffect } = options;
  /** Detail (verification history) of one task, refetched when its live summary moves past it. */
  return function useWorkItemDetail(
    target: { readonly environmentId: EnvironmentId; readonly id: WorkItemId } | null,
    summary: WorkItemSummary | undefined,
  ): WorkItemDetailView | null {
    const atom: Atom.Atom<AsyncResult.AsyncResult<WorkItemGetResult, unknown>> =
      target === null
        ? NO_WORK_ITEM_DETAIL_ATOM
        : workItemEnvironment.detail({
            environmentId: target.environmentId,
            input: { id: target.id },
          });
    const result = useAtomValue(atom);
    const view = workItemDetailView(result, summary, formatError);
    // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refetch server detail once the live feed shows a newer revision or review for the open task
    useEffect(() => {
      if (target !== null && view.stale) registry.refresh(atom);
    }, [atom, target, view.stale]);
    return target === null ? null : view;
  };
}

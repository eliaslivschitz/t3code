import {
  matchesWorkItemScope,
  type IsoDateTime,
  type ProjectId,
  type WorkItemCreateInput,
  type WorkItemFeedEvent,
  type WorkItemHome,
  type WorkItemId,
  type WorkItemStatus,
  type WorkItemSubscribeScope,
  type WorkItemSummary,
} from "@t3tools/contracts";

import {
  EMPTY_WORK_ITEM_FEED_STATE,
  applyWorkItemFeedEvent,
  compareWorkItemRoots,
  type WorkItemFeedState,
} from "./workItemTree.ts";

const MAX_FEED_WATERMARKS = 2_000;

export interface WorkItemOverlayPatch {
  readonly title?: string | undefined;
  readonly status?: WorkItemStatus | undefined;
  readonly home?: WorkItemHome | undefined;
  readonly resolvedProjectId?: ProjectId | null | undefined;
  readonly parentId?: WorkItemId | null | undefined;
}

export type PendingWorkItemOverlay =
  | {
      readonly kind: "create";
      readonly token: number;
      readonly startSeq: number;
      readonly item: WorkItemSummary;
    }
  | {
      readonly kind: "patch";
      readonly token: number;
      readonly startSeq: number;
      readonly patch: WorkItemOverlayPatch;
    }
  | {
      readonly kind: "settled";
      readonly token: number;
      readonly startSeq: number;
      readonly item: WorkItemSummary;
    }
  | {
      readonly kind: "remove";
      readonly token: number;
      readonly startSeq: number;
    }
  | {
      readonly kind: "settled-remove";
      readonly token: number;
      readonly startSeq: number;
      readonly removedIds: ReadonlyArray<WorkItemId>;
    };

export type SettledWorkItemOverlay = Extract<
  PendingWorkItemOverlay,
  { readonly kind: "settled" | "settled-remove" }
>;

export interface WorkItemFeedWatermark {
  readonly seq: number;
  readonly kind: "upsert" | "remove";
  readonly revision: number;
}

export interface WorkItemTrackedFeedState {
  readonly feed: WorkItemFeedState;
  readonly lastSnapshotSeq: number;
  readonly lastEventById: ReadonlyMap<WorkItemId, WorkItemFeedWatermark>;
}

export interface ActiveWorkItemFeedView {
  readonly scope: WorkItemSubscribeScope;
  readonly tracked: WorkItemTrackedFeedState;
}

export const EMPTY_TRACKED_WORK_ITEM_FEED_STATE: WorkItemTrackedFeedState = {
  feed: EMPTY_WORK_ITEM_FEED_STATE,
  lastSnapshotSeq: 0,
  lastEventById: new Map(),
};

function setBoundedWatermark(
  map: Map<WorkItemId, WorkItemFeedWatermark>,
  id: WorkItemId,
  watermark: WorkItemFeedWatermark,
) {
  map.delete(id);
  map.set(id, watermark);
  while (map.size > MAX_FEED_WATERMARKS) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function foldTrackedWorkItemFeedEvent(
  tracked: WorkItemTrackedFeedState,
  event: WorkItemFeedEvent,
  eventSeq: number,
): WorkItemTrackedFeedState {
  const feed = applyWorkItemFeedEvent(tracked.feed, event);
  switch (event._tag) {
    case "snapshot":
      return {
        feed,
        lastSnapshotSeq: eventSeq,
        lastEventById: new Map(),
      };
    case "upsert": {
      if (event.items.length === 0) return tracked;
      const nextWatermarks = new Map(tracked.lastEventById);
      for (const item of event.items) {
        const prev = nextWatermarks.get(item.id);
        if (prev === undefined || prev.kind === "remove" || item.revision >= prev.revision) {
          setBoundedWatermark(nextWatermarks, item.id, {
            seq: eventSeq,
            kind: "upsert",
            revision: item.revision,
          });
        }
      }
      return {
        feed,
        lastSnapshotSeq: tracked.lastSnapshotSeq,
        lastEventById: nextWatermarks,
      };
    }
    case "remove": {
      if (event.ids.length === 0) return tracked;
      const nextWatermarks = new Map(tracked.lastEventById);
      for (const id of event.ids) {
        setBoundedWatermark(nextWatermarks, id, {
          seq: eventSeq,
          kind: "remove",
          revision: 0,
        });
      }
      return {
        feed,
        lastSnapshotSeq: tracked.lastSnapshotSeq,
        lastEventById: nextWatermarks,
      };
    }
  }
}

/**
 * Returns true once `tracked` has authoritatively caught up to or passed a settled local mutation
 * (via a newer snapshot, a matching/newer upsert, a remove/scope-exit event, or absence from scope).
 */
function isSettledOverlaySuperseded(
  tracked: WorkItemTrackedFeedState,
  scope: WorkItemSubscribeScope,
  id: WorkItemId,
  overlay: SettledWorkItemOverlay,
): boolean {
  if (tracked.lastSnapshotSeq > overlay.startSeq) return true;

  if (overlay.kind === "settled") {
    const watermark = tracked.lastEventById.get(id);
    if (watermark !== undefined && watermark.seq > overlay.startSeq) {
      if (watermark.kind === "remove") return true;
      if (watermark.revision >= overlay.item.revision) return true;
    }
    const existing = tracked.feed.byId.get(id);
    if (matchesWorkItemScope(overlay.item, scope)) {
      return existing !== undefined && existing.revision >= overlay.item.revision;
    }
    return existing === undefined;
  }

  const rootWatermark = tracked.lastEventById.get(id);
  if (rootWatermark !== undefined && rootWatermark.seq > overlay.startSeq) return true;
  for (const removedId of overlay.removedIds) {
    const removedWatermark = tracked.lastEventById.get(removedId);
    if (removedWatermark !== undefined && removedWatermark.seq > overlay.startSeq) return true;
  }
  if (tracked.feed.byId.has(id)) return false;
  for (const removedId of overlay.removedIds) {
    if (tracked.feed.byId.has(removedId)) return false;
  }
  return true;
}

/** Removes settled overlays that every currently mounted feed for the environment has superseded. */
export function pruneSupersededWorkItemOverlays(
  overlays: ReadonlyMap<WorkItemId, PendingWorkItemOverlay>,
  activeFeeds: ReadonlyArray<ActiveWorkItemFeedView>,
): ReadonlyMap<WorkItemId, PendingWorkItemOverlay> {
  if (overlays.size === 0) return overlays;
  let mutated = false;
  const next = new Map(overlays);
  for (const [id, overlay] of overlays) {
    if (overlay.kind !== "settled" && overlay.kind !== "settled-remove") continue;
    const supersededEverywhere = activeFeeds.every((view) =>
      isSettledOverlaySuperseded(view.tracked, view.scope, id, overlay),
    );
    if (supersededEverywhere) {
      next.delete(id);
      mutated = true;
    }
  }
  return mutated ? next : overlays;
}

function findKnownWorkItemSummary(
  id: WorkItemId,
  overlays: ReadonlyMap<WorkItemId, PendingWorkItemOverlay>,
  activeFeeds: ReadonlyArray<ActiveWorkItemFeedView>,
): WorkItemSummary | undefined {
  const overlay = overlays.get(id);
  if (overlay !== undefined && (overlay.kind === "create" || overlay.kind === "settled")) {
    return overlay.item;
  }
  for (const view of activeFeeds) {
    const found = view.tracked.feed.byId.get(id);
    if (found !== undefined) {
      if (overlay !== undefined && overlay.kind === "patch") {
        return {
          ...found,
          ...(overlay.patch.home === undefined ? {} : { home: overlay.patch.home }),
          ...(overlay.patch.resolvedProjectId === undefined
            ? {}
            : { resolvedProjectId: overlay.patch.resolvedProjectId }),
        };
      }
      return found;
    }
  }
  return undefined;
}

/**
 * Resolves the optimistic home and owning project for a newly created or reparented task.
 * Mirrors the server's parent-home inheritance so subtasks appear immediately in thread feeds.
 */
export function resolveOptimisticWorkItemHome(
  input: {
    readonly home?: WorkItemHome | undefined;
    readonly parentId?: WorkItemId | null | undefined;
  },
  overlays: ReadonlyMap<WorkItemId, PendingWorkItemOverlay>,
  activeFeeds: ReadonlyArray<ActiveWorkItemFeedView>,
): { readonly home: WorkItemHome; readonly resolvedProjectId: ProjectId | null } {
  if (input.home !== undefined) {
    if (input.home._tag === "project") {
      return { home: input.home, resolvedProjectId: input.home.projectId };
    }
    if (input.home._tag === "thread") {
      const targetThreadId = input.home.threadId;
      for (const view of activeFeeds) {
        for (const item of view.tracked.feed.items) {
          if (item.home._tag === "thread" && item.home.threadId === targetThreadId) {
            return { home: input.home, resolvedProjectId: item.resolvedProjectId };
          }
        }
      }
    }
    return { home: input.home, resolvedProjectId: null };
  }
  if (input.parentId !== undefined && input.parentId !== null) {
    const parent = findKnownWorkItemSummary(input.parentId, overlays, activeFeeds);
    if (parent !== undefined) {
      return { home: parent.home, resolvedProjectId: parent.resolvedProjectId };
    }
  }
  return { home: { _tag: "environment" }, resolvedProjectId: null };
}

export function buildOptimisticWorkItemSummary(
  id: WorkItemId,
  input: WorkItemCreateInput,
  nowIso: IsoDateTime,
  resolved: { readonly home: WorkItemHome; readonly resolvedProjectId: ProjectId | null },
): WorkItemSummary {
  const status: WorkItemStatus = input.status ?? "todo";
  const closed = status === "done" || status === "canceled";
  return {
    id,
    title: input.title,
    status,
    home: resolved.home,
    resolvedProjectId: resolved.resolvedProjectId,
    parentId: input.parentId ?? null,
    // '~' sorts after all base-62 sort keys; '!' sorts before them until the server assigns the real key.
    sortKey: input.placement?._tag === "start" ? "!" : "~",
    origin: {
      createdBy: "user",
      creationSource: input.creationSource ?? "web",
      threadId: null,
    },
    children: { total: 0, closed: 0 },
    revision: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
    completedAt: closed ? nowIso : null,
    activeThreadId: null,
    review: null,
  };
}

export function applyWorkItemOverlays(
  tracked: WorkItemTrackedFeedState,
  overlays: ReadonlyMap<WorkItemId, PendingWorkItemOverlay>,
  scope: WorkItemSubscribeScope,
): WorkItemFeedState {
  const state = tracked.feed;
  if (overlays.size === 0) return state;

  const activeOverlays = new Map<WorkItemId, PendingWorkItemOverlay>();
  for (const [id, overlay] of overlays) {
    if (
      (overlay.kind === "settled" || overlay.kind === "settled-remove") &&
      isSettledOverlaySuperseded(tracked, scope, id, overlay)
    ) {
      continue;
    }
    activeOverlays.set(id, overlay);
  }
  if (activeOverlays.size === 0) return state;

  const hiddenIds = new Set<WorkItemId>();
  for (const [id, overlay] of activeOverlays) {
    if (overlay.kind === "remove" && state.byId.has(id)) {
      hiddenIds.add(id);
    } else if (overlay.kind === "settled-remove") {
      if (state.byId.has(id)) hiddenIds.add(id);
      for (const removedId of overlay.removedIds) {
        if (state.byId.has(removedId)) hiddenIds.add(removedId);
      }
    }
  }
  if (hiddenIds.size > 0) {
    // Also hide descendants of an optimistically deleted parent until the cascade remove lands.
    let grew = true;
    while (grew) {
      grew = false;
      for (const item of state.items) {
        if (item.parentId !== null && hiddenIds.has(item.parentId) && !hiddenIds.has(item.id)) {
          hiddenIds.add(item.id);
          grew = true;
        }
      }
    }
  }

  let changed = hiddenIds.size > 0;
  let addedCount = 0;
  let removedOutOfScope = 0;
  const next = new Map<WorkItemId, WorkItemSummary>();
  for (const [id, item] of state.byId) {
    if (hiddenIds.has(id)) continue;
    const overlay = activeOverlays.get(id);
    if (overlay === undefined) {
      next.set(id, item);
      continue;
    }
    if (overlay.kind === "settled" || overlay.kind === "create") {
      if (item.revision >= overlay.item.revision) {
        next.set(id, item);
      } else if (matchesWorkItemScope(overlay.item, scope)) {
        next.set(id, overlay.item);
        changed = true;
      } else {
        removedOutOfScope += 1;
        changed = true;
      }
      continue;
    }
    if (overlay.kind === "patch") {
      const patched: WorkItemSummary = {
        ...item,
        ...(overlay.patch.title === undefined ? {} : { title: overlay.patch.title }),
        ...(overlay.patch.status === undefined ? {} : { status: overlay.patch.status }),
        ...(overlay.patch.home === undefined ? {} : { home: overlay.patch.home }),
        ...(overlay.patch.resolvedProjectId === undefined
          ? {}
          : { resolvedProjectId: overlay.patch.resolvedProjectId }),
        ...(overlay.patch.parentId === undefined ? {} : { parentId: overlay.patch.parentId }),
      };
      if (matchesWorkItemScope(patched, scope)) {
        next.set(id, patched);
      } else {
        removedOutOfScope += 1;
      }
      changed = true;
    }
  }

  for (const [id, overlay] of activeOverlays) {
    if (
      (overlay.kind === "create" || overlay.kind === "settled") &&
      !next.has(id) &&
      !hiddenIds.has(id) &&
      (overlay.item.parentId === null || !hiddenIds.has(overlay.item.parentId)) &&
      matchesWorkItemScope(overlay.item, scope)
    ) {
      next.set(id, overlay.item);
      addedCount += 1;
      changed = true;
    }
  }

  if (!changed) return state;
  const totalCount = state.truncated
    ? Math.max(next.size, state.totalCount - hiddenIds.size - removedOutOfScope + addedCount)
    : next.size;
  return {
    items: [...next.values()].sort((left, right) => compareWorkItemRoots(left, right)),
    byId: next,
    truncated: state.truncated,
    totalCount,
  };
}

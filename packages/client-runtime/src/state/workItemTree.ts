import type {
  ProjectId,
  ThreadId,
  WorkItemFeedEvent,
  WorkItemHome,
  WorkItemId,
  WorkItemSummary,
} from "@t3tools/contracts";

export interface WorkItemFeedState {
  readonly items: ReadonlyArray<WorkItemSummary>;
  readonly byId: ReadonlyMap<WorkItemId, WorkItemSummary>;
  readonly truncated: boolean;
  readonly totalCount: number;
}

export const EMPTY_WORK_ITEM_FEED_STATE: WorkItemFeedState = {
  items: [],
  byId: new Map(),
  truncated: false,
  totalCount: 0,
};

export interface WorkItemTreeNode {
  readonly item: WorkItemSummary;
  readonly children: ReadonlyArray<WorkItemTreeNode>;
}

export interface WorkItemSectionOrderOptions {
  /** Preferred project ordering (e.g. sidebar order); unlisted projects follow by id. */
  readonly projectOrder?: ReadonlyArray<ProjectId> | undefined;
  /** Preferred thread ordering (e.g. sidebar order); unlisted threads follow by id. */
  readonly threadOrder?: ReadonlyArray<ThreadId> | undefined;
}

export interface WorkItemHomeSection {
  readonly home: WorkItemHome;
  /** Owning non-Scratch project for project sections and project-attached thread sections; null for General or unattached threads. */
  readonly resolvedProjectId: ProjectId | null;
  readonly roots: ReadonlyArray<WorkItemTreeNode>;
}

export interface ThreadWorkItemsPartition {
  readonly owned: ReadonlyArray<WorkItemSummary>;
  readonly createdForElsewhere: ReadonlyArray<WorkItemSummary>;
}

interface SectionDescriptor {
  readonly home: WorkItemHome;
  readonly resolvedProjectId: ProjectId | null;
}

interface CompiledOrderIndex {
  readonly projectRank: ReadonlyMap<ProjectId, number>;
  readonly threadRank: ReadonlyMap<ThreadId, number>;
}

function compileOrderIndex(options?: WorkItemSectionOrderOptions): CompiledOrderIndex | undefined {
  if (
    options === undefined ||
    ((options.projectOrder === undefined || options.projectOrder.length === 0) &&
      (options.threadOrder === undefined || options.threadOrder.length === 0))
  ) {
    return undefined;
  }
  const projectRank = new Map<ProjectId, number>();
  if (options.projectOrder !== undefined) {
    for (let i = 0; i < options.projectOrder.length; i += 1) {
      const id = options.projectOrder[i];
      if (id !== undefined && !projectRank.has(id)) projectRank.set(id, i);
    }
  }
  const threadRank = new Map<ThreadId, number>();
  if (options.threadOrder !== undefined) {
    for (let i = 0; i < options.threadOrder.length; i += 1) {
      const id = options.threadOrder[i];
      if (id !== undefined && !threadRank.has(id)) threadRank.set(id, i);
    }
  }
  return { projectRank, threadRank };
}

function compareRankedIds<T extends string>(
  left: T,
  right: T,
  ranks: ReadonlyMap<T, number> | undefined,
): number {
  if (ranks !== undefined) {
    const leftRank = ranks.get(left);
    const rightRank = ranks.get(right);
    if (leftRank !== undefined && rightRank !== undefined) {
      if (leftRank !== rightRank) return leftRank - rightRank;
    } else if (leftRank !== undefined) {
      return -1;
    } else if (rightRank !== undefined) {
      return 1;
    }
  }
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function effectiveProjectId(descriptor: SectionDescriptor): ProjectId | null {
  if (descriptor.home._tag === "project") return descriptor.home.projectId;
  if (descriptor.home._tag === "thread") return descriptor.resolvedProjectId;
  return null;
}

function sectionGroupRank(descriptor: SectionDescriptor): number {
  if (descriptor.home._tag === "environment") return 0;
  return effectiveProjectId(descriptor) !== null ? 1 : 2;
}

function homeKey(home: WorkItemHome): string {
  switch (home._tag) {
    case "environment":
      return "0:";
    case "project":
      return `1:${home.projectId}`;
    case "thread":
      return `2:${home.threadId}`;
  }
}

function compareSectionDescriptors(
  left: SectionDescriptor,
  right: SectionDescriptor,
  orderIndex?: CompiledOrderIndex,
): number {
  const groupDiff = sectionGroupRank(left) - sectionGroupRank(right);
  if (groupDiff !== 0) return groupDiff;
  const leftProject = effectiveProjectId(left);
  const rightProject = effectiveProjectId(right);
  if (leftProject !== null && rightProject !== null) {
    const projectDiff = compareRankedIds(leftProject, rightProject, orderIndex?.projectRank);
    if (projectDiff !== 0) return projectDiff;
    const leftSubRank = left.home._tag === "project" ? 0 : 1;
    const rightSubRank = right.home._tag === "project" ? 0 : 1;
    if (leftSubRank !== rightSubRank) return leftSubRank - rightSubRank;
  }
  if (left.home._tag === "thread" && right.home._tag === "thread") {
    return compareRankedIds(left.home.threadId, right.home.threadId, orderIndex?.threadRank);
  }
  return 0;
}

/** Compares siblings that belong to the same ordered list (same parent, or roots in the same home). */
export function compareWorkItemOrder(left: WorkItemSummary, right: WorkItemSummary): number {
  if (left.sortKey < right.sortKey) return -1;
  if (left.sortKey > right.sortKey) return 1;
  if (left.id < right.id) return -1;
  if (left.id > right.id) return 1;
  return 0;
}

/**
 * Compares top-level items across homes: General first, then each project immediately followed by
 * its attached threads (respecting `projectOrder`/`threadOrder` when provided), then unattached
 * threads, with manual `sortKey` order inside every home.
 */
export function compareWorkItemRoots(
  left: WorkItemSummary,
  right: WorkItemSummary,
  options?: WorkItemSectionOrderOptions,
): number {
  const sectionDiff = compareSectionDescriptors(left, right, compileOrderIndex(options));
  if (sectionDiff !== 0) return sectionDiff;
  return compareWorkItemOrder(left, right);
}

function buildStateFromMap(
  byId: ReadonlyMap<WorkItemId, WorkItemSummary>,
  truncated: boolean,
  totalCount: number,
): WorkItemFeedState {
  if (byId.size === 0 && !truncated && totalCount === 0) return EMPTY_WORK_ITEM_FEED_STATE;
  const items = [...byId.values()].sort((left, right) => compareWorkItemRoots(left, right));
  return { items, byId, truncated, totalCount };
}

export function applyWorkItemFeedEvent(
  state: WorkItemFeedState,
  event: WorkItemFeedEvent,
): WorkItemFeedState {
  switch (event._tag) {
    case "snapshot": {
      const next = new Map<WorkItemId, WorkItemSummary>();
      for (const item of event.items) {
        next.set(item.id, item);
      }
      const truncated = event.truncated ?? false;
      const totalCount = Math.max(next.size, event.totalCount ?? next.size);
      return buildStateFromMap(next, truncated, totalCount);
    }
    case "upsert": {
      if (event.items.length === 0) return state;
      let changed = false;
      let addedCount = 0;
      const next = new Map(state.byId);
      for (const item of event.items) {
        const existing = next.get(item.id);
        // Never regress to a strictly older revision; equal revisions still apply child-count and sortKey refreshes.
        if (existing !== undefined && item.revision < existing.revision) continue;
        if (existing === undefined) addedCount += 1;
        next.set(item.id, item);
        changed = true;
      }
      if (!changed) return state;
      const totalCount = state.truncated
        ? Math.max(next.size, state.totalCount + addedCount)
        : next.size;
      return buildStateFromMap(next, state.truncated, totalCount);
    }
    case "remove": {
      if (event.ids.length === 0) return state;
      let removedCount = 0;
      const next = new Map(state.byId);
      for (const id of event.ids) {
        if (next.delete(id)) removedCount += 1;
      }
      if (removedCount === 0) return state;
      const totalCount = state.truncated
        ? Math.max(next.size, state.totalCount - removedCount)
        : next.size;
      return buildStateFromMap(next, state.truncated, totalCount);
    }
  }
}

/**
 * Groups top-level work items by home: General first, then each project immediately followed by
 * its attached threads (ordered by `options.projectOrder` / `options.threadOrder` when provided),
 * then unattached threads, while preserving manual sibling order within every home and subtree.
 */
export function buildWorkItemSections(
  items: ReadonlyArray<WorkItemSummary>,
  options?: WorkItemSectionOrderOptions,
): ReadonlyArray<WorkItemHomeSection> {
  if (items.length === 0) return [];
  const orderIndex = compileOrderIndex(options);
  const byId = new Map<WorkItemId, WorkItemSummary>();
  for (const item of items) {
    byId.set(item.id, item);
  }
  const sorted = [...byId.values()].sort((left, right) => {
    const sectionDiff = compareSectionDescriptors(left, right, orderIndex);
    return sectionDiff !== 0 ? sectionDiff : compareWorkItemOrder(left, right);
  });

  const childrenByParent = new Map<WorkItemId, Array<WorkItemSummary>>();
  const roots: Array<WorkItemSummary> = [];
  for (const item of sorted) {
    if (item.parentId !== null && item.parentId !== item.id && byId.has(item.parentId)) {
      const bucket = childrenByParent.get(item.parentId);
      if (bucket === undefined) {
        childrenByParent.set(item.parentId, [item]);
      } else {
        bucket.push(item);
      }
    } else {
      roots.push(item);
    }
  }
  for (const children of childrenByParent.values()) {
    children.sort(compareWorkItemOrder);
  }

  const emitted = new Set<WorkItemId>();
  const buildNode = (item: WorkItemSummary): WorkItemTreeNode => {
    emitted.add(item.id);
    const rawChildren = childrenByParent.get(item.id) ?? [];
    const children: Array<WorkItemTreeNode> = [];
    for (const child of rawChildren) {
      if (!emitted.has(child.id)) {
        children.push(buildNode(child));
      }
    }
    return { item, children };
  };

  const sectionRoots = new Map<
    string,
    {
      readonly home: WorkItemHome;
      resolvedProjectId: ProjectId | null;
      readonly roots: Array<WorkItemTreeNode>;
    }
  >();
  const addRoot = (root: WorkItemSummary) => {
    const key = homeKey(root.home);
    const resolvedProjectId = effectiveProjectId(root);
    let section = sectionRoots.get(key);
    if (section === undefined) {
      section = { home: root.home, resolvedProjectId, roots: [] };
      sectionRoots.set(key, section);
    } else if (section.resolvedProjectId === null && resolvedProjectId !== null) {
      section.resolvedProjectId = resolvedProjectId;
    }
    section.roots.push(buildNode(root));
  };

  for (const root of roots) {
    if (!emitted.has(root.id)) {
      addRoot(root);
    }
  }
  // Any disconnected cycle in adversarial input is still emitted deterministically under its home.
  for (const item of sorted) {
    if (!emitted.has(item.id)) {
      addRoot(item);
    }
  }

  return [...sectionRoots.values()].sort((left, right) =>
    compareSectionDescriptors(left, right, orderIndex),
  );
}

/**
 * Organizes a flat list of work-item summaries into a deterministically ordered forest grouped by
 * home (General, then each project with its attached threads, then unattached threads).
 */
export function buildWorkItemForest(
  items: ReadonlyArray<WorkItemSummary>,
  options?: WorkItemSectionOrderOptions,
): ReadonlyArray<WorkItemTreeNode> {
  return buildWorkItemSections(items, options).flatMap((section) => section.roots);
}

export function partitionThreadWorkItems(
  items: ReadonlyArray<WorkItemSummary>,
  threadId: ThreadId,
  options?: WorkItemSectionOrderOptions,
): ThreadWorkItemsPartition {
  const orderIndex = compileOrderIndex(options);
  const owned: Array<WorkItemSummary> = [];
  const createdForElsewhere: Array<WorkItemSummary> = [];
  for (const item of items) {
    if (item.home._tag === "thread" && item.home.threadId === threadId) {
      owned.push(item);
    } else if (item.origin.threadId === threadId) {
      createdForElsewhere.push(item);
    }
  }
  owned.sort(compareWorkItemOrder);
  createdForElsewhere.sort((left, right) => {
    const sectionDiff = compareSectionDescriptors(left, right, orderIndex);
    return sectionDiff !== 0 ? sectionDiff : compareWorkItemOrder(left, right);
  });
  return { owned, createdForElsewhere };
}

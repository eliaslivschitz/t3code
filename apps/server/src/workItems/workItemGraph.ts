import {
  WorkItemId,
  matchesWorkItemScope,
  type ProjectId,
  type WorkItemHome,
  type WorkItemPlacement,
  type WorkItemStatus,
  type WorkItemSubscribeScope,
  type WorkItemSummary,
} from "@t3tools/contracts";

export const WORK_ITEM_SORT_KEY_MAX_LENGTH = 24;

// Base-62 alphabet in strict ASCII code-point order ('0'..'9' < 'A'..'Z' < 'a'..'z').
const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE62_INDEX = new Map<string, number>([...BASE62].map((char, index) => [char, index]));
const MIN_NEG_INT = `A${"0".repeat(26)}`;

export interface WorkItemSiblingOrder {
  readonly id: WorkItemId;
  readonly sortKey: string;
}

export interface PlannedSiblingSortKey {
  readonly sortKey: string;
  readonly rebalanced: ReadonlyArray<WorkItemSiblingOrder>;
}

export interface PlannedAppendedSortKeys {
  readonly assigned: ReadonlyArray<WorkItemSiblingOrder>;
  readonly rebalanced: ReadonlyArray<WorkItemSiblingOrder>;
}

export interface WorkItemScopeDelta {
  readonly nextDelivered: ReadonlySet<WorkItemId>;
  readonly upserts: ReadonlyArray<WorkItemSummary>;
  readonly removes: ReadonlyArray<WorkItemId>;
}

export interface WorkItemHomeSkeletonRow {
  readonly id: string;
  readonly parent_id: string | null;
  readonly sort_key: string;
}

export interface WorkItemHomeDepthFirstPlan {
  readonly selectedIds: ReadonlyArray<WorkItemId>;
  readonly totalCount: number;
  readonly positionInHomeById: ReadonlyMap<string, number>;
  readonly inHome: ReadonlySet<string>;
}

function integerKeyLength(head: string): number {
  const code = head.charCodeAt(0);
  if (code >= 97 && code <= 122) return 1 + (code - 97 + 1);
  if (code >= 65 && code <= 90) return 1 + (90 - code + 1);
  return 0;
}

function isValidWorkItemSortKey(key: string): boolean {
  if (key.length < 2) return false;
  const intLen = integerKeyLength(key.charAt(0));
  if (intLen === 0 || key.length < intLen) return false;
  for (let index = 1; index < key.length; index += 1) {
    if (!BASE62_INDEX.has(key.charAt(index))) return false;
  }
  const intPart = key.slice(0, intLen);
  if (intPart === MIN_NEG_INT) return false;
  // Fractional parts must never end in '0' so a key can always be inserted before them.
  if (key.length > intLen && key.charAt(key.length - 1) === "0") return false;
  return true;
}

function incrementIntegerPart(intPart: string): string | null {
  const head = intPart.charAt(0);
  const digits = intPart.slice(1).split("");
  let carry = true;
  for (let index = digits.length - 1; index >= 0 && carry; index -= 1) {
    const next = BASE62_INDEX.get(digits[index]!)! + 1;
    if (next < BASE62.length) {
      digits[index] = BASE62.charAt(next);
      carry = false;
    } else {
      digits[index] = "0";
    }
  }
  if (!carry) return head + digits.join("");
  if (head === "z") return null;
  if (head === "Z") return "a0";
  const nextHead = String.fromCharCode(head.charCodeAt(0) + 1);
  const nextDigits = head >= "a" ? digits.length + 1 : digits.length - 1;
  return nextHead + "0".repeat(nextDigits);
}

function decrementIntegerPart(intPart: string): string | null {
  const head = intPart.charAt(0);
  const digits = intPart.slice(1).split("");
  let borrow = true;
  for (let index = digits.length - 1; index >= 0 && borrow; index -= 1) {
    const prev = BASE62_INDEX.get(digits[index]!)! - 1;
    if (prev >= 0) {
      digits[index] = BASE62.charAt(prev);
      borrow = false;
    } else {
      digits[index] = "z";
    }
  }
  if (!borrow) {
    const candidate = head + digits.join("");
    return candidate === MIN_NEG_INT ? null : candidate;
  }
  if (head === "A") return null;
  if (head === "a") return "Zz";
  const prevHead = String.fromCharCode(head.charCodeAt(0) - 1);
  const prevDigits = head > "a" ? digits.length - 1 : digits.length + 1;
  return prevHead + "z".repeat(prevDigits);
}

function fracMidpoint(a: string, b: string): string {
  if (b !== "") {
    let prefix = 0;
    while ((a.charAt(prefix) || "0") === b.charAt(prefix)) prefix += 1;
    if (prefix > 0) return b.slice(0, prefix) + fracMidpoint(a.slice(prefix), b.slice(prefix));
  }
  const digitA = a === "" ? 0 : BASE62_INDEX.get(a.charAt(0))!;
  const digitB = b === "" ? BASE62.length : BASE62_INDEX.get(b.charAt(0))!;
  if (digitB - digitA > 1) {
    return BASE62.charAt(Math.round((digitA + digitB) / 2));
  }
  if (b.length > 1) return b.charAt(0);
  return BASE62.charAt(digitA) + fracMidpoint(a.slice(1), "");
}

/**
 * Generates a lexicographically ordered base-62 fractional-index key between `before` and `after`.
 * Appends and prepends step integer heads (O(log N) key length, 0 rebalances), while middle
 * insertions bisect base-62 fractions. Returns null if either bound is invalid or out of order.
 */
function workItemSortKeyBetween(before: string | null, after: string | null): string | null {
  if (before !== null && !isValidWorkItemSortKey(before)) return null;
  if (after !== null && !isValidWorkItemSortKey(after)) return null;
  if (before !== null && after !== null && before >= after) return null;

  if (before === null && after === null) return "a0";
  if (before === null && after !== null) {
    const intLen = integerKeyLength(after.charAt(0));
    const afterInt = after.slice(0, intLen);
    return after.length > intLen ? afterInt : decrementIntegerPart(afterInt);
  }
  if (before !== null && after === null) {
    const intLen = integerKeyLength(before.charAt(0));
    return incrementIntegerPart(before.slice(0, intLen));
  }
  const aIntLen = integerKeyLength(before!.charAt(0));
  const bIntLen = integerKeyLength(after!.charAt(0));
  const aInt = before!.slice(0, aIntLen);
  const bInt = after!.slice(0, bIntLen);
  const aFrac = before!.slice(aIntLen);
  const bFrac = after!.slice(bIntLen);
  if (aInt === bInt) {
    return aInt + fracMidpoint(aFrac, bFrac);
  }
  const nextInt = incrementIntegerPart(aInt);
  if (nextInt !== null && nextInt < after!) {
    return nextInt;
  }
  return aInt + fracMidpoint(aFrac, "");
}

function generateSpreadWorkItemSortKeys(count: number): ReadonlyArray<string> {
  const keys: Array<string> = [];
  let cursor: string | null = null;
  for (let index = 0; index < count; index += 1) {
    const next = workItemSortKeyBetween(cursor, null);
    if (next === null) break;
    keys.push(next);
    cursor = next;
  }
  return keys;
}

export function isClosedWorkItemStatus(status: WorkItemStatus): boolean {
  return status === "done" || status === "canceled";
}

export function resolveWorkItemCompletedAt(input: {
  readonly previousStatus: WorkItemStatus | null;
  readonly nextStatus: WorkItemStatus;
  readonly previousCompletedAt: string | null;
  readonly nowIso: string;
}): string | null {
  if (!isClosedWorkItemStatus(input.nextStatus)) return null;
  if (
    input.previousStatus !== null &&
    isClosedWorkItemStatus(input.previousStatus) &&
    input.previousCompletedAt !== null
  ) {
    return input.previousCompletedAt;
  }
  return input.nowIso;
}

export function computeWorkItemScopeDelta(input: {
  readonly delivered: ReadonlySet<WorkItemId>;
  readonly scope: WorkItemSubscribeScope;
  readonly fetchedChanged: ReadonlyMap<WorkItemId, WorkItemSummary>;
  readonly changedIds: ReadonlyArray<WorkItemId>;
  readonly removedIds: ReadonlyArray<WorkItemId>;
}): WorkItemScopeDelta {
  const nextDelivered = new Set(input.delivered);
  const upsertedById = new Map<WorkItemId, WorkItemSummary>();
  const removedInputSet = new Set<WorkItemId>(input.removedIds);
  const removedSet = new Set<WorkItemId>();

  for (const id of removedInputSet) {
    if (nextDelivered.delete(id)) {
      removedSet.add(id);
    }
  }

  for (const id of input.changedIds) {
    if (removedInputSet.has(id)) continue;
    const item = input.fetchedChanged.get(id);
    if (item !== undefined && matchesWorkItemScope(item, input.scope)) {
      upsertedById.set(id, item);
      nextDelivered.add(id);
    } else if (nextDelivered.delete(id)) {
      removedSet.add(id);
    }
  }

  return {
    nextDelivered,
    upserts: [...upsertedById.values()],
    removes: [...removedSet],
  };
}

function compareSiblingOrder(left: WorkItemSiblingOrder, right: WorkItemSiblingOrder): number {
  if (left.sortKey < right.sortKey) return -1;
  if (left.sortKey > right.sortKey) return 1;
  if (left.id < right.id) return -1;
  if (left.id > right.id) return 1;
  return 0;
}

function isCleanCompactRun(ordered: ReadonlyArray<WorkItemSiblingOrder>): boolean {
  for (let index = 0; index < ordered.length; index += 1) {
    const key = ordered[index]!.sortKey;
    if (!isValidWorkItemSortKey(key) || key.length > WORK_ITEM_SORT_KEY_MAX_LENGTH) {
      return false;
    }
    if (index > 0 && ordered[index - 1]!.sortKey >= key) {
      return false;
    }
  }
  return true;
}

function resolveInsertionIndex(
  others: ReadonlyArray<WorkItemSiblingOrder>,
  placement: WorkItemPlacement,
): number {
  switch (placement._tag) {
    case "start":
      return 0;
    case "end":
      return others.length;
    case "between": {
      const prevIndex =
        placement.prevId === null ? -1 : others.findIndex((entry) => entry.id === placement.prevId);
      const nextIndex =
        placement.nextId === null ? -1 : others.findIndex((entry) => entry.id === placement.nextId);
      if (placement.prevId !== null && placement.nextId !== null) {
        if (prevIndex >= 0) return prevIndex + 1;
        if (nextIndex >= 0) return nextIndex;
        return others.length;
      }
      if (placement.prevId !== null) {
        return prevIndex >= 0 ? prevIndex + 1 : others.length;
      }
      if (placement.nextId !== null) {
        return nextIndex >= 0 ? nextIndex : 0;
      }
      return 0;
    }
  }
}

/**
 * Computes a sibling sort key using base-62 fractional indexing, deterministically
 * rebalancing the sibling run only when existing keys are invalid/duplicate/oversized
 * or repeated middle bisections pass `WORK_ITEM_SORT_KEY_MAX_LENGTH`.
 */
export function planSiblingSortKey(input: {
  readonly siblings: ReadonlyArray<WorkItemSiblingOrder>;
  readonly movingId?: WorkItemId | undefined;
  readonly placement: WorkItemPlacement;
}): PlannedSiblingSortKey {
  const orderedAll = input.siblings.toSorted(compareSiblingOrder);
  const movingEntry =
    input.movingId === undefined
      ? undefined
      : orderedAll.find((sibling) => sibling.id === input.movingId);
  const others =
    input.movingId === undefined
      ? orderedAll
      : orderedAll.filter((sibling) => sibling.id !== input.movingId);

  // Missing/deleted anchors fall back deterministically so concurrent multi-device reorders never fail a drag.
  const isSelfAnchored =
    input.movingId !== undefined &&
    input.placement._tag === "between" &&
    ((input.placement.prevId === input.movingId && input.placement.nextId === input.movingId) ||
      (input.placement.prevId === input.movingId && input.placement.nextId === null) ||
      (input.placement.prevId === null && input.placement.nextId === input.movingId));
  const insertIndex = isSelfAnchored
    ? Math.max(
        0,
        orderedAll.findIndex((sibling) => sibling.id === input.movingId),
      )
    : resolveInsertionIndex(others, input.placement);
  const beforeKey = insertIndex > 0 ? (others[insertIndex - 1]?.sortKey ?? null) : null;
  const afterKey = insertIndex < others.length ? (others[insertIndex]?.sortKey ?? null) : null;

  const othersClean = isCleanCompactRun(others);

  // Keep an already-valid compact in-place sortKey so repeated drops at the same slot do not lengthen keys.
  if (
    othersClean &&
    movingEntry !== undefined &&
    isValidWorkItemSortKey(movingEntry.sortKey) &&
    movingEntry.sortKey.length <= WORK_ITEM_SORT_KEY_MAX_LENGTH &&
    (beforeKey === null || beforeKey < movingEntry.sortKey) &&
    (afterKey === null || movingEntry.sortKey < afterKey)
  ) {
    return { sortKey: movingEntry.sortKey, rebalanced: [] };
  }

  const candidate = othersClean ? workItemSortKeyBetween(beforeKey, afterKey) : null;
  if (candidate !== null && candidate.length <= WORK_ITEM_SORT_KEY_MAX_LENGTH) {
    return { sortKey: candidate, rebalanced: [] };
  }

  const spreadKeys = generateSpreadWorkItemSortKeys(others.length + 1);
  const rebalanced: Array<WorkItemSiblingOrder> = [];
  for (let index = 0; index < others.length; index++) {
    const sibling = others[index]!;
    const nextKey = spreadKeys[index < insertIndex ? index : index + 1]!;
    if (sibling.sortKey !== nextKey) {
      rebalanced.push({ id: sibling.id, sortKey: nextKey });
    }
  }
  return {
    sortKey: spreadKeys[insertIndex]!,
    rebalanced,
  };
}

/**
 * Assigns fresh sort keys for root items moved into a target home (e.g. thread/project detach)
 * appended strictly after the target home's existing roots in their original relative order.
 */
export function planAppendedSortKeys(input: {
  readonly existing: ReadonlyArray<WorkItemSiblingOrder>;
  readonly movedIds: ReadonlyArray<WorkItemId>;
}): PlannedAppendedSortKeys {
  if (input.movedIds.length === 0) {
    return { assigned: [], rebalanced: [] };
  }
  const orderedExisting = input.existing.toSorted(compareSiblingOrder);
  if (isCleanCompactRun(orderedExisting)) {
    let cursor = orderedExisting.at(-1)?.sortKey ?? null;
    const assigned: Array<WorkItemSiblingOrder> = [];
    let fitsCap = true;
    for (const id of input.movedIds) {
      const next = workItemSortKeyBetween(cursor, null);
      if (next === null || next.length > WORK_ITEM_SORT_KEY_MAX_LENGTH) {
        fitsCap = false;
        break;
      }
      assigned.push({ id, sortKey: next });
      cursor = next;
    }
    if (fitsCap) {
      return { assigned, rebalanced: [] };
    }
  }

  const spreadKeys = generateSpreadWorkItemSortKeys(orderedExisting.length + input.movedIds.length);
  const rebalanced: Array<WorkItemSiblingOrder> = [];
  for (let index = 0; index < orderedExisting.length; index += 1) {
    const sibling = orderedExisting[index]!;
    const nextKey = spreadKeys[index]!;
    if (sibling.sortKey !== nextKey) {
      rebalanced.push({ id: sibling.id, sortKey: nextKey });
    }
  }
  const assigned = input.movedIds.map((id, offset): WorkItemSiblingOrder => ({
    id,
    sortKey: spreadKeys[orderedExisting.length + offset]!,
  }));
  return { assigned, rebalanced };
}

export function resolveDetachedThreadHome(
  project: {
    readonly id: ProjectId;
    readonly isLive: boolean;
    readonly isScratch: boolean;
  } | null,
): WorkItemHome {
  if (project !== null && project.isLive && !project.isScratch) {
    return { _tag: "project", projectId: project.id };
  }
  return { _tag: "environment" };
}

export function planHomeDepthFirstList<TRow extends WorkItemHomeSkeletonRow>(input: {
  readonly rows: ReadonlyArray<TRow>;
  readonly matches: (row: TRow) => boolean;
  readonly limit: number;
}): WorkItemHomeDepthFirstPlan {
  const inHome = new Set<string>(input.rows.map((row) => row.id));
  const buckets = new Map<string | null, Array<TRow>>();
  for (const row of input.rows) {
    const key = row.parent_id !== null && inHome.has(row.parent_id) ? row.parent_id : null;
    const bucket = buckets.get(key);
    if (bucket === undefined) {
      buckets.set(key, [row]);
    } else {
      bucket.push(row);
    }
  }
  const positionInHomeById = new Map<string, number>();
  for (const bucket of buckets.values()) {
    bucket.sort((left, right) =>
      left.sort_key < right.sort_key
        ? -1
        : left.sort_key > right.sort_key
          ? 1
          : left.id < right.id
            ? -1
            : left.id > right.id
              ? 1
              : 0,
    );
    for (let index = 0; index < bucket.length; index += 1) {
      positionInHomeById.set(bucket[index]!.id, index + 1);
    }
  }

  const selectedIds: Array<WorkItemId> = [];
  let totalCount = 0;
  const visited = new Set<string>();
  const stack: Array<TRow> = [];
  const roots = buckets.get(null) ?? [];
  for (let i = roots.length - 1; i >= 0; i -= 1) {
    stack.push(roots[i]!);
  }
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (visited.has(current.id)) continue;
    visited.add(current.id);
    if (input.matches(current)) {
      totalCount += 1;
      if (selectedIds.length < input.limit) {
        selectedIds.push(WorkItemId.make(current.id));
      }
    }
    const children = buckets.get(current.id);
    if (children !== undefined) {
      for (let i = children.length - 1; i >= 0; i -= 1) {
        stack.push(children[i]!);
      }
    }
  }

  return {
    selectedIds,
    totalCount,
    positionInHomeById,
    inHome,
  };
}

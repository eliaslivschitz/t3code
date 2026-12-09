import { describe, expect, it } from "vite-plus/test";
import {
  IsoDateTime,
  ProjectId,
  ThreadId,
  WorkItemId,
  type WorkItemSummary,
} from "@t3tools/contracts";

import {
  WORK_ITEM_SORT_KEY_MAX_LENGTH,
  computeWorkItemScopeDelta,
  isClosedWorkItemStatus,
  planAppendedSortKeys,
  planHomeDepthFirstList,
  planSiblingSortKey,
  resolveDetachedThreadHome,
  resolveWorkItemCompletedAt,
} from "./workItemGraph.ts";

const makeSummary = (
  id: string,
  overrides: Partial<Omit<WorkItemSummary, "id">> = {},
): WorkItemSummary => ({
  id: WorkItemId.make(id),
  title: `Item ${id}`,
  status: "todo",
  home: { _tag: "environment" },
  resolvedProjectId: null,
  parentId: null,
  sortKey: "m",
  origin: { createdBy: "user", creationSource: "web", threadId: null },
  children: { total: 0, closed: 0 },
  revision: 1,
  createdAt: IsoDateTime.make("2026-06-01T00:00:00.000Z"),
  updatedAt: IsoDateTime.make("2026-06-01T00:00:00.000Z"),
  completedAt: null,
  activeThreadId: null,
  review: null,
  ...overrides,
});

describe("workItemGraph", () => {
  it("resolves closed status and completedAt transitions deterministically", () => {
    expect(isClosedWorkItemStatus("todo")).toBe(false);
    expect(isClosedWorkItemStatus("in_progress")).toBe(false);
    expect(isClosedWorkItemStatus("done")).toBe(true);
    expect(isClosedWorkItemStatus("canceled")).toBe(true);

    expect(
      resolveWorkItemCompletedAt({
        previousStatus: null,
        nextStatus: "todo",
        previousCompletedAt: null,
        nowIso: "2026-06-01T10:00:00.000Z",
      }),
    ).toBeNull();

    expect(
      resolveWorkItemCompletedAt({
        previousStatus: "todo",
        nextStatus: "done",
        previousCompletedAt: null,
        nowIso: "2026-06-01T10:00:00.000Z",
      }),
    ).toBe("2026-06-01T10:00:00.000Z");

    // Transitioning done -> canceled preserves the original completion timestamp.
    expect(
      resolveWorkItemCompletedAt({
        previousStatus: "done",
        nextStatus: "canceled",
        previousCompletedAt: "2026-06-01T10:00:00.000Z",
        nowIso: "2026-06-02T10:00:00.000Z",
      }),
    ).toBe("2026-06-01T10:00:00.000Z");

    // Reopening clears completedAt.
    expect(
      resolveWorkItemCompletedAt({
        previousStatus: "canceled",
        nextStatus: "in_progress",
        previousCompletedAt: "2026-06-01T10:00:00.000Z",
        nowIso: "2026-06-03T10:00:00.000Z",
      }),
    ).toBeNull();
  });

  it("computes exact upsert/remove deltas without duplicate leaks", () => {
    const threadA = ThreadId.make("thread:a");
    const threadB = ThreadId.make("thread:b");
    const scope = { _tag: "thread" as const, threadId: threadA };

    const ownedByA = makeSummary("wi:1", { home: { _tag: "thread", threadId: threadA } });
    const createdByA = makeSummary("wi:2", {
      home: { _tag: "environment" },
      origin: { createdBy: "agent", creationSource: "mcp", threadId: threadA },
    });

    // Move wi:1 out of threadA, keep wi:2, delete wi:deleted (delivered) and wi:never-seen (undelivered).
    const movedOut = makeSummary("wi:1", { home: { _tag: "thread", threadId: threadB } });
    const deletedDelivered = WorkItemId.make("wi:deleted");
    const deletedUnseen = WorkItemId.make("wi:unseen");
    const deletedUnseenSummary = makeSummary("wi:unseen", {
      home: { _tag: "thread", threadId: threadA },
    });
    const delta = computeWorkItemScopeDelta({
      delivered: new Set([ownedByA.id, deletedDelivered]),
      scope,
      fetchedChanged: new Map([
        [movedOut.id, movedOut],
        [createdByA.id, createdByA],
        [deletedUnseen, deletedUnseenSummary],
      ]),
      changedIds: [movedOut.id, createdByA.id, deletedDelivered, deletedUnseen],
      removedIds: [deletedDelivered, deletedUnseen],
    });

    expect(delta.upserts.map((item) => item.id)).toEqual([createdByA.id]);
    expect(new Set(delta.removes)).toEqual(new Set([ownedByA.id, deletedDelivered]));
    expect(delta.nextDelivered).toEqual(new Set([createdByA.id]));
  });

  it("plans sibling sort keys for start, end, between, and rebalances colliding/corrupt keys", () => {
    const a = WorkItemId.make("wi:a");
    const b = WorkItemId.make("wi:b");
    const c = WorkItemId.make("wi:c");

    const first = planSiblingSortKey({ siblings: [], placement: { _tag: "end" } });
    expect(first.rebalanced).toEqual([]);

    const before = planSiblingSortKey({
      siblings: [{ id: a, sortKey: first.sortKey }],
      placement: { _tag: "start" },
    });
    expect(before.sortKey < first.sortKey).toBe(true);
    expect(before.rebalanced).toEqual([]);

    const between = planSiblingSortKey({
      siblings: [
        { id: a, sortKey: before.sortKey },
        { id: b, sortKey: first.sortKey },
      ],
      placement: { _tag: "between", prevId: a, nextId: b },
    });
    expect(before.sortKey < between.sortKey).toBe(true);
    expect(between.sortKey < first.sortKey).toBe(true);
    expect(between.rebalanced).toEqual([]);

    // Colliding/corrupt keys trigger deterministic full spread rebalance.
    const rebalanced = planSiblingSortKey({
      siblings: [
        { id: a, sortKey: "aa" },
        { id: b, sortKey: "aa" },
      ],
      movingId: c,
      placement: { _tag: "between", prevId: a, nextId: b },
    });
    expect(rebalanced.rebalanced.length).toBe(2);
    const keyById = new Map(rebalanced.rebalanced.map((entry) => [entry.id, entry.sortKey]));
    expect(keyById.get(a)! < rebalanced.sortKey).toBe(true);
    expect(rebalanced.sortKey < keyById.get(b)!).toBe(true);

    // Dropping an item back into its current slot keeps its existing key with zero drift.
    const inPlace = planSiblingSortKey({
      siblings: [
        { id: a, sortKey: before.sortKey },
        { id: c, sortKey: between.sortKey },
        { id: b, sortKey: first.sortKey },
      ],
      movingId: c,
      placement: { _tag: "between", prevId: a, nextId: b },
    });
    expect(inPlace).toEqual({ sortKey: between.sortKey, rebalanced: [] });

    // Full and half self-anchored placements keep the item in place instead of jumping to start/end.
    const siblingsThree = [
      { id: a, sortKey: before.sortKey },
      { id: c, sortKey: between.sortKey },
      { id: b, sortKey: first.sortKey },
    ];
    for (const placement of [
      { _tag: "between" as const, prevId: c, nextId: c },
      { _tag: "between" as const, prevId: c, nextId: null },
      { _tag: "between" as const, prevId: null, nextId: c },
    ]) {
      expect(planSiblingSortKey({ siblings: siblingsThree, movingId: c, placement })).toEqual({
        sortKey: between.sortKey,
        rebalanced: [],
      });
    }
  });

  it("keeps appends and prepends O(log N) with zero rebalances, compacts deep middle bisections, and appends detached roots cleanly", () => {
    // 5,000 tail appends require 0 full-list rebalances and stay <= 4 characters.
    const appended: Array<{ id: WorkItemId; sortKey: string }> = [];
    let appendRebalances = 0;
    for (let i = 0; i < 5_000; i += 1) {
      const id = WorkItemId.make(`wi:end-${i}`);
      const tail = appended.length > 0 ? [appended[appended.length - 1]!] : [];
      const planned = planSiblingSortKey({ siblings: tail, placement: { _tag: "end" } });
      if (planned.rebalanced.length > 0) appendRebalances += 1;
      expect(planned.sortKey.length).toBeLessThanOrEqual(4);
      if (appended.length > 0) {
        expect(appended[appended.length - 1]!.sortKey < planned.sortKey).toBe(true);
      }
      appended.push({ id, sortKey: planned.sortKey });
    }
    expect(appendRebalances).toBe(0);

    // 5,000 head prepends require 0 full-list rebalances and stay <= 4 characters.
    const prepended: Array<{ id: WorkItemId; sortKey: string }> = [];
    let prependRebalances = 0;
    for (let i = 0; i < 5_000; i += 1) {
      const id = WorkItemId.make(`wi:start-${i}`);
      const head = prepended.length > 0 ? [prepended[0]!] : [];
      const planned = planSiblingSortKey({ siblings: head, placement: { _tag: "start" } });
      if (planned.rebalanced.length > 0) prependRebalances += 1;
      expect(planned.sortKey.length).toBeLessThanOrEqual(4);
      if (prepended.length > 0) {
        expect(planned.sortKey < prepended[0]!.sortKey).toBe(true);
      }
      prepended.unshift({ id, sortKey: planned.sortKey });
    }
    expect(prependRebalances).toBe(0);

    // Repeated pathological bisections into the exact same gap stay <= WORK_ITEM_SORT_KEY_MAX_LENGTH.
    const leftId = WorkItemId.make("wi:left");
    const rightId = WorkItemId.make("wi:right");
    const bisectSiblings: Array<{ id: WorkItemId; sortKey: string }> = [
      { id: leftId, sortKey: "a0" },
      { id: rightId, sortKey: "a1" },
    ];
    let bisectRebalances = 0;
    for (let i = 0; i < 160; i += 1) {
      const id = WorkItemId.make(`wi:mid-${i}`);
      const planned = planSiblingSortKey({
        siblings: bisectSiblings,
        placement: { _tag: "between", prevId: leftId, nextId: bisectSiblings[1]!.id },
      });
      expect(planned.sortKey.length).toBeLessThanOrEqual(WORK_ITEM_SORT_KEY_MAX_LENGTH);
      if (planned.rebalanced.length > 0) {
        bisectRebalances += 1;
        const updates = new Map(planned.rebalanced.map((entry) => [entry.id, entry.sortKey]));
        for (const sibling of bisectSiblings) {
          const updated = updates.get(sibling.id);
          if (updated !== undefined) sibling.sortKey = updated;
        }
      }
      bisectSiblings.splice(1, 0, { id, sortKey: planned.sortKey });
    }
    expect(bisectRebalances).toBeGreaterThan(0);
    for (let idx = 1; idx < bisectSiblings.length; idx += 1) {
      expect(bisectSiblings[idx - 1]!.sortKey < bisectSiblings[idx]!.sortKey).toBe(true);
    }

    // planAppendedSortKeys appends moved roots after existing target roots with 0 rewrites on clean lists.
    const p1 = WorkItemId.make("wi:p1");
    const p2 = WorkItemId.make("wi:p2");
    const t1 = WorkItemId.make("wi:t1");
    const t2 = WorkItemId.make("wi:t2");
    const detached = planAppendedSortKeys({
      existing: [
        { id: p1, sortKey: "a0" },
        { id: p2, sortKey: "a1" },
      ],
      movedIds: [t1, t2],
    });
    expect(detached.rebalanced).toEqual([]);
    expect(detached.assigned).toEqual([
      { id: t1, sortKey: "a2" },
      { id: t2, sortKey: "a3" },
    ]);

    const projectId = ProjectId.make("project:live");
    expect(resolveDetachedThreadHome({ id: projectId, isLive: true, isScratch: false })).toEqual({
      _tag: "project",
      projectId,
    });
    expect(resolveDetachedThreadHome({ id: projectId, isLive: true, isScratch: true })).toEqual({
      _tag: "environment",
    });
    expect(resolveDetachedThreadHome({ id: projectId, isLive: false, isScratch: false })).toEqual({
      _tag: "environment",
    });
    expect(resolveDetachedThreadHome(null)).toEqual({ _tag: "environment" });
  });

  it("plans single-home depth-first order, external-parent roots, positions, and limit truncation", () => {
    const rows = [
      { id: "wi:c2", parent_id: "wi:c", sort_key: "a1", open: true },
      { id: "wi:b", parent_id: null, sort_key: "a1", open: false },
      { id: "wi:c1", parent_id: "wi:c", sort_key: "a0", open: true },
      { id: "wi:a", parent_id: null, sort_key: "a0", open: true },
      { id: "wi:c", parent_id: null, sort_key: "a2", open: true },
      { id: "wi:ext", parent_id: "wi:outside-home", sort_key: "a3", open: true },
    ];

    const full = planHomeDepthFirstList({
      rows,
      matches: () => true,
      limit: 10,
    });
    expect(full.selectedIds).toEqual([
      WorkItemId.make("wi:a"),
      WorkItemId.make("wi:b"),
      WorkItemId.make("wi:c"),
      WorkItemId.make("wi:c1"),
      WorkItemId.make("wi:c2"),
      WorkItemId.make("wi:ext"),
    ]);
    expect(full.totalCount).toBe(6);
    expect(full.positionInHomeById.get("wi:a")).toBe(1);
    expect(full.positionInHomeById.get("wi:b")).toBe(2);
    expect(full.positionInHomeById.get("wi:c")).toBe(3);
    expect(full.positionInHomeById.get("wi:ext")).toBe(4);
    expect(full.positionInHomeById.get("wi:c1")).toBe(1);
    expect(full.positionInHomeById.get("wi:c2")).toBe(2);
    expect(full.inHome.has("wi:outside-home")).toBe(false);
    expect(full.inHome.has("wi:ext")).toBe(true);

    const limitedOpen = planHomeDepthFirstList({
      rows,
      matches: (row) => row.open,
      limit: 3,
    });
    expect(limitedOpen.selectedIds).toEqual([
      WorkItemId.make("wi:a"),
      WorkItemId.make("wi:c"),
      WorkItemId.make("wi:c1"),
    ]);
    expect(limitedOpen.totalCount).toBe(5);
  });
});

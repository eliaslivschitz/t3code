import { describe, expect, it } from "@effect/vitest";
import {
  IsoDateTime,
  ProjectId,
  ThreadId,
  WorkItemId,
  type WorkItemSummary,
} from "@t3tools/contracts";

import {
  EMPTY_WORK_ITEM_FEED_STATE,
  applyWorkItemFeedEvent,
  buildWorkItemForest,
  buildWorkItemSections,
  compareWorkItemOrder,
  partitionThreadWorkItems,
} from "./workItemTree.ts";

const makeItem = (
  overrides: Omit<Partial<WorkItemSummary>, "id"> & { readonly id: string },
): WorkItemSummary => ({
  id: WorkItemId.make(overrides.id),
  title: overrides.title ?? `Item ${overrides.id}`,
  status: overrides.status ?? "todo",
  home: overrides.home ?? { _tag: "environment" },
  resolvedProjectId: overrides.resolvedProjectId ?? null,
  parentId: overrides.parentId ?? null,
  sortKey: overrides.sortKey ?? "n",
  origin: overrides.origin ?? {
    createdBy: "user",
    creationSource: "web",
    threadId: null,
  },
  children: overrides.children ?? {
    total: 0,
    closed: 0,
  },
  revision: overrides.revision ?? 1,
  createdAt: overrides.createdAt ?? IsoDateTime.make("2026-06-01T00:00:00.000Z"),
  updatedAt: overrides.updatedAt ?? IsoDateTime.make("2026-06-01T00:00:00.000Z"),
  completedAt: overrides.completedAt ?? null,
  activeThreadId: null,
  review: null,
});

describe("workItemTree", () => {
  it("applies snapshot, upsert, and remove feed events deterministically", () => {
    const a = makeItem({ id: "wi:a", sortKey: "m" });
    const b = makeItem({ id: "wi:b", sortKey: "b" });
    const c = makeItem({ id: "wi:c", sortKey: "z" });

    const s1 = applyWorkItemFeedEvent(EMPTY_WORK_ITEM_FEED_STATE, {
      _tag: "snapshot",
      items: [a, b],
      truncated: true,
      totalCount: 1005,
    });
    expect(s1.items.map((item) => item.id)).toEqual([b.id, a.id]);
    expect(s1.truncated).toBe(true);
    expect(s1.totalCount).toBe(1005);

    const aMoved = makeItem({ id: "wi:a", sortKey: "a", status: "done", revision: 2 });
    const s2 = applyWorkItemFeedEvent(s1, { _tag: "upsert", items: [aMoved, c] });
    expect(s2.items.map((item) => item.id)).toEqual([a.id, b.id, c.id]);
    expect(s2.byId.get(a.id)?.status).toBe("done");
    expect(s2.truncated).toBe(true);
    expect(s2.totalCount).toBe(1006);

    // Stale lower-revision upsert is ignored (never regresses client state), returning same reference.
    const aStale = makeItem({ id: "wi:a", sortKey: "m", status: "todo", revision: 1 });
    const s2AfterStale = applyWorkItemFeedEvent(s2, { _tag: "upsert", items: [aStale] });
    expect(s2AfterStale).toBe(s2);
    expect(s2AfterStale.byId.get(a.id)?.revision).toBe(2);

    // Equal-revision upsert still applies derived refreshes (parent child counts, rebalanced sortKey).
    const aChildCountRefresh = makeItem({
      id: "wi:a",
      sortKey: "a",
      status: "done",
      revision: 2,
      children: { total: 1, closed: 0 },
    });
    const s2Refreshed = applyWorkItemFeedEvent(s2, {
      _tag: "upsert",
      items: [aChildCountRefresh],
    });
    expect(s2Refreshed.byId.get(a.id)?.children).toEqual({ total: 1, closed: 0 });

    // Removing a non-existent ID returns the exact same state reference.
    const s2Same = applyWorkItemFeedEvent(s2, {
      _tag: "remove",
      ids: [WorkItemId.make("wi:missing")],
    });
    expect(s2Same).toBe(s2);

    const s3 = applyWorkItemFeedEvent(s2, { _tag: "remove", ids: [b.id] });
    expect(s3.items.map((item) => item.id)).toEqual([a.id, c.id]);
    expect(s3.totalCount).toBe(1005);

    // A reconnect snapshot completely replaces prior state including truncated flag and totalCount.
    const s4 = applyWorkItemFeedEvent(s3, { _tag: "snapshot", items: [b], truncated: false });
    expect(s4.items.map((item) => item.id)).toEqual([b.id]);
    expect(s4.truncated).toBe(false);
    expect(s4.totalCount).toBe(1);
  });

  it("builds a sorted forest, promotes orphan-parent items to roots, and survives adversarial cycles", () => {
    const root = makeItem({ id: "wi:root", sortKey: "b" });
    const child2 = makeItem({ id: "wi:c2", parentId: root.id, sortKey: "m" });
    const child1 = makeItem({ id: "wi:c1", parentId: root.id, sortKey: "d" });
    const orphanChild = makeItem({
      id: "wi:orphan",
      parentId: WorkItemId.make("wi:outside-scope"),
      sortKey: "a",
    });

    const forest = buildWorkItemForest([child2, root, orphanChild, child1]);
    expect(forest.map((node) => node.item.id)).toEqual([orphanChild.id, root.id]);
    expect(forest[1]?.children.map((node) => node.item.id)).toEqual([child1.id, child2.id]);

    // Adversarial cycle still emits every item exactly once without looping.
    const cycA = makeItem({ id: "wi:cyc-a", parentId: WorkItemId.make("wi:cyc-b"), sortKey: "a" });
    const cycB = makeItem({ id: "wi:cyc-b", parentId: WorkItemId.make("wi:cyc-a"), sortKey: "b" });
    const cycleForest = buildWorkItemForest([cycB, cycA]);
    const flattened: Array<WorkItemId> = [];
    const visit = (nodes: typeof cycleForest) => {
      for (const node of nodes) {
        flattened.push(node.item.id);
        visit(node.children);
      }
    };
    visit(cycleForest);
    expect(flattened).toEqual([cycA.id, cycB.id]);

    // Duplicate IDs deduplicate (last write wins) before attaching parents so stale copies never stick.
    const staleChild = makeItem({ id: "wi:dup", parentId: root.id, sortKey: "z", title: "Stale" });
    const freshRoot = makeItem({ id: "wi:dup", parentId: null, sortKey: "a", title: "Fresh" });
    const dedupedForest = buildWorkItemForest([root, staleChild, freshRoot]);
    expect(dedupedForest.map((node) => [node.item.id, node.item.title])).toEqual([
      [freshRoot.id, "Fresh"],
      [root.id, root.title],
    ]);
    expect(dedupedForest[1]?.children).toEqual([]);
  });

  it("partitions thread work items into owned vs createdForElsewhere without overlap", () => {
    const threadId = ThreadId.make("thread:focus");
    const otherThreadId = ThreadId.make("thread:other");
    const projectId = ProjectId.make("project:alpha");

    const receivedFromUser = makeItem({
      id: "wi:1",
      sortKey: "b",
      home: { _tag: "thread", threadId },
      origin: { createdBy: "user", creationSource: "web", threadId: null },
    });
    const createdSelfOwned = makeItem({
      id: "wi:2",
      sortKey: "a",
      home: { _tag: "thread", threadId },
      origin: { createdBy: "agent", creationSource: "mcp", threadId },
    });
    const createdForProject = makeItem({
      id: "wi:3",
      sortKey: "c",
      home: { _tag: "project", projectId },
      resolvedProjectId: projectId,
      origin: { createdBy: "agent", creationSource: "mcp", threadId },
    });
    const unrelated = makeItem({
      id: "wi:4",
      sortKey: "d",
      home: { _tag: "thread", threadId: otherThreadId },
      origin: { createdBy: "agent", creationSource: "mcp", threadId: otherThreadId },
    });

    const partition = partitionThreadWorkItems(
      [receivedFromUser, createdSelfOwned, createdForProject, unrelated],
      threadId,
    );
    expect(partition.owned.map((item) => item.id)).toEqual([
      createdSelfOwned.id,
      receivedFromUser.id,
    ]);
    expect(partition.createdForElsewhere.map((item) => item.id)).toEqual([createdForProject.id]);
  });

  it("orders items by sortKey, then id (matching server ORDER BY sort_key ASC, id ASC)", () => {
    const aLater = makeItem({
      id: "wi:a",
      sortKey: "a0",
      createdAt: IsoDateTime.make("2026-06-02T00:00:00.000Z"),
    });
    const bEarlier = makeItem({
      id: "wi:b",
      sortKey: "a0",
      createdAt: IsoDateTime.make("2026-06-01T00:00:00.000Z"),
    });
    expect(compareWorkItemOrder(aLater, bEarlier)).toBeLessThan(0);
    expect(compareWorkItemOrder(bEarlier, aLater)).toBeGreaterThan(0);
    expect(compareWorkItemOrder(aLater, aLater)).toBe(0);
  });

  it("groups cross-home roots by home (environment, projects, threads) without interleaving shared sortKeys", () => {
    const p1 = ProjectId.make("project:1");
    const t1 = ThreadId.make("thread:1");
    const items = [
      makeItem({
        id: "wi:t-1",
        title: "T1 first",
        sortKey: "a0",
        home: { _tag: "thread", threadId: t1 },
        resolvedProjectId: p1,
      }),
      makeItem({
        id: "wi:p-2",
        title: "P1 second",
        sortKey: "a1",
        home: { _tag: "project", projectId: p1 },
        resolvedProjectId: p1,
      }),
      makeItem({ id: "wi:e-1", title: "Env first", sortKey: "a0", home: { _tag: "environment" } }),
      makeItem({
        id: "wi:p-1",
        title: "P1 first",
        sortKey: "a0",
        home: { _tag: "project", projectId: p1 },
        resolvedProjectId: p1,
      }),
      makeItem({
        id: "wi:t-2",
        title: "T1 second",
        sortKey: "a1",
        home: { _tag: "thread", threadId: t1 },
        resolvedProjectId: p1,
      }),
      makeItem({ id: "wi:e-2", title: "Env second", sortKey: "a1", home: { _tag: "environment" } }),
    ];

    const sections = buildWorkItemSections(items);
    expect(sections.map((section) => section.home)).toEqual([
      { _tag: "environment" },
      { _tag: "project", projectId: p1 },
      { _tag: "thread", threadId: t1 },
    ]);
    expect(sections.map((section) => section.roots.map((node) => node.item.title))).toEqual([
      ["Env first", "Env second"],
      ["P1 first", "P1 second"],
      ["T1 first", "T1 second"],
    ]);
    expect(buildWorkItemForest(items).map((node) => node.item.title)).toEqual([
      "Env first",
      "Env second",
      "P1 first",
      "P1 second",
      "T1 first",
      "T1 second",
    ]);

    // Projects follow optional sidebar projectOrder and keep each project's threads grouped directly beneath it.
    const mobile = ProjectId.make("project:zzz-mobile");
    const checkout = ProjectId.make("project:mmm-checkout");
    const billing = ProjectId.make("project:aaa-billing");
    const iosThread = ThreadId.make("thread:ios-crash");
    const webhookThread = ThreadId.make("thread:webhook-refactor");
    const scratchThread = ThreadId.make("thread:scratch");
    const multiProject = [
      makeItem({
        id: "wi:billing-1",
        title: "Fix invoice rounding",
        sortKey: "a0",
        home: { _tag: "project", projectId: billing },
        resolvedProjectId: billing,
      }),
      makeItem({
        id: "wi:webhook-1",
        title: "Verify signatures",
        sortKey: "a0",
        home: { _tag: "thread", threadId: webhookThread },
        resolvedProjectId: checkout,
      }),
      makeItem({
        id: "wi:mobile-1",
        title: "Release 3.2",
        sortKey: "a0",
        home: { _tag: "project", projectId: mobile },
        resolvedProjectId: mobile,
      }),
      makeItem({
        id: "wi:ios-1",
        title: "Symbolicate crash log",
        sortKey: "a0",
        home: { _tag: "thread", threadId: iosThread },
        resolvedProjectId: mobile,
      }),
      makeItem({
        id: "wi:checkout-1",
        title: "Ship v2 checkout",
        sortKey: "a0",
        home: { _tag: "project", projectId: checkout },
        resolvedProjectId: checkout,
      }),
      makeItem({
        id: "wi:scratch-1",
        title: "Scratch note",
        sortKey: "a0",
        home: { _tag: "thread", threadId: scratchThread },
        resolvedProjectId: null,
      }),
      makeItem({
        id: "wi:env-tls",
        title: "Renew TLS cert",
        sortKey: "a0",
        home: { _tag: "environment" },
      }),
    ];

    const orderedSections = buildWorkItemSections(multiProject, {
      projectOrder: [mobile, checkout, billing],
    });
    expect(
      orderedSections.map((section) => ({
        home: section.home,
        resolvedProjectId: section.resolvedProjectId,
        titles: section.roots.map((node) => node.item.title),
      })),
    ).toEqual([
      { home: { _tag: "environment" }, resolvedProjectId: null, titles: ["Renew TLS cert"] },
      {
        home: { _tag: "project", projectId: mobile },
        resolvedProjectId: mobile,
        titles: ["Release 3.2"],
      },
      {
        home: { _tag: "thread", threadId: iosThread },
        resolvedProjectId: mobile,
        titles: ["Symbolicate crash log"],
      },
      {
        home: { _tag: "project", projectId: checkout },
        resolvedProjectId: checkout,
        titles: ["Ship v2 checkout"],
      },
      {
        home: { _tag: "thread", threadId: webhookThread },
        resolvedProjectId: checkout,
        titles: ["Verify signatures"],
      },
      {
        home: { _tag: "project", projectId: billing },
        resolvedProjectId: billing,
        titles: ["Fix invoice rounding"],
      },
      {
        home: { _tag: "thread", threadId: scratchThread },
        resolvedProjectId: null,
        titles: ["Scratch note"],
      },
    ]);
  });
});

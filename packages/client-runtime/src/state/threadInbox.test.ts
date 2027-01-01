import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  createInboxReturnTracker,
  environmentWorkingThreadCounts,
  environmentWorkingThreads,
  isThreadWorking,
  projectDirectoryActivity,
  projectNeedsAttention,
  sortInboxThreadsByReturn,
} from "./threadInbox.ts";
import {
  resolveThreadListStatus,
  summarizeDoneThreadsForBadge,
  type ThreadDoneBadgeInput,
} from "./threadStatus.ts";

const environmentId = EnvironmentId.make("environment-1");

function thread(id: string, working: boolean) {
  return {
    id: ThreadId.make(id),
    environmentId,
    createdAt: "2026-06-01T00:00:00.000Z",
    unsettledAt: null,
    latestRun: null,
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default" as const,
    runtime: working
      ? {
          status: "running" as const,
          activeRunId: null,
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerName: "Codex",
          lastError: null,
          updatedAt: "2026-06-01T00:00:00.000Z",
        }
      : null,
  };
}

it("counts a thread as waiting on you only while it still needs a person", () => {
  expect(projectNeedsAttention({ hasPendingApprovals: true })).toBe(true);
  expect(projectNeedsAttention({ hasPendingUserInput: true, archivedAt: "2026-01-01" })).toBe(
    false,
  );
  expect(projectNeedsAttention({ interactionMode: "plan", hasActionableProposedPlan: true })).toBe(
    true,
  );
  expect(projectNeedsAttention({ settledOverride: "settled" })).toBe(false);
  expect(projectNeedsAttention({ settledOverride: "settled", hasPendingApprovals: true })).toBe(
    true,
  );
  expect(
    projectNeedsAttention({
      settledOverride: "settled",
      interactionMode: "plan",
      hasActionableProposedPlan: true,
    }),
  ).toBe(false);
  expect(projectNeedsAttention({ settledOverride: "settled", pendingGuestMessageCount: 2 })).toBe(
    false,
  );
});

it("counts the threads the list shows, and those that need you apart from ones still working", () => {
  const listed = {
    projectId: "app",
    updatedAt: "2026-06-02T00:00:00.000Z",
    deletedAt: null,
    archivedAt: null,
    lineage: { relationshipToParent: null },
  };
  const threads = [
    { ...thread("wait", false), ...listed, hasPendingUserInput: true },
    { ...thread("run", true), ...listed, updatedAt: "2026-06-03T00:00:00.000Z" },
    { ...thread("parent", true), ...listed, pendingSubagentRequest: "approval" },
    // Neither has a row of its own.
    { ...thread("helper", true), ...listed, lineage: { relationshipToParent: "subagent" } },
    { ...thread("shelved", true), ...listed, archivedAt: "2026-06-04T00:00:00.000Z" },
  ] as never;
  expect(projectDirectoryActivity(threads).get(`${environmentId}:app`)).toEqual({
    threadCount: 3,
    waitingCount: 2,
    standingCount: 0,
    activeCount: 1,
    lastActiveAt: "2026-06-03T00:00:00.000Z",
  });
  // A standing thread is listed apart: it has its own count, and only one that waits on you adds
  // to another.
  const standing = [
    { ...thread("watch", true), ...listed },
    { ...thread("asks", false), ...listed, hasPendingApprovals: true },
    { ...thread("helper", true), ...listed, lineage: { relationshipToParent: "subagent" } },
    // A machine's page lists this one.
    { ...thread("disk", false), ...listed, settingsThread: { standing: true, machine: "pc" } },
  ] as never;
  expect(projectDirectoryActivity(threads, standing).get(`${environmentId}:app`)).toEqual({
    threadCount: 3,
    waitingCount: 3,
    standingCount: 2,
    activeCount: 1,
    lastActiveAt: "2026-06-03T00:00:00.000Z",
  });
  const quiet = [{ ...thread("watch", true), ...listed }] as never;
  expect(projectDirectoryActivity([], quiet).get(`${environmentId}:app`)).toMatchObject({
    standingCount: 1,
    waitingCount: 0,
    lastActiveAt: null,
  });
  expect(environmentWorkingThreadCounts(threads)).toEqual(new Map([[environmentId, 1]]));
  expect(environmentWorkingThreads(threads, environmentId).map((t) => t.id)).toEqual(["run"]);
  expect(environmentWorkingThreads(threads, EnvironmentId.make("other"))).toEqual([]);
});

describe("createInboxReturnTracker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });
  it("stamps a thread when it stops working, but never on the first observation", () => {
    const tracker = createInboxReturnTracker();
    const first = tracker.observe([thread("a", true), thread("b", false)]);
    expect(first.returnedAt(thread("a", true))).toBeUndefined();
    expect(first.returnedAt(thread("b", false))).toBeUndefined();

    const held = tracker.observe([thread("a", false), thread("b", false)]);
    vi.advanceTimersByTime(2_000);
    const second = tracker.observe([thread("a", false), thread("b", false)]);
    expect(second.returnedAt(thread("a", false))).toBeDefined();
    expect(second.returnedAt(thread("b", false))).toBeUndefined();
    expect(tracker.returnedAt(thread("a", false))).toBe(second.returnedAt(thread("a", false)));
    // An earlier observation keeps its answer, so lists built from it stay valid.
    expect(held.isWorking(thread("a", false))).toBe(true);
    expect(held.returnedAt(thread("a", false))).toBeUndefined();
  });

  it("holds only placement, then expires and notifies without another shell event", () => {
    const tracker = createInboxReturnTracker();
    const notify = vi.fn();
    const unsubscribe = tracker.subscribe(notify);
    tracker.observe([thread("a", true)]);
    tracker.observe([thread("a", false)]);
    expect(isThreadWorking(thread("a", false))).toBe(false);
    expect(tracker.isWorking(thread("a", false))).toBe(true);
    vi.advanceTimersByTime(1_999);
    tracker.observe([thread("a", false)]);
    expect(tracker.isWorking(thread("a", false))).toBe(true);
    expect(tracker.returnedAt(thread("a", false))).toBeUndefined();
    vi.advanceTimersByTime(1);
    expect(tracker.isWorking(thread("a", false))).toBe(false);
    expect(tracker.returnedAt(thread("a", false))).toBe(12_000);
    expect(notify).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("cancels a transient return on resume and grants a fresh grace after the next finish", () => {
    const tracker = createInboxReturnTracker();
    tracker.observe([thread("a", false)]);
    expect(tracker.isWorking(thread("a", false))).toBe(false);
    tracker.observe([thread("a", true)]);
    expect(tracker.isWorking(thread("a", true))).toBe(true);
    tracker.observe([thread("a", false)]);
    vi.advanceTimersByTime(1_500);
    tracker.observe([thread("a", true)]);
    vi.advanceTimersByTime(1_000);
    expect(tracker.returnedAt(thread("a", true))).toBeUndefined();
    tracker.observe([thread("a", false)]);
    vi.advanceTimersByTime(1_999);
    expect(tracker.isWorking(thread("a", false))).toBe(true);
    vi.advanceTimersByTime(1);
    expect(tracker.returnedAt(thread("a", false))).toBe(14_500);
  });

  it.each([
    { hasPendingApprovals: true },
    { runtime: thread("a", true).runtime, pendingGuestMessageCount: 1 },
    { pinnedAt: "2026-06-01T00:00:01Z" },
  ])("ends a grace immediately for attention or manual placement: %j", (change) => {
    const tracker = createInboxReturnTracker();
    tracker.observe([thread("a", true)]);
    tracker.observe([thread("a", false)]);
    tracker.observe([{ ...thread("a", false), ...change }]);
    expect(tracker.isWorking(thread("a", false))).toBe(false);
    expect(tracker.returnedAt(thread("a", false))).toBe(10_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps manual placement until the next return, even above a thread moved to the top", () => {
    const moved = {
      ...thread("moved", false),
      activeOrderKey: "t",
      activeOrderAt: "2026-06-02T00:00:00Z",
    };
    const top = { ...moved, id: ThreadId.make("top"), activeOrderKey: "0n" };
    const middle = thread("middle", false);
    expect(sortInboxThreadsByReturn([moved, middle, top])).toEqual([top, middle, moved]);

    const returned = {
      ...moved,
      latestRun: {
        runId: RunId.make("next"),
        status: "completed" as const,
        assistantMessageId: null,
        requestedAt: "2026-06-02T01:00:00Z",
        startedAt: "2026-06-02T01:00:00Z",
        completedAt: "2026-06-02T01:00:01Z",
      },
    };
    expect(sortInboxThreadsByReturn([middle, top, returned])).toEqual([returned, top, middle]);

    const tracker = createInboxReturnTracker();
    vi.setSystemTime(Date.parse(returned.latestRun.completedAt) + 100);
    tracker.observe([{ ...moved, ...thread("moved", true) }]);
    tracker.observe([returned]);
    vi.advanceTimersByTime(2_000);
    expect(tracker.returnedAt(returned)).toBe(Date.parse(returned.latestRun.completedAt));

    // A move after the return wins, even when its server stamp reads older than the return.
    tracker.observe([{ ...returned, activeOrderAt: "2026-06-02T01:00:00Z" }]);
    expect(tracker.returnedAt(returned)).toBeUndefined();
  });

  it("stamps only stable returns and sorts them in their actual return order", () => {
    const tracker = createInboxReturnTracker();
    const a = { ...thread("a", false), createdAt: "1970-01-01T00:00:00Z" };
    const b = { ...thread("b", false), createdAt: "1970-01-01T00:00:00Z" };
    tracker.observe([thread("a", true), thread("b", true)]);
    tracker.observe([a, thread("b", true)]);
    vi.advanceTimersByTime(500);
    tracker.observe([a, b]);
    vi.advanceTimersByTime(1_500);
    expect(tracker.returnedAt(a)).toBe(12_000);
    expect(tracker.returnedAt(b)).toBeUndefined();
    vi.advanceTimersByTime(500);
    expect(sortInboxThreadsByReturn([a, b], tracker.returnedAt).map((entry) => entry.id)).toEqual([
      "b",
      "a",
    ]);
  });
});

describe("sortInboxThreadsByReturn", () => {
  const at = (hour: number) => `2026-06-01T${String(hour).padStart(2, "0")}:00:00.000Z`;
  const ran = (hour: number) => ({
    runId: RunId.make(`run-${hour}`),
    status: "completed" as const,
    assistantMessageId: null,
    requestedAt: at(hour),
    startedAt: at(hour),
    completedAt: at(hour),
  });
  const group = { id: "group", name: "Group" };

  it("holds a group at the place its origin had when the group formed", () => {
    // A move saved before the origin's last return no longer holds.
    const origin = {
      ...thread("origin", false),
      createdAt: at(9),
      latestRun: ran(11),
      activeOrderKey: "m",
      activeOrderAt: at(10),
      group,
    };
    const other = { ...thread("other", false), createdAt: at(10) };
    const child = { ...thread("child", false), createdAt: at(12), group };
    const order = (threads: (typeof origin | typeof other)[]) =>
      sortInboxThreadsByReturn(threads).map((entry) => entry.id);
    expect(order([origin, other, child])).toEqual(["origin", "child", "other"]);
    // The origin's next run neither lifts it above a newer row nor drops it to its creation.
    const newer = { ...thread("newer", false), createdAt: at(13) };
    expect(order([{ ...origin, latestRun: ran(14) }, other, child, newer])).toEqual([
      "newer",
      "origin",
      "child",
      "other",
    ]);
    const idle = { ...origin, id: ThreadId.make("idle"), latestRun: null, activeOrderKey: null };
    expect(order([idle, other, child])).toEqual(["other", "idle", "child"]);
  });
});

describe("resolveThreadListStatus", () => {
  const runtime = {
    status: "running" as const,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
  };
  const idle = { hasPendingApprovals: false, hasPendingUserInput: false, runtime: null };

  it("prioritizes awaiting input over a running runtime, below approval", () => {
    expect(
      resolveThreadListStatus({
        ...idle,
        hasPendingUserInput: true,
        runtime,
        blockedOnThreadWait: true,
      }),
    ).toBe("input");
    expect(
      resolveThreadListStatus({
        ...idle,
        hasPendingApprovals: true,
        hasPendingUserInput: true,
        blockedOnThreadWait: true,
        runtime,
      }),
    ).toBe("approval");
  });

  it("reports worktree setup as preparing, and failed only while the latest run failed", () => {
    expect(
      resolveThreadListStatus({
        ...idle,
        runtime: { ...runtime, status: "preparing" as const },
      }),
    ).toBe("preparing");
    expect(
      resolveThreadListStatus({
        ...idle,
        runtime: { ...runtime, status: "failed" as const, lastError: "boom" },
      }),
    ).toBe("failed");
    expect(
      resolveThreadListStatus({
        ...idle,
        runtime: { ...runtime, status: "completed" as const, lastError: "persisted" },
      }),
    ).toBe("ready");
    expect(
      resolveThreadListStatus({
        ...idle,
        runtime: { ...runtime, status: "idle" as const, lastError: "persisted" },
      }),
    ).toBe("waiting");
  });
});

describe("summarizeDoneThreadsForBadge", () => {
  const nowMs = Date.parse("2026-06-01T12:00:00.000Z");
  const doneBase = (
    id: string,
    overrides: Partial<ThreadDoneBadgeInput> = {},
  ): ThreadDoneBadgeInput & { readonly id: string } => ({
    id,
    archivedAt: null,
    settledOverride: null,
    snoozedUntil: null,
    snoozedAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    runtime: null,
    lastVisitedAt: "2026-06-01T10:00:00.000Z",
    latestRun: {
      runId: RunId.make(`run-${id}`),
      status: "completed",
      assistantMessageId: null,
      requestedAt: "2026-06-01T10:05:00.000Z",
      startedAt: "2026-06-01T10:05:00.000Z",
      completedAt: "2026-06-01T11:00:00.000Z",
    },
    ...overrides,
  });

  it("counts active Done threads and invokes onDone for each", () => {
    const doneIds: Array<string> = [];
    const summary = summarizeDoneThreadsForBadge([doneBase("a"), doneBase("b")], nowMs, (entry) =>
      doneIds.push(entry.id),
    );
    expect(summary).toEqual({ count: 2, nextSnoozeWakeMs: null });
    expect(doneIds).toEqual(["a", "b"]);
  });

  it("excludes visited, non-ready, archived, settled, quiet, and interrupted threads", () => {
    const summary = summarizeDoneThreadsForBadge(
      [
        doneBase("visited", { lastVisitedAt: "2026-06-01T11:00:00.000Z" }),
        doneBase("unvisited-null", { lastVisitedAt: null }),
        doneBase("working", {
          runtime: {
            status: "running",
            activeRunId: null,
            providerInstanceId: ProviderInstanceId.make("codex"),
            providerName: "Codex",
            lastError: null,
            updatedAt: "2026-06-01T11:30:00.000Z",
          },
        }),
        doneBase("approval", { hasPendingApprovals: true }),
        doneBase("input", { hasPendingUserInput: true }),
        doneBase("failed", {
          runtime: {
            status: "failed",
            activeRunId: null,
            providerInstanceId: ProviderInstanceId.make("codex"),
            providerName: "Codex",
            lastError: "boom",
            updatedAt: "2026-06-01T11:30:00.000Z",
          },
          latestRun: {
            runId: RunId.make("run-failed"),
            status: "failed",
            assistantMessageId: null,
            requestedAt: "2026-06-01T10:05:00.000Z",
            startedAt: "2026-06-01T10:05:00.000Z",
            completedAt: "2026-06-01T11:00:00.000Z",
          },
        }),
        doneBase("archived", { archivedAt: "2026-06-01T11:30:00.000Z" }),
        doneBase("settled", { settledOverride: "settled" }),
        doneBase("quiet", { source: { latestRunQuiet: true, pendingRuntimeRequest: null } }),
        doneBase("interrupted", {
          latestRun: {
            runId: RunId.make("run-interrupted"),
            status: "interrupted",
            assistantMessageId: null,
            requestedAt: "2026-06-01T10:05:00.000Z",
            startedAt: "2026-06-01T10:05:00.000Z",
            completedAt: "2026-06-01T11:00:00.000Z",
          },
        }),
      ],
      nowMs,
    );
    expect(summary).toEqual({ count: 0, nextSnoozeWakeMs: null });
  });

  it("excludes snoozed threads until wakeMs and reports the earliest wake", () => {
    const earlierWake = "2026-06-01T12:30:00.000Z";
    const laterWake = "2026-06-01T13:00:00.000Z";
    const threads = [
      doneBase("soon", { snoozedAt: "2026-06-01T11:30:00.000Z", snoozedUntil: earlierWake }),
      doneBase("later", { snoozedAt: "2026-06-01T11:30:00.000Z", snoozedUntil: laterWake }),
    ];
    expect(summarizeDoneThreadsForBadge(threads, nowMs)).toEqual({
      count: 0,
      nextSnoozeWakeMs: Date.parse(earlierWake),
    });
    expect(summarizeDoneThreadsForBadge(threads, Date.parse(earlierWake))).toEqual({
      count: 1,
      nextSnoozeWakeMs: Date.parse(laterWake),
    });
    expect(summarizeDoneThreadsForBadge(threads, Date.parse(laterWake))).toEqual({
      count: 2,
      nextSnoozeWakeMs: null,
    });
  });
});

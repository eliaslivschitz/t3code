import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";
import { projectOverview, projectPulse, type OverviewThread } from "./overview.ts";

/** One turn, priced from list rates unless `reported`; without a cost it had no price. */
const usage = (totalTokens: number, costUsd: number | null, reported = false) => ({
  totalTokens,
  inputTokens: null,
  outputTokens: null,
  cachedInputTokens: null,
  cacheCreationTokens: null,
  reasoningTokens: null,
  totalTurns: totalTokens > 0 ? 1 : 0,
  measuredTurns: totalTokens > 0 ? 1 : 0,
  completeTurns: totalTokens > 0 ? 1 : 0,
  pricedTurns: costUsd === null ? 0 : 1,
  costUsd,
  reportedCostUsd: reported ? costUsd : null,
  estimatedCostUsd: reported ? null : costUsd,
});

const thread = (
  threadId: string,
  topic: string | null,
  extra: Partial<OverviewThread> = {},
): OverviewThread => ({
  threadId: ThreadId.make(threadId),
  title: threadId,
  source: "t3",
  topic,
  updatedAt: "2026-01-01T00:00:00.000Z",
  archivedAt: null,
  usage: usage(0, null),
  hours: { dailySpanMs: 0, threadUnionMs: 0, sessionMs: 0, messageCount: 0 },
  ...extra,
});

const overview = (
  threads: readonly OverviewThread[],
  marks: Parameters<typeof projectOverview>[0]["marks"] = {},
  partial = false,
) => projectOverview({ threads, marks, locale: "en", partial });

describe("project overview", () => {
  it("counts settled and archived threads as done and the rest as open", () => {
    const { groups } = overview(
      [
        thread("settled", "App"),
        thread("archived", "App", { archivedAt: "2026-01-02T00:00:00.000Z" }),
        thread("working", "App"),
        thread("input", "App"),
      ],
      {
        settled: { state: "settled", note: null },
        working: { state: "working", note: null },
        input: { state: "input", note: null },
      },
    );
    expect(groups).toMatchObject([{ topic: "App", total: 4, done: 2, open: 2 }]);
  });

  it("lists only open threads when a topic has any, and all of them otherwise", () => {
    const { groups } = overview(
      [
        thread("a-done", "Mixed"),
        thread("a-older", "Mixed", { updatedAt: "2026-01-01T00:00:00.000Z" }),
        thread("a-newer", "Mixed", { updatedAt: "2026-02-01T00:00:00.000Z" }),
        thread("b-one", "Quiet"),
        thread("b-two", "Quiet"),
      ],
      {
        "a-done": { state: "settled", note: null },
        "b-one": { state: "settled", note: null },
        "b-two": { state: "settled", note: null },
      },
    );
    expect(groups.map((group) => group.rows.map((row) => row.threadId))).toEqual([
      ["a-newer", "a-older"],
      ["b-one", "b-two"],
    ]);
    expect(groups[0]).toMatchObject({ total: 3, open: 2, done: 1 });
  });

  it("marks every group partial while threads are still missing", () => {
    expect(overview([thread("one", "App")], {}, true).groups[0]?.partial).toBe(true);
    expect(overview([thread("one", "App")]).groups[0]?.partial).toBe(false);
  });

  it("sums a topic's tokens and costs, marking estimates and what had no price", () => {
    const unpriced = overview([thread("one", "App", { usage: usage(10, null) })]);
    expect(unpriced.groups[0]).toMatchObject({ tokens: 10, costUsd: null, costPartial: true });
    const reported = overview([thread("one", "App", { usage: usage(10, 1, true) })]);
    expect(reported.groups[0]).toMatchObject({
      costUsd: 1,
      costEstimated: false,
      costPartial: false,
    });
    const mixed = overview([
      thread("one", "App", { usage: usage(10, 0.25) }),
      thread("two", "App", { usage: usage(20, 0.5, true) }),
      thread("three", "App", { usage: usage(5, null) }),
      thread("empty", "App"),
    ]);
    expect(mixed.groups[0]).toMatchObject({
      tokens: 35,
      costUsd: 0.75,
      costEstimated: true,
      costPartial: true,
    });
  });

  it("puts topics that need the reader first and threads without a topic last", () => {
    const { groups } = overview(
      [
        thread("none", null),
        thread("done", "Aardvark"),
        thread("open", "Beta"),
        thread("work", "Gamma"),
        thread("ask", "Zulu"),
      ],
      {
        done: { state: "settled", note: null },
        work: { state: "working", note: null },
        ask: { state: "approval", note: null },
      },
    );
    expect(groups.map((group) => group.topic)).toEqual(["Zulu", "Gamma", "Beta", "Aardvark", null]);
  });

  it("splits a topic into four lanes and reports its newest update", () => {
    const { groups } = overview(
      [
        thread("ask", "App", { updatedAt: "2026-03-01T00:00:00.000Z" }),
        thread("work", "App", { updatedAt: "2026-03-03T00:00:00.000Z" }),
        thread("idle", "App", { updatedAt: "2026-03-02T00:00:00.000Z" }),
        thread("done", "App", { updatedAt: "2026-01-01T00:00:00.000Z" }),
      ],
      {
        ask: { state: "input", note: null },
        work: { state: "working", note: null },
        done: { state: "settled", note: null },
      },
    );
    expect(groups[0]).toMatchObject({
      needsYou: 1,
      working: 1,
      openOnly: 1,
      open: 3,
      done: 1,
      latestUpdatedAt: "2026-03-03T00:00:00.000Z",
    });
  });

  it("counts the pulse and sums the last seven local days", () => {
    const hours = { dailySpanMs: 0, threadUnionMs: 0 };
    const nowMs = Date.parse("2026-03-10T12:00:00.000Z");
    const pulse = projectPulse({
      threads: [
        thread("ask-old", "A", { updatedAt: "2026-03-01T00:00:00.000Z" }),
        thread("ask-new", "A", { updatedAt: "2026-03-09T00:00:00.000Z" }),
        thread("work", "A"),
        thread("idle", "A"),
        thread("fresh", "A", { updatedAt: "2026-03-08T00:00:00.000Z" }),
        thread("stale", "A", { updatedAt: "2026-02-01T00:00:00.000Z" }),
      ],
      marks: {
        "ask-old": { state: "approval", note: null },
        "ask-new": { state: "input", note: null },
        work: { state: "working", note: null },
        fresh: { state: "settled", note: null },
        stale: { state: "archived", note: null },
      },
      days: [
        { day: "2026-03-03", ...hours, sessionMs: 99, messageCount: 1 },
        { day: "2026-03-04", ...hours, sessionMs: 10, messageCount: 1 },
        { day: "2026-03-10", ...hours, sessionMs: 5, messageCount: 1 },
        { day: "2026-03-11", ...hours, sessionMs: 99, messageCount: 1 },
      ],
      // oxlint-disable-next-line effecttsgo/global-date -- A fixed local instant keeps the seven-day window deterministic.
      today: new Date(2026, 2, 10, 23, 30),
      nowMs,
    });
    expect(pulse.needsYouThreads.map((row) => row.threadId)).toEqual(["ask-new", "ask-old"]);
    expect(pulse.workingThreads.map((row) => row.threadId)).toEqual(["work"]);
    expect(pulse).toMatchObject({
      openCount: 4,
      settledCount: 2,
      settled7d: 1,
      sessionMs7d: 15,
      hasHistory: true,
    });
  });

  it("counts a standing thread only while it waits on the reader", () => {
    const standing = (id: string, state: "input" | "working", updatedAt: string) => ({
      id,
      title: id,
      updatedAt,
      mark: { state, note: null },
      schedule: null,
      nextRunAt: null,
      paused: false,
    });
    const pulse = projectPulse({
      threads: [thread("ask", "A", { updatedAt: "2026-03-02T00:00:00.000Z" })],
      marks: { ask: { state: "approval", note: null } },
      days: [],
      // oxlint-disable-next-line effecttsgo/global-date -- A fixed local instant keeps the window deterministic.
      today: new Date(2026, 2, 10),
      nowMs: 0,
      standing: [
        standing("watch", "working", "2026-03-09T00:00:00.000Z"),
        standing("release", "input", "2026-03-03T00:00:00.000Z"),
      ],
    });
    expect(pulse.needsYouThreads.map((row) => row.threadId)).toEqual(["release", "ask"]);
    expect(pulse.workingThreads).toEqual([]);
    expect(pulse.openCount).toBe(1);
  });

  it("has no history without recorded days", () => {
    const pulse = projectPulse({
      threads: [],
      marks: undefined,
      days: [
        { day: "2026-03-10", dailySpanMs: 0, threadUnionMs: 0, sessionMs: 0, messageCount: 0 },
      ],
      // oxlint-disable-next-line effecttsgo/global-date -- A fixed local instant keeps the window deterministic.
      today: new Date(2026, 2, 10),
      nowMs: 0,
    });
    expect(pulse).toMatchObject({ hasHistory: false, sessionMs7d: 0, openCount: 0 });
  });
});

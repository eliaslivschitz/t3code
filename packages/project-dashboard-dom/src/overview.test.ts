import { ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { messageDays, projectOverview, type OverviewThread } from "./overview.ts";

const usage = (totalTokens: number, estimatedCostUsd: number | null) => ({
  totalTokens,
  inputTokens: null,
  outputTokens: null,
  cachedInputTokens: null,
  cacheCreationTokens: null,
  reasoningTokens: null,
  totalTurns: 0,
  measuredTurns: 0,
  completeTurns: 0,
  pricedTurns: 0,
  costUsd: null,
  reportedCostUsd: null,
  estimatedCostUsd,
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
  it("counts settled, archived and BB threads as done and the rest as open", () => {
    const { groups } = overview(
      [
        thread("settled", "App"),
        thread("archived", "App", { archivedAt: "2026-01-02T00:00:00.000Z" }),
        thread("bb", "App", { source: "bb" }),
        thread("working", "App"),
        thread("input", "App"),
      ],
      {
        settled: { state: "settled", note: null },
        working: { state: "working", note: null },
        input: { state: "input", note: null },
      },
    );
    expect(groups).toMatchObject([{ topic: "App", total: 5, done: 3, open: 2 }]);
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

  it("sums only the estimates there are and says when one is missing", () => {
    const unpriced = overview([thread("one", "App", { usage: usage(10, null) })]);
    expect(unpriced).toMatchObject({ tokens: 10, estimatedUsd: null, unpriced: true });
    const mixed = overview([
      thread("one", "App", { usage: usage(10, 0.25) }),
      thread("two", "App", { usage: usage(20, 0.5) }),
      thread("three", "App", { usage: usage(5, null) }),
      thread("empty", "App"),
    ]);
    expect(mixed).toMatchObject({ tokens: 35, estimatedUsd: 0.75, unpriced: true });
    expect(mixed.groups[0]).toMatchObject({ tokens: 35, estimatedUsd: 0.75, unpriced: true });
    expect(overview([thread("empty", "App")]).unpriced).toBe(false);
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

  it("fills the nine local days ending today and ignores older or later days", () => {
    const hours = { dailySpanMs: 0, threadUnionMs: 0, sessionMs: 0 };
    const days = messageDays(
      [
        { day: "2026-02-20", ...hours, messageCount: 99 },
        { day: "2026-02-23", ...hours, messageCount: 4 },
        { day: "2026-03-03", ...hours, messageCount: 2 },
        { day: "2026-03-04", ...hours, messageCount: 99 },
      ],
      // oxlint-disable-next-line effecttsgo/global-date -- A fixed local instant keeps the nine-day window deterministic.
      new Date(2026, 2, 3, 23, 30),
    );
    expect(days.map((day) => day.day)).toEqual([
      "2026-02-23",
      "2026-02-24",
      "2026-02-25",
      "2026-02-26",
      "2026-02-27",
      "2026-02-28",
      "2026-03-01",
      "2026-03-02",
      "2026-03-03",
    ]);
    expect(days.map((day) => day.messages)).toEqual([4, 0, 0, 0, 0, 0, 0, 0, 2]);
  });
});

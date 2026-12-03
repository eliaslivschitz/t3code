import { describe, expect, it } from "vite-plus/test";
import { activityIntervals } from "./ActivityHistory.tsx";

const day = (date: string, minutes: number) => ({
  day: date,
  sessionMs: minutes * 60_000,
  dailySpanMs: minutes * 60_000,
  threadUnionMs: minutes * 60_000,
  messageCount: 1,
});

describe("project activity windows", () => {
  const days = [
    day("2025-02-01", 12),
    day("2026-10-31", 10),
    day("2026-11-01", 8),
    day("2026-11-30", 5),
  ];

  it("keeps the earliest activity in all history while bounding the number of bars", () => {
    const bars = activityIntervals(days, null);
    expect(bars.length).toBeLessThanOrEqual(31);
    expect(bars[0]?.sessionMs).toBe(12 * 60_000);
    expect(bars.reduce((total, bar) => total + bar.sessionMs, 0)).toBe(35 * 60_000);
    expect(bars.reduce((total, bar) => total + bar.activeDays, 0)).toBe(4);
  });

  it("includes exactly thirty calendar days ending on the last recorded day", () => {
    const bars = activityIntervals(days, 30);
    expect(bars).toHaveLength(30);
    expect(bars[0]?.sessionMs).toBe(8 * 60_000);
    expect(bars.at(-1)?.sessionMs).toBe(5 * 60_000);
    expect(bars.reduce((total, bar) => total + bar.prompts, 0)).toBe(2);
    expect(activityIntervals([], 30)).toEqual([]);
  });
});

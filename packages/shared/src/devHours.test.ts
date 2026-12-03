import { describe, expect, it } from "vite-plus/test";
import { calculateDevHours } from "./devHours.ts";

const minute = 60_000;
function event(threadId: string, role: "user" | "assistant", timestampMs: number) {
  return { threadId, role, timestampMs };
}

describe("development hour estimates", () => {
  it("unions concurrent threads and only extends sessions on touched threads", () => {
    const events = [
      event("a", "user", 0),
      event("b", "user", 30 * minute),
      event("b", "assistant", 40 * minute),
      event("a", "assistant", 60 * minute),
      event("b", "user", 60 * minute + 1),
      event("b", "assistant", 65 * minute),
      event("c", "assistant", 90 * minute),
    ];
    const { project, threads } = calculateDevHours(events.toReversed(), "UTC");
    expect(project).toEqual({
      dailySpanMs: 90 * minute,
      threadUnionMs: 65 * minute,
      sessionMs: 65 * minute - 1,
      messageCount: 3,
    });
    expect(threads.get("a")).toEqual({
      dailySpanMs: 60 * minute,
      threadUnionMs: 60 * minute,
      sessionMs: 0,
      messageCount: 1,
    });
    expect(threads.get("c")?.messageCount).toBe(0);
  });

  it("groups by local days and measures elapsed time through a DST rollback", () => {
    const stamp = (date: string) => Date.parse(date);
    const events = [
      event("a", "user", stamp("2026-10-31T23:55:00-04:00")),
      event("a", "assistant", stamp("2026-11-01T00:10:00-04:00")),
      event("a", "user", stamp("2026-11-01T01:50:00-04:00")),
      event("a", "assistant", stamp("2026-11-01T01:10:00-05:00")),
    ];
    expect(calculateDevHours(events, "America/New_York").project).toEqual({
      dailySpanMs: 20 * minute,
      threadUnionMs: 20 * minute,
      sessionMs: 20 * minute,
      messageCount: 2,
    });
  });
});

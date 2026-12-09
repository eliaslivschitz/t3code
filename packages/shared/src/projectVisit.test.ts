import { expect, it } from "vite-plus/test";
import {
  beginProjectVisit,
  formatRelativeActivity,
  newestSeenUpdatedAt,
  PROJECT_VISIT_HOP_MS,
  PROJECT_VISIT_SKEW_MS,
  recordProjectVisit,
  threadsSinceVisit,
  type ProjectVisitStorage,
} from "./projectVisit.ts";

const thread = (
  threadId: string,
  updatedAt: string,
  archivedAt: string | null = null,
  source?: "bb" | "t3",
) => ({ threadId, title: threadId, updatedAt, archivedAt, source });

function memory(): ProjectVisitStorage & { readonly box: Map<string, string> } {
  const box = new Map<string, string>();
  return {
    box,
    getItem: (key) => box.get(key) ?? null,
    setItem: (key, value) => {
      box.set(key, value);
    },
  };
}

it("formats a stable relative activity label", () => {
  const now = Date.parse("2026-12-08T12:00:00.000Z");
  const format = new Intl.RelativeTimeFormat("en-US", { numeric: "auto" });
  expect(formatRelativeActivity("2026-12-08T11:00:00.000Z", now, format)).toBe("1 hour ago");
  expect(formatRelativeActivity("not-a-date", now, format)).toBeNull();
});

it("splits threads that changed after the last visit and hides a quiet return", () => {
  const visited = "2026-06-01T00:00:00.000Z";
  const rows = [
    thread("done", "2026-07-01T00:00:00.000Z"),
    thread("wait", "2026-07-02T00:00:00.000Z"),
    thread("open", "2026-08-01T00:00:00.000Z"),
    thread("old", "2026-01-01T00:00:00.000Z"),
  ];
  expect(
    threadsSinceVisit(
      rows,
      { done: { state: "settled", note: null }, wait: { state: "input", note: null } },
      visited,
    ),
  ).toEqual({
    finished: [rows[0]],
    waiting: [rows[1]],
    fresh: [rows[2]],
  });
  expect(threadsSinceVisit([rows[3]!], undefined, visited)).toBeNull();
  expect(threadsSinceVisit(rows, undefined, "nope")).toBeNull();
});

const KEY = "local:app";
const MAY = "2026-05-01T00:00:00.000Z";
const JUNE = "2026-06-01T00:00:00.000Z";
const T0 = Date.parse("2026-12-01T09:00:00.000Z");

it("hides the strip on a first visit and keeps that through a short hop", () => {
  const persistent = memory();
  expect(beginProjectVisit(persistent, KEY, T0)).toBeNull();
  recordProjectVisit(persistent, KEY, JUNE, T0 + 60_000);
  // Back from a thread five minutes later: still the same visit, still nothing to compare.
  expect(beginProjectVisit(persistent, KEY, T0 + 6 * 60_000)).toBeNull();
});

it("rebases on the stored stamp only after a real leave", () => {
  const persistent = memory();
  expect(beginProjectVisit(persistent, KEY, T0)).toBeNull();
  recordProjectVisit(persistent, KEY, MAY, T0);
  expect(beginProjectVisit(persistent, KEY, T0 + PROJECT_VISIT_HOP_MS)).toBe(MAY);
  recordProjectVisit(persistent, KEY, JUNE, T0 + PROJECT_VISIT_HOP_MS + 1_000);
  // A hop back keeps May, the baseline this visit started with.
  expect(beginProjectVisit(persistent, KEY, T0 + PROJECT_VISIT_HOP_MS + 2_000)).toBe(MAY);
  recordProjectVisit(persistent, KEY, JUNE, T0 + PROJECT_VISIT_HOP_MS + 3_000);
  expect(beginProjectVisit(persistent, KEY, T0 + 2 * PROJECT_VISIT_HOP_MS + 3_000)).toBe(JUNE);
});

it("keeps the baseline when the app dies after the first settled load inside the hop", () => {
  const persistent = memory();
  recordProjectVisit(persistent, KEY, MAY, T0);
  expect(beginProjectVisit(persistent, KEY, T0 + PROJECT_VISIT_HOP_MS)).toBe(MAY);
  // The first settled load stores June at once; then the OS kills the app.
  recordProjectVisit(persistent, KEY, JUNE, T0 + PROJECT_VISIT_HOP_MS + 1_000);
  // The relaunched app has only the persistent record to go on.
  expect(beginProjectVisit(persistent, KEY, T0 + PROJECT_VISIT_HOP_MS + 5 * 60_000)).toBe(MAY);
});

it("rebases when the clock moved backwards since leaving", () => {
  const persistent = memory();
  recordProjectVisit(persistent, KEY, MAY, T0);
  expect(beginProjectVisit(persistent, KEY, T0 + 1_000)).toBe(MAY);
  recordProjectVisit(persistent, KEY, JUNE, T0 + 2_000);
  expect(beginProjectVisit(persistent, KEY, T0 - 1_000)).toBe(JUNE);
});

it("never moves the stored stamp back and ignores loads that saw nothing", () => {
  const persistent = memory();
  recordProjectVisit(persistent, KEY, JUNE, T0);
  recordProjectVisit(persistent, KEY, MAY, T0 + 1_000);
  recordProjectVisit(persistent, KEY, null, T0 + 2_000);
  recordProjectVisit(persistent, KEY, "not-a-date", T0 + 3_000);
  expect(JSON.parse(persistent.box.get("t3.projectVisit." + KEY)!)).toEqual({
    seenAt: JUNE,
    leftAt: T0 + 1_000,
  });
});

it("lets no stamp from the future hold the visit stamp", () => {
  const persistent = memory();
  // T0 is 09:00; the skew allowance ends at 09:10.
  const future = "2026-12-01T09:11:00.000Z";
  expect(Date.parse(future)).toBeGreaterThan(T0 + PROJECT_VISIT_SKEW_MS);
  recordProjectVisit(persistent, KEY, future, T0);
  expect(persistent.box.has("t3.projectVisit." + KEY)).toBe(false);
  // A record an older build poisoned gives way to the next honest stamp.
  persistent.box.set("t3.projectVisit." + KEY, JSON.stringify({ seenAt: future, leftAt: T0 }));
  recordProjectVisit(persistent, KEY, JUNE, T0 + 1_000);
  expect(JSON.parse(persistent.box.get("t3.projectVisit." + KEY)!).seenAt).toBe(JUNE);
  // Nor does a poisoned record hand its future stamp back as a baseline, or keep it when saved.
  const nextYear = "2027-12-01T09:00:00.000Z";
  persistent.box.set(
    "t3.projectVisit." + KEY,
    JSON.stringify({ seenAt: nextYear, baseline: nextYear, leftAt: T0 }),
  );
  expect(beginProjectVisit(persistent, KEY, T0 + 1_000)).toBeNull();
  recordProjectVisit(persistent, KEY, JUNE, T0 + 2_000);
  expect(JSON.parse(persistent.box.get("t3.projectVisit." + KEY)!)).toEqual({
    seenAt: JUNE,
    baseline: null,
    leftAt: T0 + 2_000,
  });
  persistent.box.set(
    "t3.projectVisit." + KEY,
    JSON.stringify({ seenAt: nextYear, baseline: MAY, leftAt: T0 }),
  );
  expect(beginProjectVisit(persistent, KEY, T0 + PROJECT_VISIT_HOP_MS)).toBeNull();
  expect(JSON.parse(persistent.box.get("t3.projectVisit." + KEY)!).baseline).toBeNull();
  const nearlyNow = "2026-12-01T09:01:00.000Z";
  expect(newestSeenUpdatedAt([MAY, future, nearlyNow], T0)).toBe(nearlyNow);
  expect(newestSeenUpdatedAt([future], T0)).toBeNull();
});

it("reads the stamp older builds stored and survives garbage or blocked storage", () => {
  const persistent = memory();
  persistent.box.set("t3.projectVisit." + KEY, MAY);
  expect(beginProjectVisit(persistent, KEY, T0)).toBe(MAY);
  recordProjectVisit(persistent, KEY, "2026-01-01T00:00:00.000Z", T0);
  expect(JSON.parse(persistent.box.get("t3.projectVisit." + KEY)!).seenAt).toBe(MAY);
  // A record from before the baseline was stored rebases even inside the hop.
  persistent.box.set("t3.projectVisit." + KEY, JSON.stringify({ seenAt: JUNE, leftAt: T0 }));
  expect(beginProjectVisit(persistent, KEY, T0 + 1_000)).toBe(JUNE);

  persistent.box.set("t3.projectVisit." + KEY, "garbage");
  expect(beginProjectVisit(persistent, KEY, T0)).toBeNull();
  persistent.box.set("t3.projectVisit." + KEY, JSON.stringify({ seenAt: 4, leftAt: "x" }));
  expect(beginProjectVisit(persistent, KEY, T0)).toBeNull();
  const broken: ProjectVisitStorage = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("denied");
    },
  };
  expect(beginProjectVisit(broken, KEY, T0)).toBeNull();
  recordProjectVisit(broken, KEY, JUNE, T0);
});

it("picks the newest server updatedAt the reader saw", () => {
  expect(
    newestSeenUpdatedAt(["2026-01-01T00:00:00.000Z", "bad", "2026-06-01T00:00:00.000Z"], T0),
  ).toBe("2026-06-01T00:00:00.000Z");
  expect(newestSeenUpdatedAt([], T0)).toBeNull();
  expect(newestSeenUpdatedAt(["nope"], T0)).toBeNull();
});

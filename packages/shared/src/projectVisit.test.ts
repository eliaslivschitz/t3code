import { expect, it } from "vite-plus/test";
import {
  beginProjectVisit,
  formatRelativeActivity,
  newestSeenUpdatedAt,
  PROJECT_VISIT_HOP_MS,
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
  const session = memory();
  expect(beginProjectVisit(persistent, session, KEY, T0)).toBeNull();
  recordProjectVisit(persistent, KEY, JUNE, T0 + 60_000);
  // Back from a thread five minutes later: still the same visit, still nothing to compare.
  expect(beginProjectVisit(persistent, session, KEY, T0 + 6 * 60_000)).toBeNull();
});

it("rebases on the stored stamp after a long absence or in a new session", () => {
  const persistent = memory();
  const session = memory();
  expect(beginProjectVisit(persistent, session, KEY, T0)).toBeNull();
  recordProjectVisit(persistent, KEY, MAY, T0);
  // The old model pinned the first session's empty baseline for the whole app session.
  expect(beginProjectVisit(persistent, session, KEY, T0 + PROJECT_VISIT_HOP_MS)).toBe(MAY);
  recordProjectVisit(persistent, KEY, JUNE, T0 + PROJECT_VISIT_HOP_MS + 1_000);
  // A hop back keeps May, the baseline this visit started with.
  expect(beginProjectVisit(persistent, session, KEY, T0 + PROJECT_VISIT_HOP_MS + 2_000)).toBe(MAY);
  // A fresh session (new tab, relaunched app) has no baseline of its own.
  expect(beginProjectVisit(persistent, memory(), KEY, T0 + PROJECT_VISIT_HOP_MS + 3_000)).toBe(
    JUNE,
  );
});

it("rebases when the clock moved backwards since leaving", () => {
  const persistent = memory();
  const session = memory();
  recordProjectVisit(persistent, KEY, MAY, T0);
  expect(beginProjectVisit(persistent, session, KEY, T0 + 1_000)).toBe(MAY);
  recordProjectVisit(persistent, KEY, JUNE, T0 + 2_000);
  expect(beginProjectVisit(persistent, session, KEY, T0 - 1_000)).toBe(JUNE);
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

it("reads the bare stamp older builds stored and survives garbage or blocked storage", () => {
  const persistent = memory();
  persistent.box.set("t3.projectVisit." + KEY, MAY);
  expect(beginProjectVisit(persistent, memory(), KEY, T0)).toBe(MAY);
  recordProjectVisit(persistent, KEY, "2026-01-01T00:00:00.000Z", T0);
  expect(JSON.parse(persistent.box.get("t3.projectVisit." + KEY)!).seenAt).toBe(MAY);

  persistent.box.set("t3.projectVisit." + KEY, "garbage");
  expect(beginProjectVisit(persistent, memory(), KEY, T0)).toBeNull();
  persistent.box.set("t3.projectVisit." + KEY, JSON.stringify({ seenAt: 4, leftAt: "x" }));
  expect(beginProjectVisit(persistent, memory(), KEY, T0)).toBeNull();
  const broken: ProjectVisitStorage = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("denied");
    },
  };
  expect(beginProjectVisit(broken, broken, KEY, T0)).toBeNull();
  recordProjectVisit(broken, KEY, JUNE, T0);
});

it("picks the newest server updatedAt the reader saw", () => {
  expect(newestSeenUpdatedAt(["2026-01-01T00:00:00.000Z", "bad", "2026-06-01T00:00:00.000Z"])).toBe(
    "2026-06-01T00:00:00.000Z",
  );
  expect(newestSeenUpdatedAt([])).toBeNull();
  expect(newestSeenUpdatedAt(["nope"])).toBeNull();
});

import { expect, it } from "vite-plus/test";
import {
  beginProjectVisit,
  finishProjectVisit,
  formatRelativeActivity,
  newestSeenUpdatedAt,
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
  expect(formatRelativeActivity("2026-12-08T11:00:00.000Z", "en-US", now)).toMatch(/hour/);
  expect(formatRelativeActivity("not-a-date", "en-US", now)).toBeNull();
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

it("keeps one baseline for the session and records the newest server time only after a successful look", () => {
  const persistent = memory();
  const session = memory();
  expect(beginProjectVisit(persistent, session, "local:app")).toBeNull();
  finishProjectVisit(persistent, "local:app", null);
  finishProjectVisit(persistent, "local:app", "not-a-date");
  expect(beginProjectVisit(persistent, session, "local:app")).toBeNull();
  expect(beginProjectVisit(persistent, memory(), "local:app")).toBeNull();

  finishProjectVisit(persistent, "local:app", "2026-05-01T00:00:00.000Z");
  expect(beginProjectVisit(persistent, session, "local:app")).toBeNull();
  const nextSession = memory();
  expect(beginProjectVisit(persistent, nextSession, "local:app")).toBe("2026-05-01T00:00:00.000Z");
  finishProjectVisit(persistent, "local:app", "2026-06-01T00:00:00.000Z");
  expect(beginProjectVisit(persistent, nextSession, "local:app")).toBe("2026-05-01T00:00:00.000Z");
  expect(beginProjectVisit(persistent, memory(), "local:app")).toBe("2026-06-01T00:00:00.000Z");

  persistent.box.set("t3.projectVisit.local:app", "garbage");
  expect(beginProjectVisit(persistent, memory(), "local:app")).toBeNull();
  const broken: ProjectVisitStorage = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("denied");
    },
  };
  expect(beginProjectVisit(broken, broken, "local:app")).toBeNull();
  finishProjectVisit(broken, "local:app", "2026-07-01T00:00:00.000Z");
});

it("picks the newest server updatedAt the reader saw", () => {
  expect(newestSeenUpdatedAt(["2026-01-01T00:00:00.000Z", "bad", "2026-06-01T00:00:00.000Z"])).toBe(
    "2026-06-01T00:00:00.000Z",
  );
  expect(newestSeenUpdatedAt([])).toBeNull();
  expect(newestSeenUpdatedAt(["nope"])).toBeNull();
});

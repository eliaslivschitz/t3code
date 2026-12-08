import { expect, it } from "vite-plus/test";
import { formatRelativeActivity, stampProjectVisit, threadsSinceVisit } from "./projectVisit.ts";

const thread = (
  threadId: string,
  updatedAt: string,
  archivedAt: string | null = null,
  source?: "bb" | "t3",
) => ({ threadId, title: threadId, updatedAt, archivedAt, source });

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

it("stamps a visit and survives a storage failure", () => {
  const box = new Map<string, string>();
  const storage = {
    getItem: (key: string) => box.get(key) ?? null,
    setItem: (key: string, value: string) => {
      box.set(key, value);
    },
  };
  expect(stampProjectVisit(storage, "local:app", "2026-01-01T00:00:00.000Z")).toBeNull();
  expect(stampProjectVisit(storage, "local:app", "2026-02-01T00:00:00.000Z")).toBe(
    "2026-01-01T00:00:00.000Z",
  );
  box.set("t3.projectVisit.local:app", "garbage");
  expect(stampProjectVisit(storage, "local:app", "2026-03-01T00:00:00.000Z")).toBeNull();
  const broken = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("denied");
    },
  };
  expect(stampProjectVisit(broken, "local:app", "2026-04-01T00:00:00.000Z")).toBeNull();
});

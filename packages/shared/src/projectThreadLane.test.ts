import { expect, it } from "vite-plus/test";
import { projectThreadLane, type ProjectThreadMark } from "./projectThreadLane.ts";

const open: ProjectThreadMark = { state: "open", note: null };

it("keeps historical and settled work in done, and a waiting guest in needs you", () => {
  expect(projectThreadLane({ source: "bb", archivedAt: null }, undefined)).toBe("done");
  expect(projectThreadLane({ archivedAt: "2026-01-01" }, open)).toBe("done");
  expect(projectThreadLane({ archivedAt: null }, { state: "settled", note: "pullRequest" })).toBe(
    "done",
  );
  expect(projectThreadLane({ archivedAt: null }, { state: "open", note: "guest" })).toBe(
    "needsYou",
  );
  expect(projectThreadLane({ archivedAt: null }, { state: "working", note: null })).toBe("working");
  expect(projectThreadLane({ archivedAt: null }, open)).toBe("open");
});

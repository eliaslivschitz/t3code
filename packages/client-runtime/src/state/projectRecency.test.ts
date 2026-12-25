import { expect, it } from "vite-plus/test";

import { splitProjectsByRecency } from "./projectRecency.ts";

it("splits projects at the 14-day edge and treats a missing time as earlier", () => {
  const now = Date.parse("2026-12-24T00:00:00.000Z");
  const projects = [
    { id: "new", at: "2026-12-20T00:00:00.000Z" },
    { id: "edge", at: "2026-12-10T00:00:00.000Z" },
    { id: "old", at: "2026-12-09T23:59:59.000Z" },
    { id: "none", at: null },
  ];
  const { recent, earlier } = splitProjectsByRecency(projects, (p) => p.at, now);
  expect(recent.map((p) => p.id)).toEqual(["new", "edge"]);
  expect(earlier.map((p) => p.id)).toEqual(["old", "none"]);
});

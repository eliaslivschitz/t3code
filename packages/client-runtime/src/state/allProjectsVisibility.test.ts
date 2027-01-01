import { describe, expect, it } from "vite-plus/test";

import { mergeHiddenProjectKeys, withProjectsHidden } from "./allProjectsVisibility.ts";

const copy = (allProjectsHidden: string[], times: Record<string, string> = {}) => ({
  allProjectsHidden,
  userSettingsChangedAt: times,
});

describe("mergeHiddenProjectKeys", () => {
  it("keeps what each machine left out", () => {
    expect(mergeHiddenProjectKeys([copy(["a"]), copy(["b"])])).toEqual(["a", "b"]);
  });

  it("lets the newest change decide, also one that put a project back", () => {
    const stale = copy(["a"], { "allProjectsHidden.a": "2027-01-01T10:00:00.000Z" });
    const restored = copy([], { "allProjectsHidden.a": "2027-01-01T11:00:00.000Z" });
    expect(mergeHiddenProjectKeys([stale, restored])).toEqual([]);
    expect(mergeHiddenProjectKeys([restored, stale])).toEqual([]);
  });
});

describe("withProjectsHidden", () => {
  const project = { id: "p1", workspaceRoot: "/repo" } as never;

  it("leaves a project out and puts it back", () => {
    const hidden = withProjectsHidden([], [project], true);
    expect(hidden).toEqual(["p1"]);
    expect(withProjectsHidden(hidden, [project], false)).toEqual([]);
  });
});

import { describe, expect, it } from "vite-plus/test";

import { fileLinkPanelTarget, projectEntryPath, projectPanelPath } from "./projectEntryPath.ts";

describe("projectPanelPath", () => {
  it("keeps entries under a folder literally named ~ workspace-relative", () => {
    expect(projectPanelPath("~/notes.txt")).toBe("./~/notes.txt");
    expect(projectPanelPath("~\\notes.txt")).toBe("./~\\notes.txt");
    expect(projectPanelPath("src/notes.txt")).toBe("src/notes.txt");
    expect(projectEntryPath(projectPanelPath("~/notes.txt"))).toBe("~/notes.txt");
    expect(projectEntryPath("./src/notes.txt")).toBe("./src/notes.txt");
  });
});

describe("fileLinkPanelTarget", () => {
  it("opens files in and around the project, but no network share, which would sign Windows in", () => {
    const open = (href: string) => fileLinkPanelTarget(href, "C:\\work\\app");
    expect(open("file:///C:/work/app/src/a%20b.ts#L12-L20")).toEqual({
      path: "src/a b.ts",
      line: 12,
    });
    expect(open("file:///C:/work/notes.md")).toEqual({ path: "C:/work/notes.md" });
    expect(open("file://server/share/notes.md")).toBeNull();
  });
});

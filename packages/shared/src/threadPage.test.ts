import { describe, expect, it } from "vite-plus/test";

import {
  parseThreadPageScripts,
  threadPageAttachmentId,
  isThreadPageAttachmentId,
  toSafeThreadAttachmentSegment,
} from "./threadPage.ts";

const page = (block: string) =>
  `<!doctype html><h1>Status</h1><script type="application/json" id="t3-thread-scripts">${block}</script>`;

describe("parseThreadPageScripts", () => {
  it("reads the scripts the page declares and drops malformed entries", () => {
    const scripts = parseThreadPageScripts(
      page(
        JSON.stringify([
          { name: " Dev server ", command: "vp run dev", icon: "play" },
          { name: "Tests", command: "vp test run", icon: "rocket" },
          { name: "", command: "echo empty" },
          { command: "no name" },
          "not an object",
        ]),
      ),
    );

    expect(scripts.map(({ name, command, icon }) => ({ name, command, icon }))).toEqual([
      { name: "Dev server", command: "vp run dev", icon: "play" },
      { name: "Tests", command: "vp test run", icon: "play" },
    ]);
    expect(new Set(scripts.map((script) => script.id)).size).toBe(2);
  });

  it("has no scripts without the block or when its JSON is invalid", () => {
    expect(parseThreadPageScripts("<!doctype html><p>No scripts</p>")).toEqual([]);
    expect(parseThreadPageScripts(page("[{"))).toEqual([]);
    expect(parseThreadPageScripts(page('{"name":"x"}'))).toEqual([]);
  });
});

describe("threadPageAttachmentId", () => {
  it("keeps sibling pages distinct when the batch key already fills the filename", () => {
    const prefix = "thread:mcp:" + "a".repeat(82);
    const ids = Array.from({ length: 6 }, (_, i) => prefix + ":" + i);
    expect(new Set(ids.map(toSafeThreadAttachmentSegment)).size).toBe(1);
    const pages = ids.map(threadPageAttachmentId);
    expect(new Set(pages).size).toBe(6);
    expect(pages).toEqual(ids.map(threadPageAttachmentId));
    for (const id of pages) {
      expect(isThreadPageAttachmentId(id ?? "")).toBe(true);
      expect(id?.length).toBe(threadPageAttachmentId("x".repeat(80))?.length);
    }
  });

  it("preserves short and non-batch page names", () => {
    for (const id of ["thread:mcp:short:1", "mcp:launch:" + "b".repeat(100), "short-id"]) {
      expect(threadPageAttachmentId(id)).toBe(
        toSafeThreadAttachmentSegment(id) + "-00000000-0000-4000-8000-746872656164-html",
      );
    }
  });
});

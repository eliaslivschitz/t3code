import { describe, expect, it } from "vite-plus/test";

import {
  parseThreadPageScripts,
  readThreadPageStoredView,
  readThreadPageViewMessage,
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

describe("readThreadPageViewMessage", () => {
  const element = { key: "i:filter", is: "input:search" };
  const snapshot = {
    scroll: { x: -40, y: 1200 },
    containers: [{ key: "p:list", is: "div", x: 0, y: 30 }],
    details: [{ key: "s:details:1[]", is: "details", open: true }],
    controls: [
      { ...element, kind: "value", value: "open" },
      { key: "i:done", is: "button", kind: "pressed", on: true },
    ],
    page: { version: "2", state: { step: 3 } },
  };
  const save = (change: object, params: object = {}) => ({
    jsonrpc: "2.0",
    method: "t3/thread-page/view-save",
    params: { load: "a", seq: 1, final: false, snapshot: { ...snapshot, ...change }, ...params },
  });

  it("reads a view and refuses one a page could use to harm the host", () => {
    expect(readThreadPageViewMessage(save({}))).toEqual({
      type: "save",
      load: "a",
      seq: 1,
      final: false,
      snapshot,
    });
    const control = { ...element, kind: "value", value: "x" };
    const refused = [
      save({ scroll: { x: 0, y: Number.POSITIVE_INFINITY } }),
      save({ controls: [{ ...element, kind: "script", value: "x" }] }),
      save({ controls: [{ ...control, key: "body *" }] }),
      save({ controls: [{ ...control, value: "x".repeat(4_001) }] }),
      save({ controls: Array.from({ length: 129 }, () => control) }),
      // Each part is within its own limit, and all of them together are not.
      save({
        controls: Array.from({ length: 9 }, () => ({ ...control, value: "é".repeat(2_000) })),
      }),
      save({ page: { state: "x".repeat(33 * 1024) } }),
      save({}, { load: "" }),
      save({}, { seq: "1" }),
    ];
    expect(refused.map(readThreadPageViewMessage)).toEqual(refused.map(() => undefined));
  });

  it("treats a damaged or newer stored view as none", () => {
    const stored = { version: 1, fileRevision: "r1", savedAt: 5, snapshot };
    expect(readThreadPageStoredView(JSON.stringify(stored))).toEqual(stored);
    expect(readThreadPageStoredView(JSON.stringify({ ...stored, version: 2 }))).toBeNull();
    expect(readThreadPageStoredView('{"version":1')).toBeNull();
  });
});

import { describe, expect, it } from "vite-plus/test";

import { parseThreadPageScripts } from "./threadPage.ts";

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

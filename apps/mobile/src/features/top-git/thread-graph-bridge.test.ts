import { describe, expect, it } from "vite-plus/test";

import { isSafeHttpsUrl, parseThreadGraphBridgeAction } from "./thread-graph-bridge";

describe("thread-graph-bridge", () => {
  it("allows only https URLs for open-pr-url", () => {
    expect(isSafeHttpsUrl("https://github.com/org/repo/pull/42")).toBe(true);
    expect(isSafeHttpsUrl("http://github.com/org/repo/pull/42")).toBe(false);
    expect(isSafeHttpsUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeHttpsUrl("file:///etc/passwd")).toBe(false);

    expect(
      parseThreadGraphBridgeAction(
        JSON.stringify({ kind: "open-pr-url", url: "https://github.com/org/repo/pull/42" }),
      ),
    ).toEqual({ kind: "open-pr-url", url: "https://github.com/org/repo/pull/42" });
    expect(
      parseThreadGraphBridgeAction(
        JSON.stringify({ kind: "open-pr-url", url: "javascript:alert(1)" }),
      ),
    ).toBeNull();
    expect(
      parseThreadGraphBridgeAction(JSON.stringify({ kind: "open-pr-url", url: "tel:+123456789" })),
    ).toBeNull();
  });
});

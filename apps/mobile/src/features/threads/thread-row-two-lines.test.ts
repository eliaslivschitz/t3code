import { describe, expect, it } from "vite-plus/test";

import { threadRowFillsTwoLines, threadRowTwoLineMinHeight } from "./thread-row-two-lines";

describe("threadRowTwoLineMinHeight", () => {
  it("holds two text lines when the icon is smaller than them", () => {
    expect(
      threadRowTwoLineMinHeight({
        leadingIconSize: 20,
        titleLineHeight: 18,
        metadataLineHeight: 16,
      }),
    ).toBe(36);
  });

  it("holds the icon when it is taller than two text lines", () => {
    expect(
      threadRowTwoLineMinHeight({
        leadingIconSize: 32,
        titleLineHeight: 16,
        metadataLineHeight: 14,
      }),
    ).toBe(32);
  });
});

describe("threadRowFillsTwoLines", () => {
  it("applies whenever the layout starts with the project icon, even when a filter hides it", () => {
    expect(threadRowFillsTwoLines("projectIcon")).toBe(true);
  });

  it("leaves layouts that start with something else alone", () => {
    expect(threadRowFillsTwoLines("title")).toBe(false);
    expect(threadRowFillsTwoLines(undefined)).toBe(false);
  });
});

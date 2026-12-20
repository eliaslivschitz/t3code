import { describe, expect, it } from "vite-plus/test";

import { deriveProjectDirectoryLayout } from "./projectDirectoryDensity";

describe("deriveProjectDirectoryLayout", () => {
  it("keeps full cards when width is unknown or at least 300px", () => {
    expect(deriveProjectDirectoryLayout(null)).toEqual({
      density: "full",
      collapseSearch: false,
      hideBarTitle: false,
    });
    expect(deriveProjectDirectoryLayout(320)).toEqual({
      density: "full",
      collapseSearch: false,
      hideBarTitle: false,
    });
    expect(deriveProjectDirectoryLayout(300)).toEqual({
      density: "full",
      collapseSearch: false,
      hideBarTitle: false,
    });
  });

  it("compacts below 300px and collapses search below 216px", () => {
    expect(deriveProjectDirectoryLayout(299)).toEqual({
      density: "compact",
      collapseSearch: false,
      hideBarTitle: false,
    });
    expect(deriveProjectDirectoryLayout(216)).toEqual({
      density: "compact",
      collapseSearch: false,
      hideBarTitle: false,
    });
    expect(deriveProjectDirectoryLayout(215)).toEqual({
      density: "compact",
      collapseSearch: true,
      hideBarTitle: false,
    });
    expect(deriveProjectDirectoryLayout(148)).toEqual({
      density: "compact",
      collapseSearch: true,
      hideBarTitle: false,
    });
  });

  it("switches to an icon rail and hides the bar title below 148px", () => {
    expect(deriveProjectDirectoryLayout(147)).toEqual({
      density: "icon",
      collapseSearch: true,
      hideBarTitle: true,
    });
    expect(deriveProjectDirectoryLayout(76)).toEqual({
      density: "icon",
      collapseSearch: true,
      hideBarTitle: true,
    });
  });
});

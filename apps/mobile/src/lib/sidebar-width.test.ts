import { describe, expect, it } from "vite-plus/test";

import {
  clampSidebarWidth,
  resolveSidebarWidth,
  sanitizeSidebarWidths,
  sidebarPostureKey,
  sidebarWidthBounds,
  sidebarWidthFraction,
} from "./sidebar-width";

const portraitFold = {
  width: 665,
  height: 840,
  variant: "medium" as const,
  detailOpen: true,
  floating: true,
};
const landscapeFold = {
  width: 825,
  height: 640,
  variant: "expanded" as const,
  detailOpen: true,
  floating: false,
};

describe("sidebarPostureKey", () => {
  it("separates orientation, variant and list, project or detail", () => {
    expect(sidebarPostureKey(portraitFold)).toBe("portrait-medium-detail");
    expect(sidebarPostureKey({ ...landscapeFold, detailOpen: false })).toBe(
      "landscape-expanded-list",
    );
    expect(sidebarPostureKey({ ...portraitFold, detailOpen: false, projectOpen: true })).toBe(
      "portrait-medium-project",
    );
  });
});

describe("resolveSidebarWidth", () => {
  it("opens a floating portrait sidebar over more than half the window", () => {
    expect(resolveSidebarWidth(portraitFold, 240, undefined)).toBe(386);
  });

  it("keeps the layout's own width for strips and for a floating list", () => {
    expect(resolveSidebarWidth(landscapeFold, 275, undefined)).toBe(275);
    expect(resolveSidebarWidth({ ...portraitFold, detailOpen: false }, 240, undefined)).toBe(240);
  });

  it("restores a saved fraction, clamped to the window", () => {
    expect(resolveSidebarWidth(landscapeFold, 275, 0.45)).toBe(371);
    expect(resolveSidebarWidth(landscapeFold, 275, 0.95)).toBe(505);
    expect(resolveSidebarWidth(portraitFold, 240, 0.2)).toBe(240);
    expect(resolveSidebarWidth(portraitFold, 240, 0.95)).toBe(593);
  });

  it("keeps the layout's width when the window is too narrow to resize", () => {
    expect(sidebarWidthBounds({ width: 500, floating: false })).toBeNull();
    expect(resolveSidebarWidth({ ...landscapeFold, width: 500 }, 240, 0.6)).toBe(240);
  });

  it("allows dragging past half width beside a compact directory, while keeping strip room for an open project", () => {
    const portraitDirectory = {
      ...portraitFold,
      detailOpen: false,
      floating: false,
      compactContent: true,
    };
    expect(sidebarWidthBounds(portraitDirectory)).toEqual({ min: 240, max: 585 });
    expect(resolveSidebarWidth(portraitDirectory, 240, 0.85)).toBe(565);

    const portraitProject = {
      ...portraitFold,
      detailOpen: false,
      projectOpen: true,
      floating: false,
    };
    expect(sidebarPostureKey(portraitProject)).toBe("portrait-medium-project");
    expect(sidebarWidthBounds(portraitProject)).toEqual({ min: 240, max: 345 });
  });
});

describe("saved fractions", () => {
  it("round-trips a dragged width", () => {
    const fraction = sidebarWidthFraction(400, 800);
    expect(clampSidebarWidth(800 * fraction, { min: 240, max: 480 })).toBe(400);
  });

  it("drops entries that are not usable fractions", () => {
    expect(
      sanitizeSidebarWidths({ ok: 0.4, low: 0.01, high: 2, text: "0.4", nan: Number.NaN }),
    ).toEqual({ ok: 0.4 });
    expect(sanitizeSidebarWidths(null)).toBeNull();
    expect(sanitizeSidebarWidths([0.4])).toBeNull();
  });
});

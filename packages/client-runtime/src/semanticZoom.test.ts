import { describe, expect, it } from "vite-plus/test";
import {
  applyThreadListDensityToLayout,
  DEFAULT_PROJECT_DIRECTORY_DENSITY,
  DEFAULT_THREAD_LIST_DENSITY,
  evaluatePinchZoomStep,
  evaluateWheelZoomStep,
  isProjectDirectoryDensity,
  isThreadListDensity,
  parseProjectDirectoryDensity,
  parseThreadListDensity,
  PROJECT_DIRECTORY_DENSITIES,
  resolveProjectDirectoryDensity,
  stepProjectDirectoryDensity,
  stepThreadListDensity,
  THREAD_LIST_DENSITIES,
} from "./semanticZoom.ts";
import { MOBILE_DEFAULT_STORED_LAYOUT, resolveSidebarRowLayout } from "./threadRowLayout.ts";

describe("semanticZoom", () => {
  it("validates and defaults density preferences", () => {
    for (const density of PROJECT_DIRECTORY_DENSITIES) {
      expect(isProjectDirectoryDensity(density)).toBe(true);
      expect(parseProjectDirectoryDensity(density)).toBe(density);
    }
    expect(isProjectDirectoryDensity("huge")).toBe(false);
    expect(parseProjectDirectoryDensity("huge")).toBe(DEFAULT_PROJECT_DIRECTORY_DENSITY);

    for (const density of THREAD_LIST_DENSITIES) {
      expect(isThreadListDensity(density)).toBe(true);
      expect(parseThreadListDensity(density)).toBe(density);
    }
    expect(isThreadListDensity("tiny")).toBe(false);
    expect(parseThreadListDensity(undefined)).toBe(DEFAULT_THREAD_LIST_DENSITY);
  });

  it("steps and clamps project directory and thread list densities", () => {
    expect(stepProjectDirectoryDensity("icon", -1)).toBe("icon");
    expect(stepProjectDirectoryDensity("icon", 1)).toBe("compact");
    expect(stepProjectDirectoryDensity("compact", 1)).toBe("full");
    expect(stepProjectDirectoryDensity("full", 1)).toBe("expanded");
    expect(stepProjectDirectoryDensity("expanded", 1)).toBe("expanded");

    expect(stepThreadListDensity("compact", -1)).toBe("compact");
    expect(stepThreadListDensity("compact", 1)).toBe("default");
    expect(stepThreadListDensity("default", 1)).toBe("expanded");
    expect(stepThreadListDensity("expanded", 1)).toBe("expanded");
  });

  it("clamps preferred project density to narrow split-pane limits", () => {
    expect(resolveProjectDirectoryDensity("expanded", "expanded")).toBe("expanded");
    expect(resolveProjectDirectoryDensity("expanded", "compact")).toBe("compact");
    expect(resolveProjectDirectoryDensity("icon", "compact")).toBe("icon");
    expect(resolveProjectDirectoryDensity("full", "icon")).toBe("icon");
  });

  it("steps across multiple levels on a continuous pinch and re-anchors at boundaries", () => {
    const hold = evaluatePinchZoomStep(PROJECT_DIRECTORY_DENSITIES, "full", 1.1, 1);
    expect(hold).toEqual({ level: "full", anchorScale: 1, stepped: false });

    const zoomIn = evaluatePinchZoomStep(PROJECT_DIRECTORY_DENSITIES, "compact", 1.25, 1);
    expect(zoomIn).toEqual({ level: "full", anchorScale: 1.25, stepped: true });

    const zoomInAgain = evaluatePinchZoomStep(
      PROJECT_DIRECTORY_DENSITIES,
      zoomIn.level,
      1.6,
      zoomIn.anchorScale,
    );
    expect(zoomInAgain).toEqual({ level: "expanded", anchorScale: 1.6, stepped: true });

    const clamped = evaluatePinchZoomStep(
      PROJECT_DIRECTORY_DENSITIES,
      zoomInAgain.level,
      2.1,
      zoomInAgain.anchorScale,
    );
    expect(clamped).toEqual({ level: "expanded", anchorScale: 2.1, stepped: false });

    const reverseImmediately = evaluatePinchZoomStep(
      PROJECT_DIRECTORY_DENSITIES,
      clamped.level,
      1.65,
      clamped.anchorScale,
    );
    expect(reverseImmediately).toEqual({ level: "full", anchorScale: 1.65, stepped: true });
  });

  it("accumulates trackpad pinch wheel deltas and resets on direction reversal", () => {
    const partial = evaluateWheelZoomStep(THREAD_LIST_DENSITIES, "default", 0, -25);
    expect(partial).toEqual({ level: "default", accumulatedDelta: -25, stepped: false });

    const zoomedIn = evaluateWheelZoomStep(
      THREAD_LIST_DENSITIES,
      partial.level,
      partial.accumulatedDelta,
      -30,
    );
    expect(zoomedIn).toEqual({ level: "expanded", accumulatedDelta: 0, stepped: true });

    const flipped = evaluateWheelZoomStep(THREAD_LIST_DENSITIES, "default", -30, 20);
    expect(flipped).toEqual({ level: "default", accumulatedDelta: 20, stepped: false });

    const zoomedOut = evaluateWheelZoomStep(
      THREAD_LIST_DENSITIES,
      flipped.level,
      flipped.accumulatedDelta,
      35,
    );
    expect(zoomedOut).toEqual({ level: "compact", accumulatedDelta: 0, stepped: true });
  });

  it("adapts thread row layout for compact, default, and expanded densities", () => {
    const mobileBase = resolveSidebarRowLayout({}, MOBILE_DEFAULT_STORED_LAYOUT);
    expect(applyThreadListDensityToLayout(mobileBase, "default")).toBe(mobileBase);

    const mobileCompact = applyThreadListDensityToLayout(mobileBase, "compact");
    expect(mobileCompact.top.map((t) => `${t.id}:${t.form}`)).toEqual([
      "projectIcon:null",
      "title:truncate",
    ]);
    expect(mobileCompact.middle).toEqual([]);
    expect(mobileCompact.bottom).toEqual([]);
    expect(mobileCompact.keepLines).toEqual([]);

    const webBase = resolveSidebarRowLayout({});
    const webCompact = applyThreadListDensityToLayout(webBase, "compact");
    expect(webCompact.top.map((t) => `${t.id}:${t.form}`)).toEqual([
      "projectIcon:null",
      "title:truncate",
      "time:null",
    ]);

    const expanded = applyThreadListDensityToLayout(mobileBase, "expanded");
    const expandedTitle = expanded.top.find((t) => t.id === "title");
    expect(expandedTitle?.form).toBe("wrap");
    expect(expanded.bottom).toBe(mobileBase.bottom);
  });
});

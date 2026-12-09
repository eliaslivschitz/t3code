import { describe, expect, it } from "vite-plus/test";

import {
  evAtFraction,
  formatEv,
  formatOptions,
  formatZoom,
  fractionOfEv,
  modeFor,
} from "./cameraFormat";
import type { CameraLens } from "./nativeCamera";

const lens = {
  modes: [
    { width: 1920, height: 1080, fps: 30 },
    { width: 3840, height: 2160, fps: 30 },
    { width: 1920, height: 1080, fps: 60 },
    { width: 3840, height: 2160, fps: 24 },
    { width: 1280, height: 720, fps: 120 },
  ],
} as unknown as CameraLens;

describe("cameraFormat", () => {
  it("groups modes by resolution, sharpest first", () => {
    expect(formatOptions(lens)).toEqual([
      { shortSide: 2160, fps: [24, 30] },
      { shortSide: 1080, fps: [30, 60] },
      { shortSide: 720, fps: [120] },
    ]);
  });

  it("keeps the frame rate when switching resolution, else takes the nearest", () => {
    expect(modeFor(lens, 1080, 30)).toEqual({ width: 1920, height: 1080, fps: 30 });
    expect(modeFor(lens, 2160, 60)).toEqual({ width: 3840, height: 2160, fps: 30 });
    expect(modeFor(lens, 720, 30)).toEqual({ width: 1280, height: 720, fps: 120 });
  });

  it("writes exposure and zoom the way cameras print them", () => {
    expect(formatEv(0, 1 / 6)).toBe("0");
    expect(formatEv(4, 1 / 6)).toBe("+0.7");
    expect(formatEv(-8, 1 / 6)).toBe("−1.3");
    expect(formatZoom(1)).toBe("1×");
    expect(formatZoom(0.6)).toBe("0.6×");
    expect(formatZoom(2.43)).toBe("2.4×");
  });

  it("maps the slider to whole exposure steps and back", () => {
    expect(evAtFraction(0, -12, 12)).toBe(-12);
    expect(evAtFraction(0.5, -12, 12)).toBe(0);
    expect(evAtFraction(0.52, -12, 12)).toBe(0);
    expect(evAtFraction(1.4, -12, 12)).toBe(12);
    expect(fractionOfEv(6, -12, 12)).toBe(0.75);
    expect(fractionOfEv(0, 0, 0)).toBe(0.5);
  });
});

import { expect, it } from "vite-plus/test";

import { floatingTabsMetrics } from "./floating-workspace-tabs";
import { resolveAndroidNavigationStyle } from "../../../lib/androidNavigationStyle";

it.each([
  [undefined, "Samsung", false, "one-ui"],
  [undefined, "samsung", false, "one-ui"],
  [undefined, "Google", false, "material"],
  [undefined, null, false, "material"],
  [undefined, "Google", true, "one-ui"],
  ["material", "Samsung", false, "material"],
  ["one-ui", "Google", false, "one-ui"],
  ["material", "Google", true, "material"],
] as const)(
  "resolves navigation preference %s on %s with preview %s",
  (preference, manufacturer, preview, expected) => {
    expect(resolveAndroidNavigationStyle(preference, manufacturer, preview)).toBe(expected);
  },
);

it.each([
  [475, 1, 56, 4, 56],
  [411, 1, 56, 4, 56],
  [475, 1.25, 70, 4, 70],
  [320, 11 / 16, 48, 4, 48],
  [320, 1, 56, 4, 55.2],
  [320, 22 / 16, 77, 4, 55.2],
  [300, 22 / 16, 77, 4, 51.2],
  [411, 22 / 16, 77, 4, 73.4],
  [320, 22 / 16, 77, 2, 77],
  [320, 1, 56, 5, 46],
] as const)(
  "fills a %sdp row at scale %s beside a %sdp compose button",
  (width, scale, fabSize, count, height) => {
    const metrics = floatingTabsMetrics(count, scale, fabSize, width, true);
    expect(metrics.pill + 2 * 16 + 12 + metrics.height).toBeCloseTo(width);
    expect(metrics.height).toBeCloseTo(height);
    expect(metrics.pill / count).toBeGreaterThanOrEqual(metrics.height - 0.001);
  },
);

it.each([
  [240, 39.2],
  [275, 46.2],
  [380, 67.2],
])("keeps the compose button the size of a dock cell in a %sdp sidebar", (width, height) => {
  const metrics = floatingTabsMetrics(4, 1.25, 70, width);
  expect(metrics.height).toBeCloseTo(Math.min(70, height));
  expect(metrics.pill / 4).toBeGreaterThanOrEqual(metrics.height - 0.001);
});

it.each([
  [411, 1, 56, 56, 144],
  [280, 1, 56, 56, 144],
  [240, 1, 56, 56, 140],
  [411, 1.25, 70, 70, 180],
  [280, 1.25, 70, 70, 166],
  [240, 1.25, 70, 65.333, 130.667],
] as const)(
  "keeps the two-tab dock large across portrait and split widths (%sdp, scale %s)",
  (width, scale, fabSize, height, pill) => {
    const metrics = floatingTabsMetrics(2, scale, fabSize, width);
    expect(metrics.height).toBeCloseTo(height, 2);
    expect(metrics.pill).toBeCloseTo(pill, 2);
  },
);

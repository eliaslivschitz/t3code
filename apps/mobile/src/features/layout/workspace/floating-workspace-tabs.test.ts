import { expect, it } from "vite-plus/test";

import { androidDockTabs, floatingTabsMetrics } from "./floating-workspace-tabs";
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

it("keeps narrow Android overflow in the dock and shows every tab when it fits", () => {
  const tabs = ["threads", "apps", "pullRequests", "usage", "whatsapp"];
  expect(androidDockTabs(tabs, 320, false, true)).toEqual({
    direct: tabs.slice(0, 2),
    overflow: tabs.slice(2),
  });
  expect(androidDockTabs(tabs, 420, false, true)).toEqual({ direct: tabs, overflow: [] });
  expect(androidDockTabs(tabs, 72, true, false)).toEqual({ direct: tabs, overflow: [] });
});

import { describe, expect, it } from "vite-plus/test";
import {
  NAVIGATION_TAB_LABELS,
  NAVIGATION_TAB_ORDER,
  navigationCustomizationAvailable,
  moveNavigationTab,
  navigationDockTabCount,
  overflowNavigationTabs,
  effectiveHiddenNavigationTabs,
  enabledNavigationTabs,
  sharedSlotAbsentee,
  toggleNavigationTabVisibility,
  resolveSelectedNavigationTab,
  resolveNavigationTabOrder,
  selectedNavigationTab,
  visibleNavigationTabs,
} from "./navigation-tab-order";

describe("navigation tab order", () => {
  it("enables customization only above four registered sections, excluding Settings", () => {
    expect(navigationCustomizationAvailable()).toBe(true);
    expect(navigationCustomizationAvailable(3)).toBe(false);
    expect(navigationCustomizationAvailable(4)).toBe(false);
    expect(navigationCustomizationAvailable(5)).toBe(true);
    expect(navigationCustomizationAvailable(6)).toBe(true);
  });

  it("fills missing sections and drops removed placeholders, duplicates, and Settings", () => {
    expect(
      resolveNavigationTabOrder(["usage", "home", "inbox", "settings", "usage", null]),
    ).toEqual([
      "usage",
      "threads",
      "pullRequests",
      "issues",
      "apps",
      "whatsapp",
      "beads",
      "notifications",
    ]);
    expect(resolveNavigationTabOrder()).toEqual(NAVIGATION_TAB_ORDER);
  });

  it("gives the shared slot to the open list, or else the one opened last", () => {
    expect(sharedSlotAbsentee("issues", "pullRequests")).toBe("pullRequests");
    expect(sharedSlotAbsentee("pullRequests", "issues")).toBe("issues");
    expect(sharedSlotAbsentee("threads", "issues")).toBe("pullRequests");
    expect(sharedSlotAbsentee("usage", undefined)).toBe("issues");
  });

  it("moves a section without changing the relative order of the others", () => {
    for (const tab of NAVIGATION_TAB_ORDER) {
      for (let position = 0; position < NAVIGATION_TAB_ORDER.length; position++) {
        const order = moveNavigationTab(NAVIGATION_TAB_ORDER, tab, position);
        expect(order[position]).toBe(tab);
        expect(order.filter((other) => other !== tab)).toEqual(
          NAVIGATION_TAB_ORDER.filter((other) => other !== tab),
        );
      }
    }
  });

  it("keeps Threads, Pulls, and Usage on the default dock and leaves Apps and WhatsApp in overflow", () => {
    // Pull requests and issues share a place, so the bar is always given one of them as hidden.
    const absent = ["issues"];
    expect(visibleNavigationTabs(undefined, absent)).toEqual(["threads", "pullRequests", "usage"]);
    expect(overflowNavigationTabs(undefined, absent)).toEqual([
      "apps",
      "whatsapp",
      "beads",
      "notifications",
    ]);
    expect(selectedNavigationTab(undefined, "threads", true)).toBe("settings");
    expect(selectedNavigationTab(undefined, "whatsapp", false, absent)).toBe("settings");
    expect(selectedNavigationTab(undefined, "pullRequests", false, absent)).toBe("pullRequests");
    expect(selectedNavigationTab(undefined, "usage", false, absent, 2)).toBe("settings");
  });

  it("appends Apps and WhatsApp after a saved order instead of crowding the dock", () => {
    const oldOrder = ["threads", "pullRequests", "issues", "usage"];
    for (const saved of [oldOrder, [...oldOrder, "whatsapp"]]) {
      expect(visibleNavigationTabs(saved, ["issues"])).toEqual([
        "threads",
        "pullRequests",
        "usage",
      ]);
    }
    expect(resolveNavigationTabOrder(["usage", "threads", "issues", "whatsapp"])).toEqual([
      "usage",
      "threads",
      "issues",
      "whatsapp",
      "pullRequests",
      "apps",
      "beads",
      "notifications",
    ]);
  });

  it("removes hidden sections from navigation and restores their saved positions", () => {
    const order = moveNavigationTab(undefined, "usage", 0);
    const hidden = toggleNavigationTabVisibility([], "usage");
    expect(enabledNavigationTabs(order, hidden)).toEqual([
      "threads",
      "pullRequests",
      "issues",
      "apps",
      "whatsapp",
      "beads",
      "notifications",
    ]);
    expect(toggleNavigationTabVisibility(hidden, "usage")).toEqual([]);
    expect(visibleNavigationTabs(order, [], NAVIGATION_TAB_ORDER.length)).toEqual(order);
    expect(enabledNavigationTabs(undefined, ["home", "inbox", "settings"])).toEqual(
      NAVIGATION_TAB_ORDER,
    );
  });

  it("falls back when the selected section is hidden, including when all are hidden", () => {
    expect(resolveSelectedNavigationTab(undefined, ["threads"], "threads")).toBe("pullRequests");
    expect(resolveSelectedNavigationTab(undefined, ["threads"], "usage")).toBe("usage");
    expect(
      resolveSelectedNavigationTab(undefined, NAVIGATION_TAB_ORDER, "threads"),
    ).toBeUndefined();
  });

  it("offers Beads to a saved order from before it existed, and lets it move, hide, and reset", () => {
    const saved = ["usage", "threads", "pullRequests", "issues", "apps", "whatsapp"];
    expect(resolveNavigationTabOrder(saved)).toEqual([...saved, "beads", "notifications"]);
    expect(enabledNavigationTabs(saved, ["issues"])).toContain("beads");
    expect(NAVIGATION_TAB_LABELS.beads).toBeDefined();

    const moved = moveNavigationTab(saved, "beads", 1);
    expect(moved.slice(0, 2)).toEqual(["usage", "beads"]);
    expect(visibleNavigationTabs(moved, ["issues"])).toEqual(["usage", "beads", "threads"]);

    const hidden = toggleNavigationTabVisibility([], "beads");
    expect(enabledNavigationTabs(moved, hidden)).not.toContain("beads");
    expect(resolveSelectedNavigationTab(moved, hidden, "beads")).toBe("usage");
    expect(toggleNavigationTabVisibility(hidden, "beads")).toEqual([]);

    // Reset saves empty lists.
    expect(enabledNavigationTabs([], [])).toEqual(NAVIGATION_TAB_ORDER);
    expect(NAVIGATION_TAB_ORDER).toContain("beads");
  });
});

it("counts the dock's cells as the visible tabs plus Settings", () => {
  expect([0, 2, 3, 4, 9].map(navigationDockTabCount)).toEqual([1, 3, 4, 4, 4]);
});

describe("shared slot entries", () => {
  it("keeps the other shared entry available when its remembered holder is hidden", () => {
    const hidden = effectiveHiddenNavigationTabs(
      ["usage", "pullRequests"],
      "threads",
      "pullRequests",
    );
    expect(visibleNavigationTabs(undefined, hidden)).toEqual(["threads", "issues", "apps"]);
    const activeHidden = effectiveHiddenNavigationTabs(["issues"], "issues", "issues");
    expect(visibleNavigationTabs(undefined, activeHidden)).toEqual([
      "threads",
      "pullRequests",
      "usage",
    ]);
    expect(
      visibleNavigationTabs(
        undefined,
        effectiveHiddenNavigationTabs(["issues", "pullRequests"], "threads", "issues"),
      ),
    ).toEqual(["threads", "usage", "apps"]);
    expect(
      visibleNavigationTabs(undefined, effectiveHiddenNavigationTabs([], "threads", "issues")),
    ).toEqual(["threads", "issues", "usage"]);
  });
});

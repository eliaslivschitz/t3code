import { describe, expect, it } from "vite-plus/test";
import {
  buildWorkspaceAppEntries,
  buildWorkspaceAppMenuActions,
  deriveWorkspaceAppsMenuHorizontalPlacement,
  deriveWorkspaceAppsMenuPlacement,
  deriveWorkspaceTabAnchorRect,
  isWorkspaceAppId,
  isWorkspaceRouteApp,
  workspaceAppRoute,
} from "./workspace-apps-menu";
import {
  NAVIGATION_TAB_ORDER,
  WORKSPACE_DOCK_TABS,
  selectedWorkspaceDockTab,
} from "./navigation-tab-order";

describe("workspace apps menu", () => {
  it("builds app entries with active state only when not in Settings", () => {
    const labels = { projects: "Projects", beads: "Beads", usage: "Usage limits" };
    expect(
      buildWorkspaceAppEntries({ labels, selectedTab: "whatsapp", settingsOpen: false }),
    ).toEqual([
      { id: "whatsapp", title: "WhatsApp", icon: "whatsapp", selected: true },
      { id: "projects", title: "Projects", icon: "folder", selected: false },
      { id: "beads", title: "Beads", icon: "circle.inset.filled", selected: false },
      { id: "usage", title: "Usage limits", icon: "chart.bar.xaxis", selected: false },
    ]);

    expect(
      buildWorkspaceAppEntries({ labels, selectedTab: "usage", settingsOpen: false }),
    ).toMatchObject([
      { id: "whatsapp", selected: false },
      { id: "projects", selected: false },
      { id: "beads", selected: false },
      { id: "usage", selected: true },
    ]);

    expect(
      buildWorkspaceAppEntries({ labels, selectedTab: "whatsapp", settingsOpen: true }),
    ).toMatchObject([
      { id: "whatsapp", selected: false },
      { id: "projects", selected: false },
      { id: "beads", selected: false },
      { id: "usage", selected: false },
    ]);
  });

  it("maps menu action icons for Android and native iOS menus", () => {
    const labels = { projects: "Projects", beads: "Beads", usage: "Usage limits" };
    expect(
      buildWorkspaceAppMenuActions({ labels, selectedTab: "threads", settingsOpen: false }),
    ).toEqual([
      { id: "whatsapp", title: "WhatsApp", image: "whatsapp", state: "off" },
      { id: "projects", title: "Projects", image: "folder", state: "off" },
      { id: "beads", title: "Beads", image: "circle.inset.filled", state: "off" },
      { id: "usage", title: "Usage limits", image: "chart.bar.xaxis", state: "off" },
    ]);

    expect(
      buildWorkspaceAppMenuActions({
        labels,
        selectedTab: "usage",
        settingsOpen: false,
        nativeIosMenu: true,
      }),
    ).toEqual([
      { id: "whatsapp", title: "WhatsApp", image: "bubble.left.and.bubble.right", state: "off" },
      { id: "projects", title: "Projects", image: "folder", state: "off" },
      { id: "beads", title: "Beads", image: "circle.inset.filled", state: "off" },
      { id: "usage", title: "Usage limits", image: "chart.bar.xaxis", state: "on" },
    ]);
    expect(isWorkspaceAppId("tasks")).toBe(false);
    expect(isWorkspaceAppId("whatsapp")).toBe(true);
    expect(isWorkspaceAppId("projects")).toBe(true);
    expect(isWorkspaceAppId("webapps")).toBe(true);
    expect(isWorkspaceAppId("usage")).toBe(true);
    expect(isWorkspaceAppId("beads")).toBe(true);
    expect(isWorkspaceAppId("apps")).toBe(false);
  });

  it("lists Web apps after Studio and before Beads when its label is provided", () => {
    expect(isWorkspaceRouteApp("webapps")).toBe(false);
    const entries = buildWorkspaceAppEntries({
      labels: {
        beads: "Beads",
        camera: "Camera",
        sound: "Studio",
        webapps: "Web apps",
        usage: "Usage limits",
      },
      selectedTab: "threads",
      settingsOpen: false,
    });
    expect(entries.map((entry) => entry.id)).toEqual([
      "whatsapp",
      "camera",
      "sound",
      "webapps",
      "beads",
      "usage",
    ]);
    expect(entries.find((entry) => entry.id === "webapps")).toEqual({
      id: "webapps",
      title: "Web apps",
      icon: "globe",
      selected: false,
    });
  });

  it("selects the Beads tab, like WhatsApp and Usage, and opens Projects and Camera as routes", () => {
    for (const app of ["whatsapp", "beads", "usage"] as const) {
      expect(isWorkspaceRouteApp(app)).toBe(false);
      expect(NAVIGATION_TAB_ORDER).toContain(app);
    }
    expect(isWorkspaceRouteApp("projects")).toBe(true);
    expect(isWorkspaceRouteApp("camera")).toBe(true);
    expect(
      buildWorkspaceAppEntries({
        labels: { projects: "Projects", beads: "Beads", usage: "Usage limits" },
        selectedTab: "beads",
        settingsOpen: false,
      }).filter((entry) => entry.selected),
    ).toMatchObject([{ id: "beads" }]);
  });

  it("lists Camera before Beads where the native camera is built in", () => {
    expect(
      buildWorkspaceAppEntries({
        labels: { projects: "Projects", beads: "Beads", usage: "Usage limits", camera: "Camera" },
        selectedTab: "threads",
        settingsOpen: false,
      }).map((entry) => entry.id),
    ).toEqual(["whatsapp", "projects", "camera", "beads", "usage"]);
  });

  it("lists the Video Gallery between Camera and Studio and opens it as a route", () => {
    const labels = { beads: "Beads", camera: "Camera", sound: "Studio" };
    const entries = buildWorkspaceAppEntries({
      labels: { ...labels, cameraTakes: "Video Gallery" },
      selectedTab: "threads",
      settingsOpen: false,
    });
    expect(entries.map((entry) => entry.id)).toEqual([
      "whatsapp",
      "camera",
      "cameraTakes",
      "sound",
      "beads",
    ]);
    expect(entries[2]).toEqual({
      id: "cameraTakes",
      title: "Video Gallery",
      icon: "play.fill",
      selected: false,
    });
    expect(isWorkspaceAppId("cameraTakes")).toBe(true);
    if (!isWorkspaceRouteApp("cameraTakes")) throw new Error("Expected a route");
    expect(workspaceAppRoute("cameraTakes")).toBe("CameraTakes");
    expect(
      buildWorkspaceAppEntries({ labels, selectedTab: "threads", settingsOpen: false }).map(
        (entry) => entry.id,
      ),
    ).toEqual(["whatsapp", "camera", "sound", "beads"]);
  });

  it("includes Settings at the end when its label is provided and marks it selected when open", () => {
    const entries = buildWorkspaceAppEntries({
      labels: { beads: "Beads", usage: "Usage limits", settings: "Settings" },
      selectedTab: "threads",
      settingsOpen: true,
    });
    expect(entries).toEqual([
      { id: "whatsapp", title: "WhatsApp", icon: "whatsapp", selected: false },
      { id: "beads", title: "Beads", icon: "circle.inset.filled", selected: false },
      { id: "usage", title: "Usage limits", icon: "chart.bar.xaxis", selected: false },
      { id: "settings", title: "Settings", icon: "gearshape", selected: true },
    ]);
    expect(isWorkspaceAppId("settings")).toBe(true);
    expect(isWorkspaceRouteApp("settings")).toBe(false);
    expect(WORKSPACE_DOCK_TABS).toEqual(["threads", "notifications", "apps"]);
    expect(selectedWorkspaceDockTab("threads", false)).toBe("threads");
    expect(selectedWorkspaceDockTab("threads", true)).toBe("apps");
    expect(selectedWorkspaceDockTab("notifications", false)).toBe("notifications");
    expect(selectedWorkspaceDockTab("usage", false)).toBe("apps");
    expect(selectedWorkspaceDockTab("whatsapp", false)).toBe("apps");
  });

  it("omits Projects and Usage when those labels are not provided", () => {
    expect(
      buildWorkspaceAppEntries({
        labels: { beads: "Beads", camera: "Camera" },
        selectedTab: "threads",
        settingsOpen: false,
      }).map((entry) => entry.id),
    ).toEqual(["whatsapp", "camera", "beads"]);
  });

  it("computes floating dock cell anchor rect in LTR and RTL", () => {
    const tabs = ["threads", "pullRequests", "apps", "settings"];
    const frame = { x: 8, y: 780, width: 296, height: 72 };
    expect(
      deriveWorkspaceTabAnchorRect({
        frame,
        mode: "floating",
        tabs,
        tab: "apps",
        isRTL: false,
        floatingInset: 8,
      }),
    ).toEqual({ x: 156, y: 788, width: 70, height: 56 });

    expect(
      deriveWorkspaceTabAnchorRect({
        frame,
        mode: "floating",
        tabs,
        tab: "apps",
        isRTL: true,
        floatingInset: 8,
      }),
    ).toEqual({ x: 86, y: 788, width: 70, height: 56 });
  });

  it("computes standard bar and side rail anchor rects", () => {
    const tabs = ["threads", "apps", "settings"];
    expect(
      deriveWorkspaceTabAnchorRect({
        frame: { x: 0, y: 800, width: 360, height: 80 },
        mode: "bar",
        tabs,
        tab: "apps",
        isRTL: false,
      }),
    ).toEqual({ x: 120, y: 800, width: 120, height: 80 });

    // Even when the rail frame temporarily spans the viewport during collapse, use railWidth at the start edge.
    expect(
      deriveWorkspaceTabAnchorRect({
        frame: { x: 0, y: 0, width: 720, height: 800 },
        mode: "rail",
        tabs: ["threads", "pullRequests", "usage", "apps", "settings"],
        tab: "apps",
        isRTL: false,
        railWidth: 72,
        railLayout: { safeAreaTop: 24, safeAreaBottom: 16, headerHeight: 56 },
      }),
    ).toEqual({ x: 0, y: 512, width: 72, height: 48 });

    expect(
      deriveWorkspaceTabAnchorRect({
        frame: { x: 0, y: 0, width: 720, height: 800 },
        mode: "rail",
        tabs: ["threads", "apps", "settings"],
        tab: "apps",
        isRTL: true,
        railWidth: 72,
        railLayout: { safeAreaTop: 24, safeAreaBottom: 16, headerHeight: 56 },
      }),
    ).toEqual({ x: 648, y: 460, width: 72, height: 48 });
  });

  it("places the floating menu centered above dock buttons, hinge-safe, and beside rails", () => {
    expect(
      deriveWorkspaceAppsMenuHorizontalPlacement({
        anchorX: 156,
        anchorWidth: 70,
        mode: "floating",
        overlayWidth: 400,
        desiredWidth: 216,
        margin: 12,
        isRTL: false,
        hinge: null,
      }),
    ).toEqual({ left: 83, width: 216 });

    // Clamps to stay on the anchor's side of a foldable hinge.
    expect(
      deriveWorkspaceAppsMenuHorizontalPlacement({
        anchorX: 220,
        anchorWidth: 65,
        mode: "floating",
        overlayWidth: 720,
        desiredWidth: 216,
        margin: 12,
        isRTL: false,
        hinge: { x: 350, width: 20 },
      }),
    ).toEqual({ left: 122, width: 216 });

    // Opens beside the rail in LTR and RTL.
    expect(
      deriveWorkspaceAppsMenuHorizontalPlacement({
        anchorX: 0,
        anchorWidth: 72,
        mode: "rail",
        overlayWidth: 720,
        desiredWidth: 216,
        margin: 12,
        isRTL: false,
        hinge: null,
      }),
    ).toEqual({ left: 80, width: 216 });

    expect(
      deriveWorkspaceAppsMenuHorizontalPlacement({
        anchorX: 648,
        anchorWidth: 72,
        mode: "rail",
        overlayWidth: 720,
        desiredWidth: 216,
        margin: 12,
        isRTL: true,
        hinge: null,
      }),
    ).toEqual({ left: 424, width: 216 });
  });

  it("anchors the floating menu tightly above the Apps button with a centered pointer across widths", () => {
    // Cover portrait (416dp): centered above the Apps cell with pointer at exact card center.
    expect(
      deriveWorkspaceAppsMenuPlacement({
        anchor: { x: 106, y: 780, width: 90, height: 70 },
        mode: "floating",
        overlayWidth: 416,
        overlayHeight: 900,
        desiredWidth: 220,
        margin: 12,
        cornerRadius: 20,
        minHeight: 120,
        isRTL: false,
        hinge: null,
      }),
    ).toEqual({
      left: 41,
      width: 220,
      vertical: { bottom: 133, maxHeight: 480 },
      pointer: { side: "bottom", offset: 110 },
    });

    // Narrow split sidebar (240dp): left clamps to margin while pointer tracks the Apps center.
    expect(
      deriveWorkspaceAppsMenuPlacement({
        anchor: { x: 81, y: 710, width: 66, height: 65 },
        mode: "floating",
        overlayWidth: 650,
        overlayHeight: 800,
        desiredWidth: 240,
        margin: 12,
        cornerRadius: 20,
        minHeight: 120,
        isRTL: false,
        hinge: null,
      }),
    ).toEqual({
      left: 12,
      width: 240,
      vertical: { bottom: 103, maxHeight: 480 },
      pointer: { side: "bottom", offset: 102 },
    });

    // Side rail (LTR and RTL): opens beside the rail with a horizontal pointer at the button center.
    expect(
      deriveWorkspaceAppsMenuPlacement({
        anchor: { x: 0, y: 482, width: 72, height: 48 },
        mode: "rail",
        overlayWidth: 720,
        overlayHeight: 800,
        desiredWidth: 220,
        margin: 12,
        cornerRadius: 20,
        minHeight: 120,
        isRTL: false,
        hinge: null,
      }),
    ).toEqual({
      left: 85,
      width: 220,
      vertical: { bottom: 254, maxHeight: 480 },
      pointer: { side: "left", offset: 40 },
    });

    expect(
      deriveWorkspaceAppsMenuPlacement({
        anchor: { x: 648, y: 482, width: 72, height: 48 },
        mode: "rail",
        overlayWidth: 720,
        overlayHeight: 800,
        desiredWidth: 220,
        margin: 12,
        cornerRadius: 20,
        minHeight: 120,
        isRTL: true,
        hinge: null,
      }),
    ).toEqual({
      left: 415,
      width: 220,
      vertical: { bottom: 254, maxHeight: 480 },
      pointer: { side: "right", offset: 40 },
    });
  });
});

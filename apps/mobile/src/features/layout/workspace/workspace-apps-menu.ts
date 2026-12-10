import type { MenuAction } from "@react-native-menu/menu";

import type { VerticalHinge } from "../../../lib/layout";
import type { SettingsPageName } from "../../settings/settings-navigation";
import type { WorkspaceTab } from "./workspace-tabs-state";

export type WorkspaceAppId = "whatsapp" | "projects" | "camera" | "beads" | "usage";
export type WorkspaceAppAnchorMode = "floating" | "bar" | "rail";
export type WorkspaceAppIcon =
  | "whatsapp"
  | "folder"
  | "camera"
  | "circle.inset.filled"
  | "chart.bar.xaxis";

export interface WorkspaceAppsAnchorRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface WorkspaceAppsMenuAnchor {
  readonly rect: WorkspaceAppsAnchorRect;
  readonly mode: WorkspaceAppAnchorMode;
  readonly windowWidth: number;
  readonly windowHeight: number;
}

export interface WorkspaceAppEntry {
  readonly id: WorkspaceAppId;
  readonly title: string;
  readonly icon: WorkspaceAppIcon;
  readonly selected: boolean;
}

const RAIL_FAB_BLOCK_HEIGHT = 60;
const RAIL_ITEM_HEIGHT = 48;
const RAIL_ITEM_STRIDE = 52;
const RAIL_BOTTOM_PADDING = 12;
const RAIL_MENU_GAP = 8;

export function isWorkspaceAppId(value: string): value is WorkspaceAppId {
  return (
    value === "whatsapp" ||
    value === "projects" ||
    value === "camera" ||
    value === "beads" ||
    value === "usage"
  );
}

const WORKSPACE_APP_ROUTES = { projects: "ProjectDirectory", camera: "Camera" } as const;

/** Apps that open a full-screen route instead of a workspace tab. */
export function isWorkspaceRouteApp(app: WorkspaceAppId): app is keyof typeof WORKSPACE_APP_ROUTES {
  return app in WORKSPACE_APP_ROUTES;
}

export function workspaceAppRoute(app: keyof typeof WORKSPACE_APP_ROUTES) {
  return WORKSPACE_APP_ROUTES[app];
}

const WORKSPACE_APP_SETTINGS_PAGES = {
  beads: "SettingsBeads",
} as const satisfies Partial<Record<WorkspaceAppId, SettingsPageName>>;

/** Apps that open a Settings page. */
export function isWorkspaceSettingsApp(
  app: WorkspaceAppId,
): app is keyof typeof WORKSPACE_APP_SETTINGS_PAGES {
  return app in WORKSPACE_APP_SETTINGS_PAGES;
}

export function workspaceAppSettingsPage(app: keyof typeof WORKSPACE_APP_SETTINGS_PAGES) {
  return WORKSPACE_APP_SETTINGS_PAGES[app];
}

export function buildWorkspaceAppEntries(input: {
  /** `camera` is set only where the native camera is built in (Android). */
  readonly labels: {
    readonly projects: string;
    readonly beads: string;
    readonly usage: string;
    readonly camera?: string;
  };
  readonly selectedTab: WorkspaceTab;
  readonly settingsOpen: boolean;
}): readonly WorkspaceAppEntry[] {
  return [
    {
      id: "whatsapp",
      title: "WhatsApp",
      icon: "whatsapp",
      selected: !input.settingsOpen && input.selectedTab === "whatsapp",
    },
    {
      id: "projects",
      title: input.labels.projects,
      icon: "folder",
      selected: false,
    },
    ...(input.labels.camera
      ? [
          {
            id: "camera" as const,
            title: input.labels.camera,
            icon: "camera" as const,
            selected: false,
          },
        ]
      : []),
    {
      id: "beads",
      title: input.labels.beads,
      icon: "circle.inset.filled",
      selected: false,
    },
    {
      id: "usage",
      title: input.labels.usage,
      icon: "chart.bar.xaxis",
      selected: !input.settingsOpen && input.selectedTab === "usage",
    },
  ];
}

export function buildWorkspaceAppMenuActions(input: {
  readonly labels: {
    readonly projects: string;
    readonly beads: string;
    readonly usage: string;
    readonly camera?: string;
  };
  readonly selectedTab: WorkspaceTab;
  readonly settingsOpen: boolean;
  readonly nativeIosMenu?: boolean;
}): MenuAction[] {
  return buildWorkspaceAppEntries(input).map((entry) => ({
    id: entry.id,
    title: entry.title,
    // UIKit's native UIMenu expects an SF Symbol name; WhatsApp is a custom icon outside SF Symbols.
    image:
      input.nativeIosMenu && entry.icon === "whatsapp"
        ? "bubble.left.and.bubble.right"
        : entry.icon,
    state: entry.selected ? ("on" as const) : ("off" as const),
  }));
}

export function deriveWorkspaceTabAnchorRect(input: {
  readonly frame: WorkspaceAppsAnchorRect;
  readonly mode: WorkspaceAppAnchorMode;
  readonly tabs: readonly string[];
  readonly tab: string;
  readonly isRTL: boolean;
  readonly floatingInset?: number;
  readonly railWidth?: number;
  readonly railLayout?: {
    readonly safeAreaTop: number;
    readonly safeAreaBottom: number;
    readonly headerHeight: number;
  };
}): WorkspaceAppsAnchorRect {
  const index = input.tabs.indexOf(input.tab);
  if (input.mode === "rail") {
    const railWidth = Math.min(input.railWidth ?? 72, input.frame.width);
    const railX = input.isRTL ? input.frame.x + input.frame.width - railWidth : input.frame.x;
    const topOffset =
      (input.railLayout?.safeAreaTop ?? 0) +
      (input.railLayout?.headerHeight ?? 0) +
      RAIL_FAB_BLOCK_HEIGHT;
    const bottomOffset = (input.railLayout?.safeAreaBottom ?? 0) + RAIL_BOTTOM_PADDING;
    const available = Math.max(0, input.frame.height - topOffset - bottomOffset);
    const blockHeight = input.tabs.length * RAIL_ITEM_STRIDE;
    const firstY = input.frame.y + topOffset + Math.max(0, (available - blockHeight) / 2);
    const itemY = firstY + Math.max(0, index) * RAIL_ITEM_STRIDE;
    return { x: railX, y: itemY, width: railWidth, height: RAIL_ITEM_HEIGHT };
  }

  const inset = input.mode === "floating" ? (input.floatingInset ?? 0) : 0;
  const innerX = input.frame.x + inset;
  const innerY = input.frame.y + inset;
  const innerWidth = Math.max(0, input.frame.width - 2 * inset);
  const innerHeight = Math.max(0, input.frame.height - 2 * inset);
  if (index < 0 || input.tabs.length === 0) {
    return { x: innerX, y: innerY, width: innerWidth, height: innerHeight };
  }
  const visualIndex = input.isRTL ? input.tabs.length - 1 - index : index;
  const cellWidth = innerWidth / input.tabs.length;
  return {
    x: innerX + visualIndex * cellWidth,
    y: innerY,
    width: cellWidth,
    height: innerHeight,
  };
}

export function deriveWorkspaceAppsMenuHorizontalPlacement(input: {
  readonly anchorX: number;
  readonly anchorWidth: number;
  readonly mode: WorkspaceAppAnchorMode;
  readonly overlayWidth: number;
  readonly desiredWidth: number;
  readonly margin: number;
  readonly isRTL: boolean;
  readonly hinge: VerticalHinge | null;
}) {
  const center = input.anchorX + input.anchorWidth / 2;
  let start = 0;
  let end = input.overlayWidth;
  if (input.hinge) {
    if (center < input.hinge.x) end = input.hinge.x;
    else start = input.hinge.x + input.hinge.width;
  }
  const width = Math.min(input.desiredWidth, Math.max(0, end - start - 2 * input.margin));
  const preferredLeft =
    input.mode === "rail"
      ? input.isRTL
        ? input.anchorX - width - RAIL_MENU_GAP
        : input.anchorX + input.anchorWidth + RAIL_MENU_GAP
      : input.anchorX + (input.anchorWidth - width) / 2;
  const left = Math.min(Math.max(preferredLeft, start + input.margin), end - width - input.margin);
  return { left, width };
}

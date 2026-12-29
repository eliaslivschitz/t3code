import type { MenuAction } from "@react-native-menu/menu";

import type { VerticalHinge } from "../../../lib/layout";
import type { WorkspaceTab } from "./workspace-tabs-state";

export type WorkspaceAppId =
  | "whatsapp"
  | "projects"
  | "camera"
  | "cameraTakes"
  | "sound"
  | "webapps"
  | "beads"
  | "usage"
  | "settings";
export type WorkspaceAppAnchorMode = "floating" | "bar" | "rail";
export type WorkspaceAppIcon =
  | "whatsapp"
  | "folder"
  | "camera"
  | "play.fill"
  | "waveform"
  | "globe"
  | "circle.inset.filled"
  | "chart.bar.xaxis"
  | "gearshape";

export interface WorkspaceAppsMenuPointer {
  readonly side: "bottom" | "top" | "left" | "right";
  /** Distance from the card's left edge (top/bottom) or bottom edge (left/right) to pointer center. */
  readonly offset: number;
}

export interface WorkspaceAppsMenuPlacement {
  readonly left: number;
  readonly width: number;
  readonly vertical:
    | { readonly bottom: number; readonly maxHeight: number }
    | { readonly top: number; readonly maxHeight: number };
  readonly pointer: WorkspaceAppsMenuPointer;
}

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

const RAIL_FAB_BLOCK_HEIGHT = 2 * 60;
const RAIL_ITEM_HEIGHT = 48;
const RAIL_ITEM_STRIDE = 52;
const RAIL_BOTTOM_PADDING = 12;
const RAIL_MENU_GAP = 8;
const RAIL_BOTTOM_ANCHOR_PADDING = 16;
const MAX_MENU_HEIGHT = 480;

export const WORKSPACE_APPS_MENU_POINTER = {
  width: 18,
  height: 9,
  tipGap: 4,
} as const;

export function isWorkspaceAppId(value: string): value is WorkspaceAppId {
  return (
    value === "whatsapp" ||
    value === "projects" ||
    value === "camera" ||
    value === "cameraTakes" ||
    value === "sound" ||
    value === "webapps" ||
    value === "beads" ||
    value === "usage" ||
    value === "settings"
  );
}

const WORKSPACE_APP_ROUTES = {
  projects: "ProjectDirectory",
  camera: "Camera",
  cameraTakes: "CameraTakes",
} as const;

/** Apps that open a full-screen route instead of a workspace tab. */
export function isWorkspaceRouteApp(app: WorkspaceAppId): app is keyof typeof WORKSPACE_APP_ROUTES {
  return app in WORKSPACE_APP_ROUTES;
}

export function workspaceAppRoute(app: keyof typeof WORKSPACE_APP_ROUTES) {
  return WORKSPACE_APP_ROUTES[app];
}

export function buildWorkspaceAppEntries(input: {
  /**
   * `camera` and `cameraTakes` are set only where the native camera is built in (Android). `sound` is the studio.
   * `webapps` is set only where the Android control module is built in (T3Code+ Android).
   * `projects` is omitted where Projects already lives in the header or split pane; `settings`
   * is included from the workspace dock now that Settings is hosted inside Apps.
   */
  readonly labels: {
    readonly projects?: string;
    readonly beads: string;
    readonly usage?: string;
    readonly camera?: string;
    readonly cameraTakes?: string;
    readonly sound?: string;
    readonly webapps?: string;
    readonly settings?: string;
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
    ...(input.labels.projects
      ? [
          {
            id: "projects" as const,
            title: input.labels.projects,
            icon: "folder" as const,
            selected: false,
          },
        ]
      : []),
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
    ...(input.labels.cameraTakes
      ? [
          {
            id: "cameraTakes" as const,
            title: input.labels.cameraTakes,
            icon: "play.fill" as const,
            selected: false,
          },
        ]
      : []),
    ...(input.labels.sound
      ? [
          {
            id: "sound" as const,
            title: input.labels.sound,
            icon: "waveform" as const,
            selected: false,
          },
        ]
      : []),
    ...(input.labels.webapps
      ? [
          {
            id: "webapps" as const,
            title: input.labels.webapps,
            icon: "globe" as const,
            selected: false,
          },
        ]
      : []),
    {
      id: "beads",
      title: input.labels.beads,
      icon: "circle.inset.filled",
      selected: !input.settingsOpen && input.selectedTab === "beads",
    },
    ...(input.labels.usage
      ? [
          {
            id: "usage" as const,
            title: input.labels.usage,
            icon: "chart.bar.xaxis" as const,
            selected: !input.settingsOpen && input.selectedTab === "usage",
          },
        ]
      : []),
    ...(input.labels.settings
      ? [
          {
            id: "settings" as const,
            title: input.labels.settings,
            icon: "gearshape" as const,
            selected: input.settingsOpen,
          },
        ]
      : []),
  ];
}

export function buildWorkspaceAppMenuActions(input: {
  readonly labels: {
    readonly projects?: string;
    readonly beads: string;
    readonly usage?: string;
    readonly camera?: string;
    readonly cameraTakes?: string;
    readonly sound?: string;
    readonly webapps?: string;
    readonly settings?: string;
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
  readonly railGap?: number;
}) {
  const center = input.anchorX + input.anchorWidth / 2;
  let start = 0;
  let end = input.overlayWidth;
  if (input.hinge) {
    if (center < input.hinge.x) end = input.hinge.x;
    else start = input.hinge.x + input.hinge.width;
  }
  const width = Math.min(input.desiredWidth, Math.max(0, end - start - 2 * input.margin));
  const railGap = input.railGap ?? RAIL_MENU_GAP;
  const preferredLeft =
    input.mode === "rail"
      ? input.isRTL
        ? input.anchorX - width - railGap
        : input.anchorX + input.anchorWidth + railGap
      : input.anchorX + (input.anchorWidth - width) / 2;
  const left = Math.min(Math.max(preferredLeft, start + input.margin), end - width - input.margin);
  return { left, width };
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

/**
 * Computes the floating Apps menu's frame and directional pointer so the menu stays visually
 * anchored to the Apps trigger across phone, tablet, foldable, and rail layouts.
 */
export function deriveWorkspaceAppsMenuPlacement(input: {
  readonly anchor: WorkspaceAppsAnchorRect;
  readonly mode: WorkspaceAppAnchorMode;
  readonly overlayWidth: number;
  readonly overlayHeight: number;
  readonly desiredWidth: number;
  readonly margin: number;
  readonly cornerRadius: number;
  readonly minHeight: number;
  readonly isRTL: boolean;
  readonly hinge: VerticalHinge | null;
  readonly pointerWidth?: number;
  readonly pointerHeight?: number;
  readonly tipGap?: number;
}): WorkspaceAppsMenuPlacement {
  const pointerWidth = input.pointerWidth ?? WORKSPACE_APPS_MENU_POINTER.width;
  const pointerHeight = input.pointerHeight ?? WORKSPACE_APPS_MENU_POINTER.height;
  const tipGap = input.tipGap ?? WORKSPACE_APPS_MENU_POINTER.tipGap;
  const gap = pointerHeight + tipGap;
  const pointerHalfSpan = pointerWidth / 2;

  const horizontal = deriveWorkspaceAppsMenuHorizontalPlacement({
    anchorX: input.anchor.x,
    anchorWidth: input.anchor.width,
    mode: input.mode,
    overlayWidth: input.overlayWidth,
    desiredWidth: input.desiredWidth,
    margin: input.margin,
    isRTL: input.isRTL,
    hinge: input.hinge,
    railGap: gap,
  });

  if (input.mode === "rail") {
    const anchorCenterY = input.anchor.y + input.anchor.height / 2;
    const anchorBottomDistance = input.overlayHeight - anchorCenterY;
    const bottom = Math.max(
      input.margin,
      input.overlayHeight - (input.anchor.y + input.anchor.height + RAIL_BOTTOM_ANCHOR_PADDING),
    );
    const availableHeight = Math.max(0, input.overlayHeight - bottom - input.margin);
    const maxHeight = Math.min(Math.max(input.minHeight, availableHeight), MAX_MENU_HEIGHT);
    const minPointer = Math.min(maxHeight / 2, input.cornerRadius + pointerHalfSpan);
    const maxPointer = Math.max(minPointer, maxHeight - input.cornerRadius - pointerHalfSpan);
    return {
      left: horizontal.left,
      width: horizontal.width,
      vertical: { bottom, maxHeight },
      pointer: {
        side: input.isRTL ? "right" : "left",
        offset: clamp(anchorBottomDistance - bottom, minPointer, maxPointer),
      },
    };
  }

  const anchorCenterX = input.anchor.x + input.anchor.width / 2;
  const minPointer = Math.min(horizontal.width / 2, input.cornerRadius + pointerHalfSpan);
  const maxPointer = Math.max(minPointer, horizontal.width - input.cornerRadius - pointerHalfSpan);
  const pointerOffset = clamp(anchorCenterX - horizontal.left, minPointer, maxPointer);

  const spaceAbove = input.anchor.y - gap - input.margin;
  const spaceBelow =
    input.overlayHeight - (input.anchor.y + input.anchor.height) - gap - input.margin;
  const opensAbove = spaceAbove >= input.minHeight || spaceAbove >= spaceBelow;

  if (opensAbove) {
    return {
      left: horizontal.left,
      width: horizontal.width,
      vertical: {
        bottom: Math.max(input.margin, input.overlayHeight - input.anchor.y + gap),
        maxHeight: Math.min(Math.max(input.minHeight, spaceAbove), MAX_MENU_HEIGHT),
      },
      pointer: { side: "bottom", offset: pointerOffset },
    };
  }

  return {
    left: horizontal.left,
    width: horizontal.width,
    vertical: {
      top: Math.max(input.margin, input.anchor.y + input.anchor.height + gap),
      maxHeight: Math.min(Math.max(input.minHeight, spaceBelow), MAX_MENU_HEIGHT),
    },
    pointer: { side: "top", offset: pointerOffset },
  };
}

import type { LayoutVariant } from "./layout";

export const SIDEBAR_MIN_WIDTH = 240;
// A floating sidebar leaves this much page visible to tap and dismiss it.
const FLOATING_SIDEBAR_SCRIM = 72;
const STRIP_CONTENT_MIN_WIDTH = 320;
// The divider goes where the user drags it, whether the pane shows the directory or a chosen
// project: a narrow pane adapts its content (icons, wrapped rows), never the divider's range.
const PROJECT_PANE_MIN_WIDTH = 80;
// A floating portrait sidebar opens over more than half the window.
const FLOATING_SIDEBAR_DEFAULT_FRACTION = 0.58;
const SAVED_FRACTION_RANGE = { min: 0.05, max: 0.95 } as const;

export interface SidebarPosture {
  /** The window width beside the navigation rail. */
  readonly width: number;
  readonly height: number;
  readonly variant: LayoutVariant;
  /** A page is open over the list, so the sidebar sits beside or over it. */
  readonly detailOpen: boolean;
}

export function sidebarPostureKey(posture: SidebarPosture) {
  const orientation = posture.width > posture.height ? "landscape" : "portrait";
  const surface = posture.detailOpen ? "detail" : "list";
  return `${orientation}-${posture.variant}-${surface}`;
}

export function sidebarWidthBounds(input: {
  readonly width: number;
  readonly floating: boolean;
  readonly projectPaneOpen?: boolean;
}) {
  const reserved = input.floating
    ? FLOATING_SIDEBAR_SCRIM
    : input.projectPaneOpen
      ? PROJECT_PANE_MIN_WIDTH
      : STRIP_CONTENT_MIN_WIDTH;
  const max = Math.floor(input.width - reserved);
  return max < SIDEBAR_MIN_WIDTH ? null : { min: SIDEBAR_MIN_WIDTH, max };
}

export function clampSidebarWidth(
  value: number,
  bounds: { readonly min: number; readonly max: number },
) {
  return Math.round(Math.min(bounds.max, Math.max(bounds.min, value)));
}

/** The width a posture gets before the user drags it; `fallback` is the layout's own width. */
export function defaultSidebarWidth(
  posture: SidebarPosture & { readonly floating: boolean; readonly projectPaneOpen?: boolean },
  fallback: number,
) {
  const bounds = sidebarWidthBounds(posture);
  return posture.floating && posture.detailOpen && bounds
    ? clampSidebarWidth(posture.width * FLOATING_SIDEBAR_DEFAULT_FRACTION, bounds)
    : fallback;
}

export function resolveSidebarWidth(
  posture: SidebarPosture & { readonly floating: boolean; readonly projectPaneOpen?: boolean },
  fallback: number,
  savedFraction: number | undefined,
) {
  const bounds = sidebarWidthBounds(posture);
  if (!bounds || savedFraction === undefined) return defaultSidebarWidth(posture, fallback);
  return clampSidebarWidth(posture.width * savedFraction, bounds);
}

export function sidebarWidthFraction(width: number, windowWidth: number) {
  return Math.min(
    SAVED_FRACTION_RANGE.max,
    Math.max(SAVED_FRACTION_RANGE.min, width / Math.max(1, windowWidth)),
  );
}

export function sanitizeSidebarWidths(value: unknown): Readonly<Record<string, number>> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const entries = Object.entries(value).filter(
    (entry): entry is [string, number] =>
      typeof entry[1] === "number" &&
      Number.isFinite(entry[1]) &&
      entry[1] >= SAVED_FRACTION_RANGE.min &&
      entry[1] <= SAVED_FRACTION_RANGE.max,
  );
  return Object.fromEntries(entries);
}

import type { SidebarRowLayout, SidebarRowToken } from "./threadRowLayout.ts";

export const PROJECT_DIRECTORY_DENSITIES = ["icon", "compact", "full", "expanded"] as const;
export type ProjectDirectoryDensity = (typeof PROJECT_DIRECTORY_DENSITIES)[number];
export const DEFAULT_PROJECT_DIRECTORY_DENSITY: ProjectDirectoryDensity = "full";

export const THREAD_LIST_DENSITIES = ["compact", "default", "expanded"] as const;
export type ThreadListDensity = (typeof THREAD_LIST_DENSITIES)[number];
export const DEFAULT_THREAD_LIST_DENSITY: ThreadListDensity = "default";

const PINCH_ZOOM_IN_THRESHOLD = 1.24;
const PINCH_ZOOM_OUT_THRESHOLD = 1 / PINCH_ZOOM_IN_THRESHOLD;
const WHEEL_ZOOM_THRESHOLD = 48;

export function isProjectDirectoryDensity(value: unknown): value is ProjectDirectoryDensity {
  return value === "icon" || value === "compact" || value === "full" || value === "expanded";
}

export function parseProjectDirectoryDensity(value: unknown): ProjectDirectoryDensity {
  return isProjectDirectoryDensity(value) ? value : DEFAULT_PROJECT_DIRECTORY_DENSITY;
}

export function isThreadListDensity(value: unknown): value is ThreadListDensity {
  return value === "compact" || value === "default" || value === "expanded";
}

export function parseThreadListDensity(value: unknown): ThreadListDensity {
  return isThreadListDensity(value) ? value : DEFAULT_THREAD_LIST_DENSITY;
}

function stepSemanticZoomLevel<T extends string>(
  levels: readonly T[],
  current: T,
  delta: -1 | 1,
): T {
  const index = levels.indexOf(current);
  if (index < 0) return current;
  const nextIndex = Math.max(0, Math.min(levels.length - 1, index + delta));
  return levels[nextIndex] ?? current;
}

export function stepProjectDirectoryDensity(
  current: ProjectDirectoryDensity,
  delta: -1 | 1,
): ProjectDirectoryDensity {
  return stepSemanticZoomLevel(PROJECT_DIRECTORY_DENSITIES, current, delta);
}

export function stepThreadListDensity(
  current: ThreadListDensity,
  delta: -1 | 1,
): ThreadListDensity {
  return stepSemanticZoomLevel(THREAD_LIST_DENSITIES, current, delta);
}

/**
 * Clamps the user's preferred project directory density to what the current pane width can hold,
 * while preserving their saved preference for when the pane widens again.
 */
export function resolveProjectDirectoryDensity(
  preferred: ProjectDirectoryDensity,
  maxDensity: ProjectDirectoryDensity,
): ProjectDirectoryDensity {
  const preferredIndex = PROJECT_DIRECTORY_DENSITIES.indexOf(preferred);
  const maxIndex = PROJECT_DIRECTORY_DENSITIES.indexOf(maxDensity);
  if (preferredIndex < 0 || maxIndex < 0) return preferred;
  return PROJECT_DIRECTORY_DENSITIES[Math.min(preferredIndex, maxIndex)] ?? preferred;
}

export interface PinchZoomStepResult<T extends string> {
  readonly level: T;
  readonly anchorScale: number;
  readonly stepped: boolean;
}

/**
 * Evaluates a continuous pinch scale against the last detent's anchor scale. Re-anchoring on each
 * step lets one gesture walk across several levels smoothly without skipping.
 */
export function evaluatePinchZoomStep<T extends string>(
  levels: readonly T[],
  current: T,
  scale: number,
  anchorScale: number,
): PinchZoomStepResult<T> {
  if (!Number.isFinite(scale) || scale <= 0 || !Number.isFinite(anchorScale) || anchorScale <= 0) {
    return { level: current, anchorScale: 1, stepped: false };
  }
  const ratio = scale / anchorScale;
  if (ratio >= PINCH_ZOOM_IN_THRESHOLD) {
    const next = stepSemanticZoomLevel(levels, current, 1);
    return { level: next, anchorScale: scale, stepped: next !== current };
  }
  if (ratio <= PINCH_ZOOM_OUT_THRESHOLD) {
    const next = stepSemanticZoomLevel(levels, current, -1);
    return { level: next, anchorScale: scale, stepped: next !== current };
  }
  return { level: current, anchorScale, stepped: false };
}

export interface WheelZoomStepResult<T extends string> {
  readonly level: T;
  readonly accumulatedDelta: number;
  readonly stepped: boolean;
}

/**
 * Evaluates a Ctrl/Cmd+wheel or trackpad pinch delta (`deltaY < 0` zooms in, `deltaY > 0` zooms out).
 */
export function evaluateWheelZoomStep<T extends string>(
  levels: readonly T[],
  current: T,
  accumulatedDelta: number,
  deltaY: number,
): WheelZoomStepResult<T> {
  if (!Number.isFinite(deltaY) || deltaY === 0) {
    return { level: current, accumulatedDelta, stepped: false };
  }
  const sameDirection = accumulatedDelta === 0 || Math.sign(accumulatedDelta) === Math.sign(deltaY);
  const nextDelta = sameDirection ? accumulatedDelta + deltaY : deltaY;
  if (nextDelta <= -WHEEL_ZOOM_THRESHOLD) {
    const next = stepSemanticZoomLevel(levels, current, 1);
    return { level: next, accumulatedDelta: 0, stepped: next !== current };
  }
  if (nextDelta >= WHEEL_ZOOM_THRESHOLD) {
    const next = stepSemanticZoomLevel(levels, current, -1);
    return { level: next, accumulatedDelta: 0, stepped: next !== current };
  }
  return { level: current, accumulatedDelta: nextDelta, stepped: false };
}

const VISIBLE_ROW_LINES = ["top", "middle", "bottom"] as const;

function mapTitleForm(
  tokens: ReadonlyArray<SidebarRowToken>,
  form: "truncate" | "wrap",
): ReadonlyArray<SidebarRowToken> {
  const index = tokens.findIndex((token) => token.id === "title" && token.form !== form);
  const token = tokens[index];
  if (!token) return tokens;
  const next = tokens.slice();
  next[index] = { ...token, form };
  return next;
}

/**
 * Adapts a resolved thread-row layout to the chosen semantic zoom density:
 * - `compact`: collapses to one dense line with project icon, single-line title, and status/time.
 * - `default`: keeps the layout unchanged.
 * - `expanded`: allows the title to wrap across two lines while preserving metadata lines.
 */
export function applyThreadListDensityToLayout(
  layout: SidebarRowLayout,
  density: ThreadListDensity,
): SidebarRowLayout {
  if (density === "default") return layout;
  if (density === "expanded") {
    const top = mapTitleForm(layout.top, "wrap");
    const middle = mapTitleForm(layout.middle, "wrap");
    const bottom = mapTitleForm(layout.bottom, "wrap");
    if (top === layout.top && middle === layout.middle && bottom === layout.bottom) {
      return layout;
    }
    return { ...layout, top, middle, bottom };
  }
  const visibleTokens = VISIBLE_ROW_LINES.flatMap((line) => layout[line]);
  const projectIcon = visibleTokens.find((token) => token.id === "projectIcon");
  const title = visibleTokens.find((token) => token.id === "title");
  const time = visibleTokens.find((token) => token.id === "time");
  const top: SidebarRowToken[] = [];
  if (projectIcon) top.push(projectIcon);
  if (title) top.push(title.form === "truncate" ? title : { ...title, form: "truncate" });
  if (time) top.push(time);
  return {
    top,
    middle: [],
    bottom: [],
    hidden: layout.hidden,
    keepLines: [],
  };
}

import type { useGT } from "gt-react-native";

import type { CameraLens, CameraMode } from "./nativeCamera";

export function formatTakeDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

/** "4K 30" or "1080p 60": the short label creators read at a glance. */
export function formatMode(mode: Pick<CameraMode, "width" | "height" | "fps">): string {
  const shortSide = Math.min(mode.width, mode.height);
  const resolution = shortSide >= 2160 ? "4K" : `${shortSide}p`;
  return `${resolution} ${mode.fps}`;
}

export function formatSampleRate(rate: number | null | undefined): string {
  if (!rate) return "";
  return rate % 1000 === 0 ? `${rate / 1000} kHz` : `${(rate / 1000).toFixed(1)} kHz`;
}

/** The mode a creator wants by default: 4K at 30, else the sharpest mode at 30, else the first. */
export function preferredMode(lens: CameraLens, previous?: CameraMode): CameraMode | undefined {
  if (previous) {
    const same = lens.modes.find(
      (mode) =>
        mode.width === previous.width &&
        mode.height === previous.height &&
        mode.fps === previous.fps,
    );
    if (same) return same;
  }
  return (
    lens.modes.find((mode) => mode.width === 3840 && mode.fps === 30) ??
    lens.modes.filter((mode) => mode.fps === 30).sort((a, b) => b.width - a.width)[0] ??
    lens.modes[0]
  );
}

/** Zoom presets the lens can actually reach, so ultrawide shows only where it exists. */
export function zoomPresets(lens: CameraLens): ReadonlyArray<number> {
  return [0.6, 1, 2, 3, 5].filter(
    (zoom) => zoom >= lens.zoomMin - 0.05 && zoom <= lens.zoomMax + 0.05,
  );
}

/**
 * What a mic is called on screen. Android reports the phone's own mic as "builtin", or "unknown"
 * before the first route callback, and names it after the phone model; people call it the phone mic.
 */
export function micLabel(
  kind: string | null | undefined,
  name: string | null | undefined,
  gt: ReturnType<typeof useGT>,
): string | null {
  if (kind === "none") return null;
  if (kind === "builtin" || kind === "unknown" || kind == null) return gt`Phone mic`;
  return name || kind;
}

/** A meter position from 0 to 1 over the -60..0 dBFS range people actually monitor. */
export function meterLevel(peakDb: number): number {
  return Math.min(1, Math.max(0, (peakDb + 60) / 60));
}

export function newTakeId(): string {
  const random = Math.random().toString(36).slice(2, 10);
  return `take-${Date.now().toString(36)}-${random}`;
}

export function newGroupId(): string {
  const random = Math.random().toString(36).slice(2, 10);
  return `group-${Date.now().toString(36)}-${random}`;
}

/** Resolutions the lens records, sharpest first, each with the frame rates it offers. */
export function formatOptions(
  lens: CameraLens,
): ReadonlyArray<{ readonly shortSide: number; readonly fps: ReadonlyArray<number> }> {
  const byResolution = new Map<number, Set<number>>();
  for (const mode of lens.modes) {
    const shortSide = Math.min(mode.width, mode.height);
    const rates = byResolution.get(shortSide) ?? new Set<number>();
    rates.add(mode.fps);
    byResolution.set(shortSide, rates);
  }
  return [...byResolution.entries()]
    .sort(([left], [right]) => right - left)
    .map(([shortSide, rates]) => ({ shortSide, fps: [...rates].sort((a, b) => a - b) }));
}

/** The mode for a resolution and frame rate, keeping the frame rate when the resolution lacks it. */
export function modeFor(lens: CameraLens, shortSide: number, fps: number): CameraMode | undefined {
  const atResolution = lens.modes.filter((mode) => Math.min(mode.width, mode.height) === shortSide);
  return (
    atResolution.find((mode) => mode.fps === fps) ??
    [...atResolution].sort((a, b) => Math.abs(a.fps - fps) - Math.abs(b.fps - fps))[0]
  );
}

export function resolutionLabel(shortSide: number): string {
  return shortSide >= 2160 ? "4K" : `${shortSide}p`;
}

/** Exposure compensation as photographers write it: "+0.7", "0", "−1.3". */
export function formatEv(ev: number, evStep: number): string {
  const stops = Math.round(ev * evStep * 10) / 10;
  if (stops === 0) return "0";
  return stops > 0 ? `+${stops.toFixed(1)}` : `−${Math.abs(stops).toFixed(1)}`;
}

export function formatZoom(zoom: number): string {
  const rounded = Math.round(zoom * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}×`;
}

/** The exposure step under a point on the slider, 0 at the left edge and 1 at the right. */
export function evAtFraction(fraction: number, evMin: number, evMax: number): number {
  "worklet";
  const clamped = Math.min(1, Math.max(0, fraction));
  return Math.round(evMin + clamped * (evMax - evMin));
}

export function fractionOfEv(ev: number, evMin: number, evMax: number): number {
  "worklet";
  return evMax === evMin ? 0.5 : (ev - evMin) / (evMax - evMin);
}

import {
  mixThemeRgbColors,
  parseThemeColor,
  THEME_BLACK_FOREGROUND,
  THEME_WHITE_FOREGROUND,
  themeColorToHex,
  themeContrastRatio,
  themeOklchToRgb,
  themeRgbToHexColor,
  type ThemeRgbColor,
} from "@t3tools/shared/themeColors";
import type { ThemeAppearance } from "@t3tools/shared/themePalettes";

import { STUDIO_SPEAKER_COLORS } from "./themeContract.ts";

/** A Studio color, the CSS variable it has in the web app, and its name in the phone's palette. */
const HOST_COLORS = [
  ["--background", "--background", "--color-thread-canvas"],
  ["--card", "--card", "--color-card"],
  ["--popover", "--popover", "--color-sheet-solid"],
  ["--foreground", "--foreground", "--color-foreground"],
  ["--muted", "--muted", "--color-subtle"],
  ["--muted-foreground", "--muted-foreground", "--color-foreground-muted"],
  ["--border", "--border", "--color-border"],
  ["--input", "--input", "--color-input-border"],
  ["--ring", "--ring", "--color-focus"],
  ["--primary", "--primary", "--color-primary"],
  ["--primary-foreground", "--primary-foreground", "--color-primary-foreground"],
  ["--accent", "--accent", "--color-inline-skill-background"],
  ["--accent-foreground", "--accent-foreground", "--color-inline-skill-foreground"],
  ["--toolbar-background", "--toolbar-background", "--color-header"],
  ["--toolbar-foreground", "--toolbar-foreground", "--color-header-foreground"],
  ["--toolbar-border", "--toolbar-border", "--color-header-border"],
  ["--destructive", "--error-foreground", "--color-danger-foreground"],
  ["--destructive-surface", "--error-surface", "--color-danger"],
  ["--warning", "--warning-foreground", "--color-warning-foreground"],
  ["--warning-surface", "--warning-surface", "--color-warning"],
  // The phone's palettes have no green of their own, so it is derived.
  ["--success", "--success-foreground", undefined],
] as const;

/** The hue that tells each kind of port and wire apart, on every theme. */
const FAMILIES = [
  ["--audio", 184],
  ["--gate", 78],
  ["--text", 260],
  ["--speakers", 315],
  ["--events", 18],
] as const;
const SUCCESS_HUE = 147;
const READABLE = 4.5;

type HostToken = (typeof HOST_COLORS)[number][0];
type FamilyToken = (typeof FAMILIES)[number][0];
export type StudioColorToken =
  | HostToken
  | FamilyToken
  | "--primary-ink"
  | "--stop-foreground"
  | `--speaker-${number}`;
export interface StudioTheme {
  readonly appearance: ThemeAppearance;
  readonly tokens: Readonly<Partial<Record<StudioColorToken, string>>>;
}

export const STUDIO_WEB_VARIABLES = [...new Set(HOST_COLORS.map(([, web]) => web))];

const leastContrast = (color: ThemeRgbColor, surfaces: readonly ThemeRgbColor[]) =>
  Math.min(...surfaces.map((surface) => themeContrastRatio(color, surface)));

/** Moves the lightness in small steps, away from the surfaces first, until text in it is readable. */
function readable(
  color: ThemeRgbColor,
  surfaces: readonly ThemeRgbColor[],
  appearance: ThemeAppearance,
): ThemeRgbColor {
  if (leastContrast(color, surfaces) >= READABLE) return color;
  const base = parseThemeColor(themeRgbToHexColor(color))!.color,
    away = appearance === "dark" ? 1 : -1;
  let best = color;
  for (const direction of [away, -away])
    for (let step = 1; step <= 100; step += 1) {
      const L = base.L + (direction * step) / 100;
      if (L < 0 || L > 1) break;
      const candidate = themeOklchToRgb({ ...base, L });
      if (leastContrast(candidate, surfaces) >= READABLE) return candidate;
      if (leastContrast(candidate, surfaces) > leastContrast(best, surfaces)) best = candidate;
    }
  // No lightness is readable on both a dark and a light surface. This one comes closest.
  return best;
}

function family(
  hue: number,
  primary: ThemeRgbColor,
  surfaces: readonly ThemeRgbColor[],
  appearance: ThemeAppearance,
): string {
  const own = themeOklchToRgb({ L: appearance === "dark" ? 0.76 : 0.54, C: 0.13, h: hue }),
    mixed = mixThemeRgbColors(own, primary, 0.15),
    rounded = { r: Math.round(mixed.r), g: Math.round(mixed.g), b: Math.round(mixed.b) };
  return themeRgbToHexColor(readable(rounded, surfaces, appearance));
}

/** Every color of the Studio, from what `valueOf` says about the theme that is on screen now. */
function resolveStudioTheme(
  appearance: ThemeAppearance,
  valueOf: (row: (typeof HOST_COLORS)[number]) => string | undefined,
): StudioTheme {
  const tokens: Partial<Record<StudioColorToken, string>> = {};
  for (const row of HOST_COLORS) {
    const color = themeColorToHex(valueOf(row) ?? "");
    if (color) tokens[row[0]] = color;
  }
  /** What a color looks like on the page, where it may be see-through. */
  const solid = (token: HostToken, under: ThemeRgbColor) => {
    const parsed = parseThemeColor(tokens[token]);
    return parsed ? mixThemeRgbColors(under, themeOklchToRgb(parsed.color), parsed.alpha) : under;
  };
  const background = solid(
      "--background",
      appearance === "dark" ? THEME_BLACK_FOREGROUND : THEME_WHITE_FOREGROUND,
    ),
    card = solid("--card", background),
    surfaces = [background, card],
    primary = solid("--primary", card);
  tokens["--background"] = themeRgbToHexColor(background);
  tokens["--card"] = themeRgbToHexColor(card);
  tokens["--popover"] = themeRgbToHexColor(solid("--popover", card));
  tokens["--primary-ink"] = themeRgbToHexColor(readable(primary, surfaces, appearance));
  tokens["--success"] ??= family(SUCCESS_HUE, primary, surfaces, appearance);
  for (const token of ["--destructive", "--warning", "--success"] as const)
    if (tokens[token])
      tokens[token] = themeRgbToHexColor(readable(solid(token, card), surfaces, appearance));
  const stop = solid("--destructive", card);
  tokens["--stop-foreground"] = themeRgbToHexColor(
    themeContrastRatio(stop, THEME_WHITE_FOREGROUND) >=
      themeContrastRatio(stop, THEME_BLACK_FOREGROUND)
      ? THEME_WHITE_FOREGROUND
      : THEME_BLACK_FOREGROUND,
  );
  for (const [token, hue] of FAMILIES) tokens[token] = family(hue, primary, surfaces, appearance);
  for (let n = 0; n < STUDIO_SPEAKER_COLORS; n += 1)
    tokens[`--speaker-${n}`] = family((315 + n * 137) % 360, primary, surfaces, appearance);
  return { appearance, tokens };
}

/** From the web app, where `read` answers a literal color for one of `STUDIO_WEB_VARIABLES`. */
export const studioThemeFromWeb = (
  appearance: ThemeAppearance,
  read: (variable: string) => string | undefined,
): StudioTheme => resolveStudioTheme(appearance, (row) => read(row[1]));

/** From the palette that the phone app shows now, also when Android made it from the wallpaper. */
export const studioThemeFromMobile = (
  appearance: ThemeAppearance,
  variables: Readonly<Record<string, string>>,
): StudioTheme => resolveStudioTheme(appearance, (row) => (row[2] ? variables[row[2]] : undefined));

/** As the `style` of the page's root element. The values are hex colors, so nothing can break out. */
export const studioThemeStyle = ({ appearance, tokens }: StudioTheme) =>
  [
    `color-scheme:${appearance}`,
    ...Object.entries(tokens).map(([token, color]) => `${token}:${color}`),
  ].join(";");

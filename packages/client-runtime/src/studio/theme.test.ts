// oxlint-disable-next-line effecttsgo/node-builtin-import -- the test compares the source of a stylesheet.
import * as NodeFSP from "node:fs/promises";

import { getMobileThemeVariables } from "@t3tools/shared/mobileTheme";
import { parseThemeColor, themeContrastRatio, themeOklchToRgb } from "@t3tools/shared/themeColors";
import {
  T3_CODE_DARK_THEME_COLORS,
  T3_CODE_LIGHT_THEME_COLORS,
  type ThemeColorRole,
} from "@t3tools/shared/themePalettes";
import { describe, expect, it } from "vite-plus/test";

import { studioThemeFromMobile, studioThemeFromWeb, type StudioColorToken } from "./theme.ts";

const rgb = (color: string) => themeOklchToRgb(parseThemeColor(color)!.color);
const FAMILIES = ["--audio", "--gate", "--text", "--speakers", "--events"] as const;
const readable: readonly StudioColorToken[] = [
  ...FAMILIES,
  "--primary-ink",
  "--destructive",
  "--warning",
  "--success",
  ...Array.from({ length: 8 }, (_, n) => `--speaker-${n}` as const),
];
const unreadable = ({ tokens }: ReturnType<typeof studioThemeFromWeb>) =>
  readable.filter((token) =>
    [tokens["--background"]!, tokens["--card"]!].some(
      (surface) => themeContrastRatio(rgb(tokens[token]!), rgb(surface)) < 4.5,
    ),
  );

describe.each(["light", "dark"] as const)("in %s mode", (appearance) => {
  it.each(["t3-code", "t3-chat", "grove", "ocean", "ember", "iris", "plum-lime"] as const)(
    "keeps every label readable and every kind of wire distinct on %s",
    (id) => {
      const theme = studioThemeFromMobile(appearance, getMobileThemeVariables(id, appearance));
      expect(unreadable(theme)).toEqual([]);
      const hues = FAMILIES.map((token) => parseThemeColor(theme.tokens[token])!.color.h);
      for (const [i, a] of hues.entries())
        for (const b of hues.slice(i + 1))
          expect(Math.min(Math.abs(a - b), 360 - Math.abs(a - b))).toBeGreaterThan(35);
    },
  );
});

it("resolves see-through host colors against what is under them", () => {
  const colors: Record<string, string> = {
    "--background": "rgb(0 0 0)",
    "--card": "color(srgb 1 1 1 / 0.1)",
    "--primary": "oklch(0.571 0.21 264)",
    "--error-foreground": "not a color; background:url(evil)",
  };
  const { tokens } = studioThemeFromWeb("dark", (name) => colors[name]);
  expect(tokens["--card"]).toBe("#1a1a1a");
  expect(tokens["--destructive"]).toBeUndefined();
});

it("falls back to the stock palette when no app paints the page", async () => {
  const css = await NodeFSP.readFile(
    new URL("../../../sound-studio/src/page.css", import.meta.url),
    "utf8",
  );
  const role: Record<string, ThemeColorRole> = {
    "--background": "canvas",
    "--card": "surface",
    "--primary": "messageAction",
    "--error-foreground": "errorForeground",
    "--warning-foreground": "warningForeground",
  };
  const stock = { light: T3_CODE_LIGHT_THEME_COLORS, dark: T3_CODE_DARK_THEME_COLORS };
  const of = (appearance: "light" | "dark") =>
    studioThemeFromWeb(appearance, (name) => role[name] && stock[appearance][role[name]]).tokens;
  const [light, dark] = [of("light"), of("dark")];
  for (const token of readable)
    expect(css).toContain(`${token}: light-dark(${light[token]}, ${dark[token]});`);
});

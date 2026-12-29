import {
  STUDIO_WEB_VARIABLES,
  studioThemeFromWeb,
  studioThemeStyle,
  type StudioTheme,
} from "@t3tools/client-runtime/studio/theme";
import { STUDIO_THEME_EVENT } from "@t3tools/client-runtime/studio/themeContract";

import { subscribeToCustomThemes } from "../../themePalette";

const appearanceNow = () =>
  document.documentElement.classList.contains("dark") ? "dark" : "light";

/** What the variables say as written, which is cheap to compare on every change of the root. */
const written = () => {
  const root = getComputedStyle(document.documentElement);
  return [appearanceNow(), ...STUDIO_WEB_VARIABLES.map((v) => root.getPropertyValue(v))].join("|");
};

/** The colors on screen now, whether a stock, custom, published or previewed theme set them. */
export function readStudioTheme(): StudioTheme {
  // A variable may hold light-dark() or color-mix(), which only an element resolves to a color.
  const probe = document.createElement("i");
  probe.style.cssText = "position:absolute;visibility:hidden;transition:none";
  document.body.append(probe);
  const root = getComputedStyle(document.documentElement);
  try {
    return studioThemeFromWeb(appearanceNow(), (variable) => {
      // A variable that is not there would answer with the color of the text around it.
      if (!root.getPropertyValue(variable)) return undefined;
      probe.style.color = `var(${variable})`;
      return getComputedStyle(probe).color;
    });
  } finally {
    probe.remove();
  }
}

/** Paints the page in the frame, without loading it again. */
export function paintStudioTheme(page: Document, theme: StudioTheme) {
  const { style } = page.documentElement,
    key = studioThemeStyle(theme);
  if (page.documentElement.dataset.palette === key) return;
  page.documentElement.dataset.palette = key;
  style.colorScheme = theme.appearance;
  for (const [token, color] of Object.entries(theme.tokens))
    style.setProperty(token, color ?? null);
  page.dispatchEvent(new Event(STUDIO_THEME_EVENT));
}

/** Tells about each new theme once, at most one time per frame. */
export function watchStudioTheme(changed: (theme: StudioTheme) => void) {
  let last = written(),
    frame = 0;
  const check = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      const now = written();
      if (now === last) return;
      last = now;
      changed(readStudioTheme());
    });
  };
  const root = new MutationObserver(check);
  root.observe(document.documentElement, { attributeFilter: ["style", "class", "data-theme-id"] });
  // A custom or published palette can be edited in place, under an unchanged choice.
  const stop = subscribeToCustomThemes(check);
  return () => {
    root.disconnect();
    stop();
    cancelAnimationFrame(frame);
  };
}

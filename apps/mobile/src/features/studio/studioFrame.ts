import type { StudioTheme } from "@t3tools/client-runtime/studio/theme";
import { STUDIO_THEME_EVENT } from "@t3tools/client-runtime/studio/themeContract";

export interface StudioSafeAreaInsets {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

export function resolveStudioFrameInsets(
  safeArea: StudioSafeAreaInsets,
  options: {
    readonly embedded: boolean;
    readonly bottomCovered: boolean;
    readonly keyboardShowing: boolean;
  },
): StudioSafeAreaInsets {
  return {
    ...safeArea,
    top: options.embedded ? 0 : safeArea.top,
    bottom: options.bottomCovered || options.keyboardShowing ? 0 : safeArea.bottom,
  };
}

// Android's WebView follows the phone's theme and not the app's, and older ones do not fill
// env(safe-area-inset-*).
export function studioFrameScript(
  insets: StudioSafeAreaInsets,
  { appearance, tokens }: StudioTheme,
  embedded: boolean,
) {
  const variables = (["top", "bottom", "left", "right"] as const).map(
    (side) => `s.setProperty("--t3-safe-${side}","${insets[side]}px");`,
  );
  // A color that stays the same must not make the page draw everything again.
  const paint = `const theme=${JSON.stringify([appearance, tokens])};const key=JSON.stringify(theme);if(root.dataset.palette!==key){root.dataset.palette=key;s.colorScheme=theme[0];for(const name in theme[1])s.setProperty(name,theme[1][name]);document.dispatchEvent(new CustomEvent("${STUDIO_THEME_EVENT}"));}`;
  return `{const root=document.documentElement;const s=root.style;root.classList.toggle("thread",${embedded});${variables.join("")}${paint}}true;`;
}

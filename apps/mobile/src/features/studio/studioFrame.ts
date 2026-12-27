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
  appearance: "light" | "dark",
  embedded: boolean,
) {
  const variables = (["top", "bottom", "left", "right"] as const).map(
    (side) => `s.setProperty("--t3-safe-${side}","${insets[side]}px");`,
  );
  return `{const root=document.documentElement;const s=root.style;root.classList.toggle("thread",${embedded});s.colorScheme="${appearance}";${variables.join("")}}true;`;
}

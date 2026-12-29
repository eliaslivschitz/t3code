// What the Studio's own page needs to know about its theme. The page bundles this, so it stays free of
// the color library that `theme.ts` works with.

/** Sent inside the Studio document after its colors changed, so drawings on a canvas repaint. */
export const STUDIO_THEME_EVENT = "studio-theme-change";

/** Speakers beyond these share a color again. Neighbors are far apart on the wheel. */
export const STUDIO_SPEAKER_COLORS = 8;

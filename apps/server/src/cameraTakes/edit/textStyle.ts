/* oxlint-disable no-unused-vars, t3code/no-low-value-comments -- extracted ASS model. Unused helpers stay so the burn matches the original. */
/**
 * Shared style MODEL for captions & hooks (Phase 1 of "styleable captions &
 * hooks"). This is the WIRE CONTRACT: the phone writes JSON of `TextStyle`
 * into the edit plan (`CcEditPlan.captionStyle` / `.hookStyle`), the server
 * reads it here and burns it via `.ass` (Advanced SubStation Alpha) instead of
 * the plain SRT + `force_style=FontSize=…` path.
 *
 * Mirrored VERBATIM in the phone repo at `src/lib/textStyle.ts` (types +
 * curated fonts + defaults only — no `styleToAss` there, that's server-only).
 * Keep the two files in sync by hand; there's no shared package between the
 * two repos.
 *
 * Additive: no existing file imports this yet except `editEngine.ts`/`types.ts`.
 */

type TextAlign = "left" | "center" | "right";
type BgMode = "none" | "box" | "pill";

export interface TextStyle {
  fontFamily: string; // one of CURATED_FONTS below
  fontSizePct: number; // text height as % of VIDEO HEIGHT (resolution-independent), e.g. 6
  color: string; // '#RRGGBB' fill
  bold: boolean;
  italic: boolean;
  outlineColor: string; // '#RRGGBB'
  outlinePct: number; // outline thickness as % of video height (0 = none), e.g. 0.4
  shadowColor: string; // '#RRGGBB'
  shadowPct: number; // shadow offset as % of video height (0 = none), e.g. 0.3
  bg: BgMode; // 'none' | 'box' | 'pill'  (pill≈box for the burn — see styleToAss)
  bgColor: string; // '#RRGGBB'
  bgOpacity: number; // 0..1  (1 = opaque)
  align: TextAlign; // horizontal anchor
  posX: number; // 0..1 normalized horizontal CENTER of the text box
  posY: number; // 0..1 normalized vertical CENTER (0 = top, 1 = bottom)
  /** Box padding as % of VIDEO HEIGHT (only meaningful when `bg` is 'box'/'pill').
   *  Optional/back-compat: when undefined, `styleToAss` falls back to its
   *  original outline-derived padding so existing plans burn byte-identically.
   *  Mirrors the phone's `TextStyle.boxPadPct` — same WYSIWYG contract as the
   *  other *Pct fields (see module header). */
  boxPadPct?: number;
  /**
   * Who last set `posX`/`posY` — the precedence marker for face-aware
   * auto-placement (#6 closing-ties). `'user'` = an explicit drag
   * (TimelineEditor's onOverlayMove) — auto-placement must NEVER overwrite
   * this, even if a fresh `faceZone` becomes available. `'auto'` = the last
   * write came from `faceZoneToPos` (below), via the phone's "Auto-place near
   * face" toggle; a NEW auto-placement resolution (e.g. `saveEditPlan`
   * re-resolving against `meta.faceZone`) is allowed to keep updating
   * `posX`/`posY` while this stays `'auto'`.
   * Absent = BACK-COMPAT: every plan saved before this field existed — treated
   * the same as `'user'` (never auto-moved), so old plans keep rendering at
   * exactly their saved position.
   * Mirrors the phone's identical `TextStyle.posSource` field verbatim.
   */
  posSource?: "user" | "auto";
}

/**
 * Normalized per-shot head bounding zone (0..1 fractions of frame height /
 * width), detected server-side by `detect_face.py --mode zone` (see
 * `faceZone.ts`) and used to auto-place captions below the chin / hooks above
 * the forehead (#6 closing-ties). Stored at `project.meta.faceZone`.
 *
 * `version` IS the seam for a future per-frame implementation: `1` is a
 * single per-shot average (the ENTIRE clip treated as one "shot" — a locked
 * scope decision, adequate for ContentCamera's talking-head use case). A
 * future `version: 2` would ADD a `track: { t: number; ... }[]` array of
 * per-frame zones alongside these same fields, never remove them — so a
 * reader that only understands version 1 (`faceZoneToPos` below, and every
 * existing caller) keeps working unmodified against a version-2 payload: it
 * just reads the same per-shot-average fields and ignores the track.
 */
interface FaceZone {
  centerX: number;
  centerY: number;
  headTopY: number;
  headBottomY: number;
  version: 1;
}

/** Runtime shape-guard for `FaceZone` — same reasoning as `isTextStyleShape`:
 *  `project.meta` is an untyped bag read back off disk, so a hand-edited or
 *  future-version record must not crash `faceZoneToPos`'s math with a
 *  non-finite value. Mirrors the phone's identical `isFaceZoneShape`. */
function isFaceZoneShape(v: unknown): v is FaceZone {
  if (!v || typeof v !== "object") return false;
  const z = v as Record<string, unknown>;
  return (
    typeof z.centerX === "number" &&
    Number.isFinite(z.centerX) &&
    typeof z.centerY === "number" &&
    Number.isFinite(z.centerY) &&
    typeof z.headTopY === "number" &&
    Number.isFinite(z.headTopY) &&
    typeof z.headBottomY === "number" &&
    Number.isFinite(z.headBottomY) &&
    z.version === 1
  );
}

// Small clearance (% of video height) kept between the text box's near edge
// and the chin/forehead, so the box never sits flush against the face.
const FACE_ZONE_GAP_PCT = 3;
// Safe-area clamp: never place a box further than this toward either edge —
// mirrors subtitleConverter.ts's vap equivalent (computeSubMarginV/
// computeHookMarginV clamp to [0.70, 0.92] / [0.02, 0.15] from the OPPOSITE
// edge); this is a simpler single shared band since posY here is a true
// center coordinate on the FULL 0..1 frame, not a from-edge margin.
const FACE_ZONE_SAFE_MIN = 0.05;
const FACE_ZONE_SAFE_MAX = 0.95;

/**
 * Pure: given a per-shot `FaceZone` and the target style's box/font metrics,
 * return the `{posX, posY}` (same 0..1 normalized-center coordinates as
 * `TextStyle.posX`/`posY`) that places a caption just below the chin, or a
 * hook just above the forehead. ONE formula, duplicated verbatim in the phone
 * repo's `src/lib/textStyle.ts` (WYSIWYG contract, same convention as every
 * other *ToCss/*ToAss pair in this file) — the phone uses it for the
 * immediate local preview when the "Auto-place near face" toggle flips, and
 * `saveEditPlan` (processing.ts) re-resolves it server-side at save time so
 * preview and burn end up reading the exact same stored `posX`/`posY` (see
 * that function's doc comment).
 *
 * Horizontal placement is left at dead-center (`posX: 0.5`) — vap's own
 * subtitleConverter.ts never re-centers horizontally either (headZone.centerX
 * is only used for the crop-offset decision upstream, never subtitle
 * placement), and ContentCamera's 9:16 column layout already assumes a
 * centered caption/hook column. Only vertical placement responds to the
 * detected zone.
 *
 * `half` approximates the rendered box's half-height from `fontSizePct` (a
 * ~1.3 line-height factor) plus, when boxed, the same padding
 * `styleToAss`/`styleToCss` would apply — so the box's near EDGE (not its
 * center) is what actually clears the chin/forehead by `FACE_ZONE_GAP_PCT`.
 */
function faceZoneToPos(
  zone: FaceZone,
  kind: "caption" | "hook",
  style: Pick<TextStyle, "fontSizePct" | "bg" | "boxPadPct" | "outlinePct">,
): { posX: number; posY: number } {
  const fontSizePct = num(style.fontSizePct, 6);
  const lineHeightFrac = (Math.max(0, fontSizePct) * 1.3) / 100;
  const padFrac =
    style.bg && style.bg !== "none"
      ? (style.boxPadPct != null && Number.isFinite(style.boxPadPct)
          ? style.boxPadPct
          : Math.max(num(style.outlinePct, 0), 0.6)) / 100
      : 0;
  const half = lineHeightFrac / 2 + padFrac;
  const gap = FACE_ZONE_GAP_PCT / 100;
  const clamp = (v: number) => Math.min(FACE_ZONE_SAFE_MAX, Math.max(FACE_ZONE_SAFE_MIN, v));
  const posY =
    kind === "caption" ? clamp(zone.headBottomY + gap + half) : clamp(zone.headTopY - gap - half);
  return { posX: 0.5, posY };
}

/**
 * Caption position for a cue that falls inside a SPLIT window: tucked directly
 * under the seam, so the subtitle sits ON the join between the picture and the
 * speaker instead of over his face.
 *
 * The box's TOP edge is aligned to the seam, which means adding half a box
 * height to the seam fraction — `\pos` anchors the middle row (an4/5/6). Box
 * height is derived exactly the way faceZoneToPos derives it, so the two agree
 * about what a line of this style actually occupies.
 */
function seamToPos(
  splitFrac: number,
  style: Pick<TextStyle, "fontSizePct" | "bg" | "boxPadPct" | "outlinePct">,
): number {
  const fontSizePct = num(style.fontSizePct, 6);
  const lineHeightFrac = (Math.max(0, fontSizePct) * 1.3) / 100;
  const padFrac =
    style.bg && style.bg !== "none"
      ? (style.boxPadPct != null && Number.isFinite(style.boxPadPct)
          ? style.boxPadPct
          : Math.max(num(style.outlinePct, 0), 0.6)) / 100
      : 0;
  const halfBox = lineHeightFrac / 2 + padFrac;
  // A hair of clear air so the box does not visually fuse with the picture.
  return Math.min(1, Math.max(0, splitFrac + halfBox + 0.006));
}

/**
 * Runtime shape-guard for `TextStyle` — this file is the WIRE CONTRACT (see
 * module header): the phone's JSON isn't trusted at compile time alone.
 * Every required field is checked; `boxPadPct` is optional/back-compat —
 * absent is valid, present must be a FINITE number. `typeof === 'number'`
 * alone is not enough (`typeof NaN === 'number'`, and JSON's `1e400` parses
 * to `Infinity`), and this guard MUST agree byte-for-byte with the phone's
 * `isTextStyleShape` (phone repo `src/lib/textStyle.ts`) — a shape the phone
 * rejects must not be accepted here, or a future caller that gates on the
 * shape guard BEFORE burning would let a non-finite pad through on one side
 * only. `styleToAss` independently re-checks finiteness at the point of use,
 * so this is hardening for future callers, not a live bug fix.
 *
 * NOT wired into `styleToAss` (still unused as of this writing) — deliberately.
 * `styleToAss` has no caller context here (it can't tell caption from hook, so
 * it has no single correct `TextStyle` to fall back to), and a whole-object
 * guard would discard every *valid* field on a style that has just one bad
 * one. Instead, `styleToAss` defends per-field at the point of use:
 * `sanitizeFontName` for `fontFamily` and the local `num()` coercion for every
 * client-supplied numeric field (see below). That keeps the rest of an
 * otherwise-good style intact while still making it impossible for any single
 * field — malicious or merely malformed — to corrupt the emitted `.ass`
 * document. This function is kept for a future caller that DOES have plan
 * context (e.g. a shape check in `saveEditPlan`), which is out of this file's
 * scope.
 */
function isTextStyleShape(value: unknown): value is TextStyle {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.fontFamily === "string" &&
    typeof v.fontSizePct === "number" &&
    typeof v.color === "string" &&
    typeof v.bold === "boolean" &&
    typeof v.italic === "boolean" &&
    typeof v.outlineColor === "string" &&
    typeof v.outlinePct === "number" &&
    typeof v.shadowColor === "string" &&
    typeof v.shadowPct === "number" &&
    (v.bg === "none" || v.bg === "box" || v.bg === "pill") &&
    typeof v.bgColor === "string" &&
    typeof v.bgOpacity === "number" &&
    (v.align === "left" || v.align === "center" || v.align === "right") &&
    typeof v.posX === "number" &&
    typeof v.posY === "number" &&
    (v.boxPadPct === undefined ||
      (typeof v.boxPadPct === "number" && Number.isFinite(v.boxPadPct))) &&
    (v.posSource === undefined || v.posSource === "user" || v.posSource === "auto")
  );
}

/**
 * Windows-installed, Hebrew-capable fonts — curated so libass can always
 * resolve them. Narkisim/Gisha/Miriam/Levenim MT/Aharoni/Rod were VERIFIED
 * (not assumed) to resolve in libass on this machine's ffmpeg build via a
 * throwaway probe: for each, `styleToAss` built a real ASS doc rendering
 * Hebrew text, burned through the same `-vf ass=<file>` path this repo uses,
 * and libass's verbose `fontselect: (Requested,...) -> Resolved,...` trace
 * was checked to confirm Resolved is actually derived from Requested (not a
 * silent fallback to a default font, e.g. Arial) — a bogus font name used as
 * a calibration control DID fall back (-> Arial-BoldMT), confirming the
 * check discriminates real matches from fallbacks. All 6 passed, e.g.
 * `fontselect: (Aharoni, 700, 0) -> Aharoni-Bold, 0, Aharoni-Bold`.
 */
const CURATED_FONTS = [
  "Arial",
  "Segoe UI",
  "David",
  "Tahoma",
  "Times New Roman",
  "Narkisim",
  "Gisha",
  "Miriam",
  "Levenim MT",
  "Aharoni",
  "Rod",
];

const CLASSIC_CAPTION_STYLE: TextStyle = {
  fontFamily: "Arial",
  fontSizePct: 6,
  color: "#FFFFFF",
  bold: true,
  italic: false,
  outlineColor: "#000000",
  outlinePct: 0.4,
  shadowColor: "#000000",
  shadowPct: 0.25,
  bg: "none",
  bgColor: "#000000",
  bgOpacity: 0.5,
  align: "center",
  posX: 0.5,
  // The top of the lower third, the owner's pick.
  posY: 0.72,
};

/** Caption looks a take can name in its edit note (`captionStyle`); classic is the default. */
export const CAPTION_STYLE_PRESETS = {
  classic: CLASSIC_CAPTION_STYLE,
  tiktok: {
    ...CLASSIC_CAPTION_STYLE,
    fontSizePct: 7,
    color: "#FFE600",
    outlinePct: 0.6,
    shadowPct: 0,
    posY: 0.5,
  },
  box: {
    ...CLASSIC_CAPTION_STYLE,
    outlinePct: 0,
    shadowPct: 0,
    bg: "box",
    bgOpacity: 0.75,
    boxPadPct: 0.8,
  },
  pill: {
    ...CLASSIC_CAPTION_STYLE,
    color: "#111111",
    outlinePct: 0,
    shadowPct: 0,
    bg: "pill",
    bgColor: "#FFFFFF",
    bgOpacity: 1,
    boxPadPct: 0.8,
  },
  bold: {
    ...CLASSIC_CAPTION_STYLE,
    fontSizePct: 7,
    outlineColor: "#E53935",
    outlinePct: 0.6,
    shadowPct: 0,
  },
  /** The word being spoken turns yellow. */
  highlight: {
    ...CLASSIC_CAPTION_STYLE,
    fontSizePct: 7.5,
    outlinePct: 0.45,
    shadowPct: 0.15,
  },
  soft: {
    ...CLASSIC_CAPTION_STYLE,
    bold: false,
    italic: true,
    outlinePct: 0,
    shadowPct: 0.2,
    posY: 0.2,
  },
} satisfies Record<string, TextStyle>;

/** An unknown preset id burns as classic; `posY` moves the captions without changing the look. */
export function captionStyleFor(preset?: string, posY?: number): TextStyle {
  const style =
    preset !== undefined && Object.hasOwn(CAPTION_STYLE_PRESETS, preset)
      ? CAPTION_STYLE_PRESETS[preset as keyof typeof CAPTION_STYLE_PRESETS]
      : CLASSIC_CAPTION_STYLE;
  if (posY === undefined || !Number.isFinite(posY)) return style;
  return { ...style, posY: Math.min(0.95, Math.max(0.05, posY)) };
}

export const DEFAULT_HOOK_STYLE: TextStyle = {
  fontFamily: "Arial",
  fontSizePct: 7,
  color: "#FFFFFF",
  bold: true,
  italic: false,
  outlineColor: "#000000",
  outlinePct: 0.3,
  shadowColor: "#000000",
  shadowPct: 0.2,
  bg: "box",
  bgColor: "#6D5EFC",
  bgOpacity: 0.8,
  align: "center",
  posX: 0.5,
  posY: 0.12,
};

/** '#RGB'|'#RRGGBB' (with or without '#', any case) → canonical '#RRGGBB'.
 *  Anything malformed → `fallback`. MUST behave identically to the copy in
 *  the phone repo's `src/lib/textStyle.ts` — divergence here means preview
 *  and burn disagree on what a malformed color means. Duplicated verbatim
 *  there rather than shared, per this file's wire-contract header. */
function normalizeHex(hex: string, fallback = "#000000"): string {
  if (typeof hex !== "string") return fallback;
  const trimmed = hex.trim();
  const stripped = trimmed.startsWith("#") ? trimmed.slice(1) : trimmed;
  const a = stripped[0] ?? "";
  const b = stripped[1] ?? "";
  const c = stripped[2] ?? "";
  const expanded = stripped.length === 3 ? a + a + b + b + c + c : stripped;
  return /^[0-9a-fA-F]{6}$/.test(expanded) ? `#${expanded.toUpperCase()}` : fallback;
}

/**
 * '#RRGGBB' + opacity (0..1) → ASS `&HAABBGGRR`.
 * ASS alpha is INVERTED from CSS opacity: AA = round((1-opacity)*255)
 * (00 = fully opaque, FF = fully transparent). Channel order is also reversed
 * from CSS (BB GG RR, not RR GG BB). Uppercase hex, 2 digits per channel.
 * Sanitizes via `normalizeHex` FIRST — a malformed hex (wrong length,
 * non-hex chars, empty, non-string) used to pass raw chars straight into the
 * ASS token, which could malform the Style line badly enough for libass to
 * fail to parse it (breaking the whole caption/hook burn) rather than just
 * miscoloring it.
 */
function hexToAssColor(hex: string, opacity = 1): string {
  const clean = normalizeHex(hex).replace("#", "").toUpperCase();
  const rr = clean.slice(0, 2);
  const gg = clean.slice(2, 4);
  const bb = clean.slice(4, 6);
  const alpha = Math.round((1 - Math.min(1, Math.max(0, opacity))) * 255);
  const aa = alpha.toString(16).padStart(2, "0").toUpperCase();
  return `&H${aa}${bb}${gg}${rr}`;
}

/**
 * Sanitize `fontFamily` for safe embedding in the ASS `[V4+ Styles]` line —
 * a raw, comma-delimited, newline-terminated line with no per-field escaping
 * (unlike `Dialogue:` text, which goes through `escapeAssText`). Allowlist
 * first: a name that matches `CURATED_FONTS` exactly (after trimming) passes
 * through unchanged, so any font the server has curated keeps working
 * byte-for-byte. Otherwise strip the characters that are structurally
 * dangerous on this line rather than reject outright — a font the server has
 * installed but didn't curate should still work:
 *   - `,` shifts every subsequent positional Style field (e.g. a colour can
 *     land in the font-size slot);
 *   - `\r`/`\n` terminate the line and inject arbitrary new lines
 *     (`Style:`/`Dialogue:`/a new `[Section]`) into the document;
 *   - `{`/`}` open/close an ASS override block if they ever leak into a
 *     Dialogue text derived from the style;
 *   - `\` is the ASS override-tag escape character.
 * Trims and caps length (fonts don't need more than 64 chars); an
 * empty/unusable result falls back to the first curated font (or 'Arial').
 */
function sanitizeFontName(name: unknown): string {
  const fallback = CURATED_FONTS[0] || "Arial";
  if (typeof name !== "string") return fallback;
  const trimmed = name.trim();
  if (CURATED_FONTS.includes(trimmed)) return trimmed;
  const cleaned = trimmed
    .replace(/[,\r\n:{}\\]/g, "")
    .trim()
    .slice(0, 64);
  return cleaned.length > 0 ? cleaned : fallback;
}

/**
 * Coerce a client-supplied numeric `TextStyle` field to a finite number,
 * else `fallback`. Guards every arithmetic input on the `.ass` Style line
 * against `NaN`/`Infinity` — e.g. a non-numeric `boxPadPct` used to yield
 * `Math.round(NaN)` → the literal string `NaN` embedded in the ASS document.
 * `typeof x === 'number'` alone is not enough (`typeof NaN === 'number'`),
 * hence `Number.isFinite`.
 */
function num(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

/** One caption/hook event to render — times in SECONDS (source-relative). */
interface AssEvent {
  start: number;
  end: number;
  text: string;
  /**
   * Per-event vertical position (0..1 of frame height). Absent ⇒ the style's
   * own `posY`, which is what every event has always used.
   *
   * Exists for SPLIT windows: while the frame is re-composed (picture on top,
   * speaker cropped below) the caption's normal position lands inside the
   * speaker's face, so those cues move to the seam between the two regions.
   */
  posY?: number;
  /** Index of the word being spoken; it is drawn in `SPOKEN_COLOR` on a line that never wraps. */
  spoken?: number;
}

const SPOKEN_COLOR = "#FFD700";
/** Measured average advance of a bold Hebrew letter, as a share of libass font size. */
const GLYPH_WIDTH = 0.36;

/**
 * libass lays out each colour run on its own, always left to right, so the runs of a Hebrew line
 * are written in the order they appear on screen: the words still to come first.
 */
function spokenWordText(text: string, spoken: number, color: string): string {
  const words = text.split(" ");
  const run = (part: ReadonlyArray<string>, fill: string) =>
    part.length
      ? [
          `{\\c${hexToAssColor(fill).replace("&H00", "&H")}&}${escapeAssText(embedRtlLines(part.join(" ")))}`,
        ]
      : [];
  const runs = [
    ...run(words.slice(0, spoken), color),
    ...run(words.slice(spoken, spoken + 1), SPOKEN_COLOR),
    ...run(words.slice(spoken + 1), color),
  ];
  return (RTL_CHAR.test(text) ? runs.toReversed() : runs).join(" ");
}

/** seconds → ASS `H:MM:SS.CC` (centiseconds, unpadded hours per spec). */
function formatAssTime(seconds: number): string {
  const totalCs = Math.max(0, Math.round(seconds * 100));
  const h = Math.floor(totalCs / 360000);
  const m = Math.floor((totalCs % 360000) / 6000);
  const s = Math.floor((totalCs % 6000) / 100);
  const cs = totalCs % 100;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

/**
 * Escape raw caption/hook text for safe embedding in an ASS `Dialogue:` line.
 * Order matters: backslash is escaped FIRST so the backslashes this function
 * itself introduces (for the brace escapes, and later for `\N`) never get
 * re-escaped by a later step; braces are escaped SECOND so a literal `{`
 * can't open an override block (which would swallow/corrupt everything up to
 * the next `}`); real newlines are converted to ASS's `\N` line break LAST,
 * since doing it earlier would have its leading backslash mangled by step 1.
 */
function escapeAssText(raw: string): string {
  return (raw || "")
    .replace(/\\/g, "\\\\")
    .replace(/\{/g, "\\{")
    .replace(/\}/g, "\\}")
    .replace(/\r\n|\r|\n/g, "\\N");
}

/** Any strong RTL codepoint — Hebrew, Arabic, Syriac, Thaana, N'Ko, plus the
 *  Hebrew/Arabic presentation-form blocks. Same intent as illustrate.ts's
 *  RTL_PATTERN. */
const RTL_CHAR = /[֐-׿؀-ۿ܀-ݏހ-޿߀-߿יִ-﷿ﹰ-﻿]/;

const RLE = "‫"; // RIGHT-TO-LEFT EMBEDDING
const PDF = "‬"; // POP DIRECTIONAL FORMATTING

/**
 * Force an explicit RTL paragraph level around each line of Hebrew/Arabic text.
 *
 * ── Why this is needed, and why a RIGHT-TO-LEFT MARK is not enough ─────────
 * libass hands the line to FriBidi with an **LTR base paragraph direction**,
 * not auto-detection. Under an LTR base the strong Hebrew run still lays out
 * right-to-left correctly — every WORD lands where it belongs — but a trailing
 * NEUTRAL (`?`, `!`, `.`, `,`) takes the *paragraph* level rather than the
 * surrounding run's, so it is placed at the paragraph's end: the far RIGHT.
 * To a Hebrew reader that is the visual START of the line, i.e. the sentence
 * renders as "?לכאן ועכשיו, לרגע הזה" — question mark first.
 *
 * Measured on this exact ffmpeg/libass build, all four variants burned in one
 * pass and then inspected PER PIXEL (cropping the single leftmost and single
 * rightmost glyph — reading a bidi render by eye is not evidence):
 *
 *   raw text             → "?" at the far right   ✗  (the reported bug)
 *   U+200F RLM prefix    → "?" at the far right   ✗  (base direction is FORCED
 *                                                     LTR, so a strong-RTL
 *                                                     first character changes
 *                                                     nothing)
 *   U+202B…U+202C (RLE)  → "?" at the far left    ✓
 *   U+2067…U+2069 (RLI)  → "?" at the far left    ✓
 *
 * RLE/PDF is chosen over the newer RLI/PDI isolates purely for reach: both
 * were verified working here, but embeddings predate isolates by two decades
 * of FriBidi releases and cost nothing extra.
 *
 * Applied PER LINE (on real newlines, before they become ASS `\N`) because
 * each rendered line is its own bidi paragraph — one wrap around a multi-line
 * string would leave every line after the first outside the embedding.
 *
 * Runs BEFORE `escapeAssText` deliberately: splitting on `\N` afterwards can't
 * distinguish an ASS line break from an escaped literal backslash followed by
 * `N`. Neither control character is a brace or a backslash, so the escaper
 * passes both through untouched.
 */
function embedRtlLines(raw: string): string {
  return (raw || "")
    .split(/\r\n|\r|\n/)
    .map((line) => (RTL_CHAR.test(line) ? `${RLE}${line}${PDF}` : line))
    .join("\n");
}

/**
 * The same RTL embedding for the *unstyled* burn path, which hands a raw `.srt`
 * to ffmpeg's `subtitles` filter instead of building an ASS document. That
 * filter converts to ASS internally and renders through the very same libass,
 * so it carries the identical trailing-neutral bug — fixing only `styleToAss`
 * would leave a caption with no `captionStyle` still reading "?…" backwards.
 *
 * Touches ONLY cue text: an SRT's other line kinds are a bare integer index, a
 * timecode line (the sole line containing `-->`), and blank separators. Any
 * line that is none of those is text. A misclassification could at worst add
 * two zero-width control characters to a line, never reorder or drop one.
 */
function embedRtlSrt(srt: string): string {
  return (srt || "")
    .split(/\r\n|\r|\n/)
    .map((line) => {
      if (!line.trim()) return line;
      if (line.includes("-->")) return line;
      if (/^\d+$/.test(line.trim())) return line;
      return embedRtlLines(line);
    })
    .join("\n");
}

interface StyleToAssOptions {
  style: TextStyle;
  dims: { w: number; h: number };
  events: AssEvent[];
}

/**
 * Build a COMPLETE `.ass` document honoring `TextStyle`, positioned via
 * per-event `\pos` (resolution-independent — dims come from the actual source
 * video, style percentages are relative to video height).
 *
 * Simplifications (documented, not bugs):
 *  - `bg: 'pill'` is rendered identically to `bg: 'box'` (ASS BorderStyle=3 is
 *    a rectangular opaque box; libass has no native pill/rounded-rect box).
 *  - `align` is implemented as the `\an` anchor point (4/5/6, all middle-row)
 *    used with `\pos`, NOT full multi-line text justification — a caption
 *    that wraps to 2+ lines will still be centered-per-line by libass's
 *    default wrap behavior, not left/right-justified.
 */
export function styleToAss(opts: StyleToAssOptions): string {
  const { style, dims, events } = opts;
  const { w, h } = dims;

  // Client-supplied numeric fields, coerced to finite numbers so a bad value
  // (missing, non-numeric, NaN, Infinity) can never reach the emitted ASS
  // document — see `num()`. Fallbacks are only ever used for invalid input;
  // valid input passes through `num()` unchanged, so existing plans are
  // unaffected.
  const fontSizePct = num(style.fontSizePct, 6);
  const outlinePct = num(style.outlinePct, 0);
  const shadowPct = num(style.shadowPct, 0);
  const bgOpacity = num(style.bgOpacity, 1);
  const posX = num(style.posX, 0.5);
  const posY = num(style.posY, 0.5);

  const fontName = sanitizeFontName(style.fontFamily);
  const fontSize = Math.max(1, Math.round((fontSizePct / 100) * h));
  const primary = hexToAssColor(style.color, 1);
  // SecondaryColour is a legacy karaoke-only field; unused for a plain burn
  // (no \k tags emitted here), but ASS requires a value — reuse PrimaryColour.
  const secondary = primary;

  const borderStyle = style.bg !== "none" ? 3 : 1; // 3 = opaque box, 1 = outline+shadow

  // With BorderStyle=3 libass paints the OPAQUE BOX from **OutlineColour** and
  // the drop shadow from BackColour — the inverse of the intuitive mapping.
  // Sending bgColor→BackColour (as this originally did) therefore burned the
  // user's box in `outlineColor` and leaked their chosen bgColor out as a thin
  // shadow: a purple-box hook came out BLACK with a purple edge. BackColour is
  // the shadow in BOTH border styles, so it's always shadowColor.
  const outlineColour =
    borderStyle === 3
      ? hexToAssColor(style.bgColor, bgOpacity)
      : hexToAssColor(style.outlineColor, 1);
  const backColour = hexToAssColor(style.shadowColor, 1);
  let outline = Math.max(0, Math.round((outlinePct / 100) * h));
  const shadow = Math.max(0, Math.round((shadowPct / 100) * h));
  if (borderStyle === 3) {
    if (Number.isFinite(style.boxPadPct)) {
      // Explicit box padding from the phone's WYSIWYG editor — same formula
      // as the preview (% of video height), so preview == burn.
      outline = Math.max(0, Math.round(((style.boxPadPct as number) / 100) * h));
    } else {
      // No boxPadPct (legacy/existing plans): keep the EXACT original
      // derived padding so old plans burn byte-identically. Give the box a
      // minimum padding even when outlinePct is 0 — otherwise BorderStyle=3
      // draws text flush against the box edge.
      outline = Math.max(outline, Math.round((0.6 / 100) * h));
    }
  }

  const bold = style.bold ? -1 : 0;
  const italic = style.italic ? -1 : 0;

  const scriptInfo = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${w}`,
    `PlayResY: ${h}`,
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "",
  ].join("\n");

  // \pos overrides margins for PLACEMENT, but libass still derives the line-wrap
  // width from them (PlayResX - MarginL - MarginR). The phone previews the
  // overlay at `max-width: 90%` of the frame, so wrap at 90% here too — with the
  // old flat 10px margins the burn wrapped at ~98% and broke lines in different
  // places than the preview showed.
  const marginX = Math.round(0.05 * w);

  const stylesSection = [
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Default,${fontName},${fontSize},${primary},${secondary},${outlineColour},${backColour},${bold},${italic},0,0,100,100,0,0,${borderStyle},${outline},${shadow},5,${marginX},${marginX},10,1`,
    "",
  ].join("\n");

  // Alignment anchor for \pos — all middle-row (4/5/6); vertical placement is
  // fully controlled by posY via \pos, not by the anchor.
  const anForAlign = (align: TextAlign): number =>
    align === "left" ? 4 : align === "right" ? 6 : 5;

  const eventsHeader = [
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ].join("\n");

  const an = anForAlign(style.align);
  const px = Math.round(posX * w);
  const py = Math.round(posY * h);
  const dialogueLines = events.map((e) => {
    const text =
      e.spoken === undefined
        ? escapeAssText(embedRtlLines(e.text || ""))
        : `{\\q2\\fs${Math.min(fontSize, Math.floor((0.9 * w) / (GLYPH_WIDTH * Math.max(1, e.text.length))))}}${spokenWordText(e.text, e.spoken, style.color)}`;
    // Per-event vertical override (split windows — see AssEvent.posY). Every
    // event already carries its own \pos, so this costs nothing structurally.
    const epy =
      typeof e.posY === "number" && Number.isFinite(e.posY)
        ? Math.round(Math.min(1, Math.max(0, e.posY)) * h)
        : py;
    return `Dialogue: 0,${formatAssTime(e.start)},${formatAssTime(e.end)},Default,,0,0,0,,{\\an${an}\\pos(${px},${epy})}${text}`;
  });

  return `${scriptInfo}\n${stylesSection}\n${eventsHeader}\n${dialogueLines.join("\n")}\n`;
}

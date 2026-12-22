// oxlint-disable effecttsgo/node-builtin-import -- libass reads the caption file and its font from disk.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { TimedText } from "./retime.ts";
import { parseSrt, srtTimeToSeconds } from "./srt.ts";
import { captionStyleFor, DEFAULT_HOOK_STYLE, styleToAss } from "./textStyle.ts";
import { cueWords } from "./words.ts";

const CAPTION_FONT = "T3 Rubik";
const HIGHLIGHT_WORDS = 3;

const fontDirectory = () =>
  process.env.T3_CAPTION_FONT_DIR ||
  NodePath.join(NodeOS.homedir(), ".t3", "skills", "video-studio", "fonts");

/** Writes `fileName` in `directory` and returns the filter to run with that folder as cwd. */
export async function captionFilter(input: {
  readonly directory: string;
  readonly fileName: string;
  readonly dims: { readonly w: number; readonly h: number };
  readonly srt: string;
  /** A caption preset, or "hook". */
  readonly style: string;
  readonly position?: number | null | undefined;
  readonly words?: ReadonlyArray<TimedText> | undefined;
}): Promise<string> {
  const cues = parseSrt(input.srt)
    .filter((cue) => cue.text.trim())
    .map((cue) => ({
      start: srtTimeToSeconds(cue.startTime),
      end: srtTimeToSeconds(cue.endTime),
      text: cue.text,
    }));
  const highlight = input.style === "highlight";
  const preset =
    input.style === "hook"
      ? DEFAULT_HOOK_STYLE
      : captionStyleFor(input.style, input.position ?? undefined);
  // The filter syntax gives a drive colon its own meaning, so the font folder must be relative.
  const fonts = NodePath.relative(input.directory, fontDirectory()).replaceAll("\\", "/");
  const bundled =
    highlight &&
    !fonts.includes(":") &&
    NodeFS.existsSync(NodePath.join(fontDirectory(), "T3Rubik.ttf"));
  await NodeFSP.writeFile(
    NodePath.join(input.directory, input.fileName),
    styleToAss({
      style: bundled ? { ...preset, fontFamily: CAPTION_FONT, bold: false } : preset,
      dims: input.dims,
      events: highlight ? cues.flatMap((cue) => highlightEvents(cue, input.words ?? [])) : cues,
    }),
    "utf8",
  );
  return `ass=${input.fileName}${bundled ? `:fontsdir='${fonts.replaceAll("'", "'\\''")}'` : ""}`;
}

/** Short groups of words, each redrawn once per word with the spoken one marked. */
function highlightEvents(cue: TimedText, spoken: ReadonlyArray<TimedText>) {
  const { words } = cueWords(cue, spoken);
  const groups = Math.ceil(words.length / HIGHLIGHT_WORDS);
  return Array.from({ length: groups }, (_, index) =>
    words.slice(
      Math.round((index * words.length) / groups),
      Math.round(((index + 1) * words.length) / groups),
    ),
  ).flatMap((group, index, all) => {
    const nextGroup = all[index + 1]?.[0]?.start ?? cue.end;
    return group.map((word, at) => ({
      start: index === 0 && at === 0 ? Math.min(cue.start, word.start) : word.start,
      end: group[at + 1]?.start ?? Math.max(nextGroup, word.end),
      text: group.map((item) => item.text).join(" "),
      spoken: at,
    }));
  });
}

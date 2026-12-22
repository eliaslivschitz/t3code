// oxlint-disable effecttsgo/node-builtin-import -- word times are a file beside the transcript.
import * as NodeFSP from "node:fs/promises";

import type { TimeRange, TimedText } from "./retime.ts";
import { retimeRange } from "./retime.ts";
import { secToSrt } from "./srt.ts";

const LONG_PAUSE_SECONDS = 0.5;

/** Real word times live beside an SRT: clip.mp4.srt -> clip.mp4.words.json. */
export function wordsPath(srtPath: string): string {
  return srtPath.replace(/\.srt$/iu, ".words.json");
}

export function parseWords(value: unknown): Array<TimedText> {
  const rows =
    value && typeof value === "object" ? (value as Record<string, unknown>).words : undefined;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row: unknown) => {
    if (!row || typeof row !== "object") return [];
    const { text, start, end } = row as Record<string, unknown>;
    return typeof text === "string" && typeof start === "number" && typeof end === "number"
      ? [{ text, start, end }]
      : [];
  });
}

/** Empty when this transcript came from an engine without word times. */
export async function readWords(srtPath: string): Promise<Array<TimedText>> {
  try {
    return parseWords(JSON.parse(await NodeFSP.readFile(wordsPath(srtPath), "utf8")));
  } catch {
    return [];
  }
}

export async function writeWords(srtPath: string, words: ReadonlyArray<TimedText>): Promise<void> {
  if (words.length) await NodeFSP.writeFile(wordsPath(srtPath), JSON.stringify({ words }));
}

export function retimeWords(words: ReadonlyArray<TimedText>, keep: ReadonlyArray<TimeRange>) {
  return words.flatMap((word) => {
    const mapped = retimeRange(word.start, word.end, keep);
    return mapped ? [{ text: word.text, ...mapped }] : [];
  });
}

export function srtFromWords(words: ReadonlyArray<TimedText>): string {
  const cues: Array<Array<TimedText>> = [];
  let cue: Array<TimedText> = [];
  words.forEach((word, index) => {
    cue.push(word);
    const next = words[index + 1];
    const ends =
      !next ||
      /[.?!]["”״']?$/u.test(word.text) ||
      next.start - word.end >= LONG_PAUSE_SECONDS ||
      (cue.length >= 8 && word.text.endsWith(",")) ||
      cue.length >= 16;
    if (!ends) return;
    cues.push(cue);
    cue = [];
  });
  return cues
    .map((item, index) => {
      const start = item[0]?.start ?? 0;
      const end = item.at(-1)?.end ?? start;
      return `${index + 1}\n${secToSrt(start)} --> ${secToSrt(end)}\n${item.map((word) => word.text).join(" ")}\n`;
    })
    .join("\n");
}

/**
 * The cue's words with their spoken times. A corrected cue keeps its text and takes the times;
 * once the word count differs, the cue is divided evenly.
 */
export function cueWords(cue: TimedText, words: ReadonlyArray<TimedText>) {
  const texts = cue.text.trim().split(/\s+/u);
  const spoken = words.filter((word) => {
    const middle = (word.start + word.end) / 2;
    return middle >= cue.start && middle <= cue.end;
  });
  const exact = spoken.length === texts.length;
  const step = (cue.end - cue.start) / texts.length;
  return {
    exact,
    words: texts.map((text, index) => ({
      text,
      start: spoken[index] && exact ? spoken[index].start : cue.start + index * step,
      end: spoken[index] && exact ? spoken[index].end : cue.start + (index + 1) * step,
    })),
  };
}

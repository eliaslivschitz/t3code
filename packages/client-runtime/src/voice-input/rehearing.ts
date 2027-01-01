// oxlint-disable effecttsgo/global-timers, effecttsgo/global-date -- a dictation waits for its answers here outside an Effect runtime.
/**
 * A way can ask that words which were written while they were spoken are heard once more by a
 * computer that has Hex, in stretches that are long enough for it to hear better. What it wrote
 * takes the place of those words in the draft, as long as they still stand there as they were
 * written. The studio page bundles this file too, so it must not import any runtime code.
 */
import type { SpeechReheard } from "@t3tools/contracts/speech";
import type { SpeechStepCard, SpeechStepNode, SpeechSteps } from "@t3tools/contracts/speechSteps";

/**
 * Kept on the way's `draft` card. An app or a server that does not know this reads past a setting,
 * but a card or a wire that it does not know would stop the dictation.
 */
export const REHEARING = { again: "hex", around: 0.5, wait: 2 } as const;
/** The card for it in the studio, and what a tried way tells under that. */
export const REHEARING_CARD = "again";
export type Rehearing = {
  /** Seconds that are heard before and after what a gate lets through. */
  readonly around: number;
  /** Seconds that the end of a dictation waits for the answers that are still to come. */
  readonly wait: number;
  /** What Hex's words go through, so that they get the same marks. Null when there is nothing. */
  readonly steps: SpeechSteps | null;
};
const WRITERS = new Set(["zipformer", "tinyasr", "whisper"]);
/** They take words out or write marks. After any other card, what Hex heard is no longer the same text. */
const MARKERS = new Set(["fluent", "punctuate"]);
export const isMarker = (type: string) => MARKERS.has(type);

/** The cards between the recognizer and the draft, when Hex can take that recognizer's place. */
function markersOf({ nodes, wires }: SpeechSteps) {
  const markers: SpeechStepNode[] = [];
  for (let at = "draft"; markers.length <= nodes.length;) {
    const from = wires.find((wire) => wire.to === at && wire.in === "in")?.from;
    const node = nodes.find(({ id }) => id === from);
    if (!node) return undefined;
    if (WRITERS.has(node.type)) return markers;
    if (!isMarker(node.type)) return undefined;
    markers.unshift(node);
    at = node.id;
  }
  return undefined;
}

const within = (value: unknown, most: number, usual: number) =>
  typeof value === "number" ? Math.max(0, Math.min(most, value)) : usual;

/** What a way asks about hearing its words again, or undefined when they are heard once. */
export function rehearingOf(steps: SpeechSteps | null | undefined): Rehearing | undefined {
  const params = steps?.nodes.find(({ type }) => type === "draft")?.params;
  if (!steps || params?.again !== REHEARING.again) return undefined;
  const markers = markersOf(steps);
  if (!markers) return undefined;
  const way = ["mic", "engine", ...markers.map(({ id }) => id), "draft"];
  return {
    around: within(params.around, 2, REHEARING.around),
    wait: within(params.wait, 10, REHEARING.wait),
    steps: markers.length
      ? {
          nodes: markers,
          wires: way.slice(1).map((to, i) => ({ from: way[i]!, out: "out", to, in: "in" })),
        }
      : null,
  };
}

/** Recognitions wrap Hebrew in these, and nobody can see them in a draft. */
const DIRECTIONS = /[\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;
const lettersOf = (text: string) =>
  (
    text
      .normalize("NFKD")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).join("");
/** How many letters of `a` come in `b` in the same order. */
function inOrder(a: string, b: string) {
  let row = new Uint16Array(b.length + 1);
  for (const letter of a) {
    const next = new Uint16Array(b.length + 1);
    for (let i = 0; i < b.length; i++)
      next[i + 1] = letter === b[i] ? row[i]! + 1 : Math.max(row[i + 1]!, next[i]!);
    row = next;
  }
  return row[b.length]!;
}
const DRAWN_OUT = /(\p{L})\1{4}/u;

/**
 * What Hex heard instead of `was`, or undefined when the words stay. It can drop a part of what was
 * said, go on where nothing was said or repeat itself, and then it no longer has the words that
 * were already heard. On real dictations a good answer kept at least 70% of their letters.
 */
export function reheard(was: string, heard: string): SpeechReheard | undefined {
  // Where the sound of a stretch ends, Hex can write that the sentence would go on.
  const text = heard
    .replace(DIRECTIONS, "")
    .trim()
    .replace(/\s*(?:\.{3}|…)$/u, "");
  const before = lettersOf(was);
  const after = lettersOf(text);
  if (!before || !after || text === was) return undefined;
  if (after.length > 2 * before.length + 20 || inOrder(before, after) < 0.6 * before.length)
    return undefined;
  return DRAWN_OUT.test(after) && !DRAWN_OUT.test(before) ? undefined : { was, text };
}

type Range = { readonly start: number; readonly end: number };
const literal = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&");

type Place = Range & { readonly text: string };

/**
 * Where the words that were heard again stand in a draft, and what goes there. They must be whole
 * inside what this dictation wrote and nobody changed since, `dictated`. Only the spaces between
 * them may differ: a line break was put there by the person.
 */
export function reheardPlaces(
  draft: string,
  { was, text }: SpeechReheard,
  dictated: readonly Range[],
): readonly Place[] {
  const words = was.match(/\n|\S+/gu);
  if (!words) return [];
  const places: Place[] = [];
  const search = new RegExp(words.map(literal).join("[^\\S\\n]*"), "gu");
  for (const { index, 0: found } of draft.matchAll(search)) {
    const end = index + found.length;
    const own = dictated.some((range) => range.start <= index && end <= range.end);
    const inWord = /[\p{L}\p{N}]$/u.test(draft.slice(0, index)) && /^[\p{L}\p{N}]/u.test(found);
    const goesOn = /[\p{L}\p{N}]$/u.test(found) && /^[\p{L}\p{N}]/u.test(draft.slice(end));
    if (!own || inWord || goesOn) continue;
    // Whoever dictates inside a sentence already has the mark after it.
    const marked = /^[.,!?:;]/u.test(draft.slice(end));
    places.push({ start: index, end, text: marked ? text.replace(/[.,!?:;]+$/u, "") : text });
  }
  return places;
}
/** Words that stand twice stay as they are, because nobody knows which of them were meant. */
export const onlyPlace = <P extends Place>(places: readonly P[]) =>
  places.length === 1 ? places[0] : undefined;

/** The same for a text that nobody edits. */
export const withReheard = (text: string, list: readonly SpeechReheard[] = []) =>
  list.reduce((draft, words) => {
    const place = onlyPlace(reheardPlaces(draft, words, [{ start: 0, end: draft.length }]));
    return place ? draft.slice(0, place.start) + place.text + draft.slice(place.end) : draft;
  }, text);

/** Milliseconds. A connection can hang for much longer, and all that is said meanwhile waits for it. */
const GIVE_UP = 20_000;
const LATE = "Hex did not answer in time";
/**
 * Asks what Hex hears in each stretch of words and their sound, one at a time. A stretch without a
 * good answer keeps the words it has.
 */
export function openRehearing<Stretch extends { readonly was: string }>(input: {
  readonly wait: number;
  readonly ask: (stretch: Stretch, signal: AbortSignal) => Promise<string>;
  readonly onReheard: (words: SpeechReheard) => void;
}) {
  let closed = false;
  let turn = Promise.resolve();
  let waiting = 0;
  let asked: { readonly at: number; readonly stop: AbortController } | undefined;
  /** The end of the dictation waits for this. */
  let settled: (() => void) | undefined;
  /** Why the last stretch has no answer. */
  let problem: string | undefined;
  return {
    add(stretch: Stretch) {
      // New words tell the time, because Android can hold back the timers of an app in the background.
      if (asked && Date.now() - asked.at > GIVE_UP) asked.stop.abort();
      waiting += 1;
      turn = turn.then(async () => {
        const stop = new AbortController();
        try {
          if (closed) return;
          asked = { at: Date.now(), stop };
          const heard = await input.ask(stretch, stop.signal);
          problem = undefined;
          const words = reheard(stretch.was, heard);
          if (words && !closed) input.onReheard(words);
        } catch (error) {
          // The words are good enough to go on with, so only a try tells about it.
          problem = stop.signal.aborted
            ? LATE
            : error instanceof Error
              ? error.message
              : `${error}`;
        } finally {
          asked = undefined;
          waiting -= 1;
          if (!waiting || problem !== undefined) settled?.();
        }
      });
    },
    /** Goes on once all is answered or an answer failed, and in any case after `wait` seconds. */
    async settle() {
      if (!waiting || problem !== undefined) return;
      if (input.wait > 0)
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, input.wait * 1_000);
          settled = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      if (waiting) problem ??= LATE;
    },
    /** What a tried way tells about it. `text` is what the draft holds by now. */
    card: (text?: string): SpeechStepCard => ({
      id: REHEARING_CARD,
      ...(problem === undefined ? text !== undefined && { text } : { failed: problem }),
    }),
    close: () => {
      closed = true;
      asked?.stop.abort();
    },
  };
}

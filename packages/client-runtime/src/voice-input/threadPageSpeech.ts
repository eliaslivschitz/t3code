import {
  THREAD_PAGE_ATTACHED_SPEECH_MAX_CHARS,
  THREAD_PAGE_PENDING_SPEECH_MAX_CHARS,
  type ThreadPageSpeech,
} from "@t3tools/contracts/threadPage";

/** A word of a live transcript and when it first showed up. */
export interface HeardWord {
  readonly word: string;
  readonly at: number;
}

const wordsOf = (text: string) => text.split(/\s+/).filter((word) => word !== "");

/** Keeps the time of every word the newer partial transcript still agrees on. */
export function trackHeardWords(
  heard: ReadonlyArray<HeardWord>,
  text: string,
  at: number,
): ReadonlyArray<HeardWord> {
  const words = wordsOf(text);
  let same = 0;
  while (same < words.length && heard[same]?.word === words[same]) same += 1;
  return [...heard.slice(0, same), ...words.slice(same).map((word) => ({ word, at }))];
}

// Speech said last is what the reader is acting on, so an over-long transcript loses its start.
const tail = (words: ReadonlyArray<string>, maxChars: number) => {
  const text = words.join(" ");
  return text.length <= maxChars ? text : text.slice(text.length - maxChars);
};

// A word begun just before the finger landed still belongs to the hold.
const HOLD_GRACE_MS = 400;

/**
 * Splits a transcript where the reader started holding an element. A transcript has no word
 * times, so the point comes from when things were heard: each word's first appearance in the
 * live text or, without one, the moments the microphone picked up a voice. Silence counts for
 * nothing; with neither, the reader held and spoke, so everything is the element's.
 */
export function splitThreadPageSpeech(input: {
  readonly transcript: string;
  readonly heard: ReadonlyArray<HeardWord>;
  /** Times the microphone level was that of a voice. */
  readonly voiced: ReadonlyArray<number>;
  readonly heldSince: number | undefined;
}): ThreadPageSpeech | undefined {
  const words = wordsOf(input.transcript);
  if (words.length === 0) return undefined;
  if (input.heldSince === undefined) {
    return { pending: tail(words, THREAD_PAGE_PENDING_SPEECH_MAX_CHARS) };
  }
  const heldSince = input.heldSince;
  // Live text trails the voice, which already gives its words the grace the level needs.
  const split =
    input.heard.length > 0
      ? Math.min(words.length, input.heard.filter((word) => word.at < heldSince).length)
      : input.voiced.length > 0
        ? Math.round(
            (input.voiced.filter((at) => at < heldSince - HOLD_GRACE_MS).length /
              input.voiced.length) *
              words.length,
          )
        : 0;
  const pending = words.slice(0, split);
  const attached = words.slice(split);
  return {
    ...(attached.length > 0
      ? { attached: tail(attached, THREAD_PAGE_ATTACHED_SPEECH_MAX_CHARS) }
      : {}),
    ...(pending.length > 0 ? { pending: tail(pending, THREAD_PAGE_PENDING_SPEECH_MAX_CHARS) } : {}),
  };
}

/** Speech whose interaction was not accepted, put back in front of what was said since. */
export function restoreThreadPageSpeech(speech: ThreadPageSpeech, draft: string): string {
  return [speech.pending, speech.attached, draft]
    .map((part) => part?.trim() ?? "")
    .filter((part) => part !== "")
    .join(" ");
}

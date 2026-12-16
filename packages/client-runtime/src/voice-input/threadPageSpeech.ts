import {
  THREAD_PAGE_ATTACHED_SPEECH_MAX_CHARS,
  THREAD_PAGE_PENDING_SPEECH_MAX_CHARS,
  type ThreadPageSpeech,
} from "@t3tools/contracts";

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

/**
 * Splits one recording's transcript at the moment the reader started holding an element: what
 * came before is unattached, what came after belongs to the element. The transcript carries no
 * word times, so the split point comes from when its words appeared live, or, for an engine
 * with no live text, from how far into the recording the hold began.
 */
export function splitThreadPageSpeech(input: {
  readonly transcript: string;
  readonly heard: ReadonlyArray<HeardWord>;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly heldSince: number | undefined;
}): ThreadPageSpeech | undefined {
  const words = wordsOf(input.transcript);
  if (words.length === 0) return undefined;
  if (input.heldSince === undefined) {
    return { pending: tail(words, THREAD_PAGE_PENDING_SPEECH_MAX_CHARS) };
  }
  const heldSince = input.heldSince;
  const before =
    input.heard.length > 0
      ? input.heard.filter((word) => word.at < heldSince).length / input.heard.length
      : (heldSince - input.startedAt) / Math.max(1, input.endedAt - input.startedAt);
  const split = Math.round(Math.min(1, Math.max(0, before)) * words.length);
  const pending = words.slice(0, split);
  const attached = words.slice(split);
  return {
    ...(attached.length > 0
      ? { attached: tail(attached, THREAD_PAGE_ATTACHED_SPEECH_MAX_CHARS) }
      : {}),
    ...(pending.length > 0 ? { pending: tail(pending, THREAD_PAGE_PENDING_SPEECH_MAX_CHARS) } : {}),
  };
}

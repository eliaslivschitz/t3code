import type { SpeechReheard } from "@t3tools/contracts/speech";
import { expect, it, vi } from "vite-plus/test";

import { onlyPlace, openRehearing, reheard, reheardPlaces } from "./rehearing.ts";

const was = "we meet at to thirty";
const text = "We meet at 2:30.";
const better = "We meet at two thirty.";

it.each([
  ["puts them where the words stand", `Note: ${was}`, `Note: ${text}`],
  ["does not double a mark that is there", `Note: ${was}, then`, "Note: We meet at 2:30, then"],
  ["keeps a word that the person changed", "Note: we meet at two thirty", undefined],
  ["keeps a line break that the person put there", "Note: we meet at\nto thirty", undefined],
  ["does not guess between two places", `Note: ${was} ${was}`, undefined],
  ["leaves a longer word alone", `Note: ${was}ish`, undefined],
])("%s", (_, draft, expected) => {
  const place = onlyPlace(reheardPlaces(draft, { was, text }, [{ start: 6, end: draft.length }]));
  expect(place && draft.slice(0, place.start) + place.text + draft.slice(place.end)).toBe(expected);
});

it("never takes words that the person wrote for words of the dictation", () => {
  const draft = `${was} and more`;
  const written = { start: was.length, end: draft.length };
  expect(reheardPlaces(draft, { was, text }, [written])).toEqual([]);
});

it.each([
  ["a better answer", "Tomorrow at noon we meet by the old gate…", true],
  ["an answer that lost half of it", "Tomorrow at noon", false],
  ["an answer about something else", "Thanks for watching, see you in the next video", false],
  ["an answer that repeats itself", "tomorrow at noon we meet by the old gate ".repeat(4), false],
])("judges %s", (_, heard, taken) => {
  const before = "tomorrow at noon we meat by the old gate";
  expect(reheard(before, heard)).toEqual(
    taken ? { was: before, text: "Tomorrow at noon we meet by the old gate" } : undefined,
  );
});

function setup(
  ask: (stretch: unknown, signal: AbortSignal) => Promise<string>,
  stretches = [{ was }],
) {
  const words: SpeechReheard[] = [];
  const rehearing = openRehearing({ wait: 2, ask, onReheard: (each) => words.push(each) });
  for (const stretch of stretches) rehearing.add(stretch);
  const settled = vi.fn();
  void rehearing.settle().then(settled);
  return { rehearing, words, settled };
}

it("ends a dictation at once when no computer hears its words again", async () => {
  vi.useFakeTimers();
  try {
    let calls = 0;
    const { settled, words } = setup(
      () => (calls++ ? new Promise(() => {}) : Promise.reject(new Error("offline"))),
      [{ was }, { was }],
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toHaveBeenCalledOnce();
    expect(words).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it("holds the end of a dictation for as long as it was told to, however much is still asked", async () => {
  vi.useFakeTimers();
  try {
    const first = Promise.withResolvers<string>();
    const second = Promise.withResolvers<string>();
    let calls = 0;
    const { rehearing, settled, words } = setup(
      () => (calls++ ? second.promise : first.promise),
      [{ was }, { was }],
    );
    await vi.advanceTimersByTimeAsync(1_500);
    first.resolve(better);
    await vi.advanceTimersByTimeAsync(499);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledOnce();
    // The draft may be a sent message by now.
    rehearing.close();
    second.resolve(better);
    await vi.advanceTimersByTimeAsync(0);
    expect(words).toEqual([{ was, text: better }]);
  } finally {
    vi.useRealTimers();
  }
});

it("goes on with the next words when an answer hangs", async () => {
  vi.useFakeTimers();
  try {
    let calls = 0;
    const { rehearing, words } = setup((_, signal) =>
      calls++
        ? Promise.resolve(better)
        : new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason));
          }),
    );
    await vi.advanceTimersByTimeAsync(20_001);
    rehearing.add({ was });
    await vi.advanceTimersByTimeAsync(0);
    expect(words).toEqual([{ was, text: better }]);
  } finally {
    vi.useRealTimers();
  }
});

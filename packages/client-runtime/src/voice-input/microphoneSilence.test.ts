import { expect, it } from "vite-plus/test";
import { MicrophoneSilence } from "./microphoneSilence.ts";

const RATE = 16_000;
const FRAME = 128;
type Signal = (sample: number) => number;

const digitalZero: Signal = () => 0;
const stuck: Signal = () => 0.02;
/** One 16-bit step up and down: the least that a working converter sends. */
const lowNoise: Signal = (i) => (((i * 7919) % 13) % 3) / 32_768;
const fadingTail: Signal = (i) => 1e-5 * Math.exp(-i / RATE);
const quietSpeech: Signal = (i) =>
  // Words with half a second between them, around -60 dB, over the noise of the room.
  lowNoise(i) + (i % RATE < RATE / 2 ? 0.001 * Math.sin((2 * Math.PI * 180 * i) / RATE) : 0);

/** Plays signals one after another and lists what happened and at which second. */
function play(
  parts: readonly (readonly [Signal, seconds: number])[],
  { reopenAnswered = true, pcm16 = false } = {},
) {
  const silence = new MicrophoneSilence(RATE);
  const events: string[] = [];
  let at = 0;
  for (const [signal, seconds] of parts)
    for (const end = at + seconds * RATE; at < end; at += FRAME) {
      const frame = Float32Array.from({ length: FRAME }, (_, i) => signal(at + i));
      const event = pcm16
        ? silence.hear(
            Int16Array.from(frame, (s) => Math.round(s * 32_768)),
            32_768,
          )
        : silence.hear(frame);
      if (!event) continue;
      events.push(`${event} ${Math.round(at / RATE)}`);
      if (event === "reopen" && reopenAnswered) silence.reopened();
    }
  return events;
}

it.each([
  ["digital zeros", digitalZero],
  ["a fixed value", stuck],
  ["what noise suppression leaves of zeros", fadingTail],
])("opens the microphone again once and then reports: %s", (_, signal) => {
  expect(play([[signal, 60]])).toEqual(["reopen 4", "dead 8"]);
});

it.each([
  ["very low noise", lowNoise],
  ["quiet speech", quietSpeech],
])("leaves a working microphone alone for minutes: %s", (_, signal) => {
  expect(play([[signal, 120]])).toEqual([]);
  expect(play([[signal, 40]], { pcm16: true })).toEqual([]);
});

it("only reports a signal that dies in the middle, also in 16-bit sound", () => {
  const died = [
    [quietSpeech, 20],
    [digitalZero, 20],
  ] as const;
  expect(play(died)).toEqual(["dead 35"]);
  expect(play(died, { pcm16: true })).toEqual(["dead 35"]);
});

it("takes the report back when sound returns, and does not open the microphone a second time", () => {
  expect(
    play([
      [digitalZero, 10],
      [quietSpeech, 10],
      [digitalZero, 70],
    ]),
  ).toEqual(["reopen 4", "dead 8", "back 10", "dead 80"]);
});

it("waits longer with a microphone that cuts silence off by itself", () => {
  const thinking = [
    [quietSpeech, 5],
    [digitalZero, 3],
    [quietSpeech, 5],
    [digitalZero, 55],
    [quietSpeech, 5],
  ] as const;
  expect(play(thinking)).toEqual([]);
  expect(play([...thinking, [digitalZero, 61]])).toEqual(["dead 133"]);
});

it("says nothing while the microphone is being opened again", () => {
  expect(play([[digitalZero, 60]], { reopenAnswered: false })).toEqual(["reopen 4"]);
});

it("remembers the microphone's habits when it is opened again, and waits for one that did not open", () => {
  const silence = new MicrophoneSilence(RATE);
  const second = (signal: Signal) =>
    silence.hear(Float32Array.from({ length: RATE }, (_, i) => signal(i)));
  const untilEvent = () => {
    for (let seconds = 1; seconds <= 100; seconds++) if (second(digitalZero)) return seconds;
    return null;
  };
  second(quietSpeech);
  second(digitalZero);
  second(digitalZero);
  second(quietSpeech);
  silence.reopened();
  expect(untilEvent()).toBe(60);
  // Another microphone has habits of its own.
  silence.reopened(true, true);
  expect(untilEvent()).toBe(15);
  silence.reopened(false);
  expect(untilEvent()).toBeNull();
  expect(second(quietSpeech)).toBe("back");
});

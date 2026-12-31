import { expect, it, vi } from "vite-plus/test";
import { MicrophoneSilence, RecorderSilence } from "./microphoneSilence.ts";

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

/** Looks at a recorder every 80 ms, whose sound arrives every 100 ms. */
function watch(
  silence: RecorderSilence,
  seconds: number,
  decibels: number,
  grows = true,
  from = 0,
) {
  for (let at = from * 1_000; at < (from + seconds) * 1_000; at += 80)
    silence.look(
      { durationMillis: grows ? Math.floor(at / 100) * 100 : 20_000, metering: decibels },
      at,
    );
  return silence.silent;
}

it("opens a silent recorder again once at the start, and later only tells", () => {
  const reopen = vi.fn();
  const silence = new RecorderSilence(reopen);
  expect(watch(silence, 3.9, -160)).toBe(false);
  expect(reopen).not.toHaveBeenCalled();
  expect(watch(silence, 3, -160, true, 4)).toBe(false);
  expect(reopen).toHaveBeenCalledOnce();
  expect(watch(silence, 3, -160, true, 7)).toBe(true);
  expect(watch(silence, 30, -70, true, 10)).toBe(false);
  expect(watch(silence, 90, -160, true, 40)).toBe(true);
  expect(reopen).toHaveBeenCalledOnce();
});

it("tells about a recorder that never opens again as late as about the others, and not for a low level", () => {
  const silence = new RecorderSilence();
  expect(watch(silence, 7.5, -120)).toBe(false);
  expect(watch(silence, 2, -120, true, 7.5)).toBe(true);
  expect(watch(new RecorderSilence(), 60, -110)).toBe(false);
});

it("tells about a recorder that stops growing, whatever its last level was", () => {
  const silence = new RecorderSilence();
  expect(watch(silence, 20, -40)).toBe(false);
  expect(watch(silence, 13, -40, false, 20)).toBe(false);
  expect(watch(silence, 6, -40, false, 33)).toBe(true);
  // Trying again starts the count anew.
  silence.reopened();
  expect(watch(silence, 1.9, -40, false, 39)).toBe(false);
  expect(watch(silence, 5, -40, true, 41)).toBe(false);
});

it("hears what was said between two looks of a phone in the background", () => {
  const silence = new RecorderSilence();
  for (let second = 1; second <= 90; second++) {
    // A headset that cuts silence off, looked at in a gap every time.
    const durationMillis = second * 1_000;
    silence.look(
      { durationMillis, metering: -160, lastSoundMillis: durationMillis - 300 },
      durationMillis,
    );
    expect(silence.silent).toBe(false);
  }
});

it("counts the time that passed, and not how often it looked", () => {
  const reopen = vi.fn();
  const silence = new RecorderSilence(reopen);
  silence.look({ durationMillis: 100, metering: -40 }, 0);
  // Delayed looks come all at once.
  for (let look = 0; look < 500; look++)
    silence.look({ durationMillis: 100, metering: -160 }, 1_000 + look / 10);
  expect(silence.silent).toBe(false);
  // The phone held the app back for a minute.
  silence.look({ durationMillis: 100, metering: -160 }, 61_000);
  // A call paused the recording.
  for (let at = 61_000; at < 120_000; at += 1_000)
    expect(silence.look({ durationMillis: 100, metering: -160, paused: true }, at)).toBe(false);
  silence.look({ durationMillis: 200, metering: -40 }, 121_000);
  expect(silence.silent).toBe(false);
  expect(reopen).not.toHaveBeenCalled();
});

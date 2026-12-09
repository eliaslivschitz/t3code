import { expect, it } from "vite-plus/test";
import { GEMINI_LIVE_OUTPUT_SAMPLE_RATE } from "./livePcm.ts";
import {
  LIVE_WAIT_CUE_DELAY_MS,
  LIVE_WAIT_CUE_REPEAT_MS,
  createLiveWaitCue,
  liveWaitCueFrame,
} from "./liveWaitCue.ts";

type Span = { kind: "cue" | "model"; start: number; end: number };

function overlaps(spans: readonly Span[]) {
  const cues = spans.filter((span) => span.kind === "cue");
  const models = spans.filter((span) => span.kind === "model");
  return cues.some((cue) => models.some((model) => cue.start < model.end && model.start < cue.end));
}

function harness() {
  let now = 10_000;
  let modelUntil = 0;
  const timers: { at: number; fn: () => void }[] = [];
  const played: number[] = [];
  const flushed: number[] = [];
  const spans: Span[] = [];
  const cue = createLiveWaitCue({
    now: () => now,
    modelBusyUntil: () => modelUntil,
    play: (frame) => {
      played.push(now);
      spans.push({
        kind: "cue",
        start: now,
        end: now + (1_000 * frame.pcm16.length) / frame.sampleRate,
      });
    },
    flush: () => {
      flushed.push(now);
      for (const span of spans) {
        if (span.kind === "cue" && span.end > now) span.end = now;
      }
    },
    schedule: (fn, ms) => {
      const timer = { at: now + ms, fn };
      timers.push(timer);
      return () => {
        const index = timers.indexOf(timer);
        if (index >= 0) timers.splice(index, 1);
      };
    },
  });
  return {
    cue,
    played,
    flushed,
    spans,
    now: () => now,
    setModelUntil(until: number) {
      modelUntil = until;
    },
    advance(ms: number) {
      const target = now + ms;
      for (;;) {
        let next: (typeof timers)[number] | undefined;
        for (const timer of timers) {
          if (timer.at <= target && (!next || timer.at < next.at)) next = timer;
        }
        if (!next) break;
        timers.splice(timers.indexOf(next), 1);
        now = next.at;
        next.fn();
      }
      now = target;
    },
  };
}

it("builds a quiet chime shorter than 300ms", () => {
  const frame = liveWaitCueFrame();
  const durationMs = (1_000 * frame.pcm16.length) / frame.sampleRate;
  let peak = 0;
  for (const sample of frame.pcm16) peak = Math.max(peak, Math.abs(sample));
  expect(frame.cue).toBe(true);
  expect(frame.sampleRate).toBe(GEMINI_LIVE_OUTPUT_SAMPLE_RATE);
  expect(durationMs).toBeGreaterThan(80);
  expect(durationMs).toBeLessThan(300);
  expect(peak).toBeGreaterThan(1_000);
  expect(peak).toBeLessThanOrEqual(3_600);
  expect(liveWaitCueFrame()).toBe(frame);
});

it("starts after the threshold and repeats every 2.5s", () => {
  const { cue, played, advance } = harness();
  cue.start("look");
  advance(LIVE_WAIT_CUE_DELAY_MS - 1);
  expect(played).toEqual([]);
  advance(1);
  expect(played).toEqual([10_000 + LIVE_WAIT_CUE_DELAY_MS]);
  advance(LIVE_WAIT_CUE_REPEAT_MS - 1);
  expect(played).toHaveLength(1);
  advance(1);
  expect(played).toEqual([
    10_000 + LIVE_WAIT_CUE_DELAY_MS,
    10_000 + LIVE_WAIT_CUE_DELAY_MS + LIVE_WAIT_CUE_REPEAT_MS,
  ]);
  cue.hangup();
});

it("stops when the tool response is sent", () => {
  const { cue, played, flushed, advance } = harness();
  cue.start("look");
  advance(LIVE_WAIT_CUE_DELAY_MS);
  expect(played).toHaveLength(1);
  cue.finish("look");
  expect(flushed).toEqual([10_000 + LIVE_WAIT_CUE_DELAY_MS]);
  advance(10_000);
  expect(played).toHaveLength(1);
});

it("stops on interrupt and on hang-up", () => {
  const interrupted = harness();
  interrupted.cue.start("look");
  interrupted.advance(LIVE_WAIT_CUE_DELAY_MS);
  interrupted.cue.interrupt();
  expect(interrupted.flushed).toHaveLength(1);
  interrupted.advance(10_000);
  expect(interrupted.played).toHaveLength(1);
  interrupted.cue.hangup();

  const hungUp = harness();
  hungUp.cue.start("look");
  hungUp.advance(LIVE_WAIT_CUE_DELAY_MS);
  hungUp.cue.hangup();
  expect(hungUp.flushed).toHaveLength(1);
  hungUp.advance(10_000);
  expect(hungUp.played).toHaveLength(1);
  hungUp.cue.start("again");
  hungUp.advance(10_000);
  expect(hungUp.played).toHaveLength(1);
});

it("does not play a cue before the threshold when the tool settles or the caller barges in", () => {
  const { cue, played, flushed, advance } = harness();
  cue.start("look");
  advance(LIVE_WAIT_CUE_DELAY_MS - 1);
  cue.finish("look");
  advance(10_000);
  expect(played).toEqual([]);
  expect(flushed).toEqual([]);

  cue.start("next");
  advance(100);
  cue.interrupt();
  advance(10_000);
  expect(played).toEqual([]);
  cue.hangup();
});

it("never plays a cue over model audio", () => {
  const { cue, played, spans, setModelUntil, now, advance } = harness();
  cue.start("look");
  setModelUntil(now() + 5_000);
  cue.modelAudioScheduled();
  advance(LIVE_WAIT_CUE_DELAY_MS);
  expect(played).toEqual([]);
  advance(5_000 - LIVE_WAIT_CUE_DELAY_MS - 1);
  expect(played).toEqual([]);
  advance(1);
  expect(played).toEqual([15_000]);
  spans.push({ kind: "model", start: 10_000, end: 15_000 });

  advance(40);
  const modelStart = now();
  setModelUntil(modelStart + 3_000);
  cue.modelAudioStarting();
  cue.modelAudioScheduled();
  spans.push({ kind: "model", start: modelStart, end: modelStart + 3_000 });
  advance(2_999);
  expect(played).toEqual([15_000]);
  advance(1);
  expect(played).toEqual([15_000, modelStart + 3_000]);
  expect(overlaps(spans)).toBe(false);
  cue.hangup();
});

it("plays again after playback is cleared without a barge-in", () => {
  const { cue, played, advance } = harness();
  cue.start("look");
  advance(LIVE_WAIT_CUE_DELAY_MS);
  cue.displaced();
  advance(LIVE_WAIT_CUE_REPEAT_MS);
  expect(played).toHaveLength(2);
  cue.hangup();
});

it("keeps cueing a second pending tool and can cue again after the batch settles", () => {
  const { cue, played, advance } = harness();
  cue.start("one");
  cue.start("two");
  advance(LIVE_WAIT_CUE_DELAY_MS);
  cue.finish("one");
  advance(LIVE_WAIT_CUE_REPEAT_MS);
  expect(played).toHaveLength(2);
  cue.finish("two");
  cue.start("three");
  advance(LIVE_WAIT_CUE_DELAY_MS);
  expect(played).toHaveLength(3);
  cue.hangup();
});

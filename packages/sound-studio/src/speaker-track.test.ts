import { describe, expect, it } from "vite-plus/test";
import {
  buildSpeakerTrack,
  mergeSpans,
  subtractSpans,
  summarizeSpeakers,
  type PlayableTrack,
} from "./speaker-track.ts";
import { suppressVoice } from "./split-recording.ts";
import type { SpeakerItem } from "./types.ts";

function memoryTrack(samples: Float32Array, rate = 16_000): PlayableTrack {
  return {
    id: "mem",
    rate,
    samples: samples.length,
    async read(from, to) {
      return samples.slice(Math.max(0, from), Math.min(samples.length, to));
    },
  };
}

describe("speaker-track", () => {
  it("keeps the other source during continuous overlap even with reversed reference polarity", () => {
    const owner = Float32Array.from(
      { length: 16000 },
      (_, i) => 0.45 * Math.sin((2 * Math.PI * i) / 32),
    );
    const other = owner.map((_, i) => 0.25 * Math.sin((2 * Math.PI * i) / 8));
    const mix = owner.map((v, i) => v + other[i]!);
    const separated = suppressVoice(
      mix,
      owner.map((v) => -v),
    );
    const error = separated.reduce((sum, v, i) => sum + (v - other[i]!) ** 2, 0);
    expect(Math.sqrt(error / mix.length)).toBeLessThan(0.015);
  });
  it("distinguishes rapid speaker changes from actual simultaneous speech", () => {
    const items = [
      { id: "a1", t0: 0, t1: 1, speaker: 0 },
      { id: "b", t0: 1, t1: 1.06, speaker: 1 },
      { id: "a2", t0: 1.06, t1: 2, speaker: 0 },
    ];
    for (const at of [1, 1.02, 1.06]) {
      const state = summarizeSpeakers(items, at, true);
      expect(state.parallelNow).toBe(0);
      expect(state.hasAnyOverlap).toBe(false);
      expect(state.speakers.filter((s) => s.active)).toHaveLength(1);
    }
  });
  it("merges adjacent spans and subtracts overlapping intervals", () => {
    expect(
      mergeSpans([
        { t0: 2, t1: 3 },
        { t0: 0, t1: 1.0 },
        { t0: 1.05, t1: 1.8 },
      ]),
    ).toEqual([
      { t0: 0, t1: 1.8 },
      { t0: 2, t1: 3 },
    ]);

    expect(subtractSpans([{ t0: 0, t1: 5 }], [{ t0: 1, t1: 3 }])).toEqual([
      { t0: 0, t1: 1 },
      { t0: 3, t1: 5 },
    ]);
  });

  it("reports live parallel speakers, overlap durations, and ignores heartbeat drops", () => {
    const items: SpeakerItem[] = [
      { id: "a1", t0: 0, t1: 3, speaker: 0, me: 0.8 },
      { id: "b1", t0: 2, t1: 4, speaker: 1 },
      { id: "c1", t0: 2.2, t1: 3.1, speaker: 2 },
      { id: "drop", t0: 4, t1: 4, speaker: -1, drop: true },
    ];

    const live = summarizeSpeakers(items, 2.5, true);
    expect(live.parallelNow).toBe(3);
    expect(live.hasAnyOverlap).toBe(true);
    expect(live.speakers.map((s) => s.speaker)).toEqual([0, 1, 2]);
    expect(live.speakers.every((s) => s.active && s.overlappingNow)).toBe(true);

    const s0 = live.speakers.find((s) => s.speaker === 0)!;
    expect(s0.me).toBe(0.8);
    expect(s0.totalSeconds).toBeCloseTo(3, 5);
    expect(s0.soloSeconds).toBeCloseTo(2, 5);
    expect(s0.overlapSeconds).toBeCloseTo(1, 5);
    expect(s0.soloSpans).toEqual([{ t0: 0, t1: 2 }]);

    const s2 = live.speakers.find((s) => s.speaker === 2)!;
    expect(s2.soloSeconds).toBe(0);
    expect(s2.soloSpans).toEqual([]);

    const after = summarizeSpeakers(items, 0, false);
    expect(after.parallelNow).toBe(0);
    expect(after.speakers.every((s) => !s.active && !s.overlappingNow)).toBe(true);
  });

  it("packs speaker segments with a gap and linear edge fades across partial reads", async () => {
    const rate = 1000;
    const src = new Float32Array(2000).fill(1);
    const track = buildSpeakerTrack(
      memoryTrack(src, rate),
      [
        { t0: 0.1, t1: 0.3 }, // 200 samples
        { t0: 1.0, t1: 1.2 }, // 200 samples
      ],
      "speaker:d:0:all",
      0.1, // 100-sample gap
    );

    expect(track.samples).toBe(500);
    expect(track.rate).toBe(rate);

    const full = await track.read(0, 500);
    // Edge fades start and end at 0, middle is 1, gap [200..300) is silent.
    expect(full[0]).toBe(0);
    expect(full[50]).toBe(1);
    expect(full[199]).toBe(0);
    expect(full.slice(200, 300).every((v) => v === 0)).toBe(true);
    expect(full[300]).toBe(0);
    expect(full[350]).toBe(1);
    expect(full[499]).toBe(0);

    // Partial read spanning the gap matches the full read.
    const mid = await track.read(150, 350);
    expect(mid).toEqual(full.slice(150, 350));
  });
});

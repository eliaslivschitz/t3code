import type {
  DictationPerf,
  ModelPerf,
  PerfPlace,
  PerfPower,
} from "@t3tools/client-runtime/voice-input";
import { rms } from "./dsp.ts";
import type { Store } from "./store.ts";
import { SR } from "./types.ts";

/** As loud as somebody who speaks into the device, −40 dBFS. */
const SPEECH = 0.01;
/** Every step of the histogram is a tenth longer than the last, from 0.01 ms to half an hour. */
const FIRST_MS = 0.01,
  STEP = Math.log(1.1),
  STEPS = 200;

class Runs {
  private readonly counts = new Uint32Array(STEPS);
  private runs = 0;
  private totalMs = 0;
  private partial = 0;
  private bridgeMs = 0;
  private loadMs: number | undefined;
  private readonly on: Partial<Record<PerfPlace, number>> = {};
  add({ place, ms, partial, loadMs, tripMs }: Ran) {
    this.counts[Math.min(STEPS - 1, Math.max(0, Math.round(Math.log(ms / FIRST_MS) / STEP)))]!++;
    if (tripMs !== undefined && this.runs) this.bridgeMs += Math.max(0, tripMs - ms);
    this.runs++;
    this.totalMs += ms;
    if (partial) this.partial++;
    this.on[place] = (this.on[place] ?? 0) + 1;
    this.loadMs = loadMs ?? this.loadMs;
  }
  private below(share: number) {
    let left = share * this.runs;
    const at = this.counts.findIndex((n) => (left -= n) <= 0);
    return tenth(FIRST_MS * Math.exp(at * STEP));
  }
  told(model: string): ModelPerf {
    return {
      model,
      runs: this.runs,
      totalMs: Math.round(this.totalMs),
      p50Ms: this.below(0.5),
      p95Ms: this.below(0.95),
      on: { ...this.on },
      ...(this.partial && { partial: this.partial }),
      ...(this.loadMs !== undefined && { loadMs: Math.round(this.loadMs) }),
      ...(this.bridgeMs && { bridgeMs: Math.round(this.bridgeMs) }),
    };
  }
}
const tenth = (ms: number) => Math.round(ms * 10) / 10;

/** For the dictation worker, from whoever can ask the phone. The record goes without it otherwise. */
export interface PowerMessage {
  readonly op: "power";
  readonly reading: PerfPower;
}
export interface Ran {
  readonly place: PerfPlace;
  /** In the model alone. */
  readonly ms: number;
  readonly partial?: boolean;
  readonly loadMs?: number | undefined;
  /** With the way to another process and back. */
  readonly tripMs?: number;
}
/** Counts one dictation. The moments come from its caller, on a clock that never goes back. */
export class PerfMeter {
  private readonly models = new Map<string, Runs>();
  private readonly at = Date.now();
  private readonly opened: number;
  private heardMs = 0;
  private workedMs = 0;
  private queuedMs = 0;
  /** When the microphone began. Sound that waited for the page came later than it was made. */
  private began = Infinity;
  /** In ms of sound. */
  private speech: number | undefined;
  private tentative: number | undefined;
  private final: number | undefined;
  private stopped: number | undefined;
  /** Since when somebody speaks without new text, and when they were last heard. */
  private waiting: number | undefined;
  private spoke = 0;
  private gapMs: number | undefined;
  private reading: PerfPower | undefined;
  private told = -Infinity;
  constructor(now: number) {
    this.opened = now;
  }
  sound(x: Float32Array, now: number) {
    const from = this.heardMs;
    this.heardMs += (1000 * x.length) / SR;
    this.queuedMs = Math.max(this.queuedMs, this.heardMs - this.workedMs);
    this.began = Math.min(this.began, now - this.heardMs);
    if (rms(x) < SPEECH) return;
    this.speech ??= from;
    this.waiting ??= now;
    this.spoke = now;
  }
  worked(samples: number) {
    this.workedMs += (1000 * samples) / SR;
  }
  text(add: string, tentative: string, now: number) {
    if (add || tentative) this.tentative ??= now;
    if (add) this.final ??= now;
    if (this.waiting === undefined) return;
    this.gapMs = Math.max(this.gapMs ?? 0, now - this.waiting);
    this.waiting = undefined;
  }
  stop(now: number) {
    this.stopped ??= now;
  }
  ran(model: string, run: Ran) {
    let runs = this.models.get(model);
    if (!runs) this.models.set(model, (runs = new Runs()));
    runs.add(run);
  }
  power(reading: PerfPower) {
    this.reading = reading;
  }
  /** At most one a second, for whoever looks on. */
  live(now: number) {
    if (now - this.told < 1000) return undefined;
    this.told = now;
    return this.read(now);
  }
  end(ended: NonNullable<DictationPerf["ended"]>, now: number): DictationPerf {
    const endMs = this.stopped === undefined ? null : Math.round(now - this.stopped);
    return { ...this.read(now), ended, endMs };
  }
  /** With the wait that goes on. Quiet after sound that was worked on has no text to wait for. */
  private gap(now: number) {
    if (this.waiting === undefined) return this.gapMs;
    const until = this.workedMs < this.heardMs ? now : this.spoke;
    return Math.max(this.gapMs ?? 0, until - this.waiting);
  }
  private read(now: number): DictationPerf {
    const since = (at: number | undefined) =>
        at === undefined ? null : Math.round(at - this.opened),
      { began, speech } = this,
      gap = this.gap(now);
    return {
      v: 1,
      at: this.at,
      audioMs: Math.round(this.heardMs),
      soundMs: this.heardMs ? since(began) : null,
      speechMs: speech === undefined ? null : since(began + speech),
      tentativeMs: since(this.tentative),
      finalMs: since(this.final),
      gapMs: gap === undefined ? null : Math.round(gap),
      endMs: null,
      queuedMs: Math.round(this.queuedMs),
      models: [...this.models]
        .map(([model, runs]) => runs.told(model))
        .toSorted((a, b) => b.totalMs - a.totalMs),
      ...(this.reading && { power: this.reading }),
    };
  }
}

/** The dictation page and the studio open the same store, so what one keeps the other shows. */
const KEY = "dictation-perf",
  MOST = 50;
export const keepPerf = (store: Store, perf: DictationPerf) =>
  store.update<readonly DictationPerf[]>(KEY, (was = []) => [...was, perf].slice(-MOST));
/** The last one first. */
export const keptPerf = async (store: Store) =>
  ((await store.get<readonly DictationPerf[]>(KEY)) ?? []).toReversed();
export const clearPerf = (store: Store) => store.set(KEY, []);

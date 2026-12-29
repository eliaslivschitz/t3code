import { num } from "./kit.ts";
import { SR, type NodeContext } from "./types.ts";

const dB = (ratio: number) => 10 * Math.log10(ratio);
/** Long enough to hold a breath between words, short enough to notice that a fan went on. */
const FLOOR_BLOCKS = 8,
  FLOOR_BLOCK = 0.3;
/** Noise swings around its own lowest moment by about this much. */
const FLOOR_BIAS = 1.5;
/** A frame this far above the noise holds a voice, or something as loud as one. */
const LOUD = 4;
/** The loudest syllables stand this many dB above the average of the speech. */
const CREST = 10;
/** Leaving takes this many more dB than entering, so a level near the limit does not flap. */
const HYSTERESIS = 4;
const DWELL = 2;
/** Closed lips inside a word are quiet for less than this. */
const PAUSE = 0.1;
/** Somebody who never pauses is switched in the middle after this long. */
const PATIENCE = 3;
const FADE = 0.064;
/** The model comes back with what it remembers, and hears this much of what it missed first. */
const WARM = 0.25;

/**
 * Whether a cleaning model is worth running, from the microphone alone and before the model runs.
 * Only noise that stays between the words counts: a held vowel looks like a gust, so looking for
 * gusts ran the model on clear speech.
 */
export class WhenNoisy {
  /** How much of the model's sound to use, from 0 to 1. A straight fade: both hold the same voice. */
  wet = 0;
  private readonly c: NodeContext;
  private readonly hop: number;
  private readonly hz: number;
  private readonly rate: number;
  private readonly below: number;
  private readonly past: Float32Array[] = [];
  private level = 0;
  private readonly floors: number[] = [];
  private lowest = Infinity;
  private speech = 0;
  /** How much of the noise is under 500 Hz. */
  private deep = 0;
  private snr = Infinity;
  private noisy = false;
  private frame = 0;
  private since = 0;
  private wanted = 0;
  private quiet = 0;
  private from = -1;
  private told = 0;

  /** `hz` is the width of one bin of the spectra. */
  constructor(c: NodeContext, hop: number, hz: number) {
    this.c = c;
    this.hop = hop;
    this.hz = hz;
    this.rate = SR / hop;
    this.below = num(c, "below", 8);
  }
  /** Call for every item that comes in, before its frames. */
  input(t: number) {
    if (this.from < 0) this.from = t;
  }
  /** The spectra that the model has to hear now: none, this one, or also what led up to it. */
  push(spec: Float32Array): readonly Float32Array[] {
    const was = this.wet > 0;
    this.listen(spec);
    this.wet = Math.min(1, Math.max(0, this.wet + (this.noisy ? 1 : -1) / (FADE * this.rate)));
    const on = this.wet > 0;
    this.past.push(spec);
    if (this.past.length > WARM * this.rate) this.past.shift();
    if (on !== was || this.frame - this.told >= this.rate / 2) this.tell(was);
    this.frame++;
    return !on ? [] : was ? [spec] : [...this.past];
  }
  end() {
    this.tell(this.wet > 0);
  }

  private listen(spec: Float32Array) {
    let low = 0,
      voice = 0;
    for (let k = 1; k * this.hz <= 4000; k++) {
      const p = spec[2 * k]! ** 2 + spec[2 * k + 1]! ** 2;
      if (k * this.hz < 500) low += p;
      else voice += p;
    }
    this.level += (voice - this.level) * (this.frame ? this.ease(0.03) : 1);
    this.lowest = Math.min(this.lowest, this.level);
    if (this.frame % Math.round(FLOOR_BLOCK * this.rate) === 0) {
      this.floors.push(this.lowest);
      if (this.floors.length > FLOOR_BLOCKS) this.floors.shift();
      this.lowest = this.level;
    }
    const floor = Math.max(1e-7, FLOOR_BIAS * Math.min(this.lowest, ...this.floors)),
      loud = this.level > floor * LOUD;
    // Until a voice is heard there is nothing to compare the noise with.
    if (loud) this.speech = Math.max(this.level, this.speech * (1 - this.ease(3)));
    else this.deep += (low / Math.max(1e-7, low + voice) - this.deep) * this.ease(0.3);
    this.quiet = loud ? 0 : this.quiet + 1;
    this.snr = this.speech ? dB(this.speech / floor) - CREST : Infinity;
    this.decide();
  }
  /** The part of the way to go in one frame, to get most of it done in so many seconds. */
  private ease(seconds: number) {
    return 1 - Math.exp(-1 / (seconds * this.rate));
  }
  private decide() {
    const want = this.snr < this.below + (this.noisy ? HYSTERESIS : 0);
    if (want === this.noisy) {
      this.wanted = 0;
      return;
    }
    this.wanted++;
    if (
      this.frame - this.since < DWELL * this.rate ||
      (this.quiet < PAUSE * this.rate && this.wanted < PATIENCE * this.rate)
    )
      return;
    this.noisy = want;
    this.since = this.frame;
    this.wanted = 0;
  }
  /** What a trial shows for the card: how long the model ran, and what for. No port carries it. */
  private tell(on: boolean) {
    const n = (this.frame - this.told) * this.hop,
      t = this.from + this.told * this.hop;
    this.told = this.frame;
    if (n <= 0) return;
    const v = 1 / (1 + 10 ** (this.snr / 10));
    this.c.emit("ran", "gate", { t, n, v, on });
    if (!on) return;
    const label = this.deep > 0.8 ? "רעש נמוך או רוח" : "רעש קבוע";
    this.c.emit("why", "events", { t0: t / SR, t1: (t + n) / SR, label, p: v });
  }
}

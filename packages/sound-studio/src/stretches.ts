import type { AudioItem, TextItem } from "@t3tools/sound-studio/chain";

const SR = 16_000;
/** Seconds. In one short phrase Hex hears hardly better, and past this length it gains nothing more. */
const ENOUGH = 20;
/** Nobody pauses for so long, so the end of any phrase will do. */
const PLENTY = 30;
/** Another phrase would not fit in the minute that a computer takes. */
const MOST = 45;
const LIMIT = 58;
const PAUSE = 0.6;
/** The recognizer tells the first words of a phrase only after it heard this much of it. */
const LAG = 1.2;
/** Whoever thinks for this long sees the words so far get better meanwhile. */
const THINKING = 5;
const WORTH = 8;
/** Sound around the words: a recognizer dates a word by its middle or later, and never exactly. */
const LEAD = 2;
const TAIL = 0.5;
/** Fewer words give Hex nothing to go by, and whoever says "yes, thanks" should not wait. */
const FEWEST = 3;

export type SoundStretch = { readonly was: string; readonly sound: Float32Array<ArrayBuffer> };

/** Cuts what was written while it was spoken into stretches that can be heard once more. */
export class Stretches {
  private sound: Float32Array[] = [];
  /** The samples that are kept. */
  private from = 0;
  private until = 0;
  /** Where the stretch before ended. */
  private cut = 0;
  private phrases: TextItem[] = [];

  hear({ t, x }: AudioItem) {
    if (t > this.until) this.keep(new Float32Array(t - this.until));
    // After a step failed, sound it already had comes by a second time.
    this.keep(x.subarray(Math.max(0, this.until - t)));
  }
  private keep(x: Float32Array) {
    if (x.length) this.sound.push(x);
    this.until += x.length;
  }
  write(phrase: TextItem) {
    this.phrases.push(phrase);
  }

  /** `heard` and `openFrom` are in seconds: all the sound so far, and where unfinished words begin. */
  take(heard: number, openFrom: number | undefined, last: boolean): readonly SoundStretch[] {
    const out: SoundStretch[] = [];
    for (let count; (count = this.count(heard, openFrom, last));) {
      const { t0 } = this.phrases[0]!,
        { t1 } = this.phrases[count - 1]!,
        next = this.phrases[count]?.t0 ?? openFrom ?? heard,
        tail = last && count === this.phrases.length ? LEAD : Math.min(TAIL, (next - t1) / 2),
        to = Math.round((t1 + Math.max(0, tail)) * SR);
      // What a gate lets through comes after the words that were heard in it.
      if (!last && to > this.until) break;
      const from = Math.max(this.cut, Math.round((t0 - LEAD) * SR), to - LIMIT * SR),
        was = this.phrases
          .splice(0, count)
          .map(({ text }) => text.trim())
          .join(" ");
      if ((was.match(/[\p{L}\p{N}]+/gu)?.length ?? 0) >= FEWEST)
        out.push({ was, sound: this.between(from, to) });
      this.cut = to;
    }
    const oldest = this.phrases[0]?.t0 ?? openFrom ?? heard;
    this.forget(Math.max(this.cut, Math.round((oldest - LEAD) * SR)));
    return out;
  }
  /** How many of the phrases make a stretch now. */
  private count(heard: number, openFrom: number | undefined, last: boolean) {
    const { phrases } = this,
      start = phrases[0] && Math.max(this.cut / SR, phrases[0].t0 - LEAD);
    for (const [i, { t1 }] of start === undefined ? [] : phrases.entries()) {
      const next = phrases[i + 1],
        after = next?.t0 ?? openFrom,
        pause = (after ?? heard) - t1,
        long = t1 - start!;
      if (
        (next && next.t1 - start! > MOST) ||
        long >= PLENTY ||
        (long >= ENOUGH && pause >= (after === undefined ? LAG : PAUSE)) ||
        (long >= WORTH && after === undefined && pause >= THINKING)
      )
        return i + 1;
    }
    return last ? phrases.length : 0;
  }
  private between(from: number, to: number) {
    const end = Math.min(to, this.until),
      out = new Float32Array(Math.max(0, end - from));
    let at = this.from;
    for (const part of this.sound) {
      const start = Math.max(from, at),
        stop = Math.min(end, at + part.length);
      if (start < stop) out.set(part.subarray(start - at, stop - at), start - from);
      at += part.length;
    }
    return out;
  }
  private forget(before: number) {
    while (this.sound.length && this.from + this.sound[0]!.length <= before)
      this.from += this.sound.shift()!.length;
  }
}

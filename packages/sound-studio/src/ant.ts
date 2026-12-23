import { concat, resample } from "./dsp.ts";
import { audio, AudioOut, Held, num, str } from "./kit.ts";
import { SR, type CreateProcessor } from "./types.ts";

/** Clear works on whole passages, so it gets them with a second of context on both sides. */
export const clear: CreateProcessor = (c) => {
  const LONG = Math.round(num(c, "piece", 10)) * SR,
    SIDE = SR,
    strength = num(c, "strength", 1),
    held = new Held(),
    out = new AudioOut(c);
  let before: Float32Array = new Float32Array(0);
  const work = async (n: number) => {
    const ahead = Math.min(SIDE, held.length - n),
      x = held.peek(n + ahead),
      whole = concat([before, x]),
      { samples, rate } = await c.tool("clear", whole, { strength }).then((r) => ({
        samples: r.out!.data as Float32Array,
        rate: (r.rate!.data as Float32Array)[0]!,
      })),
      clean = rate === SR ? samples : resample(samples, rate, SR);
    out.push(clean.slice(before.length, before.length + n));
    before = x.slice(Math.max(0, n - SIDE), n);
    held.take(n);
  };
  return {
    async push(_, item) {
      out.input(audio(item));
      held.push(audio(item));
      while (held.length >= LONG + SIDE) await work(LONG);
    },
    async flush() {
      if (held.length) await work(held.length);
      out.end();
    },
  };
};

/** Finds "um" and "uh". Pieces overlap by two seconds, and each filler counts where it began. */
export const uhm: CreateProcessor = (c) => {
  const LONG = 12 * SR,
    OVERLAP = 2 * SR,
    held = new Held(),
    bias = str(c, "bias", "balanced");
  let told = 0;
  const work = async (n: number, last: boolean) => {
    const from = held.t / SR,
      r = (await c.tool("uhm", held.peek(n), { bias })).fillers!.data as Float32Array,
      until = last ? Infinity : from + (n - OVERLAP) / SR;
    for (let i = 0; i + 2 < r.length; i += 3) {
      const t0 = from + r[i]!,
        t1 = from + r[i + 1]!;
      if (t0 < told || t0 >= until) continue;
      told = t1;
      c.emit("out", "events", { t0, t1, label: "היסוס", p: r[i + 2]! });
    }
    held.take(last ? n : n - OVERLAP);
  };
  return {
    async push(_, item) {
      held.push(audio(item));
      while (held.length >= LONG) await work(LONG, false);
    },
    async flush() {
      if (held.length >= SR / 2) await work(held.length, true);
    },
  };
};

/** Who hears a conversation as a whole, so it answers once, when the recording ends. */
export const who: CreateProcessor = (c) => {
  const MOST = 20 * 60 * SR,
    held = new Held();
  let full = false;
  return {
    push(_, item) {
      if (held.length < MOST) held.push(audio(item));
      else if (!full) {
        full = true;
        c.note("Who מקבל עד 20 דקות. ההמשך לא נכנס אליו.");
      }
    },
    async flush() {
      if (held.length < SR) return;
      const from = held.t / SR,
        r = (await c.tool("who", held.take(held.length))).turns!.data as Float32Array;
      for (let i = 0; i + 2 < r.length; i += 3)
        c.emit("out", "speakers", {
          id: String(i / 3),
          t0: from + r[i + 1]!,
          t1: from + r[i + 2]!,
          speaker: r[i]!,
        });
    },
  };
};

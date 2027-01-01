import { concat, dot, Fbank, FFT, Framer, meanUnit, OverlapAdd, peak, rms, unit } from "./dsp.ts";
import {
  f32,
  i64,
  SR,
  type CreateProcessor,
  type EventItem,
  type GateItem,
  type Processor,
  type SpeakerItem,
  type Tensor,
  type TextItem,
  type Word,
} from "./types.ts";
import { audio, AudioOut, BLOCK, embedding, Held, num, Speech, str, voiceVector } from "./kit.ts";
import { WhenNoisy } from "./denoise-when.ts";
import { dpdfnet, noise, pitch, zipenhancer } from "./sound.ts";
import { clear, uhm, who } from "./ant.ts";
import { ear, keyword, language, sounds, turn } from "./hear.ts";
import {
  beginsWithMark,
  type Phrase,
  piecesOf,
  punctuated,
  type Piece,
  written,
} from "./punctuation.ts";
import { speak } from "./speak.ts";
import { tinyasr } from "./tinyasr.ts";
import { logChance, spells, sureOf, translate, whisper } from "./words.ts";

const gtcrn: CreateProcessor = (c) => {
  const N = 512,
    HOP = 256,
    fft = new FFT(N),
    win = Float32Array.from({ length: N }, (_, i) =>
      Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)),
    ),
    frames = new Framer(N, HOP, HOP),
    ola = new OverlapAdd(N, HOP),
    out = new AudioOut(c, HOP),
    re = new Float64Array(N),
    im = new Float64Array(N),
    strength = num(c, "strength", 1),
    when = c.params.when === "noisy" ? new WhenNoisy(c, HOP, SR / N) : undefined;
  let first = true,
    mix = strength;
  const enhance = async (spec: Float32Array) => {
    const r = await c.run(
      "gtcrn",
      { mix: f32(spec, [1, 257, 1, 2]) },
      {
        carry: {
          conv_cache_out: "conv_cache",
          tra_cache_out: "tra_cache",
          inter_cache_out: "inter_cache",
        },
        reset: first,
      },
    );
    first = false;
    return r.enh!.data as Float32Array;
  };
  const step = async (frame: Float32Array) => {
    for (let i = 0; i < N; i++) {
      re[i] = frame[i]! * win[i]!;
      im[i] = 0;
    }
    fft.run(re, im);
    const spec = new Float32Array(514);
    for (let k = 0; k < 257; k++) {
      spec[2 * k] = re[k]!;
      spec[2 * k + 1] = im[k]!;
    }
    const heard = when?.push(spec) ?? [spec];
    let e: Float32Array = spec;
    for (const s of heard) e = await enhance(s);
    if (c.params.adaptive === true && heard.length) {
      // Estimate the noise from what GTCRN removed. Attack faster than release.
      let removed = 0,
        total = 0;
      for (let i = 0; i < spec.length; i++) {
        removed += (spec[i]! - e[i]!) ** 2;
        total += spec[i]! ** 2;
      }
      const target = strength * Math.min(1, 0.25 + (3 * removed) / Math.max(1e-8, total));
      mix += (target - mix) * (target > mix ? 0.4 : 0.04);
    }
    const part = mix * (when?.wet ?? 1);
    for (let k = 0; k < N; k++) {
      const m = k <= 256 ? k : N - k;
      re[k] = e[2 * m]! * part + spec[2 * m]! * (1 - part);
      im[k] = (e[2 * m + 1]! * part + spec[2 * m + 1]! * (1 - part)) * (k <= 256 ? 1 : -1);
    }
    fft.run(re, im, true);
    out.push(ola.push(re.map((v, i) => (v / N) * win[i]!)));
  };
  return {
    async push(_, item) {
      out.input(audio(item));
      when?.input(audio(item).t);
      for (const f of frames.push(audio(item).x)) await step(f);
    },
    async flush() {
      for (const f of frames.push(new Float32Array(N))) await step(f);
      out.end();
      when?.end();
    },
  };
};

/** The loudest stretch of the saved voice, repeated when it is too short. */
export function loudest(x: Float32Array, seconds = 3) {
  const w = seconds * SR;
  if (x.length <= w) return Float32Array.from({ length: w }, (_, i) => x[i % x.length] ?? 0);
  let best = 0,
    top = -1;
  for (let a = 0; a + w <= x.length; a += 1600) {
    const e = rms(x, a, a + w);
    if (e > top) {
      top = e;
      best = a;
    }
  }
  return x.slice(best, best + w);
}

const isolate: CreateProcessor = async (c) => {
  if (c.voice.length < SR) throw new Error("קודם שומרים את הקול שלך");
  const N = 512,
    HOP = 128,
    K = 10,
    S = (K - 1) * HOP + N;
  const lead = loudest(c.voice);
  const enrolled = await c.run("iso-enroll", { enroll: f32(lead, [1, 48000]) });
  const fixed: Record<string, Tensor> = {};
  for (const k of ["enroll_n", "k", "v"]) fixed[k] = enrolled[k]!;
  const frames = new Framer(S, K * HOP, N / 2),
    ola = new OverlapAdd(
      N,
      HOP,
      Float32Array.from(
        { length: N },
        (_, i) => (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)) ** 2,
      ),
    ),
    quiet = new Residue(num(c, "residue", 0.1)),
    // The model locks onto whoever speaks first, so the saved voice always goes first and is cut off.
    out = new AudioOut(c, lead.length + N / 2);
  let first = true,
    skip = lead.length + N / 2;
  const step = async (wav: Float32Array) => {
    const r = await c.run(
      "iso-chunk",
      { wav: f32(wav, [1, S]), ...fixed },
      {
        carry: { h_out: "h", c_out: "c" },
        reset: first,
      },
    );
    first = false;
    const fr = r.frames!.data as Float32Array;
    for (let j = 0; j < K; j++) {
      const x = ola.push(fr.subarray(j * N, (j + 1) * N));
      if (skip > 0) {
        skip -= x.length;
        out.push(x);
      } else for (const y of quiet.push(x)) out.push(y);
    }
  };
  for (const f of frames.push(lead)) await step(f);
  return {
    async push(_, item) {
      out.input(audio(item));
      for (const f of frames.push(audio(item).x)) await step(f);
    },
    async flush() {
      for (const f of frames.push(new Float32Array(S + K * HOP))) await step(f);
      for (const y of quiet.end()) out.push(y);
      out.end();
    },
  };
};

/** Silences what is left of other voices: tenths far below the wanted voice's own level. */
class Residue {
  private readonly ratio: number;
  private held: { x: Float32Array; level: number }[] = [];
  private parts: Float32Array[] = [];
  private size = 0;
  private loud = 0;
  private open = false;
  constructor(ratio: number) {
    this.ratio = ratio;
  }
  *push(x: Float32Array): Generator<Float32Array> {
    this.parts.push(x);
    this.size += x.length;
    if (this.size < 1600) return;
    const block = concat(this.parts);
    this.parts = [];
    this.size = 0;
    const level = rms(block);
    this.loud = Math.max(level, this.loud * 0.998);
    this.held.push({ x: block, level });
    if (this.held.length > 4) yield this.release();
  }
  *end(): Generator<Float32Array> {
    if (this.size) this.held.push({ x: concat(this.parts), level: 0 });
    while (this.held.length) yield this.release();
  }
  private past: number[] = [];
  private release() {
    const { x, level } = this.held.shift()!;
    const near = [...this.past, level, ...this.held.slice(0, 2).map((h) => h.level)];
    this.past = [...this.past, level].slice(-2);
    const open = near.some((v) => v >= this.loud * this.ratio && v > 1e-4),
      was = this.open;
    this.open = open;
    if (open && was) return x;
    if (!open && !was) return new Float32Array(x.length);
    return x.map((v, i) => {
      const f = Math.min(1, i / 160);
      return v * (open ? f : 1 - f);
    });
  }
}

const highpass: CreateProcessor = (c) => {
  // Two RBJ biquads: cut the rumble below, and optionally the hiss above.
  const biquad = (type: "high" | "low", freq: number) => {
    const w = (2 * Math.PI * freq) / SR,
      cos = Math.cos(w),
      a = Math.sin(w) / Math.SQRT2,
      k = type === "high" ? 1 + cos : 1 - cos,
      b0 = k / 2,
      b1 = type === "high" ? -k : k,
      n = 1 + a;
    let x1 = 0,
      x2 = 0,
      y1 = 0,
      y2 = 0;
    return (x: number) => {
      const y = (b0 * x + b1 * x1 + b0 * x2 + 2 * cos * y1 - (1 - a) * y2) / n;
      x2 = x1;
      x1 = x;
      y2 = y1;
      return (y1 = y);
    };
  };
  const low = num(c, "low", 90),
    high = num(c, "high", 7800),
    hp = biquad("high", low),
    lp = high < 7700 ? biquad("low", high) : (v: number) => v;
  return {
    push(_, item) {
      const { t, x } = audio(item);
      c.emit("out", "audio", { t, x: x.map((v) => lp(hp(v))) });
    },
  };
};

const gain: CreateProcessor = (c) => {
  const auto = c.params.auto !== false,
    target = 0.08,
    fixed = 10 ** (num(c, "db", 0) / 20);
  let g = 1,
    loud = 0;
  return {
    push(_, item) {
      const { t, x } = audio(item);
      let next = fixed;
      if (auto) {
        const level = rms(x);
        loud = level > loud ? loud * 0.7 + level * 0.3 : loud * 0.995;
        next = loud > 1e-3 ? Math.min(12, Math.max(0.2, target / loud)) : g;
      }
      const from = g;
      g = auto ? from + (next - from) * 0.25 : next;
      const top = peak(x) * Math.max(from, g),
        limit = top > 0.98 ? 0.98 / top : 1;
      c.emit("out", "audio", {
        t,
        x: x.map((v, i) => v * (from + ((g - from) * i) / x.length) * limit),
      });
    },
  };
};

const mix: CreateProcessor = (c) => {
  const a = new Held(),
    b = new Held(),
    ga = num(c, "a", 1),
    gb = num(c, "b", 1);
  const move = (last: boolean) => {
    const from = a.t >= 0 && b.t >= 0 ? Math.min(a.t, b.t) : last ? Math.max(a.t, b.t) : -1;
    if (from < 0) return;
    for (;;) {
      const t = Math.min(a.length ? a.t : Infinity, b.length ? b.t : Infinity);
      if (!Number.isFinite(t)) return;
      const until = last ? Math.max(a.end, b.end) : Math.min(a.end, b.end),
        n = Math.min(until - t, 1600);
      if (n <= 0) return;
      const x = new Float32Array(n);
      for (const [h, g] of [
        [a, ga],
        [b, gb],
      ] as const) {
        const at = h.t - t;
        if (!h.length || at >= n) continue;
        const part = h.take(n - at);
        for (let i = 0; i < part.length; i++) x[at + i]! += part[i]! * g;
      }
      const top = peak(x);
      c.emit("out", "audio", { t, x: top > 1 ? x.map((v) => v / top) : x });
    }
  };
  return {
    push(port, item) {
      (port === "b" ? b : a).push(audio(item));
      move(false);
    },
    flush: () => move(true),
  };
};

/** Lets audio through only where the gate says yes. */
const gateAudio: CreateProcessor = (c) => {
  const held = new Held(),
    spans: GateItem[] = [],
    invert = c.params.invert === true,
    before = Math.round(num(c, "before", 1) * SR);
  let until = -1,
    open = false;
  const move = (last: boolean) => {
    const limit = last ? held.end : Math.min(held.end, until - before);
    while (held.length && held.t < limit) {
      const n = Math.min(1600, limit - held.t),
        t = held.t,
        x = held.take(n);
      while (spans.length && spans[0]!.t + spans[0]!.n + before <= t) spans.shift();
      const yes =
        spans.some((s) => s.on && s.t < t + n + before && s.t + s.n + before > t) !== invert;
      const was = open;
      open = yes;
      c.emit("out", "audio", {
        t,
        gateOpen: yes,
        x:
          yes && was
            ? x
            : !yes && (!was || before === 0)
              ? new Float32Array(n)
              : x.map((v, i) => v * (yes ? Math.min(1, i / 160) : Math.max(0, 1 - i / 160))),
      });
    }
  };
  return {
    push(port, item) {
      if (port === "gate") {
        const g = item as GateItem;
        spans.push(g);
        until = Math.max(until, g.t + g.n);
      } else held.push(audio(item));
      move(false);
    },
    flush: () => move(true),
  };
};

/** Both gates open, or either. */
const logic: CreateProcessor = (c) => {
  const seen: { a: GateItem[]; b: GateItem[] } = { a: [], b: [] },
    either = c.params.mode === "or";
  let t = -1;
  const endOf = (l: GateItem[]) => (l.length ? l.at(-1)!.t + l.at(-1)!.n : -1);
  const at = (l: GateItem[], p: number) => l.find((g) => g.t <= p && p < g.t + g.n);
  return {
    push(port, item) {
      const g = item as GateItem;
      (port === "b" ? seen.b : seen.a).push(g);
      if (t < 0) t = g.t;
      const until = Math.min(endOf(seen.a), endOf(seen.b));
      for (; t + 1600 <= until; t += 1600) {
        const a = at(seen.a, t),
          b = at(seen.b, t),
          x = a?.v ?? 0,
          y = b?.v ?? 0;
        c.emit("out", "gate", {
          t,
          n: 1600,
          inputs: (a?.on ? "1" : "0") + (b?.on ? "1" : "0"),
          v: either ? Math.max(x, y) : Math.min(x, y),
          on: either ? Boolean(a?.on || b?.on) : Boolean(a?.on && b?.on),
        });
      }
      for (const l of [seen.a, seen.b]) while (l.length && l[0]!.t + l[0]!.n < t) l.shift();
    },
  };
};

const vad: CreateProcessor = (c) => {
  const speech = new Speech(c),
    level = num(c, "level", 0.5),
    hang = Math.round((num(c, "hang", 0.4) * SR) / 512);
  let t = -1,
    left = 0;
  return {
    async push(_, item) {
      if (t < 0) t = audio(item).t;
      for await (const { v } of speech.push(audio(item).x)) {
        left = v >= level ? hang : v < level - 0.15 ? left - 1 : left;
        c.emit("out", "gate", { t, n: 512, v, on: left > 0 });
        t += 512;
      }
    },
  };
};

/** Is this the saved voice? Half-second blocks, judged on the last few that held speech. */
const voiceprint: CreateProcessor = async (c) => {
  const model = str(c, "model", "spk-base"),
    me = await voiceVector(c, model);
  if (!me) throw new Error("קודם שומרים את הקול שלך");
  const profile = c.params.verify === true ? c.profile : undefined;
  const reference = profile ? await profile.reference(model, me) : me;
  const frames = new Framer(BLOCK, BLOCK),
    threshold = num(c, "threshold", 0.45),
    span = Math.max(1, Math.round(num(c, "span", 1.5) * 2));
  let t = -1,
    total = 0,
    loud = 0,
    quiet = 0,
    recent: Float32Array[] = [];
  // Keep inference on the same fixed 500 ms input. For the optional continuous
  // mode, wait for one neighbour before deciding on a weak syllable. The longer
  // match alone must not carry a different speaker through a change of turn.
  const continuous = c.params.continuous === true && c.params.verify !== true;
  let unsupported = 0;
  let pending: { t: number; vector: Float32Array } | undefined;
  const decide = (next?: Float32Array) => {
    if (!pending) return;
    const { t: at, vector } = pending;
    pending = undefined;
    const pair = next ? [vector, next] : [vector];
    const context = next ? [...recent, next].slice(-Math.max(2, span)) : recent;
    const similarity = dot(vector, me);
    const supported =
      similarity >= threshold ||
      (similarity >= threshold * 0.2 && dot(meanUnit(pair), me) >= threshold * 0.6);
    // A sustained change of speaker must not mask the start of the next turn.
    // Keep the context across isolated weak syllables in wind.
    unsupported = supported ? 0 : unsupported + 1;
    if (unsupported >= 3) recent = [];
    const v = supported ? Math.max(0, dot(meanUnit(context), reference)) : 0;
    c.emit("out", "gate", {
      t: at,
      n: BLOCK,
      v,
      on: v >= threshold,
      ...(!supported && { veto: similarity }),
    });
  };
  const processor: Processor = {
    async push(_, item) {
      if (t < 0) t = audio(item).t;
      total += audio(item).x.length;
      for (const x of frames.push(audio(item).x)) {
        const level = rms(x);
        loud = Math.max(level, loud * 0.99);
        let v = 0,
          veto: "quiet" | number | undefined;
        if (level > 0.002 && level >= loud * 0.12) {
          const current = await embedding(c, model, x);
          if (continuous) decide(current);
          recent = [...recent, current].slice(-span);
          if (continuous) {
            pending = { t, vector: current };
            t += BLOCK;
            quiet = 0;
            continue;
          }
          const similarity = dot(current, me);
          v = Math.max(0, dot(meanUnit(recent), reference));
          if (c.params.verify === true && similarity < threshold * 0.8) {
            veto = similarity;
            v = 0;
            recent = [];
          }
          profile?.observe(
            model,
            current,
            similarity,
            v >= threshold && similarity >= threshold && peak(x) < 0.995 ? t : undefined,
          );
          quiet = 0;
        } else {
          decide();
          veto = "quiet";
          if (++quiet > 1) {
            recent = [];
            unsupported = 0;
          }
        }
        c.emit("out", "gate", {
          t,
          n: BLOCK,
          v,
          on: v >= threshold,
          ...(veto !== undefined && { veto }),
        });
        t += BLOCK;
      }
    },
    async flush() {
      const tail = total % BLOCK;
      if ((c.params.verify === true || continuous) && tail >= BLOCK / 2)
        await processor.push("in", { t, x: new Float32Array(BLOCK - tail) });
      decide();
    },
  };
  return processor;
};

const SEG = 160_000,
  SETS = [[], [0], [1], [2], [0, 1], [0, 2], [1, 2]] as const;
interface Voice {
  readonly sum: Float32Array;
  weight: number;
  me: number | undefined;
}
/**
 * A 10 s window moves one second at a time. Inside it the segmentation model separates up to three
 * voices, overlaps included; half-second embeddings, computed once each, tie those to known people.
 */
const diarize: CreateProcessor = async (c) => {
  const model = str(c, "model", "spk-base"),
    same = num(c, "same", 0.4),
    most = num(c, "most", 8),
    me = await voiceVector(c, model),
    // A finished recording can use more right context without delaying live feedback.
    HOP = c.overlap ? 5 * SR : SR,
    voices: Voice[] = [],
    blocks = new Map<number, Float32Array | null>();
  let base = -1,
    total = 0,
    done = 0,
    count = 0,
    loud = 0,
    ring = new Float32Array(SEG);
  const open: (SpeakerItem | undefined)[] = [];
  const step = async (fresh: number, last: boolean) => {
    // ring holds [total - SEG, total)
    const start = total - SEG,
      out = Object.values(await c.run("seg", { input_values: f32(ring.slice(), [1, 1, SEG]) }))[0]!,
      F = out.dims[1]!,
      p = out.data as Float32Array,
      on = [new Uint8Array(F), new Uint8Array(F), new Uint8Array(F)];
    for (let f = 0; f < F; f++) {
      let best = 0;
      for (let k = 1; k < 7; k++) if (p[f * 7 + k]! > p[f * 7 + best]!) best = k;
      for (const s of SETS[best]!) on[s]![f] = 1;
    }
    for (let a = Math.ceil(Math.max(0, start) / BLOCK) * BLOCK; a + BLOCK <= total; a += BLOCK) {
      if (blocks.has(a)) continue;
      const x = ring.slice(a - start, a - start + BLOCK),
        level = rms(x);
      loud = Math.max(level, loud * 0.995);
      blocks.set(a, level > 0.002 && level > loud * 0.1 ? await embedding(c, model, x) : null);
    }
    for (const a of blocks.keys()) if (a < start) blocks.delete(a);
    const frame = (sample: number) => Math.floor(((sample - start) / SEG) * F);
    const local = on.map((mine, s) => {
      const sum = new Float32Array(512);
      let weight = 0;
      for (const [a, v] of blocks) {
        if (!v) continue;
        let solo = 0;
        const from = Math.max(0, frame(a)),
          to = Math.min(F, frame(a + BLOCK));
        for (let f = from; f < to; f++)
          if (mine[f] && 1 === on[0]![f]! + on[1]![f]! + on[2]![f]!) solo++;
        const share = solo / Math.max(1, to - from);
        if (share < 0.6) continue;
        weight += share;
        for (let i = 0; i < v.length; i++) sum[i]! += v[i]! * share;
      }
      return { s, sum, weight, any: mine.some((v) => v) };
    });
    const map = [-1, -1, -1],
      pairs: { s: number; g: number; sim: number }[] = [];
    for (const l of local)
      if (l.weight > 0)
        voices.forEach((v, g) => pairs.push({ s: l.s, g, sim: dot(unit(l.sum), unit(v.sum)) }));
    for (const { s, g, sim } of pairs.toSorted((a, b) => b.sim - a.sim))
      if (map[s] === -1 && !map.includes(g) && sim >= same) map[s] = g;
    for (const l of local) {
      if (!l.any) continue;
      if (map[l.s] === -1 && l.weight >= 1.5 && voices.length < most) {
        map[l.s] = voices.push({ sum: new Float32Array(512), weight: 0, me: undefined }) - 1;
      }
      // Too little speech for a new person: the closest known one, if any.
      if (map[l.s] === -1)
        map[l.s] =
          pairs
            .filter((q) => q.s === l.s && !map.includes(q.g))
            .toSorted((a, b) => b.sim - a.sim)[0]?.g ?? -1;
      const g = map[l.s]!;
      if (g < 0 || l.weight < 1) continue;
      const v = voices[g]!,
        u = unit(l.sum);
      for (let i = 0; i < u.length; i++) v.sum[i]! += u[i]! * Math.min(1, l.weight / 4);
      v.weight += l.weight;
      if (me) v.me = dot(unit(v.sum), me);
    }
    const from = done,
      until = last ? base + total : base + fresh;
    for (let k = Math.ceil((from - base) / 1600); (k + 1) * 1600 <= until - base; k++) {
      const a = Math.max(0, frame(k * 1600)),
        b = Math.max(a + 1, Math.min(F, frame((k + 1) * 1600))),
        t = (base + k * 1600) / SR;
      if (c.overlap) {
        let both = 0;
        for (let f = a; f < b; f++) if (on[0]![f]! + on[1]![f]! + on[2]![f]! >= 2) both++;
        if (both * 2 >= b - a) c.overlap(t, t + 0.1);
      }
      for (let s = 0; s < 3; s++) {
        const g = map[s]!;
        if (g < 0) continue;
        let hit = 0;
        for (let f = a; f < b; f++) hit += on[s]![f]!;
        if (hit * 2 < b - a) continue;
        const now = open[g];
        const next: SpeakerItem =
          now && t - now.t1 < 0.35
            ? { ...now, t1: t + 0.1 }
            : { id: `s${count++}`, t0: t, t1: t + 0.1, speaker: g };
        // Two separate turns can end in the same one-second batch.
        if (now && now.id !== next.id && changed.has(g)) c.emit("out", "speakers", now);
        open[g] = voices[g]!.me === undefined ? next : { ...next, me: voices[g]!.me };
        changed.add(g);
      }
    }
    done = until;
    for (const g of changed) c.emit("out", "speakers", open[g]!);
    changed.clear();
    // An empty entry says how far the listening has got, so silence is known to be silence.
    c.emit("out", "speakers", { id: "", t0: until / SR, t1: until / SR, speaker: -1, drop: true });
  };
  const changed = new Set<number>();
  let pending = 0;
  const add = async (x: Float32Array) => {
    for (let at = 0; at < x.length;) {
      const n = Math.min(x.length - at, HOP - pending);
      ring.copyWithin(0, n);
      ring.set(x.subarray(at, at + n), SEG - n);
      at += n;
      pending += n;
      total += n;
      if (pending === HOP) {
        pending = 0;
        // The newest half second is judged again with more context on its right.
        await step(Math.max(0, total - SR / 2), false);
      }
    }
  };
  return {
    async push(_, item) {
      const { t, x } = audio(item);
      if (base < 0) base = done = t;
      await add(x);
    },
    async flush() {
      if (base >= 0) await step(total, true);
      ring = new Float32Array(0);
    },
  };
};

export function parseTokens(text: string) {
  const list: string[] = [];
  for (const line of text.split("\n")) {
    const at = line.lastIndexOf(" ");
    if (at > 0) list[Number(line.slice(at + 1))] = line.slice(0, at);
  }
  return list;
}
/** A word with its score, once a piece spells it. One that no piece spells has none. */
const scored = (word: Word, spelled: boolean, logs: number): Word => {
  const sure = spelled ? sureOf(logs) : undefined;
  return sure === undefined ? word : { ...word, sure };
};
const zipformer: CreateProcessor = async (c) => {
  const T = 141,
    SHIFT = 128,
    // Sound that comes this many ms sooner than the sound before it was waiting, and more may be.
    SOONER = 30,
    tokens = parseTokens(await c.text("asr-tokens")),
    bank = new Fbank(80),
    pause = num(c, "pause", 1),
    early = c.params.early === true,
    every = Math.round(num(c, "every", 0.32) * 100),
    clock = c.now ?? (() => performance.now()),
    gaveWay = new Error("a look gave way");
  const states: Record<string, string> = {};
  let rows: Float32Array = new Float32Array(0),
    chunk = 0,
    base = -1,
    hist = [-1, 0],
    dec: Float32Array | undefined,
    line = 0,
    words: readonly Word[] = [],
    // The logs of the chances of the pieces of the last word, added up: it may still grow.
    logs = 0,
    ended = 0,
    // Whether looks go on, and what tells the one that runs to give way.
    looking = early,
    over: (() => boolean) | undefined,
    // What a look shows in place of the words, the rows it had, and what the last window took.
    guess: string | undefined,
    looked = 0,
    cost = 0,
    // How long after its end sound came: the last time, and at best.
    last = -Infinity,
    least = Infinity;
  /** A look gives way before any call of a model, so nothing waits for it longer than for one. */
  const run: typeof c.run = (...call) => {
    if (over?.()) throw gaveWay;
    return c.run(...call);
  };
  const decode = async (past: readonly number[]) =>
    (await run("asr-dec", { y: i64(past, [1, 2]) })).decoder_out!.data as Float32Array;
  const textOf = (said: readonly Word[]) => said.map((w) => w.text).join(" ");
  const say = (said: readonly Word[], final: boolean, guessed = false) => {
    const text = textOf(said);
    guess = guessed ? text : undefined;
    if (!said.length) return;
    const t1 = said.at(-1)!.t1;
    c.emit("out", "text", {
      id: `w${line}`,
      t0: said[0]!.t0,
      t1,
      text,
      final,
      words: said,
      ...(guessed && { guess: true }),
    });
    if (!final) return;
    ended = t1;
    line++;
  };
  /** A look showed words that are not there after all. Its times stay behind what was written. */
  const unsay = () => {
    guess = undefined;
    c.emit("out", "text", {
      id: `w${line++}`,
      t0: ended,
      t1: ended,
      text: "",
      final: true,
      words: [],
    });
  };
  /** Takes a guess back: what is shown is again what whole windows gave. */
  const back = () => (words.length ? say(words, false) : unsay());
  const padded = () => {
    const x = new Float32Array(T * 80).fill(-15.9424);
    x.set(rows);
    return x;
  };
  /** The words after a window. One that is still filling is only looked at, and nothing of it is kept. */
  const read = async (x: Float32Array, whole: boolean) => {
    const began = looking ? clock() : 0,
      enc = (
        await run(
          "asr-enc",
          { x: f32(x, [1, T, 80]) },
          { carry: states, reset: chunk === 0, ...(!whole && { peek: true }) },
        )
      ).encoder_out!,
      frames = enc.dims[1]!,
      D = enc.dims[2]!,
      e = enc.data as Float32Array,
      zero = base / SR;
    let past = hist,
      state = dec ?? (await decode(past)).slice(),
      said = words,
      sum = logs,
      fresh = false;
    for (let k = 0; k < frames; k++) {
      const logit = (
        await run("asr-join", {
          encoder_out: f32(e.slice(k * D, (k + 1) * D), [1, D]),
          decoder_out: f32(state, [1, D]),
        })
      ).logit!.data as Float32Array;
      let best = 0;
      for (let i = 1; i < logit.length; i++) if (logit[i]! > logit[best]!) best = i;
      if (best === 0 || best === 2) continue;
      const piece = tokens[best] ?? "",
        text = piece.replaceAll("\u2581", ""),
        spelled = spells(text),
        // Punctuation says nothing of a word. A piece that only begins one is the model's choice to
        // begin it there, which counts once a piece spells the word.
        chance = spelled || (piece && !text) ? logChance(logit, best) : 0;
      past = [past[1]!, best];
      state = (await decode(past)).slice();
      // A token comes out about 0.3 s after its sound began.
      const at = zero + Math.max(0, ((chunk + k / frames) * SHIFT) / 100 - 0.3);
      fresh = true;
      if (piece.startsWith("\u2581") || !said.length) {
        const last = said.at(-1);
        if (
          whole &&
          last &&
          (at - last.t1 > pause ||
            (said.length >= 12 && /[.?!]$/.test(last.text)) ||
            said.length >= 40)
        ) {
          say(said, true);
          said = [];
        }
        sum = chance;
        said = [...said, scored({ text, t0: at, t1: at + 0.2 }, spelled, sum)];
      } else {
        const last = said.at(-1)!;
        sum += chance;
        said = [
          ...said.slice(0, -1),
          scored(
            { text: last.text + text, t0: last.t0, t1: at + 0.2 },
            spelled || last.sure !== undefined,
            sum,
          ),
        ];
      }
    }
    if (looking) cost = clock() - began;
    return { hist: past, dec: state, words: said, logs: sum, fresh };
  };
  const step = async (x: Float32Array) => {
    const heard = await read(x, true);
    ({ hist, dec, words, logs } = heard);
    chunk++;
    looked = T - SHIFT;
    const now = base / SR + (chunk * SHIFT) / 100;
    // The words of a chunk come about a second after they were said.
    if (words.length && now - words.at(-1)!.t1 > pause + 1) {
      say(words, true);
      words = [];
    } else if (words.length && heard.fresh) say(words, false);
    else if (guess !== undefined) back();
  };
  /** What the window that is still filling would say if silence followed, unless it gave way. */
  const ahead = async () => {
    try {
      return (await read(padded(), false)).words;
    } catch (e) {
      if (e === gaveWay) return undefined;
      // The words go on without their early draft.
      looking = false;
      c.note(`הטיוטה המוקדמת נעצרה: ${e instanceof Error ? e.message : String(e)}`);
      if (guess !== undefined) back();
      return undefined;
    } finally {
      over = undefined;
    }
  };
  /** Shows that until the window is whole. It gives way to more sound, and to the sound that fills the window. */
  const look = async (due: number) => {
    looked = rows.length / 80;
    over = () => c.behind?.() === true || clock() >= due;
    const said = await ahead();
    if (!said || textOf(said) === (guess ?? textOf(words))) return;
    if (said.length) say(said, false, true);
    else unsay();
  };
  const feed = async (more: Float32Array) => {
    rows = rows.length ? concat([rows, more]) : more;
    for (; rows.length >= T * 80; rows = rows.slice(SHIFT * 80)) await step(rows.slice(0, T * 80));
  };
  // The models are opened and timed by a look at silence, so that it is not the first words that
  // wait for them.
  if (early) await ahead();
  return {
    async push(_, item) {
      const { t, x } = audio(item);
      if (base < 0) base = t;
      if (!looking) return feed(bank.push(x));
      const heard = (t + x.length) / (SR / 1000),
        came = clock() - heard;
      await feed(bank.push(x));
      // With more sound already here, a look would show what is behind it.
      if (c.behind?.()) return;
      const live = came >= last - SOONER,
        have = rows.length / 80;
      last = came;
      least = Math.min(least, came);
      // When the sound that fills the window is here at the soonest. A look must end before that.
      const due = heard + least + (T - have) * 10;
      if (live && have - looked >= every && clock() + cost <= due) await look(due);
    },
    async flush() {
      await feed(bank.push(new Float32Array(24_000)));
      await feed(bank.flush());
      if (rows.length > 13 * 80) await step(padded());
      say(words, true);
    },
  };
};

export const plain = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[\u0591-\u05C7]/g, "")
    .replace(/[^\p{L}\p{N} ]/gu, " ")
    .replace(/[ךםןףץ]/g, (v) => ({ ך: "כ", ם: "מ", ן: "נ", ף: "פ", ץ: "צ" })[v] ?? v)
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");
/** 1 for the same letters, 0 for nothing in common. */
export function likeness(a: string, b: string) {
  a = plain(a).replaceAll(" ", "");
  b = plain(b).replaceAll(" ", "");
  if (!a.length || !b.length) return 0;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(
        row[j]! + 1,
        next[j - 1]! + 1,
        row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    row = next;
  }
  return 1 - row[b.length]! / Math.max(a.length, b.length);
}
/** Where in the words the phrase fits best. */
export function findPhrase(phrase: string, words: readonly Word[]) {
  const size = plain(phrase).split(" ").length;
  let best = { score: 0, t0: 0, t1: 0 };
  for (let n = Math.max(1, size - 1); n <= size + 1; n++)
    for (let i = 0; i + n <= words.length; i++) {
      const part = words.slice(i, i + n),
        score = likeness(phrase, part.map((w) => w.text).join(" "));
      if (score > best.score) best = { score, t0: part[0]!.t0, t1: part.at(-1)!.t1 };
    }
  return best;
}
const wordsOf = (item: TextItem): readonly Word[] =>
  item.words ?? [{ text: item.text, t0: item.t0, t1: item.t1 }];

const phrase: CreateProcessor = (c) => {
  const want = str(c, "phrase", "").trim(),
    level = num(c, "level", 0.75),
    fired = new Set<string>();
  if (!want) throw new Error("צריך לכתוב את המשפט");
  return {
    push(_, item) {
      const text = item as TextItem,
        hit = findPhrase(want, wordsOf(text));
      // A guess can be taken back, and what this starts cannot.
      if (text.guess || hit.score < level || fired.has(text.id)) return;
      fired.add(text.id);
      c.emit("out", "events", { t0: hit.t0, t1: hit.t1, label: `נאמר: ${want}`, p: hit.score });
    },
  };
};

/**
 * What people say while they think, the way recognitions write it. Zipformer hears "אממ" as "המם"
 * or "עמם", and writes the rare real words "הימם" and "עימם". "אם", "עם" and "אמם" stay.
 */
const HESITATION =
  /(^|\s)[^\s\p{L}\p{N}]*(?:א+ה+[מםה]*|א+מ+|א+מ{2,}ם|(?:ה+|ע+)מ+ם|ה+מ{2,}|מ{3,}ם?|[Uu]+h+m*|[Uu]m+|[EeAa]hm+|[Ee]rm+|[Hh]m+|[Mm]m{2,})[^\s\p{L}\p{N}]*(?=\s|$)/gu;
const withoutHesitations = (text: string) => text.replace(HESITATION, "").trimStart();
const fluent: CreateProcessor = (c) => {
  const shown = new Set<string>();
  return {
    push(_, item) {
      const said = item as TextItem,
        text = withoutHesitations(said.text),
        words = said.words?.filter((w) => withoutHesitations(w.text));
      if (text) shown.add(said.id);
      else if (!shown.has(said.id)) return;
      c.emit("out", "text", { ...said, text, ...(words && { words }) });
    },
  };
};

/**
 * Writes punctuation that was said. "פסיק" after a pause belongs to the phrase before it, and a
 * line break to both, so the last phrase stays open until the next one begins.
 */
const punctuate: CreateProcessor = (c) => {
  const shown = new Set<string>();
  let held: (Phrase & { readonly item: TextItem }) | undefined;
  /** The held phrase is shown with words of a phrase that is not final. */
  let borrowed = false;
  const tell = (item: TextItem, pieces: readonly Piece[], final: boolean) => {
    if (pieces.length) shown.add(item.id);
    else if (!shown.delete(item.id)) return;
    const { words: _, ...rest } = item,
      words = pieces.flatMap(({ word, lead }) =>
        word ? [lead ? { ...word, text: lead + word.text } : word] : [],
      );
    c.emit("out", "text", {
      ...rest,
      text: written(pieces),
      final,
      ...(words.length && words.length === pieces.length && { words }),
    });
  };
  const release = () => {
    if (held) tell(held.item, held.pieces, true);
    held = undefined;
  };
  return {
    push(_, given) {
      const item = given as TextItem,
        open = !item.final,
        tokens = piecesOf(item.text, item.words);
      if (!tokens.length) {
        if (held && borrowed) tell(held.item, held.pieces, false);
        borrowed = false;
        return tell(item, [], item.final);
      }
      const goesOn =
        held !== undefined &&
        held.item.speaker === item.speaker &&
        (held.gap !== "" || beginsWithMark(tokens, open));
      // An early guess can be taken back, and a phrase that was let go cannot.
      if (goesOn && item.guess) {
        // What is shown was heard, and stays until more of it was.
        if (!borrowed) tell(item, [], false);
        return;
      }
      if (held && borrowed && item.guess) tell(held.item, held.pieces, false);
      if (!goesOn && !item.guess) release();
      borrowed = goesOn && open;
      const before = goesOn ? held : undefined,
        { head, own, gap } = punctuated(tokens, before, open);
      if (!before) {
        tell(item, own, false);
        if (item.final) held = { item, pieces: own, gap };
        return;
      }
      const whole = { ...before.item, t1: Math.max(before.item.t1, item.t1) };
      if (!own.length || own[0]!.lead) {
        // Not final: a final text without words would mean that nothing was said.
        tell(item, [], false);
        tell(whole, [...head, ...own], false);
        if (item.final) held = { item: whole, pieces: [...head, ...own], gap };
        return;
      }
      tell(before.item, head, item.final);
      tell(item, own, false);
      if (item.final) held = { item, pieces: own, gap };
    },
    flush: release,
  };
};

/** Words that fall where the gate was open; everything else is dropped. */
const gateText: CreateProcessor = (c) => {
  const spans: GateItem[] = [],
    invert = c.params.invert === true,
    before = num(c, "before", 0) * SR;
  const waiting = new Map<string, TextItem>(),
    open = new Set<string>();
  let until = -1;
  const move = (last: boolean) => {
    for (const [id, item] of waiting) {
      const ready = last || item.t1 * SR + before <= until;
      const words = wordsOf(item).filter((w) => {
        const mid = ((w.t0 + w.t1) / 2) * SR,
          on = spans.some((s) => s.on && s.t - before <= mid && mid < s.t + s.n + before);
        // Nobody can say yet that a condition will not be met.
        return invert ? !on && (last || mid + before < until) : on;
      });
      const final = item.final && ready;
      if (words.length)
        c.emit("out", "text", {
          ...item,
          t0: words[0]!.t0,
          t1: words.at(-1)!.t1,
          text: words.map((w) => w.text).join(" "),
          final,
          words,
        });
      else if (final && open.has(id))
        c.emit("out", "text", { id, t0: item.t0, t1: item.t0, text: "", final });
      if (final) {
        waiting.delete(id);
        open.delete(id);
      } else if (words.length) open.add(id);
    }
    const keep = Math.min(
      until - 4 * 3600 * SR,
      ...[...waiting.values()].map((w) => w.t0 * SR - before),
    );
    while (spans.length && spans[0]!.t + spans[0]!.n < keep) spans.shift();
  };
  return {
    push(port, item) {
      if (port === "gate") {
        const g = item as GateItem,
          last = spans.at(-1);
        // Joined, because the text of a whole recording can come hours after its first gate.
        if (last && last.on === g.on && last.t + last.n === g.t)
          spans[spans.length - 1] = { ...last, n: last.n + g.n };
        else spans.push(g);
        until = Math.max(until, g.t + g.n);
        if (waiting.size && g.t % (SR / 2) < g.n) move(false);
      } else {
        waiting.set((item as TextItem).id, item as TextItem);
        move(false);
      }
    },
    flush: () => move(true),
  };
};

/** Gives every word the voice that was heard at that moment, and starts a line at every change. */
const whoSaid: CreateProcessor = (c) => {
  const turns = new Map<string, SpeakerItem>(),
    texts = new Map<string, TextItem>(),
    lines = new Map<string, number>();
  const speakerAt = (t: number) => {
    let best = -1,
      near = 1;
    for (const s of turns.values()) {
      const gap = Math.max(0, s.t0 - t, t - s.t1);
      if (gap < near) {
        near = gap;
        best = s.speaker;
      }
    }
    return best;
  };
  const move = (last: boolean) => {
    for (const [id, item] of texts) {
      const parts: { speaker: number; words: Word[] }[] = [];
      for (const w of wordsOf(item)) {
        const speaker = speakerAt((w.t0 + w.t1) / 2),
          now = parts.at(-1);
        if (now && (now.speaker === speaker || speaker < 0)) now.words.push(w);
        else parts.push({ speaker, words: [w] });
      }
      // A single word between two turns of the same person is almost always a timing slip.
      for (let i = 1; i + 1 < parts.length; i++)
        if (parts[i]!.words.length === 1 && parts[i - 1]!.speaker === parts[i + 1]!.speaker) {
          parts[i - 1]!.words.push(...parts[i]!.words, ...parts[i + 1]!.words);
          parts.splice(i--, 2);
        }
      const settled = item.final && (last || seen > (item.t1 + 1.5) * SR);
      parts.forEach((p, i) =>
        c.emit("out", "text", {
          id: `${id}.${i}`,
          t0: p.words[0]!.t0,
          t1: p.words.at(-1)!.t1,
          text: p.words.map((w) => w.text).join(" "),
          final: settled,
          words: p.words,
          ...(p.speaker >= 0 ? { speaker: p.speaker } : {}),
          ...(item.guess && { guess: true }),
        }),
      );
      const before = lines.get(id) ?? 0;
      for (let i = parts.length; i < before; i++)
        c.emit("out", "text", {
          id: `${id}.${i}`,
          t0: item.t0,
          t1: item.t0,
          text: "",
          final: true,
        });
      lines.set(id, parts.length);
      if (settled) texts.delete(id);
    }
    for (const [id, s] of turns) if (s.t1 * SR < seen - 300 * SR) turns.delete(id);
  };
  let seen = 0;
  return {
    push(port, item) {
      if (port === "speakers") {
        const s = item as SpeakerItem;
        if (s.drop) turns.delete(s.id);
        else turns.set(s.id, s);
        seen = Math.max(seen, s.t1 * SR);
      } else {
        const x = item as TextItem;
        texts.set(x.id, x);
      }
      move(false);
    },
    flush: () => move(true),
  };
};

/** The sound of one numbered speaker, and a gate that says when that speaker talks. */
const pickSpeaker: CreateProcessor = (c) => {
  const held = new Held(),
    turns = new Map<string, SpeakerItem>(),
    who = num(c, "speaker", 1) - 1,
    alone = c.params.alone === true,
    // Speaker turns are corrected for a while after they first appear.
    WAIT = SR;
  let seen = -1,
    open = false;
  const move = (last: boolean) => {
    const limit = last ? held.end : Math.min(held.end, seen - WAIT);
    while (held.length && held.t < limit) {
      const n = Math.min(1600, limit - held.t),
        t = held.t,
        x = held.take(n),
        mid = (t + n / 2) / SR,
        now = [...turns.values()].filter((s) => s.t0 - 0.1 <= mid && mid < s.t1 + 0.1),
        yes = now.some((s) => s.speaker === who) && !(alone && now.some((s) => s.speaker !== who)),
        was = open;
      open = yes;
      c.emit("out", "audio", {
        t,
        x:
          yes || was
            ? x.map(
                (v, i) => v * (yes ? (was ? 1 : Math.min(1, i / 160)) : Math.max(0, 1 - i / 160)),
              )
            : new Float32Array(n),
      });
      c.emit("on", "gate", { t, n, v: yes ? 1 : 0, on: yes });
      for (const [id, s] of turns) if (s.t1 < mid - 30) turns.delete(id);
    }
  };
  return {
    push(port, item) {
      if (port === "speakers") {
        const s = item as SpeakerItem;
        if (s.drop) turns.delete(s.id);
        else turns.set(s.id, s);
        seen = Math.max(seen, Math.floor(s.t1 * SR));
      } else held.push(audio(item));
      move(false);
    },
    flush: () => move(true),
  };
};

/** Opens when the phrase was said while the voice gate was open. */
const unlock: CreateProcessor = (c) => {
  const gates: GateItem[] = [],
    level = num(c, "share", 0.6);
  let asked: EventItem[] = [],
    seen = -1;
  // The words can arrive before the voice has been judged; until then nothing may open.
  const move = (last: boolean) => {
    const ready = asked.filter((e) => last || seen >= (e.t1 + 0.3) * SR);
    asked = asked.filter((e) => !ready.includes(e));
    for (const e of ready) {
      const near = gates.filter(
          (g) => g.t + g.n > (e.t0 - 0.2) * SR && g.t < (e.t1 + 0.3) * SR && g.v > 0,
        ),
        share = near.length ? near.filter((g) => g.on).length / near.length : 0;
      c.emit("out", "events", {
        t0: e.t0,
        t1: e.t1,
        label: share >= level ? "נפתח" : "נחסם: הקול לא מתאים",
        p: share,
      });
    }
  };
  return {
    push(port, item) {
      if (port === "gate") {
        const g = item as GateItem;
        gates.push(g);
        if (gates.length > 4000) gates.shift();
        seen = Math.max(seen, g.t + g.n);
      } else asked.push(item as EventItem);
      move(false);
    },
    flush: () => move(true),
  };
};

export const PROCESSORS: Record<string, CreateProcessor> = {
  gtcrn,
  isolate,
  highpass,
  gain,
  mix,
  "gate-audio": gateAudio,
  logic,
  vad,
  voiceprint,
  diarize,
  zipformer,
  tinyasr,
  phrase,
  fluent,
  punctuate,
  "gate-text": gateText,
  "who-said": whoSaid,
  unlock,
  dpdfnet,
  zipenhancer,
  noise,
  pitch,
  sounds,
  language,
  turn,
  keyword,
  "pick-speaker": pickSpeaker,
  whisper,
  translate,
  speak,
  clear,
  uhm,
  who,
  ear,
};

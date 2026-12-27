import { dot, FFT, Framer, meanUnit, resample, sigmoid, softmax } from "./dsp.ts";
import { audio, num, Speech, str } from "./kit.ts";
import { melBank, whisperMel } from "./mel.ts";
import { SOUND_NAMES } from "./names.ts";
import { f32, SR, type CreateProcessor, type NodeContext } from "./types.ts";

/** The last `span` samples, looked at again every `hop`. */
class Window {
  private readonly buf: Float32Array;
  private readonly hop: number;
  private since = 0;
  /** Index of the sample after the last one, on the clock of the audio that came in. */
  end = -1;
  have = 0;
  constructor(span: number, hop: number) {
    this.buf = new Float32Array(span);
    this.hop = hop;
  }
  *push(t: number, x: Float32Array) {
    if (this.end < 0) this.end = t;
    for (let at = 0; at < x.length;) {
      const n = Math.min(x.length - at, this.hop - this.since);
      this.buf.copyWithin(0, n);
      this.buf.set(x.subarray(at, at + n), this.buf.length - n);
      at += n;
      this.end += n;
      this.have = Math.min(this.buf.length, this.have + n);
      this.since += n;
      if (this.since < this.hop) continue;
      this.since = 0;
      yield this.last();
    }
  }
  /** What there is so far; shorter than the window at the start. */
  last() {
    return this.buf.slice(this.buf.length - this.have);
  }
}

/** EfficientAT over the last four seconds, once a second. */
export const sounds: CreateProcessor = (c) => {
  const SPAN = 4 * SR,
    window = new Window(SPAN, SR),
    level = num(c, "level", 0.3),
    want = str(c, "want", "");
  return {
    async push(_, item) {
      const { t, x } = audio(item);
      for (const w of window.push(t, x)) {
        // On anything much shorter than the ten seconds it was trained on it hears nonsense.
        const once = resample(w, SR, 32_000),
          wide = Float32Array.from({ length: 320_000 }, (_, i) => once[i % once.length]!),
          p = (await c.run("sounds", { samples: f32(wide, [1, wide.length]) })).probabilities!
            .data as Float32Array,
          best = new Map<string, number>();
        for (const [name, classes] of SOUND_NAMES)
          best.set(
            name,
            classes.reduce((top, k) => Math.max(top, p[k]!), 0),
          );
        const t1 = window.end / SR,
          t0 = t1 - 1;
        for (const [label, v] of best)
          if (v >= level && (!want || want === label))
            c.emit("out", "events", { t0, t1, label, p: v });
        const v = want ? best.get(want)! : 0;
        c.emit("on", "gate", { t: window.end - SR, n: SR, v, on: v >= level });
      }
    },
  };
};

const LANGUAGES =
  "ab af am ar as az ba be bg bn bo br bs ca ceb cs cy da de el en eo es et eu fa fi fo fr gl gn gu gv ha haw hi hr ht hu hy ia id is it iw ja jw ka kk km kn ko la lb ln lo lt lv mg mi mk ml mn mr ms mt my ne nl nn no oc pa pl ps pt ro ru sa sco sd si sk sl sn so sq sr su sv sw ta te tg th tk tl tr tt uk ur uz vi war yi yo zh".split(
    " ",
  );
const languageName = (code: string) => {
  const real = code === "jw" ? "jv" : code;
  try {
    return new Intl.DisplayNames(["he"], { type: "language" }).of(real) ?? real;
  } catch {
    return real;
  }
};
type Guess = (
  x: Float32Array,
) => Promise<{ readonly code: string; readonly p: number; of(code: string): number }>;
/** Asks for the language of the last six seconds that held speech, every two seconds of speech. */
const languageBy =
  (guessOf: (c: NodeContext) => Guess): CreateProcessor =>
  (c) => {
    const guess = guessOf(c),
      speech = new Speech(c),
      SPAN = 6 * SR,
      want = str(c, "want", "iw"),
      level = num(c, "level", 0.5),
      buf = new Float32Array(SPAN);
    let have = 0,
      fresh = 0,
      end = -1,
      told = -1;
    const ask = async () => {
      fresh = 0;
      const { code, p, of } = await guess(buf.slice(SPAN - have)),
        v = of(want);
      if (code && p >= 0.3)
        c.emit("out", "events", { t0: told / SR, t1: end / SR, label: languageName(code), p });
      c.emit("on", "gate", { t: told, n: end - told, v, on: v >= level });
      told = end;
    };
    return {
      async push(_, item) {
        const { t, x } = audio(item);
        if (end < 0) end = told = t;
        for await (const f of speech.push(x)) {
          end += 512;
          if (f.v < 0.5) continue;
          buf.copyWithin(0, 512);
          buf.set(f.x, SPAN - 512);
          have = Math.min(SPAN, have + 512);
          fresh += 512;
          if (have >= 2 * SR && fresh >= 2 * SR) await ask();
        }
      },
      async flush() {
        if (have >= SR && fresh >= SR / 2) await ask();
      },
    };
  };
export const language = languageBy((c) => {
  const fft = new FFT(400),
    bank = melBank("htk", 60),
    win = Float64Array.from(
      { length: 400 },
      (_, i) => 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / 400),
    );
  const features = (x: Float32Array) => {
    const T = Math.floor(x.length / 160) + 1,
      f = new Float32Array(T * 60),
      re = new Float64Array(400),
      im = new Float64Array(400);
    let top = -Infinity;
    for (let t = 0; t < T; t++) {
      for (let i = 0; i < 400; i++) {
        re[i] = (x[t * 160 - 200 + i] ?? 0) * win[i]!;
        im[i] = 0;
      }
      fft.run(re, im);
      for (let k = 0; k <= 200; k++) re[k] = re[k]! * re[k]! + im[k]! * im[k]!;
      for (let m = 0; m < 60; m++) {
        const v = 10 * Math.log10(Math.max(1e-10, bank(re, m)));
        f[t * 60 + m] = v;
        top = Math.max(top, v);
      }
    }
    for (let m = 0; m < 60; m++) {
      let mean = 0;
      for (let t = 0; t < T; t++) mean += f[t * 60 + m] = Math.max(top - 80, f[t * 60 + m]!);
      mean /= T;
      for (let t = 0; t < T; t++) f[t * 60 + m]! -= mean;
    }
    return f32(f, [1, T, 60]);
  };
  return async (x) => {
    const p = softmax(
        (await c.run("language", { feats: features(x) })).logprobs!.data as Float32Array,
      ),
      best = p.indexOf(Math.max(...p));
    return { code: LANGUAGES[best]!, p: p[best]!, of: (code) => p[LANGUAGES.indexOf(code)] ?? 0 };
  };
});
/** Ear, from the DesertAnt kit inside T3Code+. */
export const ear = languageBy((c) => async (x) => {
  const r = await c.tool("ear", x),
    code = String.fromCharCode(...(r.language!.data as Int32Array)).replace(/-.*/, ""),
    p = (r.confidence!.data as Float32Array)[0]!;
  // Hebrew has an old code and a new one, and either can come back.
  return {
    code,
    p,
    of: (want) => ((want === "iw" ? ["iw", "he"] : [want]).includes(code) ? p : 0),
  };
});

/** At every pause, Smart Turn says from the melody of the last eight seconds whether the person is done. */
export const turn: CreateProcessor = (c) => {
  const speech = new Speech(c),
    SPAN = 8 * SR,
    buf = new Float32Array(SPAN),
    level = num(c, "level", 0.5),
    PAUSE = Math.round((num(c, "pause", 0.3) * SR) / 512);
  let end = -1,
    quiet = 0,
    talked = 0,
    asked = true,
    began = 0;
  return {
    async push(_, item) {
      const { t, x } = audio(item);
      if (end < 0) end = t;
      for await (const f of speech.push(x)) {
        buf.copyWithin(0, 512);
        buf.set(f.x, SPAN - 512);
        end += 512;
        if (f.v >= 0.5) {
          if (asked && quiet) began = end - 512;
          talked += 1;
          quiet = 0;
          if (talked >= 6) asked = false;
        } else if (f.v < 0.35) quiet++;
        let v = 0;
        if (!asked && quiet >= PAUSE) {
          asked = true;
          talked = 0;
          const x = buf.slice();
          const { data, frames } = whisperMel(x, 80);
          v = sigmoid(
            (
              Object.values(await c.run("turn", { input_features: f32(data, [1, 80, frames]) }))[0]!
                .data as Float32Array
            )[0]!,
          );
          c.emit("out", "events", {
            t0: began / SR,
            t1: end / SR,
            label: v >= level ? "סיים לדבר" : "עצר באמצע",
            p: v,
          });
        }
        c.emit("on", "gate", { t: end - 512, n: 512, v, on: v >= level });
      }
    },
  };
};

const STEP = 1280,
  CONTEXT = 16;
/** One 96-number description of the sound around every 80 ms. */
class Listener {
  private readonly run: (x: Float32Array) => Promise<Float32Array>;
  private readonly frames = new Framer((CONTEXT + 4) * STEP, 4 * STEP, CONTEXT * STEP);
  constructor(run: (x: Float32Array) => Promise<Float32Array>) {
    this.run = run;
  }
  async *push(x: Float32Array) {
    for (const f of this.frames.push(x)) {
      const e = await this.run(f),
        n = e.length / 96;
      for (let i = n - 4; i < n; i++) yield e.slice(i * 96, (i + 1) * 96);
    }
  }
}
/** Average likeness along the best path that uses every frame of `word` and ends at the last heard frame. */
function endsWith(word: readonly Float32Array[], heard: readonly Float32Array[]) {
  const W = word.length,
    from = Math.max(0, heard.length - Math.ceil(W * 1.7));
  let row = new Float64Array(W + 1).fill(-Infinity),
    size = new Float64Array(W + 1);
  row[0] = 0;
  for (let h = from; h < heard.length; h++) {
    const next = new Float64Array(W + 1).fill(-Infinity),
      count = new Float64Array(W + 1);
    next[0] = 0;
    for (let w = 1; w <= W; w++) {
      const s = dot(word[w - 1]!, heard[h]!);
      let best = -Infinity,
        n = 0;
      for (const [v, k] of [
        [row[w - 1]!, size[w - 1]!],
        [row[w]!, size[w]!],
        [next[w - 1]!, count[w - 1]!],
      ] as const)
        if ((v + s) / (k + 1) > best) {
          best = (v + s) / (k + 1);
          n = k;
        }
      next[w] = Number.isFinite(best) ? best * (n + 1) : -Infinity;
      count[w] = n + 1;
    }
    row = next;
    size = count;
  }
  return row[W]! / size[W]!;
}
/** A word of your own, learned from a recording in which it is said a few times with pauses. */
export const keyword: CreateProcessor = async (c) => {
  if (c.voice.length < SR)
    throw new Error("קודם שומרים הקלטה של המילה: אומרים אותה כמה פעמים, עם הפסקה קצרה ביניהן");
  const run = async (x: Float32Array) =>
      Object.values(await c.run("keyword", { waveform: f32(x, [x.length]) }))[0]!
        .data as Float32Array,
    level = num(c, "level", 0.55),
    hold = Math.ceil((num(c, "hold", 0.48) * SR) / STEP),
    speech = new Speech(c),
    said: boolean[] = [];
  for await (const f of speech.push(c.voice)) said.push(f.v >= 0.5);
  const spans: [number, number][] = [];
  said.forEach((on, i) => {
    if (!on) return;
    const last = spans.at(-1);
    if (last && i - last[1] <= 8) last[1] = i;
    else spans.push([i, i]);
  });
  const rows: Float32Array[] = [],
    learn = new Listener(run),
    padded = new Float32Array(c.voice.length + 4 * STEP);
  padded.set(c.voice);
  for await (const e of learn.push(padded)) rows.push(e);
  // Every sound shares most of its description; only the difference from the average tells words apart.
  const mean = new Float32Array(96);
  for (const e of rows) for (let i = 0; i < 96; i++) mean[i]! += e[i]! / rows.length;
  const centered = (e: Float32Array) => meanUnit([e.map((v, i) => v - mean[i]!)]);
  const words = spans
    .filter(([a, b]) => b - a >= 6)
    .slice(0, 8)
    .map(([a, b]) =>
      rows
        .slice(Math.floor((a * 512) / STEP) + 2, Math.ceil(((b + 1) * 512) / STEP) + 5)
        .map(centered),
    )
    .filter((w) => w.length >= 4);
  if (!words.length) throw new Error("לא נשמעה מילה ברורה בהקלטה הזאת");
  c.note(`נלמדו ${words.length} דוגמאות`);
  const listen = new Listener(run),
    longest = Math.max(...words.map((w) => w.length));
  let t = -1,
    heard: Float32Array[] = [],
    open = 0,
    rest = 0;
  return {
    async push(_, item) {
      if (t < 0) t = audio(item).t;
      for await (const e of listen.push(audio(item).x)) {
        heard = [...heard, centered(e)].slice(-Math.ceil(longest * 1.7));
        t += STEP;
        rest--;
        const v = Math.max(
            0,
            ...words.map((w) => (heard.length >= w.length / 2 ? endsWith(w, heard) : 0)),
          ),
          yes = v >= level && rest <= 0;
        if (yes) {
          rest = 12;
          open = hold;
          c.emit("out", "events", {
            t0: Math.max(0, t / SR - longest * 0.08),
            t1: t / SR,
            label: "המילה נאמרה",
            p: v,
          });
        }
        c.emit("on", "gate", { t: t - STEP, n: STEP, v, on: open > 0 });
        if (open > 0) open--;
      }
    },
  };
};

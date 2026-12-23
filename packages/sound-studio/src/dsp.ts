export const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
};
export const unit = (v: ArrayLike<number>) => {
  const m = Math.sqrt(dot(v, v));
  if (!(m > 1e-9)) throw new Error("embedding is empty");
  return Float32Array.from(v, (x) => x / m);
};
export const meanUnit = (rows: readonly Float32Array[]) => {
  const s = new Float32Array(rows[0]!.length);
  for (const r of rows) for (let i = 0; i < s.length; i++) s[i]! += r[i]!;
  return unit(s);
};
export const concat = (parts: readonly Float32Array[]) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
export const rms = (x: Float32Array, a = 0, b = x.length) => {
  let s = 0;
  for (let i = a; i < b; i++) s += x[i]! * x[i]!;
  return Math.sqrt(s / Math.max(1, b - a));
};
export const peak = (x: Float32Array) => {
  let p = 0;
  for (let i = 0; i < x.length; i++) p = Math.max(p, Math.abs(x[i]!));
  return p;
};
export const sigmoid = (v: number) => 1 / (1 + Math.exp(-v));
export function softmax(v: ArrayLike<number>) {
  let top = -Infinity;
  for (let i = 0; i < v.length; i++) top = Math.max(top, v[i]!);
  const out = Float32Array.from(v, (x) => Math.exp(x - top));
  let sum = 0;
  for (const x of out) sum += x;
  return out.map((x) => x / sum);
}

/** Complex FFT of any length: radix-2 when it can be, Bluestein otherwise. */
export class FFT {
  readonly n: number;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  private readonly rev: Uint32Array;
  private readonly inner?: FFT;
  private readonly chirp?: {
    wr: Float64Array;
    wi: Float64Array;
    br: Float64Array;
    bi: Float64Array;
  };
  constructor(n: number) {
    this.n = n;
    const pow2 = (n & (n - 1)) === 0;
    this.cos = Float64Array.from({ length: n >> 1 }, (_, i) => Math.cos((2 * Math.PI * i) / n));
    this.sin = Float64Array.from({ length: n >> 1 }, (_, i) => -Math.sin((2 * Math.PI * i) / n));
    this.rev = new Uint32Array(pow2 ? n : 0);
    if (pow2) {
      const bits = Math.log2(n);
      for (let i = 0; i < n; i++) {
        let r = 0;
        for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
        this.rev[i] = r;
      }
      return;
    }
    let m = 1;
    while (m < 2 * n) m *= 2;
    this.inner = new FFT(m);
    const wr = new Float64Array(n),
      wi = new Float64Array(n),
      br = new Float64Array(m),
      bi = new Float64Array(m);
    for (let i = 0; i < n; i++) {
      const a = (Math.PI * ((i * i) % (2 * n))) / n;
      wr[i] = Math.cos(a);
      wi[i] = -Math.sin(a);
      br[i] = br[(m - i) % m] = wr[i]!;
      bi[i] = bi[(m - i) % m] = -wi[i]!;
    }
    this.inner.run(br, bi);
    this.chirp = { wr, wi, br, bi };
  }
  /** In place. The inverse is unscaled. */
  run(re: Float64Array, im: Float64Array, inverse = false) {
    const { n } = this;
    if (inverse) for (let i = 0; i < n; i++) im[i] = -im[i]!;
    if (this.chirp && this.inner) this.bluestein(re, im, this.chirp, this.inner);
    else this.radix2(re, im);
    if (inverse) for (let i = 0; i < n; i++) im[i] = -im[i]!;
  }
  private radix2(re: Float64Array, im: Float64Array) {
    const { n, cos, sin, rev } = this;
    for (let i = 0; i < n; i++) {
      const j = rev[i]!;
      if (j > i) {
        const r = re[i]!,
          m = im[i]!;
        re[i] = re[j]!;
        im[i] = im[j]!;
        re[j] = r;
        im[j] = m;
      }
    }
    for (let h = 1; h < n; h *= 2) {
      const step = n / (2 * h);
      for (let a = 0; a < n; a += 2 * h)
        for (let i = 0, w = 0; i < h; i++, w += step) {
          const p = a + i,
            q = p + h,
            br = cos[w]! * re[q]! - sin[w]! * im[q]!,
            bi = cos[w]! * im[q]! + sin[w]! * re[q]!;
          re[q] = re[p]! - br;
          im[q] = im[p]! - bi;
          re[p]! += br;
          im[p]! += bi;
        }
    }
  }
  private bluestein(
    re: Float64Array,
    im: Float64Array,
    { wr, wi, br, bi }: { wr: Float64Array; wi: Float64Array; br: Float64Array; bi: Float64Array },
    inner: FFT,
  ) {
    const m = inner.n,
      ar = new Float64Array(m),
      ai = new Float64Array(m);
    for (let i = 0; i < this.n; i++) {
      ar[i] = re[i]! * wr[i]! - im[i]! * wi[i]!;
      ai[i] = re[i]! * wi[i]! + im[i]! * wr[i]!;
    }
    inner.run(ar, ai);
    for (let i = 0; i < m; i++) {
      const r = ar[i]! * br[i]! - ai[i]! * bi[i]!;
      ai[i] = ar[i]! * bi[i]! + ai[i]! * br[i]!;
      ar[i] = r;
    }
    inner.run(ar, ai, true);
    for (let i = 0; i < this.n; i++) {
      re[i] = (ar[i]! * wr[i]! - ai[i]! * wi[i]!) / m;
      im[i] = (ar[i]! * wi[i]! + ai[i]! * wr[i]!) / m;
    }
  }
}

/** Collects samples and hands out a fixed frame every `hop`, keeping the overlap. */
export class Framer {
  readonly size: number;
  readonly hop: number;
  private buf: Float32Array;
  private have = 0;
  /** `lead` silent samples are placed before the first real one. */
  constructor(size: number, hop: number, lead = 0) {
    this.size = size;
    this.hop = hop;
    this.buf = new Float32Array(Math.max(size * 4, 8192));
    this.have = lead;
  }
  *push(x: Float32Array): Generator<Float32Array> {
    if (this.have + x.length > this.buf.length) {
      const next = new Float32Array((this.have + x.length) * 2);
      next.set(this.buf.subarray(0, this.have));
      this.buf = next;
    }
    this.buf.set(x, this.have);
    this.have += x.length;
    let at = 0;
    for (; at + this.size <= this.have; at += this.hop) yield this.buf.slice(at, at + this.size);
    this.buf.copyWithin(0, at, this.have);
    this.have -= at;
  }
}

/** Kaldi mel filterbank with snip_edges=false, fed as the audio arrives. */
export class Fbank {
  private static readonly cache = new Map<string, Fbank["bank"]>();
  private readonly bank: {
    readonly fft: FFT;
    readonly win: Float64Array;
    readonly bins: { from: number; w: Float64Array }[];
  };
  private buf = new Float32Array(16_000);
  private base = 0;
  private total = 0;
  private next = 0;
  readonly mels: number;
  constructor(mels = 80, high = 7600) {
    this.mels = mels;
    const key = `${mels}:${high}`;
    let bank = Fbank.cache.get(key);
    if (!bank) {
      const mel = (f: number) => 1127 * Math.log(1 + f / 700),
        lo = mel(20),
        step = (mel(high) - lo) / (mels + 1);
      bank = {
        fft: new FFT(512),
        win: Float64Array.from(
          { length: 400 },
          (_, i) => (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 399)) ** 0.85,
        ),
        bins: Array.from({ length: mels }, (_, i) => {
          const w: number[] = [];
          let from = 0;
          for (let j = 1; j < 256; j++) {
            const v = 1 - Math.abs((mel(31.25 * j) - lo) / step - i - 1);
            if (v > 0) {
              if (!w.length) from = j;
              w.push(v);
            }
          }
          return { from, w: Float64Array.from(w) };
        }),
      };
      Fbank.cache.set(key, bank);
    }
    this.bank = bank;
  }
  /** Rows that became complete, `mels` values each. */
  push(x: Float32Array) {
    this.append(x);
    return this.rows(Math.max(this.next, Math.floor((this.total - 280) / 160) + 1), false);
  }
  /** The last rows, mirrored past the end the way Kaldi does. */
  flush() {
    return this.rows(Math.max(this.next, Math.floor((this.total + 80) / 160)), true);
  }
  static all(x: Float32Array, cmn: boolean, mels = 80) {
    const bank = new Fbank(mels),
      out = concat([bank.push(x), bank.flush()]);
    if (cmn) subtractMean(out, mels);
    return out;
  }
  private append(x: Float32Array) {
    const have = this.total - this.base;
    if (have + x.length > this.buf.length) {
      const next = new Float32Array((have + x.length) * 2);
      next.set(this.buf.subarray(0, have));
      this.buf = next;
    }
    this.buf.set(x, have);
    this.total += x.length;
  }
  private rows(until: number, mirror: boolean) {
    const { fft, win, bins } = this.bank,
      out = new Float32Array(Math.max(0, until - this.next) * this.mels),
      re = new Float64Array(512),
      im = new Float64Array(512),
      fr = new Float64Array(400);
    for (let row = 0; this.next < until; this.next++, row++) {
      let dc = 0;
      for (let j = 0; j < 400; j++) {
        let z = this.next * 160 - 120 + j;
        if (z < 0) z = -z - 1;
        if (mirror && z >= this.total) z = 2 * this.total - 1 - z;
        dc += fr[j] = this.buf[z - this.base] ?? 0;
      }
      dc /= 400;
      re.fill(0);
      im.fill(0);
      for (let j = 0; j < 400; j++)
        re[j] = (fr[j]! - dc - 0.97 * (fr[j ? j - 1 : 0]! - dc)) * win[j]!;
      fft.run(re, im);
      for (let j = 0; j < 256; j++) re[j] = re[j]! * re[j]! + im[j]! * im[j]!;
      for (let j = 0; j < this.mels; j++) {
        const { from, w } = bins[j]!;
        let e = 0;
        for (let q = 0; q < w.length; q++) e += re[from + q]! * w[q]!;
        out[this.mels * row + j] = Math.log(Math.max(1.1920928955078125e-7, e));
      }
    }
    const keep = Math.max(this.base, Math.min(this.total, this.next * 160 - 800));
    if (keep - this.base > 16_000) {
      this.buf.copyWithin(0, keep - this.base, this.total - this.base);
      this.base = keep;
    }
    return out;
  }
}
export function subtractMean(rows: Float32Array, width: number) {
  const n = rows.length / width;
  for (let j = 0; j < width; j++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += rows[i * width + j]!;
    s /= n;
    for (let i = 0; i < n; i++) rows[i * width + j]! -= s;
  }
}

/** Overlap-add over frames whose windows sum to a constant or are divided by `norm`. */
export class OverlapAdd {
  readonly size: number;
  readonly hop: number;
  private readonly norm: Float32Array | undefined;
  private tail: Float32Array;
  private weight: Float32Array;
  constructor(size: number, hop: number, norm?: Float32Array) {
    this.size = size;
    this.hop = hop;
    this.norm = norm;
    this.tail = new Float32Array(size);
    this.weight = new Float32Array(size);
  }
  /** Adds one frame and returns the `hop` samples that can no longer change. */
  push(frame: ArrayLike<number>) {
    for (let i = 0; i < this.size; i++) {
      this.tail[i]! += frame[i]!;
      if (this.norm) this.weight[i]! += this.norm[i]!;
    }
    const out = this.tail.slice(0, this.hop);
    if (this.norm)
      for (let i = 0; i < this.hop; i++)
        out[i] = this.weight[i]! > 1e-8 ? out[i]! / this.weight[i]! : 0;
    this.tail.copyWithin(0, this.hop);
    this.tail.fill(0, this.size - this.hop);
    this.weight.copyWithin(0, this.hop);
    this.weight.fill(0, this.size - this.hop);
    return out;
  }
}

/** Band-limited resampling of a whole clip; used for files and model rates, not for the live mic. */
export function resample(x: Float32Array, from: number, to: number) {
  if (from === to) return x;
  const ratio = to / from,
    n = Math.floor(x.length * ratio),
    out = new Float32Array(n),
    cut = Math.min(1, ratio) * 0.94,
    half = Math.ceil(16 / cut);
  for (let i = 0; i < n; i++) {
    const at = i / ratio,
      a = Math.ceil(at - half),
      b = Math.floor(at + half);
    let s = 0;
    for (let k = Math.max(0, a); k <= Math.min(x.length - 1, b); k++) {
      const d = k - at,
        p = Math.PI * d * cut,
        w = 0.5 + 0.5 * Math.cos((Math.PI * d) / (half + 1));
      s += x[k]! * w * (p === 0 ? 1 : Math.sin(p) / p) * cut;
    }
    out[i] = s;
  }
  return out;
}

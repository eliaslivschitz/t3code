import { FFT, Framer, OverlapAdd, rms } from "./dsp.ts";
import { audio, AudioOut, num, str } from "./kit.ts";
import { WhenNoisy } from "./denoise-when.ts";
import { f32, SR, type CreateProcessor } from "./types.ts";

/** DPDFNet2: stronger than GTCRN, still live. Its state must start from the levels it was trained on. */
export const dpdfnet: CreateProcessor = (c) => {
  const N = 320,
    HOP = 160,
    fft = new FFT(N),
    win = Float64Array.from({ length: N }, (_, i) =>
      Math.sin((Math.PI / 2) * Math.sin((Math.PI * (i + 0.5)) / N) ** 2),
    ),
    frames = new Framer(N, HOP, HOP),
    ola = new OverlapAdd(N, HOP),
    // It looks four frames ahead.
    AHEAD = 4 * HOP,
    out = new AudioOut(c, HOP + AHEAD),
    re = new Float64Array(N),
    im = new Float64Array(N),
    mix = num(c, "strength", 1),
    /** The frames that came in while the model still looked ahead. */
    late: Float32Array[] = [],
    state = new Float32Array(45_424),
    when = c.params.when === "noisy" ? new WhenNoisy(c, HOP, SR / N) : undefined;
  for (let i = 0; i < 32; i++) state[i] = -60 - (30 * i) / 31;
  for (let i = 0; i < 96; i++) state[32 + i] = 1e-3 - (9e-4 * i) / 95;
  let first = true;
  const enhance = async (spec: Float32Array) => {
    const r = await c.run(
      "dpdfnet",
      {
        spec: f32(spec, [1, 1, 161, 2]),
        ...(first ? { state_in: f32(state, [state.length]) } : {}),
      },
      { carry: { state_out: "state_in" }, reset: first },
    );
    first = false;
    return r.spec_e!.data as Float32Array;
  };
  const step = async (frame: Float32Array) => {
    for (let i = 0; i < N; i++) {
      re[i] = frame[i]! * win[i]!;
      im[i] = 0;
    }
    fft.run(re, im);
    const spec = new Float32Array(322);
    for (let k = 0; k < 161; k++) {
      spec[2 * k] = re[k]!;
      spec[2 * k + 1] = im[k]!;
    }
    const heard = when?.push(spec) ?? [spec];
    let e: Float32Array = spec;
    for (const s of heard) e = await enhance(s);
    late.push(spec);
    const was = late.length > AHEAD / HOP ? late.shift() : undefined,
      part = mix * (when?.wet ?? 1);
    for (let k = 0; k < N; k++) {
      const m = k <= 160 ? k : N - k;
      re[k] = e[2 * m]! * part + (was?.[2 * m] ?? 0) * (1 - part);
      im[k] = (e[2 * m + 1]! * part + (was?.[2 * m + 1] ?? 0) * (1 - part)) * (k <= 160 ? 1 : -1);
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
      for (const f of frames.push(new Float32Array(N + AHEAD))) await step(f);
      out.end();
      when?.end();
    },
  };
};

/** ZipEnhancer looks two seconds at a time, a quarter second of which is thrown away on each side. */
export const zipenhancer: CreateProcessor = (c) => {
  const N = 400,
    HOP = 100,
    SPAN = 32_000,
    EDGE = 4000,
    T = SPAN / HOP + 1,
    fft = new FFT(N),
    win = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)),
    frames = new Framer(SPAN, SPAN - 2 * EDGE, EDGE),
    out = new AudioOut(c),
    re = new Float64Array(N),
    im = new Float64Array(N),
    mix = num(c, "strength", 1);
  const step = async (x: Float32Array) => {
    const level = rms(x);
    if (level < 1e-5) return out.push(new Float32Array(SPAN - 2 * EDGE));
    const mag = new Float32Array(201 * T),
      pha = new Float32Array(201 * T),
      half = N / 2;
    for (let t = 0; t < T; t++) {
      for (let i = 0; i < N; i++) {
        let at = t * HOP - half + i;
        if (at < 0) at = -at;
        if (at >= SPAN) at = 2 * SPAN - 2 - at;
        re[i] = (x[at]! / level) * win[i]!;
        im[i] = 0;
      }
      fft.run(re, im);
      for (let k = 0; k < 201; k++) {
        mag[k * T + t] = Math.hypot(re[k]!, im[k]!) ** 0.3;
        pha[k * T + t] = Math.atan2(im[k]!, re[k]!);
      }
    }
    const r = await c.run("zipenhancer", {
        noisy_mag: f32(mag, [1, 201, T]),
        noisy_pha: f32(pha, [1, 201, T]),
      }),
      a = r.amp_g!.data as Float32Array,
      p = r.pha_g!.data as Float32Array,
      sum = new Float64Array(SPAN + N),
      norm = new Float64Array(SPAN + N);
    for (let t = 0; t < T; t++) {
      for (let k = 0; k < N; k++) {
        const m = k <= 200 ? k : N - k,
          v = Math.max(0, a[m * T + t]!) ** (1 / 0.3),
          q = p[m * T + t]!;
        re[k] = v * Math.cos(q);
        im[k] = v * Math.sin(q) * (k <= 200 ? 1 : -1);
      }
      fft.run(re, im, true);
      for (let i = 0; i < N; i++) {
        sum[t * HOP + i]! += (re[i]! / N) * win[i]!;
        norm[t * HOP + i]! += win[i]! * win[i]!;
      }
    }
    out.push(
      Float32Array.from(
        { length: SPAN - 2 * EDGE },
        (_, i) =>
          (sum[EDGE + half + i]! / norm[EDGE + half + i]!) * level * mix + x[EDGE + i]! * (1 - mix),
      ),
    );
  };
  return {
    async push(_, item) {
      out.input(audio(item));
      for (const x of frames.push(audio(item).x)) await step(x);
    },
    async flush() {
      for (const x of frames.push(new Float32Array(2 * SPAN))) await step(x);
      out.end();
    },
  };
};

/** Noise at a chosen distance from the voice. The same recording always gets the same noise. */
export const noise: CreateProcessor = (c) => {
  const kind = str(c, "kind", "pink"),
    under = 10 ** (-num(c, "snr", 10) / 20),
    pink = new Float64Array(3);
  let seed = 0x2545f491,
    loud = 0;
  const white = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 2 ** 31 - 1;
  };
  return {
    push(_, item) {
      const { t, x } = audio(item);
      loud = Math.max(rms(x), loud * 0.998);
      const level = loud * under;
      c.emit("out", "audio", {
        t,
        x: x.map((v, i) => {
          let n: number;
          if (kind === "hum") {
            const w = (2 * Math.PI * 50 * (t + i)) / SR;
            n =
              0.9 * Math.sin(w) +
              0.7 * Math.sin(2 * w) +
              0.5 * Math.sin(3 * w) +
              0.3 * Math.sin(5 * w);
          } else if (kind === "white") n = white() * 1.73;
          else {
            const w = white();
            pink[0] = 0.99765 * pink[0]! + w * 0.099046;
            pink[1] = 0.963 * pink[1]! + w * 0.2965164;
            pink[2] = 0.57 * pink[2]! + w * 1.0526913;
            n = (pink[0]! + pink[1]! + pink[2]! + w * 0.1848) * 0.75;
          }
          return Math.max(-1, Math.min(1, v + n * level));
        }),
      });
    },
  };
};

/** Two read heads that move along a short delay line and fade into each other. */
export const pitch: CreateProcessor = (c) => {
  const SPAN = 960,
    ratio = 2 ** (num(c, "steps", 4) / 12),
    line = new Float32Array(4096),
    out = new AudioOut(c, SPAN / 2);
  let at = 0,
    phase = 0;
  const read = (back: number) => {
    const p = at - back,
      i = Math.floor(p),
      f = p - i;
    return line[i & 4095]! * (1 - f) + line[(i + 1) & 4095]! * f;
  };
  const run = (x: Float32Array) =>
    out.push(
      x.map((v) => {
        line[at & 4095] = v;
        const other = (phase + 0.5) % 1,
          y =
            read(phase * SPAN + 1) * Math.sin(Math.PI * phase) ** 2 +
            read(other * SPAN + 1) * Math.sin(Math.PI * other) ** 2;
        phase = (((phase + (1 - ratio) / SPAN) % 1) + 1) % 1;
        at++;
        return y;
      }),
    );
  return {
    push(_, item) {
      out.input(audio(item));
      run(audio(item).x);
    },
    flush() {
      run(new Float32Array(SPAN));
      out.end();
    },
  };
};

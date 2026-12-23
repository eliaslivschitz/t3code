import { FFT } from "./dsp.ts";

const slaney = {
  to: (f: number) => (f < 1000 ? (f * 3) / 200 : 15 + (27 * Math.log(f / 1000)) / Math.log(6.4)),
  from: (m: number) => (m < 15 ? (m * 200) / 3 : 1000 * 6.4 ** ((m - 15) / 27)),
};
const htk = {
  to: (f: number) => 2595 * Math.log10(1 + f / 700),
  from: (m: number) => 700 * (10 ** (m / 2595) - 1),
};
/** Reads one mel band out of the 201 power values of a 400-point transform at 16 kHz. */
export function melBank(scale: "slaney" | "htk", bands: number) {
  const s = scale === "htk" ? htk : slaney,
    top = s.to(8000),
    hz = Array.from({ length: bands + 2 }, (_, i) => s.from((top * i) / (bands + 1))),
    rows = Array.from({ length: bands }, (_, b) => {
      const w: number[] = [];
      let from = 0;
      for (let k = 0; k <= 200; k++) {
        const f = k * 40,
          v = Math.min(
            (f - hz[b]!) / (hz[b + 1]! - hz[b]!),
            (hz[b + 2]! - f) / (hz[b + 2]! - hz[b + 1]!),
          );
        if (v > 0) {
          if (!w.length) from = k;
          w.push(scale === "htk" ? v : (v * 2) / (hz[b + 2]! - hz[b]!));
        }
      }
      return { from, w: Float64Array.from(w) };
    });
  return (power: Float64Array, band: number) => {
    const { from, w } = rows[band]!;
    let e = 0;
    for (let i = 0; i < w.length; i++) e += power[from + i]! * w[i]!;
    return e;
  };
}
const banks = new Map<number, ReturnType<typeof melBank>>();
/** The log-mel picture every Whisper-family model takes: `bands` rows of one value per 10 ms. */
export function whisperMel(x: Float32Array, bands: number) {
  let bank = banks.get(bands);
  if (!bank) banks.set(bands, (bank = melBank("slaney", bands)));
  const fft = new FFT(400),
    frames = Math.floor(x.length / 160),
    data = new Float32Array(bands * frames),
    re = new Float64Array(400),
    im = new Float64Array(400),
    win = Float64Array.from(
      { length: 400 },
      (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 400),
    );
  let top = -Infinity;
  for (let t = 0; t < frames; t++) {
    for (let i = 0; i < 400; i++) {
      let at = t * 160 - 200 + i;
      if (at < 0) at = -at;
      if (at >= x.length) at = 2 * x.length - 2 - at;
      re[i] = x[at]! * win[i]!;
      im[i] = 0;
    }
    fft.run(re, im);
    for (let k = 0; k <= 200; k++) re[k] = re[k]! * re[k]! + im[k]! * im[k]!;
    for (let b = 0; b < bands; b++) {
      const v = Math.log10(Math.max(1e-10, bank(re, b)));
      data[b * frames + t] = v;
      if (v > top) top = v;
    }
  }
  for (let i = 0; i < data.length; i++) data[i] = (Math.max(data[i]!, top - 8) + 4) / 4;
  return { data, frames };
}

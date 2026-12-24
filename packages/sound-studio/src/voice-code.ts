import { loudest } from "./processors.ts";
import { SR } from "./types.ts";

/** Longer recordings give their loudest stretch: no node uses more of a voice than this. */
const SECONDS = 8;
/** ADPCM: every sample is four bits, the distance from the last one in steps that grow and shrink. */
const STEPS = Array.from({ length: 89 }, (_, i) => Math.floor(7 * 1.1 ** i)),
  MOVES = [-1, -1, -1, -1, 2, 4, 6, 8];
const within = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v));

class Adpcm {
  private last = 0;
  private i = 0;
  /** The code that comes closest to this sample. */
  code(sample: number) {
    const far = sample - this.last;
    return Math.min(7, Math.floor((Math.abs(far) * 4) / STEPS[this.i]!)) | (far < 0 ? 8 : 0);
  }
  /** The sample that a code stands for. Both sides follow the same codes, so they stay together. */
  sample(code: number) {
    const step = STEPS[this.i]!,
      far = ((code & 7) * step) / 4 + step / 8;
    this.last = within(this.last + (code & 8 ? -far : far), -32768, 32767);
    this.i = within(this.i + MOVES[code & 7]!, 0, STEPS.length - 1);
    return this.last;
  }
}

export function base64(bytes: Uint8Array) {
  let text = "";
  for (let at = 0; at < bytes.length; at += 8192)
    text += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return btoa(text);
}
/** A saved voice as text, small enough to live in the settings of a server: about 11 KB a second. */
export function encodeVoice(voice: Float32Array): string {
  const x = voice.length > SECONDS * SR ? loudest(voice, SECONDS) : voice,
    coder = new Adpcm(),
    bytes = new Uint8Array(Math.ceil(x.length / 2));
  x.forEach((v, i) => {
    const code = coder.code(within(v, -1, 1) * 32767);
    coder.sample(code);
    bytes[i >> 1]! |= code << (4 * (i & 1));
  });
  return base64(bytes);
}
export function decodeVoice(text: string): Float32Array {
  const coder = new Adpcm(),
    bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  return Float32Array.from(
    { length: bytes.length * 2 },
    (_, i) => coder.sample((bytes[i >> 1]! >> (4 * (i & 1))) & 15) / 32767,
  );
}

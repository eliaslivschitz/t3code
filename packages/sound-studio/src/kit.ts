import { concat, Fbank, Framer, meanUnit, rms, unit } from "./dsp.ts";
import { f32, i64, SR, type AudioItem, type Item, type NodeContext } from "./types.ts";

export const num = (c: NodeContext, key: string, fallback: number) => {
  const v = Number(c.params[key]);
  return Number.isFinite(v) ? v : fallback;
};
export const str = (c: NodeContext, key: string, fallback: string) =>
  String(c.params[key] ?? fallback);

/** Sends a node's audio on in tenths of a second, on the clock of the audio that came in. */
export class AudioOut {
  private readonly c: NodeContext;
  private readonly port: string;
  private skip: number;
  private at = -1;
  private parts: Float32Array[] = [];
  private held = 0;
  private got = 0;
  private sent = 0;
  constructor(c: NodeContext, skip = 0, port = "out") {
    this.c = c;
    this.port = port;
    this.skip = skip;
  }
  /** Call for every item that comes in, before processing it. */
  input(item: AudioItem) {
    if (this.at < 0) this.at = item.t;
    this.got += item.x.length;
  }
  push(x: Float32Array) {
    if (this.skip > 0) {
      const cut = Math.min(this.skip, x.length);
      this.skip -= cut;
      x = x.subarray(cut);
    }
    if (!x.length) return;
    this.parts.push(x);
    this.held += x.length;
    if (this.held >= 1600) this.send();
  }
  end() {
    this.send();
  }
  private send() {
    // Never more than came in, however much silence was pushed through to get the last of it out.
    const most = this.got - this.sent;
    let x = concat(this.parts);
    this.parts = [];
    this.held = 0;
    if (x.length > most) x = x.slice(0, Math.max(0, most));
    if (!x.length) return;
    this.c.emit(this.port, "audio", { t: this.at + this.sent, x });
    this.sent += x.length;
  }
}

export const audio = (item: Item) => item as AudioItem;

/** Holds audio until `ready` samples of it can be used, then gives back exactly those. */
export class Held {
  t = -1;
  private parts: Float32Array[] = [];
  length = 0;
  push({ t, x }: AudioItem) {
    if (this.t < 0) this.t = t;
    this.parts.push(x);
    this.length += x.length;
  }
  get end() {
    return this.t < 0 ? -1 : this.t + this.length;
  }
  peek(n: number) {
    const out = new Float32Array(Math.min(n, this.length));
    let at = 0;
    for (const p of this.parts) {
      if (at >= out.length) break;
      const some = p.subarray(0, out.length - at);
      out.set(some, at);
      at += some.length;
    }
    return out;
  }
  take(n: number) {
    const out = this.peek(n);
    let whole = 0,
      left = out.length;
    while (whole < this.parts.length && this.parts[whole]!.length <= left)
      left -= this.parts[whole++]!.length;
    this.parts.splice(0, whole);
    if (left) this.parts[0] = this.parts[0]!.subarray(left);
    this.length -= out.length;
    this.t += out.length;
    return out;
  }
}

export const embedding = async (c: NodeContext, model: string, x: Float32Array) => {
  // ReDimNet hears the samples themselves, the others a mean-free Kaldi spectrogram.
  const wave = model === "spk-redim",
    f = wave ? x : Fbank.all(x, true),
    r = await c.run(
      model,
      wave ? { waveform: f32(f, [1, f.length]) } : { x: f32(f, [1, f.length / 80, 80]) },
    );
  return unit(Object.values(r)[0]!.data as Float32Array);
};
export const BLOCK = 8000;
/** The saved voice as half-second embeddings averaged into one: the length the NPU build accepts. */
export async function voiceVector(c: NodeContext, model: string) {
  if (c.voice.length < SR) return undefined;
  const level: number[] = [];
  for (let a = 0; a + BLOCK <= c.voice.length; a += BLOCK) level.push(rms(c.voice, a, a + BLOCK));
  const floor = Math.max(...level) * 0.25,
    rows: Float32Array[] = [];
  for (let i = 0; i < level.length && rows.length < 24; i++)
    if (level[i]! >= floor)
      rows.push(await embedding(c, model, c.voice.subarray(i * BLOCK, (i + 1) * BLOCK)));
  return meanUnit(rows);
}

/** How likely each 32 ms is to hold speech. */
export class Speech {
  private readonly c: NodeContext;
  private readonly frames = new Framer(512, 512);
  private first = true;
  /** The model wants the last 64 samples of the previous frame in front of each one. */
  private before: Float32Array = new Float32Array(64);
  constructor(c: NodeContext) {
    this.c = c;
  }
  async *push(x: Float32Array) {
    for (const f of this.frames.push(x)) {
      const r = await this.c.run(
        "vad",
        { input: f32(concat([this.before, f]), [1, 576]), sr: i64([SR], []) },
        {
          carry: { stateN: "state" },
          reset: this.first,
        },
      );
      this.first = false;
      this.before = f.slice(-64);
      yield { v: (r.output!.data as Float32Array)[0]!, x: f };
    }
  }
}

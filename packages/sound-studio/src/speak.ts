import { peak, resample } from "./dsp.ts";
import { num, str } from "./kit.ts";
import { READERS } from "./names.ts";
import { blocks, sounds, symbols, type Lang, type Reader } from "./say.ts";
import {
  f32,
  FULL,
  i64,
  SR,
  type CreateProcessor,
  type NodeContext,
  type Tensor,
  type TextItem,
} from "./types.ts";
import { textRules } from "./written.ts";

/** The model draws speech in columns of 144 numbers, each worth 3,072 samples. */
const ROWS = 144,
  FRAME = 3072,
  /** From noise to speech in eight steps, held to the text four times stronger than to the sound. */
  STEPS = 8,
  HOLD = 4,
  LOUDEST = 0.95;

interface Voice {
  readonly style_ttl: Tensor;
  readonly style_dp: Tensor;
  /** How much slower than its natural pace this voice reads each language. */
  readonly pace: Readonly<Record<string, number>>;
}
export function readVoice(json: string): Voice {
  const v = JSON.parse(json) as Record<"style_ttl" | "style_dp", { data: number[][][] }> & {
      speed_scale: Record<string, number>;
    },
    flat = (rows: number[][][]) =>
      f32(Float32Array.from(rows.flat(2)), [1, rows[0]!.length, rows[0]![0]!.length]);
  return {
    style_ttl: flat(v.style_ttl.data),
    style_dp: flat(v.style_dp.data),
    pace: v.speed_scale,
  };
}

/** Always the same noise, so the same text always sounds the same. */
function noise(n: number) {
  const x = new Float32Array(n);
  let s = 42;
  const random = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  for (let i = 0; i < n; i++)
    x[i] = Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  return x;
}

/** One sentence as sound, FULL samples a second. */
export async function utter(
  c: Pick<NodeContext, "run">,
  ids: readonly number[],
  lang: Lang,
  voice: Voice,
  speed: number,
  steps = STEPS,
) {
  const { style_ttl, style_dp } = voice,
    one = (v: number) => f32(Float32Array.of(v), [1]),
    ones = (n: number) => f32(new Float32Array(n).fill(1), [1, 1, n]),
    text_ids = i64(ids, [1, ids.length]),
    text_mask = ones(ids.length),
    { duration } = await c.run("speak-time", { text_ids, style_dp, text_mask }),
    seconds = (duration!.data[0] as number) / (speed * (voice.pace[lang] ?? 1)),
    width = Math.max(1, Math.ceil(Math.trunc(seconds * FULL) / FRAME)),
    latent_mask = ones(width),
    text_emb = (await c.run("speak-text", { text_ids, style_ttl, text_mask })).text_emb!;
  let latent = f32(noise(ROWS * width), [1, ROWS, width]);
  for (let step = 0; step < steps; step++)
    latent = (
      await c.run("speak-draw", {
        noisy_latent: latent,
        text_emb,
        style_ttl,
        latent_mask,
        text_mask,
        current_step: one(step),
        total_step: one(steps),
        cfg_scale: one(HOLD),
      })
    ).denoised_latent!;
  const wave = (await c.run("speak-wave", { latent })).waveform!.data as Float32Array,
    top = peak(wave);
  return top > LOUDEST ? wave.map((v) => (v * LOUDEST) / top) : wave;
}

/** Everything needed to say a text besides the voice: how it is read and how sounds are numbered. */
export async function reader(c: Pick<NodeContext, "text" | "bytes">) {
  const rules = await textRules((await c.bytes("say-rules")) as Uint8Array<ArrayBuffer>);
  let words: Promise<string> | undefined;
  return {
    read: {
      rules,
      dictionary: () => (words ??= c.text("say-english").then((s) => `\n${s}`)),
    } satisfies Reader,
    ids: (JSON.parse(await c.text("speak-symbols")) as { char_to_id: Record<string, number> })
      .char_to_id,
  };
}

/** Reads every finished line aloud, a sentence at a time. */
export const speak: CreateProcessor = async (c) => {
  const { read, ids } = await reader(c),
    name = str(c, "voice", "noa"),
    voice = readVoice(await c.text(`voice-${name}`)),
    speed = num(c, "speed", 1),
    who = {
      // Men and women say "רוצה" about themselves differently, so the words go with the voice.
      speaker: READERS.find(([file]) => file === name)?.[2] ? 2 : 1,
      listener: num(c, "listener", 0),
    },
    said = new Set<string>(),
    say = async (text: string, heard?: (full: Float32Array) => void, steps?: number) => {
      for (const block of blocks(text)) {
        const { lang, parts } = await sounds(c, read, block, who);
        for (const part of parts) {
          const full = await utter(c, symbols(part, lang, ids), lang, voice, speed, steps);
          heard?.(full);
        }
      }
    };
  // Loads the models with a word that nobody hears, so that the first sentence does not wait.
  await say("כן", undefined, 1);
  return {
    async push(_, item) {
      const x = item as TextItem,
        t = Math.round(x.t1 * SR);
      if (!x.final || said.has(x.id)) return;
      said.add(x.id);
      await say(x.text, (full) => c.emit("out", "audio", { t, x: resample(full, FULL, SR), full }));
    },
  };
};

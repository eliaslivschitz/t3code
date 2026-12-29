import { audio, Speech, str } from "./kit.ts";
import { whisperMel } from "./mel.ts";
import {
  f32,
  i64,
  SR,
  type CreateProcessor,
  type NodeContext,
  type TextItem,
  type Word,
} from "./types.ts";

const argmax = (v: Float32Array, from = 0, to = v.length) => {
  let best = from;
  for (let i = from + 1; i < to; i++) if (v[i]! > v[best]!) best = i;
  return best;
};
/**
 * The log of the share that the model gave the piece it chose, among all that it could have written
 * there. No number when one of its logits is none.
 */
export function logChance(logit: Float32Array, chosen: number) {
  const top = logit[chosen]!;
  let sum = 0;
  for (let i = 0; i < logit.length; i++) sum += Math.exp(logit[i]! - top);
  return -Math.log(sum);
}
/** Letters and digits spell a word. Punctuation and vowel marks say nothing of how sure it is. */
export const spells = (piece: string) => /[\p{L}\p{N}]/u.test(piece);
/**
 * How sure the model was of a word, from the logs of the chances of its pieces, added up: the chance
 * of having written just them. None when a piece had no chance that is a number. One too small to
 * write stays the smallest number above 0, 5e-324, because 0 would read as a word without a score.
 */
export const sureOf = (logs: number) =>
  Number.isFinite(logs) ? Math.exp(logs) || Number.MIN_VALUE : undefined;
const flag = (on: boolean) => ({
  type: "bool" as const,
  data: Uint8Array.of(on ? 1 : 0),
  dims: [1],
});
/** Greedy text from an encoder-decoder whose layers remember what was already said. */
async function write(
  c: NodeContext,
  o: {
    readonly model: string;
    readonly layers: number;
    readonly prompt: readonly number[];
    readonly end: number;
    readonly never?: number;
    /** To tell how sure it was of each piece, as `logChance`: a pass over all that it could write. */
    readonly scored?: boolean;
    readonly most: number;
    readonly hidden: Parameters<NodeContext["run"]>[1][string];
    readonly extra?: Parameters<NodeContext["run"]>[1];
  },
) {
  const link = (part: "decoder" | "encoder") =>
      Array.from({ length: o.layers }, (_, l) =>
        ["key", "value"].map((k) => [
          `present.${l}.${part}.${k}`,
          `past_key_values.${l}.${part}.${k}`,
        ]),
      ).flat(),
    own = Object.fromEntries(link("decoder")),
    // The layers keep what they need of it after the first step, so later steps send almost nothing.
    spent = f32(new Float32Array(o.hidden.dims[2]!), [1, 1, o.hidden.dims[2]!]),
    both = { ...own, ...Object.fromEntries(link("encoder")) },
    said: number[] = [],
    logs: number[] = [];
  let next = o.prompt;
  for (let n = 0; n < o.most; n++) {
    const logits = (
      await c.run(
        o.model,
        {
          input_ids: i64(next, [1, next.length]),
          encoder_hidden_states: n ? spent : o.hidden,
          use_cache_branch: flag(n > 0),
          ...o.extra,
        },
        { carry: n ? own : both, reset: n === 0 },
      )
    ).logits!;
    const size = logits.dims[2]!,
      last = (logits.data as Float32Array).slice(-size);
    if (o.never !== undefined) last[o.never] = -Infinity;
    const id = argmax(last);
    if (id === o.end) break;
    said.push(id);
    if (o.scored) logs.push(logChance(last, id));
    // The same few tokens three times over means it is stuck.
    const stuck = [2, 4, 8, 12].find(
      (k) =>
        said.length >= 3 * k &&
        said.slice(-k).join() === said.slice(-2 * k, -k).join() &&
        said.slice(-k).join() === said.slice(-3 * k, -2 * k).join(),
    );
    if (stuck) return { ids: said.slice(0, -2 * stuck), logs: logs.slice(0, -2 * stuck) };
    next = [id];
  }
  return { ids: said, logs };
}

const SOT = 50_258,
  EOT = 50_257,
  WHISPER_LANGUAGE: Record<string, number> = {
    he: 50_279,
    en: 50_259,
    ar: 50_272,
    ru: 50_263,
    fr: 50_265,
  };
function whisperReader(json: string) {
  const vocab = (JSON.parse(json) as { model: { vocab: Record<string, number> } }).model.vocab,
    pieces: string[] = [];
  for (const [piece, id] of Object.entries(vocab)) pieces[id] = piece;
  // GPT-2 writes every byte as a printable character.
  const byte = new Map<string, number>();
  let extra = 256;
  for (let b = 0; b < 256; b++) {
    const shown = (b >= 33 && b <= 126) || (b >= 161 && b <= 172) || b >= 174;
    byte.set(String.fromCharCode(shown ? b : extra++), b);
  }
  const bytes = (id: number) =>
      id < EOT ? [...(pieces[id] ?? "")].map((ch) => byte.get(ch) ?? 32) : [],
    read = (all: readonly number[]) => new TextDecoder().decode(Uint8Array.from(all)).trim();
  return {
    read: (ids: readonly number[]) => read(ids.flatMap(bytes)),
    /**
     * A score for each of the words: the chance of the pieces that spell it, together. A piece
     * begins a word where it begins with a space, and a word of punctuation alone has no score, with
     * a space before it or without. There are none unless the pieces fall into exactly these words.
     */
    sure(ids: readonly number[], chances: readonly number[], words: readonly string[]) {
      const groups: { all: number[]; logs: number }[] = [];
      ids.forEach((id, i) => {
        const own = bytes(id);
        if (!own.length) return;
        const begins = own[0] === 32 || !groups.length;
        if (begins) groups.push({ all: [], logs: 0 });
        const group = groups.at(-1)!,
          text = read(own);
        group.all.push(...own);
        // Hebrew letters are often cut between two pieces, so a part of a character counts as spelling.
        if (spells(text) || (begins && !text) || text.includes("\uFFFD")) group.logs += chances[i]!;
      });
      return groups.length === words.length && groups.every((g, i) => read(g.all) === words[i])
        ? groups.map((g, i) => (spells(words[i]!) ? sureOf(g.logs) : undefined))
        : undefined;
    },
  };
}
/** Whisper hears whole sentences: it waits for a pause and writes everything said until then. */
export const whisper: CreateProcessor = async (c) => {
  const speech = new Speech(c),
    reader = whisperReader(await c.text("whisper-tokens")),
    lang = str(c, "lang", "he"),
    MOST = 28 * SR;
  let end = -1,
    parts: { x: Float32Array; v: number }[] = [],
    quiet = 0,
    talked = 0,
    count = 0;
  const hear = async (heard: typeof parts, t: number) => {
    const x = new Float32Array(30 * SR);
    heard.forEach((p, i) => x.set(p.x, i * 512));
    const { data, frames } = whisperMel(x, 128),
      hidden = (await c.run("whisper-enc", { input_features: f32(data, [1, 128, frames]) }))
        .last_hidden_state!,
      common = { model: "whisper-dec", layers: 4, end: EOT, hidden };
    let spoken = WHISPER_LANGUAGE[lang];
    if (spoken === undefined) {
      const [first] = (await write(c, { ...common, prompt: [SOT], most: 1 })).ids;
      spoken = first! > SOT && first! < 50_360 ? first! : WHISPER_LANGUAGE.he!;
    }
    const seconds = (heard.length * 512) / SR,
      { ids, logs } = await write(c, {
        ...common,
        prompt: [SOT, spoken, 50_360, 50_364],
        most: Math.min(440, Math.ceil(seconds * 12) + 20),
        scored: true,
      }),
      text = reader.read(ids);
    if (!text) return;
    // It gives no times, so the letters are spread over the moments that held speech.
    const voiced = heard.flatMap((p, i) => (p.v >= 0.35 ? [i] : [])),
      spots = voiced.length ? voiced : heard.map((_, i) => i),
      list = text.split(/\s+/),
      scores = reader.sure(ids, logs, list),
      letters = list.reduce((n, w) => n + w.length + 1, 0);
    let at = 0;
    const when = (letter: number) =>
      (t +
        spots[Math.min(spots.length - 1, Math.floor((letter / letters) * spots.length))]! * 512) /
      SR;
    const words: Word[] = list.map((w, i) => {
      const t0 = when(at),
        score = scores?.[i];
      at += w.length + 1;
      return {
        text: w,
        t0,
        t1: Math.max(t0 + 0.05, when(at - 0.5)),
        ...(score !== undefined && { sure: score }),
      };
    });
    c.emit("out", "text", {
      id: `h${count++}`,
      t0: words[0]!.t0,
      t1: words.at(-1)!.t1,
      text,
      final: true,
      words,
    });
  };
  const cut = async (n: number) => {
    const heard = parts.slice(0, n),
      t = end - parts.length * 512;
    parts = parts.slice(n);
    talked = parts.filter((p) => p.v >= 0.5).length;
    await hear(heard, t);
  };
  return {
    async push(_, item) {
      const { t, x } = audio(item);
      if (end < 0) end = t;
      for await (const f of speech.push(x)) {
        parts.push(f);
        end += 512;
        if (f.v >= 0.5) {
          talked++;
          quiet = 0;
        } else quiet++;
        if (talked < 6) {
          // Nothing said yet; a little is kept so the first sound is not cut.
          if (parts.length > 40) parts.splice(0, parts.length - 12);
        } else if (quiet * 512 >= 0.6 * SR && parts.length * 512 > 2 * SR) await cut(parts.length);
        else if (parts.length * 512 >= MOST) {
          // No pause in 28 seconds: cut at the quietest moment of the last eight.
          let best = parts.length - 1;
          for (let i = parts.length - 250; i < parts.length; i++)
            if (parts[i]!.v <= parts[best]!.v) best = i;
          await cut(best);
        }
      }
    },
    async flush() {
      if (talked >= 3) await cut(parts.length);
    },
  };
};

/** The pieces of a SentencePiece file with their scores: field 1 of the protobuf, string and float. */
function readPieces(b: Uint8Array) {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength),
    text = new TextDecoder(),
    scores = new Map<string, number>();
  let at = 0;
  const varint = () => {
    let v = 0,
      shift = 1;
    for (;;) {
      const x = b[at++]!;
      v += (x & 127) * shift;
      if (x < 128) return v;
      shift *= 128;
    }
  };
  while (at < b.length) {
    const tag = varint();
    if ((tag & 7) !== 2) {
      if ((tag & 7) === 0) varint();
      else at += (tag & 7) === 5 ? 4 : 8;
      continue;
    }
    const size = varint(),
      stop = at + size;
    if (tag >> 3 !== 1) {
      at = stop;
      continue;
    }
    let piece = "",
      score = 0;
    while (at < stop) {
      const inner = varint();
      if (inner === 10) {
        const n = varint();
        piece = text.decode(b.subarray(at, at + n));
        at += n;
      } else if (inner === 21) {
        score = view.getFloat32(at, true);
        at += 4;
      } else varint();
    }
    scores.set(piece, score);
  }
  return scores;
}
/** The most likely way to cut a sentence into known pieces. */
export function cutPieces(scores: ReadonlyMap<string, number>, sentence: string) {
  const s = [...`\u2581${sentence.normalize("NFKC").trim().replace(/\s+/g, "\u2581")}`],
    best = new Float64Array(s.length + 1).fill(-Infinity),
    from = new Int32Array(s.length + 1);
  best[0] = 0;
  for (let a = 0; a < s.length; a++) {
    let piece = "";
    for (let b = a; b < Math.min(s.length, a + 24); b++) {
      piece += s[b]!;
      const score = scores.get(piece) ?? (b === a ? -30 : undefined);
      if (score !== undefined && best[a]! + score > best[b + 1]!) {
        best[b + 1] = best[a]! + score;
        from[b + 1] = a;
      }
    }
  }
  const out: string[] = [];
  for (let e = s.length; e > 0; e = from[e]!) out.unshift(s.slice(from[e]!, e).join(""));
  return out;
}
/** Finished Hebrew lines into English. */
export const translate: CreateProcessor = async (c) => {
  const EOS = 25_568,
    PAD = 60_268,
    scores = readPieces(await c.bytes("he-en-pieces")),
    ids = JSON.parse(await c.text("he-en-vocab")) as Record<string, number>,
    pieces: string[] = [];
  for (const [piece, id] of Object.entries(ids)) pieces[id] = piece;
  const one = async (sentence: string) => {
    const source = [...cutPieces(scores, sentence).map((p) => ids[p] ?? ids["<unk>"] ?? 1), EOS],
      mask = i64(
        source.map(() => 1),
        [1, source.length],
      ),
      hidden = (
        await c.run("he-en-enc", {
          input_ids: i64(source, [1, source.length]),
          attention_mask: mask,
        })
      ).last_hidden_state!,
      { ids: out } = await write(c, {
        model: "he-en-dec",
        layers: 6,
        prompt: [PAD],
        end: EOS,
        never: PAD,
        most: source.length * 2 + 20,
        hidden,
        extra: { encoder_attention_mask: mask },
      });
    return out
      .map((id) => pieces[id] ?? "")
      .join("")
      .replaceAll("\u2581", " ")
      .trim();
  };
  return {
    async push(_, item) {
      const x = item as TextItem;
      if (!x.final) return;
      const { words: _words, ...rest } = x;
      if (!x.text) return c.emit("out", "text", { ...rest, id: `en-${x.id}` });
      const parts = x.text.match(/[^.?!]+[.?!]*/g) ?? [x.text],
        done: string[] = [];
      for (const p of parts) if (p.trim()) done.push(await one(p));
      c.emit("out", "text", { ...rest, id: `en-${x.id}`, text: done.join(" ") });
    },
  };
};

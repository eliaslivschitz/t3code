import { StepsDictation, type StepsHost, type StepsReply } from "@t3tools/sound-studio/steps";
import { expect, it } from "vite-plus/test";
import { PROCESSORS } from "./processors.ts";
import { f32, type NodeContext, type Params, type TextItem, type Word } from "./types.ts";

const PIECES = [
    "<blk>",
    "<sos/eos>",
    "<unk>",
    "\u2581ו",
    "הלכ",
    "תי",
    ",",
    "\u2581",
    "ל",
    "\u2581ב",
    "2",
    "0",
    "\u2581ה",
    "OK",
    "\u2581שלום",
    "\u05B9",
    ".",
    "\u2581אממ",
  ],
  TOKENS = PIECES.map((piece, id) => `${piece} ${id}`).join("\n"),
  FRAMES = 32,
  TENTH = 1_600;
/** A piece and how far its logit stands above all the others. `other` is the logit of a piece that is never written. */
type Written = readonly [piece: string, margin: number, other?: number];
/** What a model that sure of each of its pieces makes of them together. */
const sure = (...margins: number[]) =>
  margins.reduce((all, margin) => all / (1 + (PIECES.length - 1) * Math.exp(-margin)), 1);

/**
 * Stands for the three models. Every window writes the pieces of its turn, one a frame, and is as
 * sure of each as the script says. A look at a window that is still filling has a script of its own.
 */
function recognizer(whole: readonly (readonly Written[])[], looks: typeof whole = []) {
  let kept = 0;
  const run: NodeContext["run"] = async (model, feeds, options = {}) => {
    if (model === "asr-dec") return { decoder_out: f32(new Float32Array(3), [1, 3]) };
    if (model === "asr-join") {
      const [piece, margin, other] = feeds.encoder_out!.data as Float32Array,
        logit = new Float32Array(PIECES.length);
      logit[1] = other!;
      logit[piece!] = margin!;
      return { logit: f32(logit, [1, PIECES.length]) };
    }
    if (options.reset) kept = 0;
    const out = new Float32Array(FRAMES * 3);
    ((options.peek ? looks : whole)[kept] ?? []).forEach(([piece, margin, other = 0], k) =>
      out.set([PIECES.indexOf(piece), margin, other], k * 3),
    );
    if (!options.peek) kept++;
    return { encoder_out: f32(out, [1, FRAMES, 3]) };
  };
  return run;
}

const context = (given: Pick<NodeContext, "params" | "emit"> & Partial<NodeContext>) => ({
  run: () => Promise.reject(new Error("no model")),
  text: async () => TOKENS,
  bytes: async () => new Uint8Array(),
  voice: new Float32Array(0),
  note: () => undefined,
  tool: () => Promise.reject(new Error("no tool")),
  ...given,
});
/** Three seconds from a microphone, a tenth at a time: two windows, and what the end still holds. */
async function dictate(params: Params, run: NodeContext["run"], tenths = 30) {
  const clock = { ms: 0 },
    items: TextItem[] = [],
    node = await PROCESSORS.zipformer!(
      context({
        params,
        now: () => clock.ms,
        emit: (_port, _kind, item) => items.push(item as TextItem),
        run,
      }),
    );
  for (let at = 0; at < tenths * TENTH; at += TENTH) {
    clock.ms = (at + TENTH) / 16;
    await node.push("in", { t: at, x: new Float32Array(TENTH) });
  }
  await node.flush?.();
  return items;
}
const scores = (words: readonly Word[] = []) => words.map((w) => [w.text, w.sure]);
const close = (value: number) => expect.closeTo(value, 10);

it("scores a word by the pieces that spell it, and not by its punctuation or vowel marks", async () => {
  const items = await dictate(
      {},
      recognizer([
        [
          [".", 1],
          ["\u2581ו", 3],
          ["הלכ", 2],
          ["תי", 1],
          [",", 0.5],
          ["\u2581", 2],
          ["ל", 1],
          ["\u2581ב", 3],
          ["2", 2],
          ["0", 1],
          ["\u2581ה", 2],
          ["OK", 1],
          ["\u2581שלום", 3],
          ["\u05B9", 0.5],
        ],
      ]),
    ),
    { text, words = [] } = items.at(-1)!;
  expect(text).toBe(". והלכתי, ל ב20 הOK שלום\u05B9");
  expect(scores(words)).toEqual([
    // Nothing spells it, so it has no score: not one of 0, and not one of 1.
    [".", undefined],
    // The letter that joins a word to the one before it is a piece of that word.
    ["והלכתי,", close(sure(3, 2, 1))],
    // A piece that only begins a word is the model's choice to begin one there.
    ["ל", close(sure(2, 1))],
    ["ב20", close(sure(3, 2, 1))],
    ["הOK", close(sure(2, 1))],
    ["שלום\u05B9", close(sure(3))],
  ]);
  expect("sure" in words[0]!).toBe(false);
});

it("gives no score to a word that a piece began and none spelled", async () => {
  const { text, words = [] } = (
    await dictate(
      {},
      recognizer([
        [
          ["\u2581", 2],
          [",", 1],
          ["\u2581שלום", 3],
          ["\u2581", 2],
        ],
      ]),
    )
  ).at(-1)!;
  expect(text).toBe(", שלום ");
  expect(scores(words)).toEqual([
    [",", undefined],
    ["שלום", close(sure(3))],
    ["", undefined],
  ]);
  expect(words.filter((word) => "sure" in word).map((word) => word.text)).toEqual(["שלום"]);
});

it("gives no score to a word when the model's own numbers for a piece of it are no numbers", async () => {
  const { words } = (
    await dictate(
      {},
      recognizer([
        [
          // A logit without an end, and then one that is no number beside the piece that is written.
          ["\u2581ו", Infinity],
          ["הלכ", 2],
          ["\u2581ב", 3, NaN],
          ["\u2581שלום", 3],
        ],
      ]),
    )
  ).at(-1)!;
  expect(scores(words)).toEqual([
    // The piece after it is a sound one, and the word still has no score.
    ["והלכ", undefined],
    ["ב", undefined],
    ["שלום", close(sure(3))],
  ]);
});

it("keeps the score of a very long word above 0, which would read as no score", async () => {
  // One word of 288 pieces, each hardly likelier than the others: their chances multiply to less
  // than any number can hold.
  const piece: Written = ["ל", 0.001],
    window = Array.from({ length: FRAMES }, () => piece),
    whole = Array.from({ length: 9 }, () => window),
    { words } = (await dictate({}, recognizer(whole), 120)).at(-1)!;
  expect(words?.map((word) => [word.text.length, word.sure])).toEqual([[288, Number.MIN_VALUE]]);
});

it("gives a guess the score of the look that wrote it, and a kept word only that of whole windows", async () => {
  const whole: Written[][] = [[["\u2581ו", 3]], [["הלכ", 2]]],
    // A look is less sure of the same pieces, as one that hears silence after them.
    looks: Written[][] = [[["\u2581ו", 1]], [["הלכ", 1]]],
    plain = await dictate({}, recognizer(whole, looks)),
    early = await dictate({ early: true }, recognizer(whole, looks)),
    kept = (items: readonly TextItem[]) => items.filter((i) => !i.guess);
  expect(early.filter((i) => i.guess).map((i) => scores(i.words))).toEqual([
    [["ו", close(sure(1))]],
    // The look goes on with a word that a whole window began, and that part is not its own.
    [["והלכ", close(sure(3, 1))]],
  ]);
  expect(scores(early.at(-1)!.words)).toEqual([["והלכ", close(sure(3, 2))]]);
  expect(kept(early)).toEqual(kept(plain));
});

it("passes the words on with their scores through the cards that only choose among them", async () => {
  const words: Word[] = [
      { text: "אממ", t0: 0.1, t1: 0.3, sure: 0.9 },
      { text: "שלום", t0: 0.4, t1: 0.8, sure: 0.4 },
      { text: "עולם", t0: 1.2, t1: 1.6 },
    ],
    said: TextItem = { id: "w0", t0: 0.1, t1: 1.6, text: "אממ שלום עולם", final: true, words },
    through = async (type: string, first?: readonly [string, unknown]) => {
      // A later text with the same id takes the place of the earlier one.
      const out = new Map<string, TextItem>(),
        node = await PROCESSORS[type]!(
          context({
            params: {},
            emit: (_port, _kind, item) => out.set((item as TextItem).id, item as TextItem),
          }),
        );
      if (first) await node.push(first[0], first[1] as never);
      await node.push("in", said);
      await node.flush?.();
      return [...out.values()].flatMap((item) => item.words ?? []);
    };
  expect(await through("fluent")).toEqual(words.slice(1));
  // Open only while the first two words are said.
  const gated = await through("gate-text", ["gate", { t: 0, n: 16_000, v: 1, on: true }]);
  expect(gated).toEqual(words.slice(0, 2));
  expect(gated[1]).toBe(words[1]);
  const spoken = await through("who-said", ["speakers", { id: "s0", t0: 0, t1: 2, speaker: 0 }]);
  expect(spoken).toEqual(words);
});

/** A dictation whose words go from the recognizer through `cards` to the draft. */
async function stepped(
  cards: readonly { readonly id: string; readonly type: string }[],
  host: Partial<StepsHost> = {},
) {
  const run = recognizer([
      [
        ["\u2581אממ", 3],
        ["\u2581שלום", 2],
        [",", 0.5],
      ],
    ]),
    way = ["mic", "words", ...cards.map((c) => c.id), "draft"],
    dictation = new StepsDictation(
      {
        nodes: [
          { id: "words", type: "zipformer", params: {} },
          ...cards.map((c) => ({ ...c, params: { ask: "to tidy" } })),
        ],
        wires: way.slice(1).map((to, i) => ({ from: way[i]!, out: "out", to, in: "in" })),
      },
      "d0",
      {
        run: (_key, model, feeds, options) => run(model, feeds, options),
        bytes: async () => new TextEncoder().encode(TOKENS),
        rewrite: async () => "Hello.",
        drop: () => undefined,
        ...host,
      },
    ),
    replies: StepsReply[] = [];
  for (let at = 0; at < 30; at++)
    replies.push(await dictation.sound(new Float32Array(TENTH), at === 29));
  await dictation.close();
  return replies;
}
const written = (replies: readonly StepsReply[]) => ({
  add: replies.map((r) => r.add).join(""),
  said: replies.flatMap((r) => r.said ?? []).map((w) => [w.text, w.sure]),
  saying: replies.find((r) => r.saying)?.saying?.map((w) => [w.text, w.sure]),
});

it("tells the words of the draft to a host that asks, and nothing new to one that does not", async () => {
  const asked = await stepped([], { words: true }),
    both = [
      ["אממ", close(sure(3))],
      ["שלום,", close(sure(2))],
    ];
  expect(written(asked)).toEqual({ add: "אממ שלום,", said: both, saying: both });
  // Each list is of the text that came with it.
  for (const { add, said, tentative, saying } of asked) {
    expect(said?.map((w) => w.text).join(" ")).toBe(add || undefined);
    expect(saying?.map((w) => w.text).join(" ")).toBe(tentative || undefined);
  }
  const silent = await stepped([]);
  expect(silent).toEqual(asked.map(({ said: _said, saying: _saying, ...reply }) => reply));
  expect(silent.some((reply) => "said" in reply || "saying" in reply)).toBe(false);
});

it("tells the words that a card left, and none once a card wrote the text anew", async () => {
  expect(written(await stepped([{ id: "fluent", type: "fluent" }], { words: true }))).toEqual({
    add: "שלום,",
    said: [["שלום,", close(sure(2))]],
    saying: [["שלום,", close(sure(2))]],
  });
  expect(written(await stepped([{ id: "tidy", type: "rewrite" }], { words: true }))).toEqual({
    add: "Hello.",
    said: [],
    saying: undefined,
  });
});

it("tells no words of a recognition that gives only text", async () => {
  const dictation = new StepsDictation({ nodes: [], wires: [] }, "d0", {
      words: true,
      run: () => Promise.reject(new Error("no model")),
      bytes: () => Promise.reject(new Error("no file")),
      rewrite: () => Promise.reject(new Error("no model")),
      drop: () => undefined,
    }),
    reply = await dictation.said("שלום עולם", "מה", true);
  await dictation.close();
  expect(reply).toMatchObject({ add: "שלום עולם", tentative: "מה" });
  expect("said" in reply || "saying" in reply).toBe(false);
});

const EOT = 50_257,
  SIZE = EOT + 1,
  /** As Whisper's list writes its pieces: a character for every byte, as GPT-2 chose them. */
  shown = (bytes: Iterable<number>) =>
    [...bytes]
      .map((b) =>
        String.fromCharCode(
          b <= 32 ? 256 + b : b >= 127 && b <= 160 ? 162 + b : b === 173 ? 323 : b,
        ),
      )
      .join(""),
  utf8 = (text: string) => new TextEncoder().encode(text),
  WHISPER = [" שלום", ",", " עו", "לם", " "].map(utf8),
  // One word in two pieces, where the first one ends in the middle of a letter. The same for a dash.
  GOOD = [...utf8(" טוב")],
  DASH = [...utf8(" —")],
  VOCAB = JSON.stringify({
    model: {
      vocab: Object.fromEntries(
        [...WHISPER, GOOD.slice(0, 2), GOOD.slice(2), DASH.slice(0, 2), DASH.slice(2)].map(
          (piece, id) => [shown(piece), id],
        ),
      ),
    },
  });
/** What the Whisper card writes of a second of speech, when its model is this sure of each piece. */
async function whisperSays(script: readonly (readonly [id: number, margin: number])[]) {
  const items: TextItem[] = [];
  let step = 0;
  const node = await PROCESSORS.whisper!(
    context({
      params: {},
      text: async () => VOCAB,
      emit: (_port, _kind, item) => items.push(item as TextItem),
      run: async (model, feeds, options = {}) => {
        if (model === "vad") {
          const loud = (feeds.input!.data as Float32Array).some((v) => v !== 0);
          return { output: f32(Float32Array.of(loud ? 0.9 : 0), [1]) };
        }
        if (model === "whisper-enc")
          return { last_hidden_state: f32(new Float32Array(4), [1, 1, 4]) };
        if (options.reset) step = 0;
        const [id, margin] = script[step++] ?? [EOT, 1],
          logits = new Float32Array(SIZE);
        logits[id] = margin;
        return { logits: f32(logits, [1, 1, SIZE]) };
      },
    }),
  );
  await node.push("in", { t: 0, x: new Float32Array(16_000).fill(0.5) });
  await node.flush?.();
  return scores(items.at(-1)?.words);
}

it("scores the words of Whisper by its own pieces, or not at all when they are not those words", async () => {
  const sureOf = (...margins: number[]) =>
    margins.reduce((all, margin) => all / (1 + (SIZE - 1) * Math.exp(-margin)), 1);
  expect(
    await whisperSays([
      [0, 14],
      [1, 10],
      [2, 12],
      [3, 10],
      [5, 12],
      [6, 11],
    ]),
  ).toEqual([
    ["שלום,", close(sureOf(14))],
    ["עולם", close(sureOf(12, 10))],
    ["טוב", close(sureOf(12, 11))],
  ]);
  // A space alone before a word that brings its own: two beginnings for one word.
  expect(
    await whisperSays([
      [4, 12],
      [0, 14],
    ]),
  ).toEqual([["שלום", undefined]]);
});

it("gives Whisper's word no score when a space began it and no piece spelled it", async () => {
  const sureOf = (...margins: number[]) =>
    margins.reduce((all, margin) => all / (1 + (SIZE - 1) * Math.exp(-margin)), 1);
  // The space alone, and then only a comma.
  expect(
    await whisperSays([
      [4, 12],
      [1, 10],
    ]),
  ).toEqual([[",", undefined]]);
  // A dash in two pieces, each of them only a part of a character.
  expect(
    await whisperSays([
      [7, 12],
      [8, 10],
    ]),
  ).toEqual([["—", undefined]]);
  // With a piece that spells, the space counts as the choice to begin a word there.
  expect(
    await whisperSays([
      [4, 12],
      [3, 10],
    ]),
  ).toEqual([["לם", close(sureOf(12, 10))]]);
  // A logit without an end leaves its word without a score, and the next word with its own.
  expect(
    await whisperSays([
      [0, Infinity],
      [2, 12],
      [3, 10],
    ]),
  ).toEqual([
    ["שלום", undefined],
    ["עולם", close(sureOf(12, 10))],
  ]);
});

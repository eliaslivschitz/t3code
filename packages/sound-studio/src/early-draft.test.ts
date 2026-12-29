import { StepsDictation, type StepsHost } from "@t3tools/sound-studio/steps";
import { expect, it } from "vite-plus/test";
import { Chain } from "./chain.ts";
import { concat } from "./dsp.ts";
import { PROCESSORS } from "./processors.ts";
import {
  f32,
  type EventItem,
  type NodeContext,
  type Params,
  type RunOptions,
  type TextItem,
} from "./types.ts";

const TOKENS = "<blk> 0\n\u2581a 1\n<sk> 2\n\u2581b 3\nc 4\n",
  FRAME = 1_600;
const sound = (seconds: number, loud: boolean) =>
  Float32Array.from({ length: seconds * 16_000 }, (_, i) => (loud ? Math.sin(i * 0.5) / 2 : 0));
const talk = concat([sound(2, true), sound(2.6, false), sound(1.4, true)]);

/** How long the models take on the clock of a test, and which look fails. */
interface Pace {
  readonly passMs?: number;
  /** The first window on top of that, as when its model is still being loaded. */
  readonly coldMs?: number;
  /** Every word that is asked for, by the time it is asked at. */
  readonly joinMs?: (at: number) => number;
  readonly fails?: number;
}

/**
 * Stands for the three models. It writes a word for every 0.32 s of sound, and which word depends
 * on how many whole windows it kept, so a look that was kept by mistake changes every word after it.
 * With `ends`, a word is only written where the sound stops, as a real model hears the padding.
 */
function recognizer(
  clock: { ms: number },
  { passMs = 0, coldMs = 0, joinMs, fails }: Pace = {},
  ends = false,
) {
  let kept = 0,
    looks = 0;
  const windows: { at: number; options: RunOptions; x: Float32Array }[] = [],
    // Every call in its order: a window, the two pieces before a word, and a dot for each frame.
    asked: string[] = [];
  const run: NodeContext["run"] = async (model, feeds, options = {}) => {
    if (model === "asr-dec") {
      const y = feeds.y!.data as BigInt64Array;
      asked.push(` d(${y[0]},${y[1]})`);
      return { decoder_out: f32(Float32Array.of(Number(y[0]), Number(y[1]), 0), [1, 3]) };
    }
    if (model === "asr-join") {
      asked.push(".");
      clock.ms += joinMs?.(clock.ms) ?? 0;
      const [loud, k, seen] = feeds.encoder_out!.data as Float32Array,
        [prev, last] = feeds.decoder_out!.data as Float32Array,
        start = ((last === 4 ? prev : last) === 1) !== (seen! % 2 === 1) ? 3 : 1,
        logit = new Float32Array(5);
      const token = ends
        ? Number(loud === 2)
        : !loud
          ? 0
          : k! % 8 === 0
            ? start
            : k! % 8 === 4 && last !== 4 && last !== 0
              ? 4
              : 0;
      logit[token] = 1;
      return { logit: f32(logit, [1, 5]) };
    }
    const x = feeds.x!.data as Float32Array,
      seen = options.reset ? 0 : kept,
      out = new Float32Array(32 * 3),
      loud = (k: number) => x.subarray(4 * k * 80, (4 * k + 4) * 80).some((v) => v > -10);
    windows.push({ at: clock.ms, options, x: x.slice() });
    asked.push("|E");
    if (options.peek && looks++ === fails) throw new Error("the look broke");
    if (!options.peek) kept = seen + 1;
    clock.ms += passMs + (windows.length === 1 ? coldMs : 0);
    for (let k = 0; k < 32; k++)
      out.set([loud(k) ? (k < 31 && !loud(k + 1) ? 2 : 1) : 0, k, seen], k * 3);
    return { encoder_out: f32(out, [1, 32, 3]) };
  };
  return { run, windows, asked };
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

/** A microphone that gives a tenth of a second at a time, each when `arrives` says it is there. */
async function dictate(
  params: Params,
  {
    ends = false,
    arrives = (end: number) => end / 16,
    x = talk,
    ...pace
  }: Pace & { ends?: boolean; arrives?: (end: number) => number; x?: Float32Array } = {},
) {
  const clock = { ms: 0 },
    model = recognizer(clock, pace, ends),
    items: (TextItem & { heard: number })[] = [];
  let heard = 0;
  const node = await PROCESSORS.zipformer!(
    context({
      params,
      now: () => clock.ms,
      emit: (_port, _kind, item) => items.push({ ...(item as TextItem), heard }),
      run: model.run,
    }),
  );
  // What it asked of the recognizer before any sound came.
  const opening = model.windows.length;
  for (let at = 0; at < x.length; at += FRAME) {
    heard = (at + FRAME) / 16_000;
    clock.ms = Math.max(clock.ms, arrives(at + FRAME));
    await node.push("in", { t: at, x: x.slice(at, at + FRAME) });
  }
  await node.flush?.();
  const sounded = model.windows.slice(opening),
    whole = sounded.filter((w) => !w.options.peek);
  return {
    items,
    whole,
    looks: sounded.length - whole.length,
    opening,
    asked: model.asked.join("").split("|").slice(1),
  };
}
const written = (items: readonly TextItem[]) =>
  items.filter((i) => i.final).map(({ id, text }) => ({ id, text }));
const texts = (items: readonly TextItem[]) => written(items).flatMap((i) => i.text || []);

it("writes exactly what it wrote before when the early draft is not chosen", async () => {
  const plain = await dictate({}),
    { items, whole, looks, opening, asked } = plain,
    ms = (seconds: number) => Math.round(seconds * 1000);
  // Taken from the processor as it was before the early draft, on this very sound.
  expect(items.map(({ id, t0, t1, text, final }) => ({ id, t0, t1, text, final }))).toEqual([
    { id: "w0", t0: 0, t1: 1.02, text: "ac bc ac bc", final: false },
    { id: "w0", t0: 0, t1: 1.8199999999999998, text: "ac bc ac bc bc bc b", final: false },
    { id: "w0", t0: 0, t1: 1.8199999999999998, text: "ac bc ac bc bc bc b", final: true },
    { id: "w1", t0: 4.34, t1: 4.86, text: "c bc", final: false },
    { id: "w1", t0: 4.34, t1: 5.82, text: "c bc ac bc ac", final: false },
    { id: "w1", t0: 4.34, t1: 5.82, text: "c bc ac bc ac", final: true },
  ]);
  expect(items.some((i) => "guess" in i)).toBe(false);
  expect([opening, looks]).toEqual([0, 0]);
  expect(whole.map((w) => w.options)).toEqual(whole.map((_, i) => ({ carry: {}, reset: i === 0 })));
  // Taken from the processor as it was before its words had a score: their times in ms, and every
  // call of a model in its order.
  expect(
    items.filter((i) => i.final).map((i) => i.words?.map((w) => [w.text, ms(w.t0), ms(w.t1)])),
  ).toEqual([
    [
      ["ac", 0, 200],
      ["bc", 20, 380],
      ["ac", 340, 700],
      ["bc", 660, 1020],
      ["bc", 980, 1340],
      ["bc", 1300, 1660],
      ["b", 1620, 1820],
    ],
    [
      ["c", 4340, 4540],
      ["bc", 4500, 4860],
      ["ac", 4820, 5180],
      ["bc", 5140, 5500],
      ["ac", 5460, 5820],
    ],
  ]);
  expect(asked).toEqual([
    "E d(-1,0). d(0,1).... d(1,4).... d(4,3).... d(3,4).... d(4,1).... d(1,4).... d(4,3).... d(3,4)...",
    "E. d(4,3).... d(3,4).... d(4,3).... d(3,4).... d(4,3)...............",
    "E................................",
    "E..................... d(3,4).... d(4,3).... d(3,4)...",
    "E. d(4,1).... d(1,4).... d(4,3).... d(3,4).... d(4,1).... d(1,4)...........",
    "E................................",
  ]);
  // The mark is for whoever shows the words. The recognizer does the same with any value of it.
  expect(await dictate({ doubt: 70 })).toEqual(plain);
});

it("shows the first words after 0.4 s of sound, and a look changes nothing that is kept", async () => {
  const plain = await dictate({}),
    early = await dictate({ early: true });
  expect(plain.items[0]).toMatchObject({ heard: 1.5, final: false });
  expect(early.items[0]).toMatchObject({ id: "w0", text: "ac b", heard: 0.4, final: false });
  expect(early.looks).toBeGreaterThan(8);
  // Every whole window is given the same sound and the same state as without looking.
  expect(early.whole).toEqual(plain.whole);
  expect(written(early.items)).toEqual(written(plain.items));
});

it("never looks while sound is waiting, or when a look would hold a whole window up", async () => {
  // A recording that is given all at once is sound that waited.
  expect((await dictate({ early: true }, { arrives: () => 0 })).looks).toBe(0);
  const plain = await dictate({}, { passMs: 500 }),
    early = await dictate({ early: true }, { passMs: 500 });
  expect(early.looks).toBeGreaterThan(0);
  const whileHearing = ({ whole }: typeof plain) =>
    whole.map((w) => w.at).filter((at) => at < talk.length / 16);
  expect(whileHearing(early)).toEqual(whileHearing(plain));
  // Only a look that had already begun when the sound ended is waited for.
  expect(early.whole.at(-1)!.at - plain.whole.at(-1)!.at).toBeLessThanOrEqual(500);
  expect(written(early.items)).toEqual(written(plain.items));
  // The first window is whole after 1.5 s. It waits neither for a look that pays for a model that
  // is still loading, nor for one that turns out slower than the pass before it.
  for (const pace of [
    { coldMs: 1_400 },
    { passMs: 40, joinMs: (at: number) => (at >= 1_200 && at < 2_000 ? 20 : 0) },
  ]) {
    const hurried = await dictate({ early: true }, pace);
    expect(hurried.looks).toBeGreaterThan(0);
    expect([hurried.whole[0]!.at, (await dictate({}, pace)).whole[0]!.at]).toEqual([1_500, 1_500]);
  }
});

it("goes on writing the same words when a look fails, and looks no more", async () => {
  const plain = await dictate({}),
    // The look that opens the models, and one that comes while a guess is shown.
    unopened = await dictate({ early: true }, { fails: 0 }),
    shown = await dictate({ early: true }, { fails: 2 });
  expect(unopened.items).toEqual(plain.items);
  expect([unopened.opening, unopened.looks]).toEqual([1, 0]);
  expect(shown.items.slice(0, 2)).toMatchObject([
    { id: "w0", text: "ac b", final: false, heard: 0.4 },
    { id: "w0", text: "", final: true, heard: 0.8 },
  ]);
  expect([shown.opening, shown.looks]).toEqual([1, 2]);
  for (const early of [unopened, shown]) {
    expect(early.whole).toEqual(plain.whole);
    expect(texts(early.items)).toEqual(texts(plain.items));
  }
});

it("takes back a guess that the whole window does not confirm, and lets nothing act on it", async () => {
  // Four seconds without a stop: only a look hears an end, where its padding begins.
  const x = concat([sound(4, true), sound(2, false)]),
    plain = await dictate({}, { ends: true, x }),
    early = await dictate({ early: true }, { ends: true, x });
  expect(early.items.slice(0, 2)).toMatchObject([
    { id: "w0", text: "a", final: false, guess: true, heard: 0.4 },
    { id: "w0", text: "", final: true, words: [], t1: 0, heard: 1.5 },
  ]);
  expect(written(early.items).filter((i) => i.text)).toEqual(
    written(plain.items).map((i) => ({ ...i, id: expect.any(String) })),
  );
  // "a" is said once, where the sound stops. A card that waits for it hears only that one.
  const events: EventItem[] = [],
    waits = await PROCESSORS.phrase!(
      context({
        params: { phrase: "a" },
        emit: (_port, _kind, item) => events.push(item as EventItem),
      }),
    );
  for (const item of early.items) await waits.push("in", item);
  expect(events.map((e) => e.t0 > 3)).toEqual([true]);
});

it("gives a look up before the next call of a model once the sound ends or nobody listens", async () => {
  for (const stop of ["end", "close"] as const) {
    const clock = { ms: 0 },
      model = recognizer(clock),
      calls: string[] = [];
    let stopped = -1;
    const chain = new Chain(
      {
        nodes: [
          { id: "mic", type: "mic", params: {} },
          { id: "words", type: "zipformer", params: { early: true } },
          { id: "draft", type: "draft", params: {} },
        ],
        wires: [
          { from: "mic", out: "out", to: "words", in: "in" },
          { from: "words", out: "out", to: "draft", in: "in" },
        ],
      },
      {
        mic: { inputs: [], outputs: [{ id: "out", kind: "audio" }] },
        draft: { inputs: [{ id: "in", kind: "text" }], outputs: [] },
      },
      {
        now: () => clock.ms,
        run: (_node, name, feeds, options) => {
          calls.push(name);
          // The first look at sound: the stop comes while its window is read.
          if (options.peek && clock.ms > 0) {
            stopped = calls.length;
            if (stop === "end") chain.end("mic");
            else chain.close();
          }
          return model.run(name, feeds, options);
        },
        bytes: async () => new TextEncoder().encode(TOKENS),
        take: () => undefined,
        fail: (_node, message) => {
          throw new Error(message);
        },
      },
    );
    for (let at = 0; at < 4 * FRAME; at += FRAME) {
      await chain.idle();
      clock.ms = (at + FRAME) / 16;
      chain.push("mic", "out", "audio", { t: at, x: talk.slice(at, at + FRAME) });
    }
    await chain.idle();
    expect(stopped).toBeGreaterThan(0);
    // Sound that ended is read to its end as a whole window, and nothing more is asked of the look.
    expect(calls.slice(stopped, stopped + 1)).toEqual(stop === "end" ? ["asr-enc"] : []);
  }
});

/** A dictation whose words go from an early Zipformer straight to the draft. */
const stepped = (clock: { ms: number }, run: StepsHost["run"], hurried?: StepsHost["hurried"]) =>
  new StepsDictation(
    {
      nodes: [{ id: "words", type: "zipformer", params: { early: true } }],
      wires: [
        { from: "mic", out: "out", to: "words", in: "in" },
        { from: "words", out: "out", to: "draft", in: "in" },
      ],
    },
    "d0",
    {
      now: () => clock.ms,
      hurried,
      run,
      bytes: async () => new TextEncoder().encode(TOKENS),
      rewrite: () => Promise.reject(new Error("no model")),
      drop: () => undefined,
    },
  );

it("gives a look up once a stop waits, though the steps hear of it only after their call", async () => {
  const clock = { ms: 0 },
    model = recognizer(clock),
    calls: string[] = [],
    // What the page's worker holds for a dictation while a call of `sound` works.
    entry = { waiting: [] as Float32Array[], finishing: false };
  let stopped = -1;
  const dictation = stepped(
    clock,
    (_key, name, feeds, options) => {
      calls.push(name);
      // The first look at sound: the stop comes while its window is read.
      if (options.peek && clock.ms > 0 && stopped < 0) {
        stopped = calls.length;
        entry.finishing = true;
      }
      return model.run(name, feeds, options);
    },
    () => entry.finishing,
  );
  const work = async () => {
    while (entry.waiting.length || entry.finishing) {
      const last = entry.finishing;
      await dictation.sound(concat(entry.waiting.splice(0)), last);
      if (last) return;
    }
  };
  // The models are open before the first sound comes.
  await dictation.sound(new Float32Array(0), false);
  for (let at = 0; stopped < 0; at += FRAME) {
    clock.ms = (at + FRAME) / 16;
    entry.waiting.push(talk.slice(at, at + FRAME));
    await work();
  }
  // The look asks nothing more, and the sound is read to its end as a whole window.
  expect(calls[stopped]).toBe("asr-enc");
  await dictation.close();
});

it("tells the draft that a guess it showed ended without words", async () => {
  // Four seconds without a stop: only a look hears an end, where its padding begins.
  const x = concat([sound(4, true), sound(2, false)]),
    clock = { ms: 0 },
    model = recognizer(clock, {}, true),
    dictation = stepped(clock, (_key, name, feeds, options) => model.run(name, feeds, options)),
    said: string[] = [];
  await dictation.sound(new Float32Array(0), false);
  for (let at = 0; at < 2 * 16_000; at += FRAME) {
    clock.ms = (at + FRAME) / 16;
    const { add, tentative, unsaid } = await dictation.sound(x.slice(at, at + FRAME), false);
    said.push(`${add}|${tentative}|${unsaid === true}`);
  }
  await dictation.close();
  // Shown after 0.4 s, and taken back by the whole window after 1.5 s.
  expect([...new Set(said)]).toEqual(["||false", "|a|false", "||true"]);
  expect([said.indexOf("|a|false"), said.indexOf("||true")]).toEqual([3, 14]);
});

import type { SpeechSteps } from "@t3tools/contracts/speechSteps";
import { expect, it } from "vite-plus/test";
import { encodeVoice } from "../voice-code.ts";
import { SR } from "../types.ts";
import { canonical, matrix } from "./grid.ts";
import { summarize } from "./judge.ts";
import { measure } from "./measure.ts";
import { sureTables } from "./report.ts";
import { hear, runLab, sourceOf } from "./run.ts";
import { surenessOf, toImprove } from "./sure.ts";
import type { Case, Heard, LabHost, Grid, Matrix, Source } from "./types.ts";

const wire = (from: string, to: string, into = "in") => ({ from, out: "out", to, in: into });
const zipformer = { id: "asr", type: "zipformer", params: { pause: 1 } };
const SAVED: SpeechSteps = {
  nodes: [
    { id: "low", type: "highpass", params: { low: 150, high: 7800 } },
    { id: "rn", type: "gtcrn", params: { strength: 1, adaptive: false } },
    zipformer,
  ],
  wires: [wire("mic", "low"), wire("low", "rn"), wire("rn", "asr"), wire("asr", "draft")],
};

const tone = (seconds: number, level = 0.2) =>
  Float32Array.from({ length: seconds * SR }, (_, i) => level * Math.sin(i * 0.2));
/**
 * Speech is what is loud. The script has a word for every 80 ms, heard if they are loud: "" for none,
 * and "~" before one that only goes on with the word before it.
 */
function host(script: readonly string[], cost = 5): LabHost {
  let clock = 0,
    window = 0;
  const loads: string[] = [];
  const f32 = (data: Float32Array, dims: number[]) => ({ type: "float32" as const, data, dims });
  const run: LabHost["run"] = async (_node, model, feeds, options) => {
    clock += cost;
    const x = Object.values(feeds)[0]!.data as Float32Array;
    // It cleans nothing here, so what comes out is what went in.
    if (model === "gtcrn")
      return { enh: { type: "float32", data: feeds.mix!.data, dims: [1, 257, 1, 2] } };
    if (model === "vad")
      return { output: f32(Float32Array.of(x.some((v) => Math.abs(v) > 0.05) ? 1 : 0), [1]) };
    if (model === "asr-enc") {
      const at = options.reset ? 0 : window;
      if (!options.peek) window = at + 1;
      const frames = Float32Array.from({ length: 16 }, (_, i) =>
        x.subarray(i * 8 * 80, (i + 1) * 8 * 80).some((v) => v > -5) ? 16 * at + i + 1 : 0,
      );
      return { encoder_out: f32(frames, [1, 16, 1]) };
    }
    if (model === "asr-dec") return { decoder_out: f32(new Float32Array(1), [1, 1]) };
    const logit = new Float32Array(3 + script.length);
    const word = (feeds.encoder_out!.data as Float32Array)[0]! - 1;
    logit[script[word] ? 3 + word : 0] = 1;
    return { logit: f32(logit, [1, logit.length]) };
  };
  return {
    now: () => clock,
    load: async (model) => {
      if (loads.includes(model)) return 0;
      loads.push(model);
      return 50;
    },
    run,
    bytes: async () =>
      new TextEncoder().encode(
        [
          "<blk>",
          "<sos>",
          "<unk>",
          ...script.map((w) => (w[0] === "~" ? w.slice(1) : `\u2581${w}`)),
        ]
          .map((token, i) => `${token} ${i}`)
          .join("\n"),
      ),
    drop: () => undefined,
  };
}
const { signal } = new AbortController();
const ALONE: SpeechSteps = {
  nodes: [zipformer],
  wires: [wire("mic", "asr"), wire("asr", "draft")],
};
const ONLY_ME: SpeechSteps = {
  nodes: [
    {
      id: "me?",
      type: "voiceprint",
      params: { model: "spk-base", threshold: 0.45, span: 1.5, verify: true, who: "me" },
    },
    { id: "gate", type: "gate-audio", params: { before: 0, invert: false } },
    zipformer,
  ],
  wires: [
    wire("mic", "me?"),
    wire("mic", "gate"),
    wire("me?", "gate", "gate"),
    wire("gate", "asr"),
    wire("asr", "draft"),
  ],
  voices: { me: { name: "me", sound: encodeVoice(tone(2)) } },
};
/** 32 ms each. */
const frames = <T>(count: number, value: T) => Array.from({ length: count }, () => value);
const HEARD: Heard = {
  seconds: 8,
  phrases: [],
  times: [],
  sure: [],
  names: [],
  drafts: [],
  updates: [],
  firstTentative: null,
  levels: frames(250, -10),
  blocked: [],
  computeMs: 100,
  loadMs: 0,
  cards: [],
};
const LOUD: Source = { levels: frames(250, -10), speech: frames(250, true) };
const summed = (
  cases: readonly Case[],
  matrix: Matrix,
  heardOf: (combo: string) => Partial<Heard>,
) =>
  summarize({
    cases,
    matrix,
    sources: new Map(cases.map((c) => [c.id, LOUD])),
    heard: new Map(
      matrix.combos.flatMap(({ id }) =>
        cases.flatMap((c) =>
          ["", ":again"].map(
            (again) => [`v:${c.id}:${id}${again}`, { ...HEARD, ...heardOf(id) }] as const,
          ),
        ),
      ),
    ),
    code: "v",
    machine: "test",
    at: 0,
  });
const SIXTY = Array.from({ length: 60 }, (_, i) => "abcdefghij"[i % 10]!);
const saying = (missed: (word: number) => boolean) => ({
  phrases: [{ text: SIXTY.filter((_, i) => !missed(i)).join(" "), at: 100 }],
});
const three = (more: Partial<Case> = {}) =>
  ["a", "b", "c"].map((id): Case => ({
    id,
    name: id,
    samples: new Float32Array(8 * SR),
    reference: SIXTY.join(" "),
    ...more,
  }));

it("starts from the saved way, tries only what is really different, and tells what the limit left out", () => {
  const renamed: SpeechSteps = {
    nodes: SAVED.nodes.map((n) => ({ ...n, id: `x-${n.id}`, x: 5 })).toReversed(),
    wires: SAVED.wires
      .map((w) => ({
        ...w,
        from: w.from === "mic" ? w.from : `x-${w.from}`,
        to: w.to === "draft" ? w.to : `x-${w.to}`,
      }))
      .toReversed(),
  };
  expect(canonical(renamed)).toBe(canonical(SAVED));
  const doubting = SAVED.nodes.map((n) => ({ ...n, params: { ...n.params, doubt: 70 } }));
  expect(canonical({ ...SAVED, nodes: doubting })).toBe(canonical(SAVED));

  const grid: Grid = [
    [{}, { card: "highpass", params: { low: [150, 90, 250] } }],
    [
      {},
      {
        card: "gtcrn",
        // How much noise it takes says nothing to a card that always cleans.
        params: { strength: [1, 0.5], when: ["always", "noisy"], below: [8, 14] },
      },
    ],
    [{}, { card: "voiceprint", params: { threshold: [0.45, 0.35] } }],
    [{ card: "zipformer", params: { pause: [1, 0.6, 1.5] } }, { card: "whisper" }],
  ];
  const all = matrix(SAVED, { grid });
  expect(all.combos[0]!.steps).toBe(SAVED);
  expect(new Set(all.combos.map((c) => canonical(c.steps))).size).toBe(all.combos.length);
  // Nobody can be checked without a saved voice.
  expect(all.combos.length + all.dropped).toBe(4 * (1 + 2 * 3) * 4);
  expect(all.combos).toHaveLength(100);
  expect(all.skipped.map((s) => s.card)).toEqual(["voiceprint"]);
  expect(matrix(SAVED, { grid }).combos.map((c) => c.id)).toEqual(all.combos.map((c) => c.id));

  const voices = { me: { name: "me", sound: encodeVoice(tone(2)) } };
  const gated = matrix({ ...SAVED, voices }, { grid, who: "me" });
  expect(gated.combos.length + gated.dropped).toBe(4 * (1 + 2 * 3) * 4 * (1 + 2));
  expect(
    gated.combos.find((c) => c.steps.nodes.some((n) => n.type === "voiceprint"))!.steps.wires,
  ).toContainEqual(wire("voiceprint", "gate-audio", "gate"));
});

it("measures what a gate cut, and what it let through from somebody else", async () => {
  // Three seconds of the owner, one of silence, three of somebody else.
  const samples = new Float32Array(8 * SR);
  samples.set(tone(3), 0);
  samples.set(tone(3), 4 * SR);
  const script = Array.from({ length: 100 }, (_, i) => `w${i}`),
    one: Case = { id: "a", name: "a", samples, reference: "w0 w1 w2 w3", foreign: [[4, 7]] };
  const shut: SpeechSteps = {
    nodes: [
      zipformer,
      { id: "vad", type: "vad", params: { level: 0.5, hang: 0.1 } },
      { id: "gate", type: "gate-audio", params: { invert: true, before: 0 } },
    ],
    wires: [
      wire("mic", "vad"),
      wire("mic", "gate"),
      wire("vad", "gate", "gate"),
      wire("gate", "asr"),
      wire("asr", "draft"),
    ],
  };
  const source = await sourceOf(one, host(script)),
    combo = (id: string, steps: SpeechSteps) => ({ id, title: id, steps, cards: 1 }),
    combos = [combo("open", ALONE), combo("shut", shut)],
    heard = new Map<string, Heard>();
  for (const { steps, id } of combos)
    heard.set(`v:a:${id}`, await hear(one, steps, host(script), signal));
  const { rows } = summarize({
    cases: [one],
    matrix: { combos, dropped: 0, skipped: [] },
    sources: new Map([["a", source]]),
    heard,
    code: "v",
    machine: "test",
    at: 0,
  });
  const of = (id: string) => rows.find((r) => r.combo === id)!.metrics;
  expect(of("open").leakedShare.value).toBe(1);
  expect(of("open").leakedWords.value).toBeGreaterThan(10);
  expect(of("open").longestCut.value).toBe(0);
  expect(of("open").matched.value).toBe(4);
  expect(of("open").firstTentative.value).toBeGreaterThan(0);
  expect(of("open").load.value).toBe(150);
  expect(of("shut").leakedShare.value).toBeLessThan(0.05);
  expect(of("shut").blockedShare.value).toBeGreaterThan(0.95);
  expect(of("shut").longestCut.value).toBeGreaterThan(2800);
  expect(of("shut").firstFinal).toMatchObject({ value: null });
});

it("always has the saved way, also where no model is yet", () => {
  const { combos, skipped } = matrix(SAVED, { lacks: () => "missing" });
  expect(combos.every((c) => c.steps.nodes.some((n) => n.type === "zipformer"))).toBe(true);
  expect(skipped.map((s) => s.card)).toEqual([
    "highpass",
    "gtcrn",
    "dpdfnet",
    "voiceprint",
    "zipformer",
    "whisper",
  ]);
  const [other] = matrix({ nodes: [], wires: [] }, { lacks: () => "missing" }).combos;
  expect(other!.cards).toBe(0);
});

it("fails only the ways whose model is not here", async () => {
  const plan = matrix(SAVED, { grid: [[{}, { card: "dpdfnet" }], [{ card: "zipformer" }]] }),
    usual = host(["one"]),
    failed: string[] = [];
  await runLab({
    cases: [{ id: "a", name: "a", samples: tone(1) }],
    combos: plan.combos,
    code: "v",
    host: {
      ...usual,
      load: (model) =>
        model === "dpdfnet" ? Promise.reject(new Error("offline")) : usual.load(model),
    },
    done: new Set(),
    keep: (_, heard) => void failed.push(heard.failed ?? ""),
    signal: new AbortController().signal,
  });
  const strong = plan.combos.map(({ steps }) => steps.nodes.some((n) => n.type === "dpdfnet"));
  expect(strong).toEqual([false, false, true]);
  expect(failed).toEqual([...strong, strong[0]].map((is) => (is ? "offline" : "")));
});

it("goes on where it stopped, and calls no winner by a difference that can be chance", async () => {
  const samples = tone(3),
    script = Array.from({ length: 30 }, (_, i) => `w${i}`),
    cases: Case[] = ["a", "b", "c"].map((id) => ({
      id,
      name: id,
      samples,
      reference: script.concat(script).join(" "),
    })),
    plan = matrix(SAVED, { most: 3 }),
    heard = new Map<string, Heard>();
  const run = async (stop: number) => {
    const stopped = new AbortController();
    let kept = 0;
    await runLab({
      cases,
      combos: plan.combos,
      code: "v",
      host: host(script),
      done: new Set(heard.keys()),
      keep: (key, value) => {
        heard.set(key, value);
        if (++kept === stop) stopped.abort();
      },
      signal: stopped.signal,
    }).catch((e: unknown) => {
      if (!stopped.signal.aborted) throw e;
    });
    return kept;
  };
  expect(await run(4)).toBe(4);
  // Three combinations and the baseline once more, over three recordings.
  expect(await run(Infinity)).toBe(4 * 3 - 4);

  const winner = plan.combos[1]!.id,
    judged = (list: readonly Case[], missed: (word: number) => boolean) =>
      summed(list, plan, (id) => saying(id === winner ? () => false : missed)).verdict;
  expect(judged(three(), (i) => i % 6 === 0)).toMatchObject({
    kind: "change",
    winner,
    reasons: [],
  });
  expect(judged(three(), (i) => i % 30 === 0)).toMatchObject({ kind: "thin", winner });
  // As many words as the first time, but all of them in one bad moment of each recording.
  expect(judged(three(), (i) => i < 10)).toMatchObject({ kind: "thin", winner });
  // The same sound under three names is one recording.
  expect(judged(three({ id: "a" }), (i) => i % 6 === 0)).toMatchObject({ kind: "thin", winner });
});

it("keeps the check of the owner's voice in every way, and trusts another one only by what it let in", () => {
  const plan = matrix(ONLY_ME, {
      grid: [
        // A strict check does not look at `continuous`.
        [
          {},
          { card: "voiceprint", params: { threshold: [0.45, 0.35], continuous: [true, false] } },
        ],
        [{ card: "zipformer" }],
      ],
      who: "me",
    }),
    [saved, looser] = plan.combos;
  expect(plan.dropped).toBe(0);
  expect(
    plan.combos.map(({ steps }) =>
      steps.nodes.flatMap(({ type, params }) =>
        type === "voiceprint" ? [params.verify, params.threshold] : [],
      ),
    ),
  ).toEqual([
    [true, 0.45],
    [true, 0.35],
  ]);

  const other = { foreign: [[0, 4]] as const },
    shut = [...frames(125, -100), ...frames(125, -10)],
    judged = (list: readonly Case[], levels: readonly number[], ways = plan) =>
      summed(list, ways, (id) =>
        id === saved!.id
          ? { ...saying((i) => i % 6 === 0), levels: shut }
          : { ...saying(() => false), levels },
      );
  const unknown = judged(three(), shut);
  expect(unknown.verdict).toMatchObject({ kind: "thin", winner: saved!.id });
  expect(unknown.verdict.reasons.join()).toMatch(/קולות אחרים/);
  expect(judged(three(other), shut).verdict).toMatchObject({ kind: "change", winner: looser!.id });
  expect(judged(three(other), LOUD.levels).verdict).toMatchObject({
    kind: "keep",
    winner: saved!.id,
  });
  // Without any check it stays below, also where nobody else happened to come through.
  const open = { id: "open", title: "open", steps: ALONE, cards: 1 };
  expect(
    judged(three(other), shut, { ...plan, combos: [saved!, open] }).rows.map((r) => r.combo),
  ).toEqual([saved!.id, "open"]);
});

it("hears a recording as if it were spoken now, so an early draft comes early and a slow machine late", async () => {
  const samples = tone(4),
    script = Array.from({ length: 50 }, (_, i) => `w${i}`),
    first = async (early: boolean, cost: number) => {
      const steps = { ...ALONE, nodes: [{ ...zipformer, params: { pause: 1, early } }] },
        { firstTentative, phrases, sure, drafts } = await hear(
          { samples },
          steps,
          host(script, cost),
          signal,
        ),
        text = phrases.map((p) => p.text).join(" ");
      return { firstTentative: firstTentative!, text, sure, drafts };
    };
  const usual = await first(false, 1),
    early = await first(true, 1);
  expect(early.text).toBe(usual.text);
  for (const { text, sure, drafts } of [usual, early]) {
    expect(sure).toHaveLength(text.split(" ").length);
    expect([...sure, ...drafts.map((d) => d.sure)].every((s) => s! > 0 && s! < 1)).toBe(true);
  }
  expect(early.drafts.length).toBeGreaterThan(0);
  expect(early.firstTentative).toBeLessThan(usual.firstTentative - 500);
  expect((await first(false, 40)).firstTentative).toBeGreaterThan(usual.firstTentative + 500);
});

it("gives a word that changed the time of its change, and not that of the word it replaced", async () => {
  const one: Case = {
      id: "a",
      name: "a",
      samples: tone(4),
      reference: "other",
      foreign: [[0, 1]],
    },
    script = Array.from({ length: 50 }, (_, i) => ({ 2: "wo", 40: "~rd" })[i] ?? ""),
    steps = { ...ALONE, nodes: [{ ...zipformer, params: { pause: 3 } }] },
    { times, phrases } = await hear(one, steps, host(script), signal);
  expect(phrases.map((p) => p.text)).toEqual(["word"]);
  expect(times).toHaveLength(1);
  expect(times[0]).toBeGreaterThan(2500);
});

it("does not end a cut at a silence in the recording itself", () => {
  const speech = [true, true, false, true, true, true],
    levels = speech.map((on) => (on ? -10 : -100)),
    of = (heard: readonly number[]) =>
      measure(three()[0]!, { levels, speech }, { ...HEARD, levels: heard }).metrics.longestCut
        .value;
  expect(of([-100, -100, -100, -100, -100, -10])).toBe(5 * 32);
  expect(of([-100, -100, -10, -10, -100, -10])).toBe(2 * 32);
});

const WAY = { id: "way", title: "way" };
it("puts every score against what was said, and counts apart the words that nobody wrote", () => {
  const one = { ...three()[0]!, reference: "a b c d e f" },
    // "b" became "x", "d" was not written, and "y" was never said. Nobody said who speaks either.
    heard: Heard = {
      ...HEARD,
      phrases: [
        { text: "Speaker 1: a x c", at: 1 },
        { text: "Speaker 2: e f y", at: 2 },
      ],
      sure: [null, null, 0.9, 0.2, null, null, null, 0.95, 1, 0.65],
      names: [0, 1, 5, 6],
      drafts: [
        { sure: 0.3, kept: false },
        { sure: 0.3, kept: true },
        { sure: null, kept: false },
      ],
    },
    { final, draft, reference } = surenessOf(WAY, [one], [heard]);
  expect(reference).toBe(6);
  expect(final).toMatchObject({
    scored: 5,
    unscored: 1,
    wrong: 2,
    wrongUnscored: 0,
    substituted: 1,
    inserted: 1,
    omitted: 1,
    measured: [],
  });
  expect(final.bins.map((b) => [b.words, b.wrong])).toEqual([
    [0, 0],
    [0, 0],
    [1, 1],
    [0, 0],
    [0, 0],
    [0, 0],
    [1, 1],
    [0, 0],
    [0, 0],
    [3, 0],
  ]);
  expect(final.marks.find((m) => m.to === 0.7)).toMatchObject({ words: 2, wrong: 2 });
  expect(draft).toMatchObject({ scored: 2, unscored: 1, wrong: 1, wrongUnscored: 1 });
});

it("gives counts of a few words and a share only of enough", () => {
  const cases = three(),
    /** Every tenth word is wrong, with a score of its own. */
    heard = (wrong: number, right: number): Heard => ({
      ...HEARD,
      phrases: [{ text: SIXTY.map((w, i) => (i % 10 ? w : "zz")).join(" "), at: 1 }],
      sure: SIXTY.map((_, i) => (i % 10 ? right : wrong)),
    }),
    of = (one: Heard) => surenessOf(WAY, cases, [one, one, one]),
    apart = of(heard(0.25, 0.95)),
    alike = of(heard(0.95, 0.95));
  const [reliability, , measured] = sureTables(apart).tables;
  expect(reliability!.rows[2]!.join(" ")).toMatch(/18 מתוך 18 · מעט מדי/);
  expect(reliability!.rows[9]!.join(" ")).toMatch(/0 מתוך 162 · 0%/);
  // Eighteen words are too few to stand alone.
  expect(measured!.rows).toHaveLength(1);
  expect(apart.final.measured[0]!.low).toBeLessThan(0.1);
  expect(apart.final.measured[0]!.high).toBeGreaterThan(0.1);
  expect(toImprove(apart)).toMatch(/18 מתוך 18 .* מתחת ל־0.30/);
  expect(toImprove(alike)).toMatch(/לא מפריד/);

  const none = of({ ...heard(0, 0), sure: SIXTY.map(() => null) });
  expect(sureTables(none)).toMatchObject({ tables: [] });
  expect(toImprove(none)).toMatch(/המנוע לא נותן ציונים/);
  const silent = of({ ...HEARD, phrases: [{ text: "zz", at: 1 }], sure: [0.1] });
  expect(toImprove(silent)).toMatch(/רוב השגיאות, 177 מתוך 180/);
});

it("does not call a few words a separation, nor any number of them a certain one", () => {
  const of = (wrong: number, right: number) => {
    const words = [...frames(wrong, "zz"), ...frames(right, "a")];
    return surenessOf(
      WAY,
      [{ ...three()[0]!, reference: words.map(() => "a").join(" ") }],
      [
        {
          ...HEARD,
          phrases: [{ text: words.join(" "), at: 1 }],
          sure: [...frames(wrong, 0.1), ...frames(right, 0.9)],
        },
      ],
    );
  };
  for (const [wrong, right] of [
    [1, 1],
    [9, 200],
    [200, 9],
  ] as const) {
    const few = of(wrong, right);
    expect(few.final.apart).toBe(null);
    expect(toImprove(few)).toMatch(/לפחות 10/);
    expect(JSON.stringify(sureTables(few).facts)).not.toMatch(/מהזוגות/);
  }
  // Every wrong word scored below every right one, and still another recording can differ.
  const { share, low } = of(10, 10).final.apart!;
  expect(share).toBe(1);
  expect(low).toBeGreaterThan(0.7);
  expect(low).toBeLessThan(0.9);
  expect(of(100, 100).final.apart!.low).toBeLessThan(1);
});

it("keeps the words of somebody who says what a speaker's name looks like", async () => {
  const one: Case = { id: "a", name: "a", samples: tone(3), reference: "דובר 2: שלום" },
    heard = await hear(one, ALONE, host(["", "", "דובר", "2:", "שלום"]), signal);
  expect(heard.phrases.map((p) => p.text)).toEqual(["דובר 2: שלום"]);
  expect(surenessOf(WAY, [one], [heard])).toMatchObject({
    reference: 3,
    final: { scored: 3, unscored: 0, wrong: 0, omitted: 0 },
  });
});

it("ranks and judges the same whatever the scores are", () => {
  const plan = matrix(SAVED, { most: 3 }),
    winner = plan.combos[1]!.id,
    run = (sure: number | null) =>
      summed(three(), plan, (id) => {
        const { phrases } = saying(id === winner ? () => false : (i) => i % 6 === 0);
        return { phrases, sure: phrases[0]!.text.split(" ").map(() => sure) };
      }),
    { sure: _, ...unsure } = run(null),
    { sure, ...scored } = run(0.1);
  expect(scored).toEqual(unsure);
  expect(sure.map((one) => one.combo)).toEqual(scored.rows.map((row) => row.combo));
});

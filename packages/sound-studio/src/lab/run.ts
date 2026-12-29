import type { SpeechStepReading, SpeechSteps } from "@t3tools/contracts/speechSteps";
import {
  Chain,
  filesOf,
  type ChainEnd,
  type GateItem,
  type Item,
} from "@t3tools/sound-studio/chain";
import {
  concat,
  shapeForDevice,
  SR,
  StepsDictation,
  type StepsReply,
} from "@t3tools/sound-studio/steps";
import { sha256 } from "../hash.ts";
import { MODELS } from "../models.ts";
import { compare, Drafts, matchedWords, namesSpeakers, wordsOf } from "../score.ts";
import { pcm16 } from "../store.ts";
import type { CardCost, Case, Combo, Heard, LabHost, Source, Span } from "./types.ts";

/** Samples in one frame of everything that is measured along time: 32 ms, as Silero hears. */
export const FRAME = 512;
export const FRAME_MS = (1000 * FRAME) / SR;
/** What the microphone gives at once. */
const CHUNK = SR / 10;
const SILENT = -100;
/** Below this the studio calls sound quiet. */
export const QUIET_DB = -54;

/** The same sound counts once, however often it was given. What is written next to each copy goes together. */
export const distinct = (cases: readonly Case[]): readonly Case[] => {
  const byId = new Map<string, Case>();
  for (const one of cases) byId.set(one.id, { ...one, ...byId.get(one.id) });
  return [...byId.values()];
};
export const audioId = async (samples: Float32Array) => (await sha256(pcm16(samples))).slice(0, 16);

function levelsOf(x: Float32Array) {
  return Array.from({ length: Math.ceil(x.length / FRAME) }, (_, i) => {
    const frame = x.subarray(i * FRAME, (i + 1) * FRAME);
    let sum = 0;
    for (const v of frame) sum += v * v;
    return sum ? Math.max(SILENT, Math.round(10 * Math.log10(sum / frame.length))) : SILENT;
  });
}

/** Loading is told apart from running, so every model is open before anything is timed. */
async function open(steps: SpeechSteps, host: LabHost) {
  let ms = 0;
  for (const node of steps.nodes)
    for (const name of filesOf(node).keys()) if (MODELS[name]) ms += await host.load(name);
  return ms;
}

const ENDS: Readonly<Record<string, ChainEnd>> = {
  mic: { inputs: [], outputs: [{ id: "out", kind: "audio" }] },
  draft: { inputs: [{ id: "in", kind: "gate" }], outputs: [] },
};
/** Finds the speech in the recording itself, before any card touched it. */
export async function sourceOf({ id, samples }: Case, host: LabHost): Promise<Source> {
  const vad = { id: "vad", type: "vad", params: { level: 0.5, hang: 0 } },
    key = `source-${id}/`,
    levels = levelsOf(samples),
    speech = levels.map(() => false);
  await open({ nodes: [vad], wires: [] }, host);
  let failed: string | undefined;
  const chain = new Chain(
    {
      nodes: [vad, ...Object.keys(ENDS).map((type) => ({ id: type, type, params: {} }))],
      wires: [
        { from: "mic", out: "out", to: "vad", in: "in" },
        { from: "vad", out: "out", to: "draft", in: "in" },
      ],
    },
    ENDS,
    {
      run: (node, model, feeds, options) => host.run(key + node, model, feeds, options),
      bytes: (file) => host.bytes(file),
      take: (_node, _port, _kind, item: Item) => {
        const { t, v } = item as GateItem,
          i = t / FRAME;
        speech[i] = v >= 0.5 && levels[i]! >= QUIET_DB;
      },
      fail: (_, message) => {
        failed = message;
      },
    },
  );
  for (let at = 0; at < samples.length; at += SR) {
    chain.push("mic", "out", "audio", { t: at, x: samples.slice(at, at + SR) });
    await chain.idle();
  }
  chain.close();
  host.drop(key);
  if (failed) throw new Error(failed);
  return { levels, speech };
}

/** The cards whose work reaches the draft. A gate on another branch blocks nothing there. */
function before(steps: SpeechSteps) {
  const ids = new Set(["draft"]);
  for (const id of ids) for (const w of steps.wires) if (w.to === id) ids.add(w.from);
  return ids;
}
/**
 * Times the words as they come. A finished word has the recognizer's own end. Where that is not
 * told, it tells when a phrase began and when its last word so far ended: a word that stays as it
 * was keeps its time, and those between share what is left.
 */
class Timing {
  readonly finished: number[] = [];
  private open: { readonly text: string; readonly times: readonly number[] } = {
    text: "",
    times: [],
  };
  next(
    { add, tentative }: Pick<StepsReply, "add" | "tentative">,
    own: ReturnType<typeof matchedWords>,
    of: (state: "final" | "partial") => Span,
  ) {
    const kept: (number | undefined)[] = [];
    let was = 0;
    for (const { kind } of compare(this.open.text, `${add} ${tentative}`).marks)
      if (kind !== "miss") kept.push(kind === "same" ? this.open.times[was++] : undefined);
      else was++;
    for (const [i, { word }] of own.entries()) if (word) kept[i] = Math.round(1000 * word.t1);
    let last = this.finished.at(-1) ?? 0;
    const spread = (text: string, [from, to]: Span) => {
      const times = kept.splice(0, wordsOf(text).length);
      for (let i = 0; i < times.length;) {
        const next = times.findIndex((t, j) => j >= i && t !== undefined),
          fresh = (next < 0 ? times.length : next) - i,
          start = Math.max(last, from),
          end = Math.max(start, next < 0 ? to : times[next]!),
          parts = fresh + (next < 0 ? 0 : 1);
        for (let k = 1; k <= parts; k++)
          times[i++] = last = Math.round(start + ((end - start) * k) / parts);
      }
      return times.map((t) => t!);
    };
    this.finished.push(...spread(add, of("final")));
    this.open = { text: tentative, times: spread(tentative, of("partial")) };
  }
}

/**
 * Feeds a recording to the real chain, as fast as it goes. The clock is that of a live dictation:
 * each piece comes when it would have been spoken, or once the one before it is done, and nothing
 * waits for that.
 */
export async function hear(
  one: Pick<Case, "samples">,
  steps: SpeechSteps,
  host: LabHost,
  signal: AbortSignal,
): Promise<Heard> {
  const { samples } = one,
    { graph, problems } = shapeForDevice(steps),
    seconds = samples.length / SR,
    spent = new Map<string, { runs: number; ms: number }>(),
    heard: Float32Array[] = [],
    blocked: [number, number][] = [],
    phrases: Heard["phrases"][number][] = [],
    updates: number[] = [],
    timing = new Timing(),
    named = namesSpeakers(graph.nodes),
    following = new Drafts(named),
    sure: (number | null)[] = [],
    names: number[] = [],
    drafts: Heard["drafts"][number][] = [],
    way = before(steps);
  const cards = (): CardCost[] =>
    steps.nodes
      .filter((n) => way.has(n.id) && !["mic", "draft", "engine"].includes(n.type))
      .map(({ id, type }) => ({ id, type, ...(spent.get(id) ?? { runs: 0, ms: 0 }) }));
  let failed = problems[0]?.message,
    loadMs = 0,
    firstTentative: number | null = null,
    shown = "",
    computeMs = 0,
    came = 0,
    began = 0;
  const live = () => came + host.now() - began;
  // A model that is not here fails the ways that need it, and not the whole comparison.
  if (!failed)
    try {
      loadMs = await open(steps, host);
    } catch (e) {
      failed = e instanceof Error ? e.message : String(e);
    }
  if (!failed) {
    // Runs that overlap would each be charged for the other one.
    let turn: Promise<unknown> = Promise.resolve();
    const key = "lab",
      dictation = new StepsDictation(
        graph,
        key,
        {
          now: live,
          words: true,
          localDevice: "cpu",
          recognitionAudio: (x) => heard.push(x.slice()),
          run: (node, model, feeds, options) => {
            const mine = turn.then(async () => {
              const id = node.split("/").slice(2).join("/"),
                cost = spent.get(id) ?? { runs: 0, ms: 0 },
                from = host.now(),
                out = await host.run(node, model, feeds, options);
              spent.set(id, { runs: cost.runs + 1, ms: cost.ms + host.now() - from });
              return out;
            });
            turn = mine.catch(() => undefined);
            return mine;
          },
          bytes: (file) => host.bytes(file),
          rewrite: async () => {
            throw new Error("המעבדה לא שולחת טקסט למודל שפה");
          },
          drop: (prefix) => host.drop(prefix),
        },
        [],
        true,
      );
    try {
      for (let at = 0, free = 0; at < samples.length; at += CHUNK) {
        signal.throwIfAborted();
        const head = Math.min(samples.length, at + CHUNK),
          ms = (1000 * head) / SR;
        came = Math.max(ms, free);
        began = host.now();
        const reply = await dictation.sound(samples.slice(at, head), head === samples.length);
        free = live();
        computeMs += free - came;
        failed = reply.problems[0]?.message;
        if (failed) break;
        const written: SpeechStepReading[] = [];
        for (const wire of reply.activity ?? []) {
          if (!way.has(wire.to)) continue;
          for (const r of wire.readings ?? []) {
            if (r.state === "blocked") blocked.push([r.at, r.end]);
            if (wire.to === "draft") written.push(r);
          }
        }
        if (!reply.add && reply.tentative === shown) continue;
        const now = Math.round(free);
        updates.push(now);
        const own = matchedWords(reply.add, reply.said, named);
        for (const { name, word } of own) {
          if (name) names.push(sure.length);
          sure.push(word?.sure ?? null);
        }
        drafts.push(...following.next(reply));
        timing.next(reply, own, (state) => {
          const told = written.filter((r) => r.state === state);
          return told.length
            ? [Math.min(...told.map((r) => r.at)), Math.min(ms, told.at(-1)!.end)]
            : [0, ms];
        });
        if (reply.tentative) firstTentative ??= now;
        if (reply.add) phrases.push({ text: reply.add, at: now });
        shown = reply.tentative;
      }
    } catch (e) {
      signal.throwIfAborted();
      failed = e instanceof Error ? e.message : String(e);
    } finally {
      await dictation.close();
    }
  }
  return {
    ...(failed && { failed }),
    seconds,
    phrases,
    times: timing.finished,
    sure,
    names,
    drafts,
    updates,
    firstTentative,
    levels: heard.length ? levelsOf(concat(heard)) : null,
    blocked: join(blocked),
    computeMs,
    loadMs,
    cards: cards(),
  };
}
function join(spans: readonly Span[]) {
  const out: [number, number][] = [];
  for (const [a, b] of spans.toSorted((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

export const keyOf = (
  code: string,
  one: Pick<Case, "id">,
  combo: Pick<Combo, "id">,
  again = false,
) => `${code}:${one.id}:${combo.id}${again ? ":again" : ""}`;

/**
 * Every recording through every combination, one at a time. What `done` already has is not run
 * again, so a run that was stopped goes on where it was. The baseline goes twice: that is how far
 * two equal runs are from each other here.
 */
export async function runLab({
  cases,
  combos,
  code,
  host,
  done,
  keep,
  signal,
}: {
  readonly cases: readonly Case[];
  readonly combos: readonly Combo[];
  /** Changes with the code of the pipeline, so nothing old is taken for new. */
  readonly code: string;
  readonly host: LabHost;
  readonly done: ReadonlySet<string>;
  readonly keep: (key: string, heard: Heard) => Promise<void> | void;
  readonly signal: AbortSignal;
}) {
  const list = distinct(cases);
  const turns = [
    ...combos.map((combo) => ({ combo, again: false })),
    ...combos.slice(0, 1).map((combo) => ({ combo, again: true })),
  ];
  for (const { combo, again } of turns)
    for (const one of list) {
      const key = keyOf(code, one, combo, again);
      if (done.has(key)) continue;
      signal.throwIfAborted();
      await keep(key, await hear(one, combo.steps, host, signal));
    }
}

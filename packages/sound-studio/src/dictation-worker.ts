/// <reference lib="webworker" />
// Dictation through the drawn steps on the phone itself, with the runner that servers use.
import type { FromStepsPage, ToStepsPage } from "@t3tools/client-runtime/voice-input";
import { MAX_PREVIEW_BYTES } from "@t3tools/client-runtime/voice-input/drawn-steps";
import { rehearingOf } from "@t3tools/client-runtime/voice-input/rehearing";
import { filesOf } from "@t3tools/sound-studio/chain";
import {
  askOf,
  concat,
  requiresVoice,
  SR,
  StepsDictation,
  shapeForAssistant,
  shapeForDevice,
  triedCards,
  type StepsHost,
  type StepsReply,
} from "@t3tools/sound-studio/steps";
import { keepPerf, PerfMeter, type PowerMessage, type Ran } from "./perf.ts";
import { matched, namesSpeakers } from "./score.ts";
import { pcm16, Store } from "./store.ts";
import { base64 } from "./voice-code.ts";
import { VoiceLearning } from "./voice-learning.ts";
import { ORT_CPU, type Pinned } from "./assets.ts";
import type { Heard } from "./native.ts";
import type { FromWorker, ToWorker } from "./worker.ts";
import type { Device, Tensors } from "./types.ts";
import { FILES, MODELS } from "./models.ts";
import { dictationPlaces } from "./npu.ts";
import { arrived, drop, isKept, pull, rest, runHere, says, session } from "./ort.ts";

declare const self: DedicatedWorkerGlobalScope;
let native: readonly Device[] = [],
  builtInTinyasr = false;
const hearing = new Map<number, PromiseWithResolvers<Heard>>();
/** How many windows each open TinyASR has left to the NPU so far. */
const onNpu = new Map<string, number>();
let nextRun = 0;
const running = new Map<
  number,
  PromiseWithResolvers<{ readonly out: Tensors; readonly ran: Ran | undefined }>
>();
// The native runner keeps recurrent state by node until the dictation closes.
const post = (
  message:
    | FromStepsPage
    | Extract<FromWorker, { op: "remote" | "tinyasr" }>
    | { op: "forget"; node: string },
) => {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker's page takes no origin.
  self.postMessage(message);
};

const DEVICE = "cpu";
/** After a wait the words come piece by piece, and not all at once at the end. */
const MOST = 2 * SR;
const QUIET = 90 * SR;
/** A tried way that answers within this tells everything at once, as before. */
const PROGRESS_MS = 250;

interface Entry {
  readonly dictation: StepsDictation;
  readonly assistant: "audio" | "text" | undefined;
  readonly tried: boolean;
  readonly meter: PerfMeter;
  /** The score of every word of a tried way that marks some, for whoever shows its text. */
  readonly sure: (number | null)[] | undefined;
  /** A card writes who speaks into the text. */
  readonly named: boolean;
  /** Its numbers are done, though the page may still hear of it. */
  measured: boolean;
  readonly verified: boolean;
  readonly stopOnQuiet: boolean;
  stoppedOnQuiet: boolean;
  readonly learning: VoiceLearning | undefined;
  /** The steps that it goes on without, and why. */
  readonly failed: Map<string, string>;
  loading?: typeof says.load;
  waiting: Float32Array[];
  finishing: boolean;
  busy: boolean;
  closed: boolean;
  tentative: string;
  /** The steps that a tried way last said are still at work. */
  working: string;
  /** Samples since the last words. */
  quiet: number;
}
let candidate: { key: string; save: () => Promise<void> } | undefined;
const entries = new Map<string, Entry>();
says.load = (file, label, got) => {
  for (const entry of entries.values()) entry.loading?.(file, label, got);
};
/** Models stay open between dictations. */
const loads = new Map<string, number>();
says.ready = (model, _device, ms) => loads.set(model, ms);
let local: Promise<unknown> = Promise.resolve();
/** The page's own processor does one thing at a time. A model is not charged for the one before it. */
async function runLocal(meter: PerfMeter, ...input: Parameters<typeof runHere>) {
  const [, model, device] = input;
  await session(model, device);
  const mine = local.then(async () => {
    const began = performance.now(),
      out = await runHere(...input);
    meter.ran(model, {
      place: "page",
      ms: performance.now() - began,
      loadMs: loads.get(model),
    });
    return out;
  });
  local = mine.catch(() => undefined);
  return mine;
}
let store: Promise<Store> | undefined;
/** The last dictations are kept for the studio. A tried one is shown there while it goes on. */
function measured(entry: Entry, how: "finished" | "failed" | "cancelled") {
  if (entry.measured) return undefined;
  entry.measured = true;
  const perf = entry.meter.end(how, performance.now());
  if (entry.tried) return perf;
  if (!entry.assistant && perf.audioMs)
    void (store ??= Store.open()).then((s) => keepPerf(s, perf)).catch(() => undefined);
  return undefined;
}
/** The mark of the card that writes the draft, in percent. */
function doubtOf({ nodes, wires }: ReturnType<typeof shapeForDevice>["graph"]) {
  const seen = new Set<string>();
  for (let at: string | undefined = "draft"; at !== undefined && !seen.has(at);) {
    seen.add(at);
    const doubt = nodes.find((n) => n.id === at)?.params.doubt;
    if (typeof doubt === "number") return doubt;
    at = wires.find((w) => w.to === at && w.in === "in")?.from;
  }
  return 0;
}
const asks = new Map<
  number,
  { key: string; resolve: (text: string) => void; reject: (e: Error) => void }
>();
let nextAsk = 0;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

/** Whoever dictates waits for these, so how far they are is told. */
async function follow(key: string, files: readonly Pinned[]) {
  const kept = await Promise.all(files.map(isKept)),
    coming = new Map(files.filter((_, i) => !kept[i]).map((f) => [f.url, 0]));
  const entry = entries.get(key);
  if (!entry || !coming.size) return;
  // One of them can be on its way already, for a dictation that was cancelled.
  for (const url of coming.keys()) coming.set(url, arrived.get(url) ?? 0);
  const sizes = new Map(files.map((f) => [f.url, f.bytes])),
    total = [...coming.keys()].reduce((sum, url) => sum + sizes.get(url)!, 0);
  const tell = () =>
    post({ op: "loading", key, got: [...coming.values()].reduce((a, b) => a + b, 0), total });
  entry.loading = (file, _label, got) => {
    if (!coming.has(file.url)) return;
    coming.set(file.url, got);
    tell();
  };
  tell();
}

function open({
  key,
  steps,
  stopOnQuiet,
  tried,
  assistant,
  previewAudio,
  rehears,
}: Extract<ToStepsPage, { op: "open" }>) {
  const { graph, problems } = assistant
    ? shapeForAssistant(steps, assistant)
    : shapeForDevice(steps);
  if (!graph.wires.length) throw new Error(problems[0]?.message ?? "אין פייפליין מחובר");
  const names = new Map(
      graph.nodes.flatMap((n) =>
        // The phone's own TinyASR fetches what it opens; the page needs none of its files.
        builtInTinyasr && n.type === "tinyasr" ? [] : [...filesOf(n)],
      ),
    ),
    remote = new Map<string, Device>(),
    active = new Set<string>();
  const strict = requiresVoice(graph);
  for (const [name, place] of dictationPlaces(graph.nodes, native, strict)) remote.set(name, place);
  const followed = follow(key, [
    ...Object.values(ORT_CPU),
    ...[...names].flatMap(([name, file]) => (remote.has(name) ? [] : [file])),
  ]);
  candidate = undefined;
  const checks = graph.nodes.filter((n) => n.type === "voiceprint" && n.params.verify === true);
  const who = checks[0]?.params.who;
  const learning =
    typeof who === "string" &&
    who &&
    checks.every((n) => n.params.who === who && n.params.learn === true)
      ? new VoiceLearning(
          who,
          checks.map((n) => String(n.params.model ?? "spk-base")),
        )
      : undefined;
  let soon: ReturnType<typeof setTimeout> | undefined;
  let previewBytes = 0;
  const doubt = doubtOf(graph),
    named = namesSpeakers(graph.nodes),
    marks = tried === true && doubt > 0,
    meter = new PerfMeter(performance.now(), { doubt, named, drafts: marks });
  const host: StepsHost = {
    assistant: !!assistant,
    // To count them here. Only their scores go on, and only to whoever tries a way that marks some.
    words: !assistant,
    ...(previewAudio &&
      !assistant && {
        recognitionAudio: (samples: Float32Array) => {
          // Send the crossing chunk so older receivers discard the entire preview.
          if (!samples.length || previewBytes > MAX_PREVIEW_BYTES) return;
          previewBytes += samples.length * 2;
          post({ op: "audio", key, pcm: base64(pcm16(samples)) });
        },
      }),
    rehear: rehears && rehearingOf(steps),
    profile: learning,
    localDevice: DEVICE,
    hurried: () => entry.finishing,
    // A model that loads for the first time can hold the answer for a minute, and nothing would show.
    moved: () => {
      soon ??= setTimeout(() => {
        soon = undefined;
        const entry = entries.get(key),
          now = entry?.dictation.progress();
        if (entry && now) moving(key, entry, now);
      }, PROGRESS_MS);
    },
    run: async (node, model, feeds, options) => {
      await followed;
      await rest();
      const device = remote.get(model);
      if (!device) return runLocal(meter, node, model, "cpu", feeds, options);
      const id = ++nextRun,
        began = performance.now(),
        answer = Promise.withResolvers<{ out: Tensors; ran: Ran | undefined }>();
      running.set(id, answer);
      active.add(node);
      post({ op: "remote", id, node, model, device, feeds, options });
      const { out, ran } = await answer.promise,
        tripMs = performance.now() - began;
      meter.ran(
        model,
        ran
          ? { ...ran, tripMs }
          : { place: device === "cpu" || device === "gpu" ? device : "npu", ms: tripMs },
      );
      return out;
    },
    bytes: async (file) => {
      await followed;
      return pull(FILES[file]!, "מילון");
    },
    tinyasr: builtInTinyasr
      ? async (node, ask) => {
          await followed;
          const id = ++nextRun,
            began = performance.now(),
            answer = Promise.withResolvers<Heard>();
          hearing.set(id, answer);
          active.add(node);
          post({ op: "tinyasr", id, node, ask });
          const { events, ms, loadMs, npu } = await answer.promise;
          const before = onNpu.get(node) ?? 0,
            runs = npu?.runs ?? 0;
          onNpu.set(node, runs);
          if (ask.do !== "open")
            meter.ran("TinyASR", {
              place: runs > before ? "npu" : "cpu",
              ms,
              loadMs,
              tripMs: performance.now() - began,
            });
          return events;
        }
      : undefined,
    rewrite: (id, text) =>
      new Promise((resolve, reject) => {
        const node = graph.nodes.find((n) => n.id === id)!,
          ask = nextAsk++;
        if (entry.closed) return reject(new Error("Dictation closed"));
        asks.set(ask, { key, resolve, reject });
        post({
          op: "rewrite",
          key,
          ask,
          text,
          wants: askOf(node),
          model: node.params.model ?? null,
        });
      }),
    drop(prefix) {
      drop(prefix);
      for (const node of active)
        if (node.startsWith(prefix)) {
          active.delete(node);
          onNpu.delete(node);
          post({ op: "forget", node });
        }
    },
  };
  const entry: Entry = {
    dictation: new StepsDictation(graph, key, host, [], tried),
    assistant,
    tried: tried === true,
    meter,
    sure: marks ? [] : undefined,
    named,
    measured: false,
    failed: new Map(),
    verified: requiresVoice(graph),
    stopOnQuiet:
      stopOnQuiet === true &&
      checks.length >= 1 &&
      checks.some((n) => n.params.model === "spk-base") &&
      !graph.nodes.some((n) => n.type === "rewrite"),
    stoppedOnQuiet: false,
    learning,
    waiting: [],
    finishing: false,
    busy: false,
    closed: false,
    tentative: "",
    working: "",
    quiet: 0,
  };
  entries.set(key, entry);
  report(key, entry, problems);
  // Loaded while the person begins to speak, not when the first sentence waits for them.
  void followed.then(() => {
    if (entry.closed) return;
    for (const name of names.keys())
      if (MODELS[name] && !remote.has(name)) session(name, "cpu").catch(() => undefined);
  });
}

function report(key: string, { failed }: Entry, problems: StepsReply["problems"]) {
  for (const problem of problems) {
    failed.set(problem.id, problem.message);
    post({ op: "problem", key, problem });
  }
}
const spoken = ({ rehear }: StepsReply) =>
  rehear && {
    rehear: rehear.map(({ was, sound }) => ({ was, pcm: base64(pcm16(sound)) })),
  };
type Shown = Pick<StepsReply, "activity" | "working">;
/** Whether a tried way has something to show that was not told yet. */
function news(entry: Entry, { activity, working = [] }: Shown) {
  const at = working.join(" "),
    changed = !!activity?.length || at !== entry.working;
  entry.working = at;
  return changed;
}
/** What whoever tries a way can read about once a second. */
function perfNow({ tried, meter }: Entry) {
  const perf = tried ? meter.live(performance.now()) : undefined;
  return perf && { perf };
}
/** Between two answers, while a step still holds the next one. */
function moving(key: string, entry: Entry, now: Required<Shown>) {
  if (news(entry, now))
    post({
      op: "update",
      key,
      add: "",
      tentative: entry.tentative,
      ...now,
      ...perfNow(entry),
    });
}
function told(key: string, entry: Entry, reply: StepsReply, samples: number) {
  const changed = news(entry, reply);
  if (!reply.add && reply.tentative === entry.tentative) {
    const before = entry.quiet;
    entry.quiet += samples;
    if (before < QUIET && entry.quiet >= QUIET) post({ op: "quiet", key });
    if (!changed && !reply.unsaid && !reply.rehear) return;
  } else {
    entry.quiet = 0;
    entry.tentative = reply.tentative;
  }
  post({
    op: "update",
    key,
    add: reply.add,
    tentative: reply.tentative,
    ...(reply.unsaid && { unsaid: true as const }),
    ...spoken(reply),
    ...(reply.activity && { activity: reply.activity, working: reply.working ?? [] }),
    ...perfNow(entry),
  });
}
async function work(key: string, entry: Entry) {
  if (entry.busy) return;
  entry.busy = true;
  try {
    while (!entry.closed && (entry.waiting.length || entry.finishing)) {
      const all = concat(entry.waiting),
        x = all.subarray(0, MOST),
        later = all.subarray(MOST),
        last = entry.finishing && !later.length;
      entry.waiting = later.length ? [later] : [];
      const reply = await entry.dictation.sound(x.slice(), last);
      entry.meter.worked(x.length);
      if (reply.add || reply.tentative !== entry.tentative)
        entry.meter.text(reply, performance.now());
      if (entry.sure)
        for (const { word } of matched(reply.add, reply.said, entry.named))
          entry.sure.push(word?.sure ?? null);
      if (entry.closed) return;
      if (entry.assistant && reply.problems.length) throw new Error(reply.problems[0]!.message);
      report(key, entry, reply.problems);
      if (entry.verified && reply.problems.length) {
        if (reply.activity?.length) moving(key, entry, { activity: reply.activity, working: [] });
        throw new Error("לא ניתן לאמת את הקול. ההכתבה נעצרה.");
      }
      // The step that hears is gone, and there is nobody else here who could.
      if (entry.assistant === "audio") {
        if (reply.heard.length) post({ op: "audio", key, pcm: base64(pcm16(reply.heard)) });
      } else if (reply.usesEngine)
        throw new Error(reply.problems.at(-1)?.message ?? "אין כאן מי שמתמלל");
      if (last) {
        // Keep the last gated samples in the trial history without committing final words twice.
        if (reply.activity?.length) moving(key, entry, { activity: reply.activity, working: [] });
        const save = entry.learning?.candidate(!entry.stopOnQuiet);
        if (save) candidate = { key, save };
        const perf = measured(entry, "finished");
        return post({
          op: "finished",
          key,
          add: reply.add,
          ...(reply.unsaid && { unsaid: true as const }),
          ...spoken(reply),
          ...(reply.cards && { cards: triedCards(reply.cards, entry.failed) }),
          ...(perf && { perf }),
          ...(entry.sure && { sure: entry.sure }),
          ...(entry.stoppedOnQuiet && entry.learning?.ended && save ? { verifiedQuiet: true } : {}),
        });
      }
      told(key, entry, reply, x.length);
      if (
        entry.stopOnQuiet &&
        !entry.stoppedOnQuiet &&
        !entry.finishing &&
        entry.learning?.ended &&
        entry.learning.candidate()
      ) {
        entry.stoppedOnQuiet = true;
        post({ op: "quiet", key });
      }
    }
  } catch (e) {
    entry.waiting = [];
    measured(entry, "failed");
    if (!entry.closed) post({ op: "failed", key, message: message(e) });
    entry.closed = true;
  } finally {
    entry.busy = false;
  }
}

function samples(pcm: string) {
  const bytes = Uint8Array.from(atob(pcm), (c) => c.charCodeAt(0)),
    view = new DataView(bytes.buffer);
  return Float32Array.from(
    { length: bytes.length >> 1 },
    (_, i) => view.getInt16(2 * i, true) / 32768,
  );
}
self.addEventListener(
  "message",
  ({
    data: m,
  }: MessageEvent<ToStepsPage | PowerMessage | Extract<ToWorker, { op: "remote" | "native" }>>) => {
    if (m.op === "power") {
      for (const { meter } of entries.values()) meter.power(m.reading);
      return;
    }
    if (m.op === "native") {
      native = m.devices;
      builtInTinyasr = m.tinyasr === true;
      return;
    }
    if (m.op === "remote") {
      const heard = hearing.get(m.id);
      if (heard) {
        hearing.delete(m.id);
        if (m.heard) heard.resolve(m.heard);
        else heard.reject(new Error(m.error));
        return;
      }
      const run = running.get(m.id);
      running.delete(m.id);
      if (m.out) run?.resolve({ out: m.out, ran: m.ran });
      else run?.reject(new Error(m.error));
      return;
    }
    if (m.op === "accepted") {
      if (candidate?.key === m.key) {
        const current = candidate;
        candidate = undefined;
        void current.save().catch(() => undefined);
      }
      return;
    }
    if (m.op === "open") {
      try {
        open(m);
      } catch (e) {
        post({ op: "failed", key: m.key, message: message(e) });
      }
      return;
    }
    if (m.op === "rewritten") {
      const ask = asks.get(m.ask);
      asks.delete(m.ask);
      if (m.text) ask?.resolve(m.text);
      else ask?.reject(new Error(m.error ?? "המודל לא ענה"));
      return;
    }
    const entry = entries.get(m.key);
    if (!entry) return;
    if (m.op === "close") {
      measured(entry, "cancelled");
      entry.closed = true;
      entries.delete(m.key);
      for (const [id, ask] of asks) {
        if (ask.key !== m.key) continue;
        asks.delete(id);
        ask.reject(new Error("Dictation closed"));
      }
      void entry.dictation.close();
      return;
    }
    if (entry.closed) return;
    if (m.op === "sound") {
      const x = samples(m.pcm);
      entry.learning?.hear(x);
      entry.meter.sound(x, performance.now());
      entry.waiting.push(x);
    } else {
      entry.meter.stop(performance.now());
      entry.finishing = true;
    }
    void work(m.key, entry);
  },
);

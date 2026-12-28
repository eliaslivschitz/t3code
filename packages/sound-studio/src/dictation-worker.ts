/// <reference lib="webworker" />
// Dictation through the drawn steps on the phone itself, with the runner that servers use.
import type { FromStepsPage, ToStepsPage } from "@t3tools/client-runtime/voice-input";
import { MAX_PREVIEW_BYTES } from "@t3tools/client-runtime/voice-input/drawn-steps";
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
import { pcm16 } from "./store.ts";
import { base64 } from "./voice-code.ts";
import { VoiceLearning } from "./voice-learning.ts";
import { ORT_CPU, type Pinned } from "./assets.ts";
import type { FromWorker, ToWorker } from "./worker.ts";
import type { Device, Tensors } from "./types.ts";
import { FILES, MODELS, placeOf } from "./models.ts";
import { arrived, drop, isKept, pull, rest, runHere, says, session } from "./ort.ts";

declare const self: DedicatedWorkerGlobalScope;
let native: readonly Device[] = [];
let nextRun = 0;
const running = new Map<number, PromiseWithResolvers<Tensors>>();
// The native runner keeps recurrent state by node until the dictation closes.
const post = (
  message: FromStepsPage | Extract<FromWorker, { op: "remote" }> | { op: "forget"; node: string },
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
}: Extract<ToStepsPage, { op: "open" }>) {
  const { graph, problems } = assistant
    ? shapeForAssistant(steps, assistant)
    : shapeForDevice(steps);
  if (!graph.wires.length) throw new Error(problems[0]?.message ?? "אין פייפליין מחובר");
  const names = new Map(graph.nodes.flatMap((n) => [...filesOf(n)])),
    remote = new Map<string, Device>(),
    active = new Set<string>();
  const strict = requiresVoice(graph);
  for (const [name] of names) {
    const model = MODELS[name];
    if (!model) continue;
    const on = placeOf(model, "npu", native);
    // Always run NPU-capable models on NPU when available, not only in strict voice-verified graphs.
    if (on === "npu" && native.includes("npu")) {
      remote.set(name, "npu");
    } else if (strict && native.includes(on) && (on !== "cpu" || !model.small)) {
      remote.set(name, on);
    }
  }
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
  const host: StepsHost = {
    assistant: !!assistant,
    ...(previewAudio &&
      !assistant && {
        recognitionAudio: (samples: Float32Array) => {
          // Send the crossing chunk so older receivers discard the entire preview.
          if (!samples.length || previewBytes > MAX_PREVIEW_BYTES) return;
          previewBytes += samples.length * 2;
          post({ op: "audio", key, pcm: base64(pcm16(samples)) });
        },
      }),
    profile: learning,
    localDevice: DEVICE,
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
      if (!device) return runHere(node, model, "cpu", feeds, options);
      const id = ++nextRun,
        answer = Promise.withResolvers<Tensors>();
      running.set(id, answer);
      active.add(node);
      post({ op: "remote", id, node, model, device, feeds, options });
      return answer.promise;
    },
    bytes: async (file) => {
      await followed;
      return pull(FILES[file]!, "מילון");
    },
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
          post({ op: "forget", node });
        }
    },
  };
  const entry: Entry = {
    dictation: new StepsDictation(graph, key, host, [], tried),
    assistant,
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
type Shown = Pick<StepsReply, "activity" | "working">;
/** Whether a tried way has something to show that was not told yet. */
function news(entry: Entry, { activity, working = [] }: Shown) {
  const at = working.join(" "),
    changed = !!activity?.length || at !== entry.working;
  entry.working = at;
  return changed;
}
/** Between two answers, while a step still holds the next one. */
function moving(key: string, entry: Entry, now: Required<Shown>) {
  if (news(entry, now)) post({ op: "update", key, add: "", tentative: entry.tentative, ...now });
}
function told(key: string, entry: Entry, reply: StepsReply, samples: number) {
  const changed = news(entry, reply);
  if (!reply.add && reply.tentative === entry.tentative) {
    const before = entry.quiet;
    entry.quiet += samples;
    if (before < QUIET && entry.quiet >= QUIET) post({ op: "quiet", key });
    if (!changed) return;
  } else {
    entry.quiet = 0;
    entry.tentative = reply.tentative;
  }
  post({
    op: "update",
    key,
    add: reply.add,
    tentative: reply.tentative,
    ...(reply.activity && { activity: reply.activity, working: reply.working ?? [] }),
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
        return post({
          op: "finished",
          key,
          add: reply.add,
          ...(reply.cards && { cards: triedCards(reply.cards, entry.failed) }),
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
  ({ data: m }: MessageEvent<ToStepsPage | Extract<ToWorker, { op: "remote" | "native" }>>) => {
    if (m.op === "native") {
      native = m.devices;
      return;
    }
    if (m.op === "remote") {
      const run = running.get(m.id);
      running.delete(m.id);
      if (m.out) run?.resolve(m.out);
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
      entry.waiting.push(x);
    } else entry.finishing = true;
    void work(m.key, entry);
  },
);

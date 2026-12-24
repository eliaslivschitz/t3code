/// <reference lib="webworker" />
// Dictation through the drawn steps on the phone itself, with the runner that servers use.
import type { FromStepsPage, ToStepsPage } from "@t3tools/client-runtime/voice-input";
import { filesOf } from "@t3tools/sound-studio/chain";
import {
  askOf,
  concat,
  graphOf,
  SR,
  StepsDictation,
  shapeWithOwnEar,
  triedCards,
  type StepsHost,
  type StepsReply,
} from "@t3tools/sound-studio/steps";
import { ORT_CPU, type Pinned } from "./assets.ts";
import { FILES, MODELS } from "./models.ts";
import { arrived, drop, isKept, pull, rest, runHere, says, session } from "./ort.ts";

declare const self: DedicatedWorkerGlobalScope;
const post = (message: FromStepsPage) => {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker's page takes no origin.
  self.postMessage(message);
};

/** The recognition that a phone has of its own, where the way leaves that to a computer. */
const OWN_EAR = "zipformer";
/** After a wait the words come piece by piece, and not all at once at the end. */
const MOST = 2 * SR;
const QUIET = 90 * SR;

interface Entry {
  readonly dictation: StepsDictation;
  /** The steps that it goes on without, and why. */
  readonly failed: Map<string, string>;
  waiting: Float32Array[];
  finishing: boolean;
  busy: boolean;
  closed: boolean;
  tentative: string;
  /** Samples since the last words. */
  quiet: number;
}
const entries = new Map<string, Entry>();
const asks = new Map<number, { resolve: (text: string) => void; reject: (e: Error) => void }>();
let nextAsk = 0;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

/** Whoever dictates waits for these, so how far they are is told. */
async function follow(key: string, files: readonly Pinned[]) {
  const kept = await Promise.all(files.map(isKept)),
    coming = new Map(files.filter((_, i) => !kept[i]).map((f) => [f.url, 0]));
  if (!coming.size) return;
  // One of them can be on its way already, for a dictation that was cancelled.
  for (const url of coming.keys()) coming.set(url, arrived.get(url) ?? 0);
  const sizes = new Map(files.map((f) => [f.url, f.bytes])),
    total = [...coming.keys()].reduce((sum, url) => sum + sizes.get(url)!, 0);
  const tell = () =>
    post({ op: "loading", key, got: [...coming.values()].reduce((a, b) => a + b, 0), total });
  says.load = (file, _label, got) => {
    if (!coming.has(file.url)) return;
    coming.set(file.url, got);
    tell();
  };
  tell();
}

function open({ key, steps, tried }: Extract<ToStepsPage, { op: "open" }>) {
  const { graph, problems } = shapeWithOwnEar(graphOf(steps), OWN_EAR),
    names = new Map(graph.nodes.flatMap((n) => [...filesOf(n)])),
    followed = follow(key, [...Object.values(ORT_CPU), ...names.values()]);
  const host: StepsHost = {
    run: async (node, model, feeds, options) => {
      await followed;
      await rest();
      return runHere(node, model, "cpu", feeds, options);
    },
    bytes: async (file) => {
      await followed;
      return pull(FILES[file]!, "מילון");
    },
    rewrite: (id, text) =>
      new Promise((resolve, reject) => {
        const node = graph.nodes.find((n) => n.id === id)!,
          ask = nextAsk++;
        asks.set(ask, { resolve, reject });
        post({
          op: "rewrite",
          key,
          ask,
          text,
          wants: askOf(node),
          model: node.params.model ?? null,
        });
      }),
    drop,
  };
  const entry: Entry = {
    dictation: new StepsDictation(graph, key, host, [], tried),
    failed: new Map(),
    waiting: [],
    finishing: false,
    busy: false,
    closed: false,
    tentative: "",
    quiet: 0,
  };
  entries.set(key, entry);
  report(key, entry, problems);
  // Loaded while the person begins to speak, not when the first sentence waits for them.
  void followed.then(() => {
    if (entry.closed) return;
    for (const name of names.keys()) if (MODELS[name]) session(name, "cpu").catch(() => undefined);
  });
}

function report(key: string, { failed }: Entry, problems: StepsReply["problems"]) {
  for (const problem of problems) {
    failed.set(problem.id, problem.message);
    post({ op: "problem", key, problem });
  }
}
function told(key: string, entry: Entry, reply: StepsReply, samples: number) {
  if (!reply.add && reply.tentative === entry.tentative) {
    const before = entry.quiet;
    entry.quiet += samples;
    if (before < QUIET && entry.quiet >= QUIET) post({ op: "quiet", key });
    return;
  }
  entry.quiet = 0;
  entry.tentative = reply.tentative;
  post({ op: "update", key, add: reply.add, tentative: reply.tentative });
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
      report(key, entry, reply.problems);
      // The step that hears is gone, and there is nobody else here who could.
      if (reply.usesEngine) throw new Error(reply.problems.at(-1)?.message ?? "אין כאן מי שמתמלל");
      if (last)
        return post({
          op: "finished",
          key,
          add: reply.add,
          ...(reply.cards && { cards: triedCards(reply.cards, entry.failed) }),
        });
      told(key, entry, reply, x.length);
    }
  } catch (e) {
    if (!entry.closed) post({ op: "failed", key, message: message(e) });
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
self.addEventListener("message", ({ data: m }: MessageEvent<ToStepsPage>) => {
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
    void entry.dictation.close();
    return;
  }
  if (m.op === "sound") entry.waiting.push(samples(m.pcm));
  else entry.finishing = true;
  void work(m.key, entry);
});

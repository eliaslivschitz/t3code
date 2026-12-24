// oxlint-disable effecttsgo/node-builtin-import -- a worker thread without an Effect runtime; its messages have no target origin.
// Runs whole dictations through the user's steps: the models and the arithmetic around them would
// both hold up the server's event loop.
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodeWorkerThreads from "node:worker_threads";

import type { ChainGraph, RunOptions, Tensor, Tensors } from "@t3tools/sound-studio/chain";
import type * as Ort from "onnxruntime-node";

import { StepsDictation, type StepsReply } from "@t3tools/sound-studio/steps";

export type ToWorker =
  | {
      readonly op: "open";
      readonly key: string;
      readonly graph: ChainGraph;
      readonly left: ReadonlyArray<string>;
      /** Where the models and texts of these nodes are, by their names in the studio. */
      readonly paths: ReadonlyMap<string, string>;
      /** Nobody saved this way: its answers tell what every step did. */
      readonly tried: boolean;
    }
  | {
      readonly op: "sound";
      readonly id: number;
      readonly key: string;
      readonly x: Float32Array;
      readonly last: boolean;
    }
  | {
      readonly op: "said";
      readonly id: number;
      readonly key: string;
      readonly add: string;
      readonly tentative: string;
      readonly last: boolean;
    }
  | {
      readonly op: "rewritten";
      readonly ask: number;
      readonly text?: string;
      readonly error?: string;
    }
  | { readonly op: "close"; readonly key: string };
export type FromWorker =
  | { readonly id: number; readonly reply: StepsReply }
  | { readonly id: number; readonly error: string }
  /** The model that rewrites runs in the server's own thread. */
  | {
      readonly ask: number;
      readonly key: string;
      readonly node: string;
      readonly text: string;
    };

const parent = NodeWorkerThreads.parentPort!;
const { baseUrl } = NodeWorkerThreads.workerData as { readonly baseUrl: string };

let loaded: typeof Ort | undefined;
function ort() {
  if (!loaded) {
    loaded = NodeModule.createRequire(baseUrl)("onnxruntime-node") as typeof Ort;
    loaded.env.logLevel = "error";
  }
  return loaded;
}
const threads = Math.max(1, Math.min(4, Math.floor(NodeOS.availableParallelism() / 2)));
/** Models below this many bytes answer sooner on one thread than on several. */
const SMALL = 20_000_000;
const paths = new Map<string, string>();
const pathOf = (name: string) => {
  const path = paths.get(name);
  if (path === undefined) throw new Error(`${name} is not on this computer`);
  return path;
};

const sessions = new Map<string, Promise<Ort.InferenceSession>>();
function session(model: string) {
  let made = sessions.get(model);
  if (!made) {
    made = (async () => {
      const path = pathOf(model);
      return ort().InferenceSession.create(path, {
        executionProviders: ["cpu"],
        graphOptimizationLevel: "all",
        intraOpNumThreads: (await NodeFSP.stat(path)).size < SMALL ? 1 : threads,
        interOpNumThreads: 1,
        // x64 CPUs without VNNI overflow on int8 weights, and every score comes back near zero.
        // Threads that wait for the next frame sleep instead of keeping a core busy.
        extra: { session: { x64quantprecision: "1", intra_op: { allow_spinning: "0" } } },
      });
    })();
    made.catch(() => sessions.delete(model));
    sessions.set(model, made);
  }
  return made;
}

type State = Record<string, Ort.Tensor>;
/** What `carry` keeps, per node and model: input name to tensor. */
const carried = new Map<string, State>();
/** The free sizes of a state that no call has filled yet count as one. */
function emptyState(meta: Ort.InferenceSession.ValueMetadata | undefined) {
  if (!meta?.isTensor) throw new Error("this model keeps a state it does not describe");
  const dims = meta.shape.map((d) => (typeof d === "number" && d > 0 && d < 2 ** 31 ? d : 1)),
    size = dims.reduce((a, b) => a * b, 1),
    { Tensor } = ort();
  return meta.type === "int64"
    ? new Tensor("int64", new BigInt64Array(size), dims)
    : new Tensor("float32", new Float32Array(size), dims);
}
/** The same rules for `carry` and `reset` as the page's own worker. */
async function run(node: string, model: string, feeds: Tensors, options: RunOptions) {
  const s = await session(model),
    { Tensor } = ort(),
    key = `${node}:${model}`,
    input: State = {};
  for (const [name, t] of Object.entries(feeds)) input[name] = new Tensor(t.type, t.data, t.dims);
  // An empty map means "every input I did not give, from the output called new_<input>".
  const links = options.carry
    ? Object.keys(options.carry).length
      ? options.carry
      : Object.fromEntries(s.inputNames.filter((n) => !(n in feeds)).map((n) => [`new_${n}`, n]))
    : undefined;
  if (options.reset) carried.delete(key);
  const before = carried.get(key);
  if (links) {
    for (const name of Object.values(links))
      if (!before && !(name in feeds))
        input[name] = emptyState(s.inputMetadata.find((i) => i.name === name));
    Object.assign(input, before);
  }
  const out = await s.run(input);
  if (links) {
    const next: State = { ...before };
    for (const [from, to] of Object.entries(links)) next[to] = out[from]!;
    carried.set(key, next);
  }
  return out as unknown as Record<string, Tensor>;
}

const asks = new Map<number, PromiseWithResolvers<string>>();
let nextAsk = 0;

type Entry = { readonly dictation: StepsDictation; turn: Promise<unknown> };
const dictations = new Map<string, Entry>();
function open(m: Extract<ToWorker, { op: "open" }>) {
  for (const [name, path] of m.paths) paths.set(name, path);
  const host = {
    run,
    bytes: (file: string) => NodeFSP.readFile(pathOf(file)),
    rewrite: (node: string, text: string) => {
      const ask = nextAsk++,
        answer = Promise.withResolvers<string>();
      asks.set(ask, answer);
      send({ ask, key: m.key, node, text });
      return answer.promise;
    },
    drop: (prefix: string) => {
      for (const key of carried.keys()) if (key.startsWith(prefix)) carried.delete(key);
    },
  };
  const dictation = new StepsDictation(m.graph, m.key, host, m.left, m.tried);
  dictations.set(m.key, { dictation, turn: Promise.resolve() });
  // Loaded while the person begins to speak, not when the first sentence waits for them.
  for (const [name, path] of m.paths)
    if (path.endsWith(".onnx")) void session(name).catch(() => undefined);
}
function answer(m: Extract<ToWorker, { op: "sound" | "said" }>) {
  const entry = dictations.get(m.key);
  if (!entry) return Promise.reject(new Error("this dictation is closed"));
  const { dictation } = entry;
  const reply = entry.turn.then(() =>
    m.op === "sound" ? dictation.sound(m.x, m.last) : dictation.said(m.add, m.tentative, m.last),
  );
  entry.turn = reply.catch(() => undefined);
  return reply;
}
const send = (message: FromWorker, transfer: ArrayBuffer[] = []) =>
  parent.postMessage(message, transfer);

parent.on("message", (m: ToWorker) => {
  if (m.op === "open") return open(m);
  if (m.op === "rewritten") {
    const answer = asks.get(m.ask);
    asks.delete(m.ask);
    if (m.text === undefined) answer?.reject(new Error(m.error));
    else answer?.resolve(m.text);
    return;
  }
  if (m.op === "close") {
    void dictations.get(m.key)?.dictation.close();
    dictations.delete(m.key);
    return;
  }
  answer(m).then(
    (reply) => send({ id: m.id, reply }, [reply.heard.buffer]),
    (error: unknown) =>
      send({ id: m.id, error: error instanceof Error ? error.message : String(error) }),
  );
});

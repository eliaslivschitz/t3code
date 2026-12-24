/// <reference lib="webworker" />
import { ORT_CPU, ORT_GPU, type Pinned } from "./assets.ts";
import { sha256 } from "./hash.ts";
import { hasHalfGpu } from "./host.ts";
import { FILES, MODELS, placeOf } from "./models.ts";
import { PROCESSORS } from "./processors.ts";
import type {
  AudioItem,
  Device,
  Item,
  Kind,
  Params,
  Processor,
  RunOptions,
  Tensor,
  Tensors,
  Tool,
} from "./types.ts";

export type ToWorker =
  | { op: "open"; node: string; type: string; params: Params; device: Device; voice: Float32Array }
  | { op: "push"; node: string; port: string; item: Item }
  | { op: "flush"; node: string }
  | { op: "close"; node: string }
  | { op: "native"; devices: readonly Device[] }
  | { op: "remote"; id: number; out?: Tensors; error?: string };
export type FromWorker =
  | { op: "opened"; node: string }
  | { op: "emit"; node: string; port: string; kind: Kind; item: Item }
  | { op: "done"; node: string; ms: number }
  | { op: "flushed"; node: string }
  | { op: "failed"; node: string; message: string }
  | { op: "note"; node: string; message: string }
  | { op: "load"; label: string; got: number; total: number }
  | { op: "ready"; model: string; device: Device; ms: number }
  | {
      op: "remote";
      id: number;
      node: string;
      model: string;
      device: Device;
      feeds: Tensors;
      options: RunOptions;
    }
  | {
      op: "tool";
      id: number;
      node: string;
      tool: Tool;
      device: Device;
      x: Float32Array;
      options: Readonly<Record<string, number | string>>;
    };

interface OrtTensor {
  readonly type: string;
  readonly dims: readonly number[];
  readonly data: Tensor["data"];
  readonly location: string;
  dispose(): void;
}
interface OrtSession {
  readonly inputNames: readonly string[];
  readonly inputMetadata: readonly {
    name: string;
    type: string;
    shape: readonly (number | string)[];
  }[];
  run(feeds: Record<string, OrtTensor>): Promise<Record<string, OrtTensor>>;
  release(): Promise<void>;
}
interface Ort {
  readonly env: {
    wasm: { numThreads: number; wasmPaths: unknown; wasmBinary?: ArrayBuffer };
    logLevel: string;
  };
  readonly Tensor: new (type: string, data: Tensor["data"], dims: readonly number[]) => OrtTensor;
  readonly InferenceSession: {
    create(bytes: Uint8Array, options: Record<string, unknown>): Promise<OrtSession>;
  };
}
declare const self: DedicatedWorkerGlobalScope & { ort?: Ort };
let native: readonly Device[] = [];

const post = (m: FromWorker, transfer: Transferable[] = []) => self.postMessage(m, transfer);

const CACHE = "sound-studio-v1";
/** Just touching `caches` throws in a sandboxed page. */
const openCache = async () => {
  try {
    return await self.caches.open(CACHE);
  } catch {
    return undefined;
  }
};
/** Downloads a pinned file once. Nothing whose hash differs is ever used, cached or not. */
async function pull(file: Pinned, label: string): Promise<Uint8Array<ArrayBuffer>> {
  const cache = await openCache();
  const kept = await cache?.match(file.url);
  if (kept) {
    const bytes = new Uint8Array(await kept.arrayBuffer());
    if ((await sha256(bytes)) === file.sha256) return bytes;
    await cache?.delete(file.url);
  }
  const res = await fetch(file.url).catch(() => undefined);
  if (!res?.ok || !res.body)
    throw new Error(`ההורדה של ${label} נכשלה. צריך חיבור לאינטרנט בפעם הראשונה.`);
  const bytes = new Uint8Array(file.bytes),
    reader = res.body.getReader();
  let got = 0,
    shown = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (got + value.length > file.bytes) throw new Error(`הקובץ של ${label} השתנה ולכן נדחה`);
    bytes.set(value, got);
    got += value.length;
    if (got - shown > 5e5 || got === file.bytes) {
      shown = got;
      post({ op: "load", label, got, total: file.bytes });
    }
  }
  if (got !== file.bytes || (await sha256(bytes)) !== file.sha256)
    throw new Error(`הקובץ של ${label} לא תואם לגרסה הנעולה`);
  await cache?.put(file.url, new Response(bytes)).catch(() => undefined);
  return bytes;
}

let runtime: Promise<Ort> | undefined;
let runtimeKind: "cpu" | "gpu" | undefined;
/** One onnxruntime build per worker: the GPU build is twice the size, so CPU workers never load it. */
function ort(device: Device) {
  const kind = device === "gpu" ? "gpu" : "cpu";
  runtimeKind ??= kind;
  runtime ??= (async () => {
    const set = runtimeKind === "gpu" ? ORT_GPU : ORT_CPU;
    const url = async (f: Pinned, type: string) =>
      URL.createObjectURL(new Blob([await pull(f, "מנוע ההרצה")], { type }));
    self.importScripts(await url(set.script, "text/javascript"));
    const o = self.ort!;
    o.env.wasm.numThreads = 1;
    o.env.logLevel = "error";
    o.env.wasm.wasmPaths = {
      mjs: await url(set.glue, "text/javascript"),
      wasm: await url(set.wasm, "application/wasm"),
    };
    return o;
  })();
  return runtime;
}
let turn: Promise<unknown> = Promise.resolve();
/**
 * onnxruntime keeps a call's pointers on one shared stack across its awaits, so two nodes calling
 * it at once overwrite each other's memory. Calls take turns, which costs nothing on one thread.
 */
function alone<T>(work: () => Promise<T>): Promise<T> {
  const mine = turn.then(work);
  turn = mine.catch(() => undefined);
  return mine;
}
const sessions = new Map<string, Promise<OrtSession>>();
function session(model: string, device: Device) {
  const key = `${model}:${device}`;
  let s = sessions.get(key);
  if (!s) {
    s = (async () => {
      const m = MODELS[model]!,
        o = await ort(device),
        bytes = await pull(
          device === "gpu" && m.gpu && (await hasHalfGpu()) ? m.gpu : m.cpu,
          m.label,
        );
      return alone(async () => {
        const began = performance.now();
        const made = await o.InferenceSession.create(bytes, {
          executionProviders: device === "gpu" ? ["webgpu", "wasm"] : ["wasm"],
          graphOptimizationLevel: "all",
          ...(device === "gpu" && m.stays
            ? {
                preferredOutputLocation: Object.fromEntries(
                  m.stays.map((name) => [name, "gpu-buffer"]),
                ),
              }
            : {}),
        });
        post({ op: "ready", model, device, ms: performance.now() - began });
        return made;
      });
    })();
    s.catch(() => sessions.delete(key));
    sessions.set(key, s);
  }
  return s;
}

const carried = new Map<string, Record<string, OrtTensor>>();
function drop(key: string) {
  for (const t of Object.values(carried.get(key) ?? {})) t.dispose();
  carried.delete(key);
}
async function runHere(
  node: string,
  model: string,
  device: Device,
  feeds: Tensors,
  options: RunOptions,
) {
  const s = await session(model, device),
    o = await ort(device),
    input: Record<string, OrtTensor> = {};
  for (const [k, v] of Object.entries(feeds)) input[k] = new o.Tensor(v.type, v.data, v.dims);
  const key = `${node}:${model}`,
    // An empty map means "every input I did not give, from the output called new_<input>".
    links = options.carry
      ? Object.entries(options.carry).length
        ? options.carry
        : Object.fromEntries(s.inputNames.filter((n) => !(n in feeds)).map((n) => [`new_${n}`, n]))
      : undefined;
  const before = options.reset ? undefined : carried.get(key);
  if (options.reset) drop(key);
  if (links) {
    const state: Record<string, OrtTensor> = before ?? {};
    if (!before)
      for (const name of Object.values(links)) {
        if (name in feeds) continue;
        const meta = s.inputMetadata.find((i) => i.name === name)!,
          // A free dimension comes back as a name, or as -1 read as unsigned.
          dims = meta.shape.map((d) => (typeof d === "number" && d > 0 && d < 2 ** 31 ? d : 1)),
          size = dims.reduce((a, b) => a * b, 1);
        state[name] = new o.Tensor(
          meta.type,
          meta.type === "int64" ? new BigInt64Array(size) : new Float32Array(size),
          dims,
        );
      }
    Object.assign(input, state);
  }
  const out = await alone(() => s.run(input));
  if (links) {
    const next = { ...before };
    for (const [from, to] of Object.entries(links)) {
      before?.[to]?.dispose();
      next[to] = out[from]!;
    }
    carried.set(key, next);
  }
  // What stayed on the graphics chip and is not carried on would never be freed.
  for (const [name, t] of Object.entries(out))
    if (t.location === "gpu-buffer" && !(links && name in links)) t.dispose();
  return out as unknown as Tensors;
}

let rested = 0;
/** Calls follow each other without a gap in which a message could come in, so one is made here. */
async function rest() {
  if (performance.now() - rested < 100) return;
  await new Promise((r) => setTimeout(r));
  rested = performance.now();
}

let calls = 0;
const waiting = new Map<number, { resolve: (t: Tensors) => void; reject: (e: Error) => void }>();
const ask = (message: (id: number) => FromWorker) =>
  new Promise<Tensors>((resolve, reject) => {
    const id = ++calls;
    waiting.set(id, { resolve, reject });
    post(message(id));
  });

interface Open {
  readonly made: Promise<Processor>;
  chain: Promise<void>;
  dead: boolean;
}
const nodes = new Map<string, Open>();
const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

function open(m: Extract<ToWorker, { op: "open" }>) {
  const { node, device } = m;
  // Decided before any small helper model asks for the CPU build, which has no GPU support at all.
  if (device === "gpu" && !native.includes("gpu")) runtimeKind ??= "gpu";
  const made = (async () => {
    return PROCESSORS[m.type]!({
      params: m.params,
      voice: m.voice,
      note: (text) => post({ op: "note", node, message: text }),
      text: async (file) => new TextDecoder().decode(await pull(FILES[file]!, "מילון")),
      bytes: (file) => pull(FILES[file]!, "מילון"),
      run: async (model, feeds, options = {}) => {
        await rest();
        // Nobody waits for the rest of a long text, so its work ends in the middle.
        if (entry.dead) throw new Error("closed");
        const m = MODELS[model]!,
          on = placeOf(m, device, native);
        // The phone runs a model several times faster than the page can, except the smallest ones:
        // those would spend more time travelling there and back.
        if (native.includes(on) && (on !== "cpu" || !m.small))
          return ask((id) => ({ op: "remote", id, node, model, device: on, feeds, options }));
        return runHere(node, model, on, feeds, options);
      },
      tool: (tool, x, options = {}) =>
        ask((id) => ({ op: "tool", id, node, tool, device, x, options })),
      emit: (port, kind, item) => {
        if (kind !== "audio") return post({ op: "emit", node, port, kind, item });
        // A copy, because a processor may go on using the samples it handed out.
        const { t, x, full } = item as AudioItem,
          own = { t, x: x.slice(), ...(full ? { full: full.slice() } : {}) };
        post(
          { op: "emit", node, port, kind, item: own },
          [own.x, own.full].flatMap((v) => (v ? [v.buffer] : [])),
        );
      },
    });
  })();
  const entry: Open = { made, chain: Promise.resolve(), dead: false };
  nodes.set(node, entry);
  // One that was closed before it was ready has neither opened nor failed.
  made.then(
    () => {
      if (!entry.dead) post({ op: "opened", node });
    },
    (e: unknown) => {
      if (!entry.dead) post({ op: "failed", node, message: message(e) });
      entry.dead = true;
    },
  );
}
function enqueue(node: string, work: (p: Processor) => Promise<void> | void, after?: () => void) {
  const n = nodes.get(node);
  if (!n) return;
  n.chain = n.chain.then(async () => {
    if (n.dead) return after?.();
    try {
      const p = await n.made,
        began = performance.now();
      await work(p);
      post({ op: "done", node, ms: performance.now() - began });
    } catch (e) {
      if (!n.dead) {
        n.dead = true;
        post({ op: "failed", node, message: message(e) });
      }
    }
    after?.();
  });
}
self.addEventListener("message", ({ data }: MessageEvent<ToWorker>) => {
  if (data.op === "native") native = data.devices;
  else if (data.op === "open") open(data);
  else if (data.op === "push") enqueue(data.node, (p) => p.push(data.port, data.item));
  else if (data.op === "flush")
    enqueue(
      data.node,
      (p) => p.flush?.(),
      () => post({ op: "flushed", node: data.node }),
    );
  else if (data.op === "close") {
    const n = nodes.get(data.node);
    if (n) n.dead = true;
    nodes.delete(data.node);
    for (const key of carried.keys()) if (key.startsWith(`${data.node}:`)) drop(key);
  } else {
    const w = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.out) w?.resolve(data.out);
    else w?.reject(new Error(data.error ?? "הריצה נכשלה"));
  }
});

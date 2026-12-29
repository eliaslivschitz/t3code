/// <reference lib="webworker" />
// The models of the studio inside a page: pinned files that are kept, and onnxruntime in one worker.
import { ORT_CPU, ORT_GPU, type Pinned } from "./assets.ts";
import { sha256 } from "./hash.ts";
import { hasHalfGpu } from "./host.ts";
import { MODELS } from "./models.ts";
import type { Device, RunOptions, Tensor, Tensors } from "./types.ts";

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

/** What the worker that uses this tells its page. */
export const says: {
  load: (file: Pinned, label: string, got: number) => void;
  ready: (model: string, device: Device, ms: number) => void;
} = { load: () => undefined, ready: () => undefined };

const CACHE = "sound-studio-v1",
  STALL_MS = 45_000;
/** Just touching `caches` throws in a sandboxed page. */
const openCache = async () => {
  try {
    return await self.caches.open(CACHE);
  } catch {
    return undefined;
  }
};
export const isKept = async (file: Pinned) =>
  (await (await openCache())?.match(file.url)) !== undefined;
/** How much of each file came from the internet since the page began, by its address. */
export const arrived = new Map<string, number>();
/** Downloads a pinned file once. Nothing whose hash differs is ever used, cached or not. */
export async function pull(file: Pinned, label: string): Promise<Uint8Array<ArrayBuffer>> {
  const cache = await openCache();
  const kept = await cache?.match(file.url);
  if (kept) {
    const bytes = new Uint8Array(await kept.arrayBuffer());
    if ((await sha256(bytes)) === file.sha256) return bytes;
    await cache?.delete(file.url);
  }
  // Somebody may be waiting for it, so a connection that hangs is one that failed.
  const hung = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = async <T>(part: Promise<T>) => {
    timer = setTimeout(() => hung.abort(), STALL_MS);
    return part.catch(() => undefined).finally(() => clearTimeout(timer));
  };
  const failed = () => new Error(`ההורדה של ${label} נכשלה. צריך חיבור לאינטרנט בפעם הראשונה.`),
    res = await soon(fetch(file.url, { signal: hung.signal }));
  if (!res?.ok || !res.body) throw failed();
  const bytes = new Uint8Array(file.bytes),
    reader = res.body.getReader();
  let got = 0,
    shown = 0;
  arrived.set(file.url, 0);
  for (;;) {
    const part = await soon(reader.read());
    if (!part) throw failed();
    const { done, value } = part;
    if (done) break;
    if (got + value.length > file.bytes) throw new Error(`הקובץ של ${label} השתנה ולכן נדחה`);
    bytes.set(value, got);
    got += value.length;
    arrived.set(file.url, got);
    if (got - shown > 5e5 || got === file.bytes) {
      shown = got;
      says.load(file, label, got);
    }
  }
  if (got !== file.bytes || (await sha256(bytes)) !== file.sha256)
    throw new Error(`הקובץ של ${label} לא תואם לגרסה הנעולה`);
  await cache?.put(file.url, new Response(bytes)).catch(() => undefined);
  return bytes;
}

let runtime: Promise<Ort> | undefined;
let runtimeKind: "cpu" | "gpu" | undefined;
export const preferGpu = () => {
  runtimeKind ??= "gpu";
};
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
  // Without the internet once is not without it forever.
  runtime.catch(() => {
    runtime = undefined;
  });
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
export function session(model: string, device: Device) {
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
        says.ready(model, device, performance.now() - began);
        return made;
      });
    })();
    s.catch(() => sessions.delete(key));
    sessions.set(key, s);
  }
  return s;
}

const carried = new Map<string, Record<string, OrtTensor>>();
function forget(key: string) {
  for (const t of Object.values(carried.get(key) ?? {})) t.dispose();
  carried.delete(key);
}
/** Forgets what `carry` kept for every node and model whose key starts with this. */
export function drop(prefix: string) {
  for (const key of carried.keys()) if (key.startsWith(prefix)) forget(key);
}
export async function runHere(
  node: string,
  model: string,
  device: Device,
  feeds: Tensors,
  options: RunOptions,
) {
  const s = await session(model, device);
  return runOn(s, await ort(device), `${node}:${model}`, feeds, options);
}
/** One call of an open model, by the rules of `carry`, `reset` and `peek`. */
export async function runOn(
  s: Pick<OrtSession, "inputNames" | "inputMetadata" | "run">,
  o: Pick<Ort, "Tensor">,
  key: string,
  feeds: Tensors,
  options: RunOptions,
) {
  const input: Record<string, OrtTensor> = {};
  for (const [k, v] of Object.entries(feeds)) input[k] = new o.Tensor(v.type, v.data, v.dims);
  // An empty map means "every input I did not give, from the output called new_<input>".
  const links = options.carry
      ? Object.entries(options.carry).length
        ? options.carry
        : Object.fromEntries(s.inputNames.filter((n) => !(n in feeds)).map((n) => [`new_${n}`, n]))
      : undefined,
    keeps = links && !options.peek ? links : undefined;
  const before = options.reset ? undefined : carried.get(key);
  if (options.reset && !options.peek) forget(key);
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
  if (keeps) {
    const next = { ...before };
    for (const [from, to] of Object.entries(keeps)) {
      before?.[to]?.dispose();
      next[to] = out[from]!;
    }
    carried.set(key, next);
  }
  // What stayed on the graphics chip and is not carried on would never be freed.
  for (const [name, t] of Object.entries(out))
    if (t.location === "gpu-buffer" && !(keeps && name in keeps)) t.dispose();
  return out as unknown as Tensors;
}

let rested = 0;
/** Calls follow each other without a gap in which a message could come in, so one is made here. */
export async function rest() {
  if (performance.now() - rested < 100) return;
  await new Promise((r) => setTimeout(r));
  rested = performance.now();
}

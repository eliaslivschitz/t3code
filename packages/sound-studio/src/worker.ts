/// <reference lib="webworker" />
import type { TinyasrAsk } from "../chain.d.ts";
import { labHere, type LabAsk, type LabPart } from "./lab/page.ts";
import { FILES, MODELS, placeOf } from "./models.ts";
import type { Heard } from "./native.ts";
import type { Ran } from "./perf.ts";
import { drop, preferGpu, pull, rest, runHere, says } from "./ort.ts";
import { splitRecording, type SplitPart } from "./split-recording.ts";
import { PROCESSORS } from "./processors.ts";
import type {
  AudioItem,
  Device,
  Item,
  Kind,
  Params,
  Processor,
  RunOptions,
  Tensors,
  Tool,
} from "./types.ts";

export type ToWorker =
  | { op: "split"; node: string; samples: Float32Array; voice: Float32Array; threshold: number }
  | { op: "lab"; node: string; ask: LabAsk }
  | { op: "open"; node: string; type: string; params: Params; device: Device; voice: Float32Array }
  | { op: "push"; node: string; port: string; item: Item }
  | { op: "flush"; node: string }
  | { op: "close"; node: string }
  | { op: "native"; devices: readonly Device[]; tinyasr?: boolean }
  | {
      op: "remote";
      id: number;
      out?: Tensors;
      /** The answer to "tinyasr". */
      heard?: Heard;
      error?: string;
      ran?: Ran | undefined;
    };
export type FromWorker =
  | { op: "split"; node: string; part?: SplitPart }
  | { op: "lab"; node: string; part: LabPart }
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
  | { op: "tinyasr"; id: number; node: string; ask: TinyasrAsk }
  | {
      op: "tool";
      id: number;
      node: string;
      tool: Tool;
      device: Device;
      x: Float32Array;
      options: Readonly<Record<string, number | string>>;
    };

let native: readonly Device[] = [],
  builtInTinyasr = false;

const post = (m: FromWorker, transfer: Transferable[] = []) => self.postMessage(m, transfer);
says.load = (file, label, got) => post({ op: "load", label, got, total: file.bytes });
says.ready = (model, device, ms) => post({ op: "ready", model, device, ms });

let calls = 0;
const waiting = new Map<number, { resolve: (v: never) => void; reject: (e: Error) => void }>();
const ask = <T = Tensors>(message: (id: number) => FromWorker) =>
  new Promise<T>((resolve, reject) => {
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
  if (device === "gpu" && !native.includes("gpu")) preferGpu();
  const made = (async () => {
    return PROCESSORS[m.type]!({
      params: m.params,
      voice: m.voice,
      note: (text) => post({ op: "note", node, message: text }),
      text: async (file) => new TextDecoder().decode(await pull(FILES[file]!, "מילון")),
      bytes: (file) => pull(FILES[file]!, "מילון"),
      tinyasr: builtInTinyasr
        ? async (request) =>
            (await ask<Heard>((id) => ({ op: "tinyasr", id, node, ask: request }))).events
        : undefined,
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
  if (data.op === "split") {
    const { node, samples, voice, threshold } = data;
    void splitRecording(
      samples,
      voice,
      threshold,
      async (model, feeds, options = {}) => {
        await rest();
        return runHere(node, model, "cpu", feeds, options);
      },
      (message) => post({ op: "note", node, message }),
      (part) => post({ op: "split", node, part }, "track" in part ? [part.track.audio.buffer] : []),
    ).then(
      () => post({ op: "split", node }),
      (e: unknown) => post({ op: "failed", node, message: message(e) }),
    );
  } else if (data.op === "lab") {
    const { node, ask } = data;
    labHere(ask, (part) => post({ op: "lab", node, part })).catch((e: unknown) =>
      post({ op: "failed", node, message: message(e) }),
    );
  } else if (data.op === "native") {
    native = data.devices;
    builtInTinyasr = data.tinyasr === true;
  } else if (data.op === "open") open(data);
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
    drop(`${data.node}:`);
  } else {
    const w = waiting.get(data.id);
    waiting.delete(data.id);
    const answer = data.heard ?? data.out;
    if (answer) w?.resolve(answer as never);
    else w?.reject(new Error(data.error ?? "הריצה נכשלה"));
  }
});

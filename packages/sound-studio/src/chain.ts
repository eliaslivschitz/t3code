import type * as Api from "../chain.d.ts";
import { FILES, MODELS } from "./models.ts";
import { PROCESSORS } from "./processors.ts";
import { DEFS, modelsOf } from "./registry.ts";
import { tinyasrFiles } from "./tinyasr.ts";
import type { AudioItem, Item, Kind, NodeContext, Params, Processor } from "./types.ts";
import { decodeVoice } from "./voice-code.ts";

export { decodeVoice };

type ChainEnd = Api.ChainEnd;
type ChainGraph = Api.ChainGraph;
type ChainNode = Api.ChainNode;
type ChainWire = Api.ChainWire;
type Problem = Api.ChainProblem;
type Ends = Readonly<Record<string, ChainEnd>>;

const runsAnywhere = (type: string) => {
  const def = DEFS.get(type);
  return !!def && !def.tool && !def.role && !def.speaks && type in PROCESSORS;
};
export const PORTABLE: readonly string[] = [...DEFS.keys()].filter(runsAnywhere);
export const cleans = (type: string) => DEFS.get(type)?.group === "clean";
export const HOSTED: Ends = {
  rewrite: { inputs: [{ id: "in", kind: "text" }], outputs: [{ id: "out", kind: "text" }] },
};

const TEXT_FILES: Readonly<Record<string, readonly string[]>> = {
  zipformer: ["asr-tokens"],
  whisper: ["whisper-tokens"],
  translate: ["he-en-pieces", "he-en-vocab"],
};
export const filesOf = (node: ChainNode) =>
  new Map([
    ...modelsOf({ type: node.type, params: node.params as Params }).flatMap((name) =>
      // A setting can name a model that this build does not have; then the step itself says so.
      MODELS[name] ? [[name, MODELS[name].cpu] as const] : [],
    ),
    ...(node.type === "tinyasr"
      ? tinyasrFiles(node.params as Params)
      : (TEXT_FILES[node.type] ?? [])
    ).map((name) => [name, FILES[name]!] as const),
  ]);

const portsOf = (ends: Ends, type: string): ChainEnd | undefined =>
  ends[type] ?? HOSTED[type] ?? (runsAnywhere(type) ? DEFS.get(type) : undefined);
const keyOf = (node: string, port: string) => `${node}\u0000${port}`;

function order(graph: ChainGraph) {
  const seen = new Set<string>(),
    out: string[] = [];
  const visit = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    for (const w of graph.wires) if (w.to === id) visit(w.from);
    out.push(id);
  };
  for (const n of graph.nodes) visit(n.id);
  return out;
}

/** Leaves nodes out as if they were not there: what came into them goes on to what they fed. */
export function without(
  graph: ChainGraph,
  ids: Iterable<string>,
  ends: Ends,
  spare?: string,
): ChainGraph {
  const gone = new Set(ids),
    types = new Map(graph.nodes.map((n) => [n.id, n.type]));
  let wires = [...graph.wires];
  const kindOut = (w: ChainWire) =>
    portsOf(ends, types.get(w.from) ?? "")?.outputs.find((p) => p.id === w.out)?.kind;
  const kindIn = (w: ChainWire) =>
    portsOf(ends, types.get(w.to) ?? "")?.inputs.find((p) => p.id === w.in)?.kind;
  for (const id of order(graph)) {
    if (!gone.has(id)) continue;
    const ins = wires.filter((w) => w.to === id),
      outs = wires.filter((w) => w.from === id);
    wires = wires.filter((w) => w.to !== id && w.from !== id);
    for (const o of outs) {
      const want = kindIn(o),
        same = ins.find((i) => kindOut(i) === want);
      // The next node is unknown too: it is given everything, and what it fed takes what fits.
      const on = want === undefined ? ins : same ? [same] : [];
      if (on.length) {
        for (const i of on) wires.push({ from: i.from, out: i.out, to: o.to, in: o.in });
        continue;
      }
      // A transcription left out hands its place to the recognition that stood unused.
      const stand = spare === undefined ? undefined : portsOf(ends, types.get(spare) ?? ""),
        into = stand?.inputs[0],
        from = stand?.outputs[0],
        heard = ins.find((i) => kindOut(i) === into?.kind);
      if (
        spare === undefined ||
        !into ||
        !from ||
        !heard ||
        from.kind !== want ||
        wires.some((w) => w.to === spare && w.from !== heard.from)
      )
        continue;
      if (!wires.some((w) => w.to === spare))
        wires.push({ from: heard.from, out: heard.out, to: spare, in: into.id });
      wires.push({ from: spare, out: from.id, to: o.to, in: o.in });
    }
  }
  return { nodes: graph.nodes.filter((n) => !gone.has(n.id)), wires: single(wires, graph) };
}

/** An input that does not take many wires keeps its first one, as the canvas does. */
function single(wires: readonly ChainWire[], graph: ChainGraph) {
  const types = new Map(graph.nodes.map((n) => [n.id, n.type])),
    taken = new Set<string>(),
    seen = new Set<string>();
  return wires.filter((w) => {
    const exact = `${keyOf(w.from, w.out)}\u0000${keyOf(w.to, w.in)}`,
      key = keyOf(w.to, w.in),
      many = DEFS.get(types.get(w.to) ?? "")?.inputs.find((p) => p.id === w.in)?.many;
    if (seen.has(exact) || (!many && taken.has(key))) return false;
    seen.add(exact);
    taken.add(key);
    return true;
  });
}

/**
 * What of a graph can run: nodes this build does not know, wires that do not fit and nodes with a
 * loose input are left out the way `without` leaves them, and nodes that lead to no end are dropped.
 */
export function plan(
  graph: ChainGraph,
  ends: Ends,
  spare?: string,
): { graph: ChainGraph; problems: Problem[] } {
  const problems: Problem[] = [],
    nodes = graph.nodes.filter((n, i) => graph.nodes.findIndex((m) => m.id === n.id) === i),
    byId = new Map(nodes.map((n) => [n.id, n])),
    gone = new Set<string>();
  const problem = (n: ChainNode, message: string) => {
    if (!problems.some((p) => p.id === n.id)) problems.push({ id: n.id, type: n.type, message });
  };
  for (const n of nodes)
    if (!portsOf(ends, n.type)) {
      gone.add(n.id);
      problem(n, DEFS.has(n.type) ? "does not run on a computer" : "unknown node type");
    }
  const wires = graph.wires.filter((w) => {
    const from = byId.get(w.from),
      to = byId.get(w.to);
    if (!from || !to) return false;
    const out = portsOf(ends, from.type)?.outputs.find((p) => p.id === w.out),
      into = portsOf(ends, to.type)?.inputs.find((p) => p.id === w.in);
    const fits =
      (gone.has(from.id) || out) &&
      (gone.has(to.id) || into) &&
      (!out || !into || out.kind === into.kind);
    if (!fits)
      problem(
        gone.has(to.id) ? from : to,
        `wire ${w.from}.${w.out} → ${w.to}.${w.in} does not fit`,
      );
    return fits;
  });
  // A wire back into what feeds it would wait for itself forever.
  const state = new Map<string, 1 | 2>(),
    loops = new Set<ChainWire>();
  const walk = (id: string) => {
    state.set(id, 1);
    for (const w of wires)
      if (w.from === id) {
        if (state.get(w.to) === 1) loops.add(w);
        else if (!state.has(w.to)) walk(w.to);
      }
    state.set(id, 2);
  };
  for (const n of nodes) if (!state.has(n.id)) walk(n.id);
  for (const w of loops) problem(byId.get(w.to)!, "wire makes a loop");
  let kept: ChainGraph = {
    nodes,
    wires: single(
      wires.filter((w) => !loops.has(w)),
      { nodes, wires },
    ),
  };
  kept = without(kept, gone, ends, spare);
  // Leaving one out can take the condition of the next one away, so it is asked again.
  for (;;) {
    const loose = kept.nodes.flatMap((n) => {
      const ports = ends[n.type]
        ? []
        : portsOf(ends, n.type)!.inputs.filter(
            (p) => !kept.wires.some((w) => w.to === n.id && w.in === p.id),
          );
      if (ports.length) problem(n, `missing input: ${ports.map((p) => p.id).join(", ")}`);
      return ports.length ? [n.id] : [];
    });
    if (!loose.length) break;
    kept = without(kept, loose, ends, spare);
  }
  // Only what lies between an end that gives and an end that takes does any work.
  const reach = (start: (n: ChainNode) => boolean, forward: boolean) => {
    const seen = new Set(kept.nodes.filter(start).map((n) => n.id));
    for (const id of seen)
      for (const w of kept.wires) {
        const [a, b] = forward ? [w.from, w.to] : [w.to, w.from];
        if (a === id) seen.add(b);
      }
    return seen;
  };
  const given = reach((n) => !!ends[n.type]?.outputs.length, true),
    taken = reach((n) => !!ends[n.type]?.inputs.length, false),
    useful = (id: string) => given.has(id) && taken.has(id);
  return {
    graph: {
      nodes: kept.nodes.filter((n) => ends[n.type] || useful(n.id)),
      wires: kept.wires.filter((w) => useful(w.from) && useful(w.to)),
    },
    problems,
  };
}

interface Run {
  readonly node: ChainNode;
  readonly wired: ReadonlySet<string>;
  readonly ended: Set<string>;
  readonly made: Promise<Processor>;
  queue: Promise<void>;
  flushing: boolean;
  /** What it was given and has not finished with. */
  waiting: number;
}
const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

/** Runs a planned graph. Each node takes its items one at a time, in the order they were given. */
export class Chain implements Api.Chain {
  private readonly graph: ChainGraph;
  private readonly host: Api.ChainHost;
  private readonly runs = new Map<string, Run>();
  private readonly next = new Map<string, number>();
  private closed = false;
  constructor(graph: ChainGraph, ends: Ends, host: Api.ChainHost) {
    this.graph = graph;
    this.host = host;
    for (const node of graph.nodes) {
      if (ends[node.type] || HOSTED[node.type]) continue;
      const context: NodeContext = {
        params: node.params as Params,
        profile: host.profile,
        voice: node.voice ?? new Float32Array(0),
        note: () => undefined,
        emit: (port, kind, item) => this.out(node.id, port, kind, item),
        run: (model, feeds, options = {}) => host.run(node.id, model, feeds, options),
        behind: () =>
          this.closed || this.runs.get(node.id)!.waiting > 1 || host.hurried?.() === true,
        now: host.now,
        tool: () => Promise.reject(new Error("runs only inside the app")),
        bytes: (file) => host.bytes(file),
        text: async (file) => new TextDecoder().decode(await host.bytes(file)),
        tinyasr: host.tinyasr && ((ask) => host.tinyasr!(node.id, ask)),
      };
      const made = (async () => PROCESSORS[node.type]!(context))();
      made.catch((e: unknown) => this.fail(node.id, e));
      this.runs.set(node.id, {
        node,
        wired: new Set(graph.wires.filter((w) => w.to === node.id).map((w) => w.in)),
        ended: new Set(),
        made,
        queue: made.then(
          () => undefined,
          () => undefined,
        ),
        flushing: false,
        waiting: 0,
      });
    }
  }
  push(from: string, port: string, kind: Kind, item: Item) {
    this.out(from, port, kind, item);
  }
  end(from: string) {
    if (this.closed) return;
    for (const w of this.graph.wires) {
      if (w.from !== from) continue;
      const r = this.runs.get(w.to);
      if (!r) {
        this.host.ended?.(w.to);
        continue;
      }
      r.ended.add(w.in);
      if (r.flushing || [...r.wired].some((p) => !r.ended.has(p))) continue;
      r.flushing = true;
      this.enqueue(r, async (p) => {
        await p.flush?.();
        this.end(r.node.id);
      });
    }
  }
  async idle() {
    for (;;) {
      const queues = [...this.runs.values()].map((r) => r.queue);
      await Promise.all(queues);
      if ([...this.runs.values()].every((r, i) => r.queue === queues[i])) return;
    }
  }
  close() {
    this.closed = true;
  }
  private out(from: string, port: string, kind: Kind, item: Item) {
    if (this.closed) return;
    this.host.gave?.(from, kind, item);
    for (const w of this.graph.wires)
      if (w.from === from && w.out === port) this.deliver(w, kind, item);
  }
  private deliver(w: ChainWire, kind: Kind, item: Item) {
    let given = item;
    if (kind === "audio") {
      // Every input hears one unbroken run of samples: a hole is silence, an overlap is cut off.
      const key = keyOf(w.to, w.in),
        { t, x } = item as AudioItem,
        expected = this.next.get(key) ?? t;
      if (t + x.length <= expected) return;
      if (t > expected) this.deliver(w, kind, { t: expected, x: new Float32Array(t - expected) });
      const from = Math.max(t, expected);
      given = { ...(item as AudioItem), t: from, x: x.slice(from - t) };
      this.next.set(key, t + x.length);
    }
    this.host.passed?.(w, kind, given);
    const r = this.runs.get(w.to);
    if (!r) return this.host.take(w.to, w.in, kind, given);
    this.enqueue(r, (p) => p.push(w.in, given));
  }
  private enqueue(r: Run, work: (p: Processor) => Promise<void> | void) {
    if (!r.waiting++) this.host.working?.(r.node.id, true);
    r.queue = r.queue.then(async () => {
      try {
        if (!this.closed) await work(await r.made);
      } catch (e) {
        this.fail(r.node.id, e);
      } finally {
        // A closed chain tells nothing more: whoever closed it knows that its work is over.
        if (!--r.waiting && !this.closed) this.host.working?.(r.node.id, false);
      }
    });
  }
  private fail(id: string, e: unknown) {
    if (this.closed) return;
    this.closed = true;
    this.host.fail(id, message(e));
  }
}

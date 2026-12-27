import type { Graph } from "./registry.ts";
import type { Device, EventItem, GateItem, Item, Kind, SpeakerItem, TextItem } from "./types.ts";

/** Small readings along time, a fixed number per second, growing for as long as the run does. */
export class Strip {
  readonly step: number;
  data: Uint8Array = new Uint8Array(1024);
  length = 0;
  constructor(step: number, data?: Uint8Array) {
    this.step = step;
    if (data) {
      this.data = data;
      this.length = data.length;
    }
  }
  raise(t: number, v: number) {
    const i = Math.floor(t / this.step);
    if (i >= this.data.length) {
      const more = new Uint8Array(Math.max(i + 1, this.data.length * 2));
      more.set(this.data);
      this.data = more;
    }
    this.length = Math.max(this.length, i + 1);
    const b = Math.round(Math.min(1, Math.max(0, v)) * 255);
    if (b > this.data[i]!) this.data[i] = b;
  }
  at(t: number) {
    const i = Math.floor(t / this.step);
    return i < this.length ? this.data[i]! / 255 : 0;
  }
  /** The highest reading in [from, to). */
  top(from: number, to: number) {
    let best = 0;
    const end = Math.min(this.length, Math.ceil(to / this.step));
    for (let i = Math.max(0, Math.floor(from / this.step)); i < end; i++)
      if (this.data[i]! > best) best = this.data[i]!;
    return best / 255;
  }
}

export type Lane =
  | { kind: "audio"; peaks: Strip; samples: number }
  | { kind: "gate"; value: Strip; on: Strip }
  | { kind: "text"; items: Map<string, TextItem> }
  | { kind: "speakers"; items: Map<string, SpeakerItem> }
  | { kind: "events"; items: EventItem[] };

export const PEAK_STEP = 800;
const GATE_STEP = 1600;
const empty = (kind: Kind): Lane =>
  kind === "audio"
    ? { kind, peaks: new Strip(PEAK_STEP), samples: 0 }
    : kind === "gate"
      ? { kind, value: new Strip(GATE_STEP), on: new Strip(GATE_STEP) }
      : kind === "events"
        ? { kind, items: [] }
        : { kind, items: new Map() };

/** Everything the nodes of one run said, by "node.port". */
export class Results {
  readonly lanes = new Map<string, Lane>();
  graph: Graph;
  createdAt: number;
  sourceName: string;
  pipelineName: string;
  /** Rises with every change, so a view knows when it is out of date. */
  version = 0;
  /** What each node cost, kept with the results so branches can be compared later. */
  costs: Record<string, { rate: number; devices: readonly Device[] }> = {};
  constructor(
    graph: Graph,
    meta?: {
      readonly createdAt?: number;
      readonly sourceName?: string;
      readonly pipelineName?: string;
    },
  ) {
    this.graph = graph;
    this.createdAt = meta?.createdAt ?? Date.now();
    this.sourceName = meta?.sourceName ?? "";
    this.pipelineName = meta?.pipelineName ?? "";
  }
  add(key: string, kind: Kind, item: Item) {
    let lane = this.lanes.get(key);
    if (!lane || lane.kind !== kind) this.lanes.set(key, (lane = empty(kind)));
    this.version++;
    if (lane.kind === "audio") {
      const { t, x } = item as { t: number; x: Float32Array };
      for (let a = 0; a < x.length;) {
        const next = Math.min(x.length, (Math.floor((t + a) / PEAK_STEP) + 1) * PEAK_STEP - t);
        let top = 0;
        for (let i = a; i < next; i++) {
          const v = Math.abs(x[i]!);
          if (v > top) top = v;
        }
        lane.peaks.raise(t + a, top);
        a = next;
      }
      lane.samples = Math.max(lane.samples, t + x.length);
    } else if (lane.kind === "gate") {
      const g = item as GateItem;
      for (let t = g.t; t < g.t + g.n; t += GATE_STEP) {
        lane.value.raise(t, g.v);
        lane.on.raise(t, g.on ? 1 : 0);
      }
    } else if (lane.kind === "text") {
      const x = item as TextItem;
      if (x.text) lane.items.set(x.id, x);
      else lane.items.delete(x.id);
    } else if (lane.kind === "speakers") {
      const s = item as SpeakerItem;
      if (s.drop) lane.items.delete(s.id);
      else lane.items.set(s.id, s);
    } else {
      const e = item as EventItem,
        // The same sound, second after second, is one longer event.
        i = lane.items.findLastIndex((o) => o.label === e.label),
        same = lane.items[i];
      if (same && e.t0 <= same.t1 + 0.05 && e.t1 >= same.t1)
        lane.items[i] = { ...same, t1: e.t1, p: Math.max(same.p, e.p) };
      else lane.items.push(e);
    }
  }
  /** The spoken words in order, for reading, copying and scoring. */
  text(key: string) {
    const lane = this.lanes.get(key);
    return lane?.kind === "text"
      ? [...lane.items.values()].toSorted((a, b) => a.t0 - b.t0 || a.t1 - b.t1)
      : [];
  }
  save() {
    const strip = (s: Strip) => ({ step: s.step, data: s.data.slice(0, s.length) });
    return {
      graph: structuredClone(this.graph),
      createdAt: this.createdAt,
      sourceName: this.sourceName,
      pipelineName: this.pipelineName,
      costs: this.costs,
      lanes: [...this.lanes].map(([key, l]) => [
        key,
        l.kind === "audio"
          ? { kind: l.kind, samples: l.samples, peaks: strip(l.peaks) }
          : l.kind === "gate"
            ? { kind: l.kind, value: strip(l.value), on: strip(l.on) }
            : { kind: l.kind, items: l.kind === "events" ? l.items : [...l.items.values()] },
      ]),
    };
  }
  static load(saved: unknown): Results {
    const s = saved as ReturnType<Results["save"]>,
      r = new Results(s.graph, {
        ...(typeof s.createdAt === "number" ? { createdAt: s.createdAt } : {}),
        ...(typeof s.sourceName === "string" ? { sourceName: s.sourceName } : {}),
        ...(typeof s.pipelineName === "string" ? { pipelineName: s.pipelineName } : {}),
      }),
      strip = (x: { step: number; data: Uint8Array }) => new Strip(x.step, x.data);
    r.costs = s.costs;
    for (const [key, raw] of s.lanes as [string, never][]) {
      const l = raw as { kind: Kind; samples: number; items: { id: string }[] } & Record<
        "peaks" | "value" | "on",
        { step: number; data: Uint8Array }
      >;
      if (l.kind === "audio")
        r.lanes.set(key, { kind: "audio", samples: l.samples, peaks: strip(l.peaks) });
      else if (l.kind === "gate")
        r.lanes.set(key, { kind: "gate", value: strip(l.value), on: strip(l.on) });
      else if (l.kind === "events")
        r.lanes.set(key, { kind: "events", items: l.items as unknown as EventItem[] });
      else
        r.lanes.set(key, {
          kind: l.kind,
          items: new Map(l.items.map((i) => [i.id, i])),
        } as Lane);
    }
    r.version = 1;
    return r;
  }
}

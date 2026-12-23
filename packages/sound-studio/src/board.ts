import { toast } from "./dom.ts";

/** What a node remembers. Sound keeps plain values; the settings of a server also hold lists. */
export type Value =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly Value[]
  | { readonly [key: string]: Value };

export interface Port {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  /** An input that takes any number of wires. Without it a new wire replaces the old one. */
  readonly many?: true;
  /** An output with one way on. A new step after it goes in between. */
  readonly one?: true;
  /** An input whose wires always stand for something true, so they cannot be cut or moved. */
  readonly fixed?: true;
  /** Fine without a wire. */
  readonly optional?: true;
}
export type Params = Readonly<Record<string, Value>>;
export type Options = readonly (readonly [value: string, label: string])[];
interface FieldBase {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  /** Shown only while the node's other settings make it matter. */
  readonly when?: (params: Params) => boolean;
  /** Set when the field may stay empty (`null`): what happens then, such as "כמו בהגדרה הכללית". */
  readonly unset?: string;
}
/** Fixed choices, or choices that depend on the server or on the node's other settings. */
type Choices = Options | ((params: Params) => Options);
export const choicesOf = (choices: Choices, params: Params) =>
  typeof choices === "function" ? choices(params) : choices;
export type Field = FieldBase &
  (
    | {
        readonly type: "range";
        readonly min: number;
        readonly max: number;
        readonly step: number;
        readonly value: number;
        readonly unit?: string;
      }
    | {
        readonly type: "number";
        readonly min: number;
        readonly max: number;
        readonly value: number;
        readonly unit?: string;
      }
    | { readonly type: "select"; readonly options: Choices; readonly value: string }
    | { readonly type: "many"; readonly options: Choices; readonly value: readonly string[] }
    | {
        readonly type: "text";
        readonly value: string;
        readonly placeholder: string;
        /** Opens the clock or the calendar of the device. The value is what an input of that kind holds. */
        readonly input?: "time" | "datetime-local";
      }
    | { readonly type: "area"; readonly value: string; readonly placeholder: string }
    | { readonly type: "toggle"; readonly value: boolean }
    /** Picks one of the saved voices. */
    | { readonly type: "voice"; readonly value: string }
    /** A model of one of the server's providers. `none` is what leaving it empty means, if it can be. */
    | {
        readonly type: "model";
        readonly value: null;
        readonly none?: string;
        /** Leaves out the models that cannot answer the server's own questions. */
        readonly answers?: true;
      }
    /** Rows of a model and when to use it. */
    | { readonly type: "models"; readonly value: readonly Value[] }
    /** One conversation, by its id. `none` is what leaving it empty means. */
    | {
        readonly type: "thread";
        readonly value: string;
        readonly none: string;
        /** The field of the same card that holds the project, when only its chats fit. */
        readonly project?: string;
      }
  );
export interface NodeDef {
  readonly type: string;
  readonly group: string;
  readonly title: string;
  readonly hint: string;
  readonly icon: string;
  readonly inputs: readonly Port[];
  readonly outputs: readonly Port[];
  readonly fields: readonly Field[];
  /** At most one on a canvas. */
  readonly single?: true;
  /** A step the system always takes: it can be moved, not deleted. */
  readonly fixed?: true;
  /** On the main line of the canvas. Tidying keeps all of these in one straight column. */
  readonly main?: true;
  /** Tidying puts it, and all that comes after it, below everything else. */
  readonly floor?: true;
  /** The kind of wire along which it is one link of a chain, so it can trade places with the next. */
  readonly step?: string;
  /** The toggle field that turns it on and off. The card shows it too. */
  readonly power?: string;
}
export interface BoardNode {
  readonly id: string;
  readonly type: string;
  x: number;
  y: number;
  params: Record<string, Value>;
}
export interface Wire {
  readonly from: string;
  readonly out: string;
  readonly to: string;
  readonly in: string;
}
export interface Graph<N extends BoardNode = BoardNode> {
  nodes: N[];
  wires: Wire[];
}
/** Everything a canvas needs to know about one subject: its nodes, their groups and its wires. */
export interface Kit<D extends NodeDef = NodeDef> {
  readonly groups: Options;
  readonly nodes: readonly D[];
  readonly defs: ReadonlyMap<string, D>;
  /** Every kind of wire: what it carries, and the CSS variable of its colour. */
  readonly kinds: Readonly<Record<string, { readonly name: string; readonly color: string }>>;
  /** The type of node two kinds meet through, by "from>to". A condition reaches sound that way. */
  readonly between?: Readonly<Record<string, string>>;
}
export const kitOf = <D extends NodeDef>(kit: Omit<Kit<D>, "defs">): Kit<D> => ({
  ...kit,
  defs: new Map(kit.nodes.map((d) => [d.type, d])),
});

export const COLUMN = 236,
  ROW = 176;
export const freshId = () => Math.random().toString(36).slice(2, 9);
export const sameWire = (a: Wire, b: Wire) =>
  a.from === b.from && a.out === b.out && a.to === b.to && a.in === b.in;
export const defaults = <D extends NodeDef>(def: D) =>
  Object.fromEntries(def.fields.map((f) => [f.id, f.value])) as Record<
    string,
    D["fields"][number]["value"]
  >;

/** The node this wire has to go through, when its ends are of two kinds that only meet in one. */
function between<D extends NodeDef>(kit: Kit<D>, graph: Graph, wire: Wire): D | undefined {
  const defOf = (id: string) => kit.defs.get(graph.nodes.find((n) => n.id === id)?.type ?? ""),
    to = defOf(wire.to),
    a = defOf(wire.from)?.outputs.find((p) => p.id === wire.out)?.kind,
    b = to?.inputs.find((p) => p.id === wire.in)?.kind;
  // A node with an input of its own for the first kind takes it there.
  if (to?.inputs.some((p) => p.kind === a)) return undefined;
  return kit.defs.get(kit.between?.[`${a}>${b}`] ?? "");
}
/** Why two ports cannot be connected, in words, or nothing. `via` is the node they meet through. */
export function wireProblem(kit: Kit, graph: Graph, wire: Wire, via?: NodeDef): string | undefined {
  const from = graph.nodes.find((n) => n.id === wire.from),
    to = graph.nodes.find((n) => n.id === wire.to),
    a = from && kit.defs.get(from.type)?.outputs.find((p) => p.id === wire.out),
    b = to && kit.defs.get(to.type)?.inputs.find((p) => p.id === wire.in);
  if (!a || !b) return "החיבור לא קיים";
  if (b.fixed && !b.many && graph.wires.some((w) => w.to === wire.to && w.in === wire.in))
    return "החיבור הזה קבוע";
  if (a.kind !== b.kind && !via) return `כאן מתחבר רק ${kit.kinds[b.kind]!.name}`;
  const seen = new Set([wire.to]);
  for (const id of seen) for (const w of graph.wires) if (w.from === id) seen.add(w.to);
  if (seen.has(wire.from)) return "החיבור הזה היה סוגר מעגל";
  return undefined;
}
const portOf = (kit: Kit, graph: Graph, id: string, side: "inputs" | "outputs", port: string) =>
  kit.defs.get(graph.nodes.find((n) => n.id === id)?.type ?? "")?.[side].find((p) => p.id === port);
/** A wire that always stands for something true, so nobody can cut it. */
export const isFixed = (kit: Kit, graph: Graph, wire: Wire) =>
  portOf(kit, graph, wire.to, "inputs", wire.in)?.fixed === true;
/** Adds a wire. A port that takes one wire lets go of the one it had. */
function plug(kit: Kit, graph: Graph, wire: Wire) {
  const many = portOf(kit, graph, wire.to, "inputs", wire.in)!.many,
    one = portOf(kit, graph, wire.from, "outputs", wire.out)!.one;
  graph.wires = graph.wires.filter(
    (w) =>
      !(many ? sameWire(w, wire) : w.to === wire.to && w.in === wire.in) &&
      !(one && w.from === wire.from && w.out === wire.out),
  );
  graph.wires.push(wire);
}
/** Drops what no longer makes sense, so a graph saved by another version still opens. */
export function clean<N extends BoardNode>(kit: Kit, graph: Graph<N>): Graph<N> {
  const nodes = graph.nodes.flatMap((n) => {
    const def = kit.defs.get(n.type);
    return def ? [{ ...n, params: { ...defaults(def), ...n.params } }] : [];
  });
  const out: Graph<N> = { nodes, wires: [] };
  for (const w of graph.wires) {
    const many = kit.defs
      .get(nodes.find((n) => n.id === w.to)?.type ?? "")
      ?.inputs.find((p) => p.id === w.in)?.many;
    if (
      !wireProblem(kit, out, w) &&
      !out.wires.some((o) => (many ? sameWire(o, w) : o.to === w.to && o.in === w.in))
    )
      out.wires.push(w);
  }
  return out;
}

/** Puts back the fixed steps and wires that a canvas from another version does not have. */
export function mend(kit: Kit, graph: Graph, like: Graph) {
  for (const n of like.nodes)
    if (kit.defs.get(n.type)?.fixed && !graph.nodes.some((o) => o.id === n.id))
      graph.nodes.push(structuredClone(n));
  for (const w of like.wires)
    if (
      isFixed(kit, graph, w) &&
      graph.nodes.some((n) => n.id === w.from) &&
      !graph.wires.some((o) => sameWire(o, w))
    )
      graph.wires.push(w);
  return graph;
}

/** Rows follow the flow; inside a row nodes sit under what feeds them, without overlapping. */
export function tidy(
  graph: Graph,
  heightOf: (id: string) => number,
  isMain: (id: string) => boolean = () => false,
  isFloor: (id: string) => boolean = () => false,
) {
  const row = new Map<string, number>(),
    feeds = (id: string) => graph.wires.filter((w) => w.to === id).map((w) => w.from);
  const depth = (id: string): number => {
    const known = row.get(id);
    if (known !== undefined) return known;
    const d = Math.max(-1, ...feeds(id).map(depth)) + 1;
    row.set(id, d);
    return d;
  };
  for (const n of graph.nodes) depth(n.id);
  // A second source joining lower down sits right above what it feeds.
  for (const n of graph.nodes)
    if (!feeds(n.id).length) {
      const next = graph.wires.filter((w) => w.from === n.id).map((w) => row.get(w.to)!);
      if (next.length) row.set(n.id, Math.min(...next) - 1);
    }
  const below = new Set(graph.nodes.filter((n) => isFloor(n.id)).map((n) => n.id));
  for (const id of below) for (const w of graph.wires) if (w.from === id) below.add(w.to);
  const depths = (inside: boolean) =>
      [...row].flatMap(([id, r]) => (below.has(id) === inside ? [r] : [])),
    lower = Math.max(0, ...depths(false).map((r) => r + 1)) - Math.min(...depths(true));
  if (lower > 0) for (const id of below) row.set(id, row.get(id)! + lower);
  const levels: string[][] = [];
  for (const [id, r] of row) (levels[r] ??= []).push(id);
  const rows = levels.filter(Boolean);
  const x = new Map(graph.nodes.map((n) => [n.id, n.x]));
  const place = (ids: string[], want: (id: string) => number) => {
    // Cards that want the same place keep the order that they had.
    const wanted = ids
      .map((id) => ({ id, at: want(id) }))
      .toSorted((a, b) => a.at - b.at || x.get(a.id)! - x.get(b.id)!);
    let shift = 0;
    wanted.forEach((w, i) => {
      if (i) w.at = Math.max(w.at, wanted[i - 1]!.at + COLUMN);
    });
    const main = wanted.filter((w) => isMain(w.id)),
      leading = main.length ? main : wanted;
    for (const w of leading) shift += want(w.id) - w.at;
    shift /= leading.length || 1;
    for (const w of wanted) x.set(w.id, w.at + shift);
  };
  const middle = (id: string, others: string[]) => {
    const main = isMain(id) ? others.filter(isMain) : [],
      near = main.length ? main : others;
    return near.length ? near.reduce((a, o) => a + x.get(o)!, 0) / near.length : x.get(id)!;
  };
  for (let pass = 0; pass < 4; pass++) {
    for (const ids of rows) place(ids, (id) => middle(id, feeds(id)));
    for (const ids of rows.toReversed())
      place(ids, (id) =>
        middle(
          id,
          graph.wires.filter((w) => w.from === id).map((w) => w.to),
        ),
      );
  }
  let y = 0;
  for (const ids of rows) {
    for (const id of ids) {
      const n = graph.nodes.find((v) => v.id === id)!;
      n.x = Math.round(x.get(id)!);
      n.y = Math.round(y);
    }
    y += Math.max(...ids.map(heightOf)) + 72;
  }
}

interface End {
  readonly id: string;
  readonly port: string;
}
export interface Near {
  readonly from?: End;
  readonly to?: End;
  readonly wire?: Wire;
  /** Another output that goes into the new node. */
  readonly also?: End;
}
export type Part = "graph" | "status" | "select" | "panel" | "takes" | "voices";

/** One canvas that a person edits: its graph, what is selected, and every step back. */
export abstract class Board<N extends BoardNode = BoardNode, D extends NodeDef = NodeDef> {
  readonly kit: Kit<D>;
  graph: Graph<N> = { nodes: [], wires: [] };
  selected: string | undefined;
  wire: Wire | undefined;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private readonly listeners = new Set<(part: Part) => void>();

  constructor(kit: Kit<D>) {
    this.kit = kit;
  }
  /** Follows an edit: saves it, and passes it on to whatever runs. */
  protected abstract edited(): void;
  protected abstract build(def: D, at: { x: number; y: number }): N;

  onChange(f: (part: Part) => void) {
    this.listeners.add(f);
    return () => this.listeners.delete(f);
  }
  tell(part: Part) {
    for (const f of this.listeners) f(part);
  }
  node = (id: string | undefined) => this.graph.nodes.find((n) => n.id === id);
  def = (id: string) => this.kit.defs.get(this.node(id)!.type)!;

  /** Every edit goes through here, so all of them can be undone and reach a live run. */
  change(edit: (g: Graph<N>) => void, step = true) {
    const before = JSON.stringify(this.graph);
    edit(this.graph);
    if (JSON.stringify(this.graph) === before) return;
    if (step) {
      this.undoStack.push(before);
      if (this.undoStack.length > 80) this.undoStack.shift();
      this.redoStack = [];
    }
    this.changed();
  }
  private changed() {
    if (!this.node(this.selected)) this.selected = undefined;
    if (this.wire && !this.graph.wires.some((w) => sameWire(w, this.wire!))) this.wire = undefined;
    this.edited();
    this.tell("graph");
  }
  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }
  /** What was undoable belongs to a graph that is gone. */
  protected forget() {
    this.undoStack = [];
    this.redoStack = [];
  }
  private step(from: string[], to: string[]) {
    const next = from.pop();
    if (!next) return;
    to.push(JSON.stringify(this.graph));
    this.graph = JSON.parse(next) as Graph<N>;
    this.changed();
  }
  undo = () => this.step(this.undoStack, this.redoStack);
  redo = () => this.step(this.redoStack, this.undoStack);
  replace(graph: Graph<N>) {
    this.change((g) => {
      g.nodes = graph.nodes;
      g.wires = graph.wires;
    });
  }
  /** Why these two ports cannot be connected, in words, or nothing. */
  problem = (wire: Wire) =>
    wireProblem(this.kit, this.graph, wire, between(this.kit, this.graph, wire));
  /** Connects two ports, and returns the node that had to go between them, if there is one. */
  connect(wire: Wire): N | undefined {
    const via = between(this.kit, this.graph, wire),
      problem = wireProblem(this.kit, this.graph, wire, via);
    if (via && !problem) return this.join(via, wire);
    if (problem) toast(problem);
    else this.change((g) => plug(this.kit, g, wire));
    return undefined;
  }
  /** Connects two ports of different kinds through a new node. */
  private join(via: D, wire: Wire) {
    const from = this.node(wire.from)!,
      to = this.node(wire.to)!,
      { kind } = this.def(wire.to).inputs.find((p) => p.id === wire.in)!,
      // What went in there until now, or else what the condition itself listens to.
      feed =
        this.graph.wires.find((w) => w.to === wire.to && w.in === wire.in) ??
        this.upstream(wire.from, kind);
    toast(`"${via.title}" נוסף באמצע`);
    return this.add(
      via,
      { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 },
      {
        ...(feed ? { from: { id: feed.from, port: feed.out } } : {}),
        to: { id: wire.to, port: wire.in },
        also: { id: wire.from, port: wire.out },
      },
    );
  }
  /** The nearest wire of this kind on the way to a node. */
  private upstream(id: string, kind: string) {
    const seen = new Set([id]);
    for (const at of seen)
      for (const w of this.graph.wires.filter((w) => w.to === at)) {
        if (this.def(w.from).outputs.find((p) => p.id === w.out)!.kind === kind) return w;
        seen.add(w.from);
      }
    return undefined;
  }
  disconnect(wire: Wire) {
    if (isFixed(this.kit, this.graph, wire)) {
      toast("החיבור הזה קבוע");
      return;
    }
    this.change((g) => {
      g.wires = g.wires.filter((w) => !sameWire(w, wire));
    });
  }
  remove(id: string) {
    if (this.def(id).fixed) {
      toast("הצעד הזה תמיד קורה, אז אי אפשר למחוק אותו");
      return;
    }
    this.change((g) => {
      const ins = g.wires.filter((w) => w.to === id),
        outs = g.wires.filter((w) => w.from === id);
      g.nodes = g.nodes.filter((n) => n.id !== id);
      g.wires = g.wires.filter((w) => w.from !== id && w.to !== id);
      // Taking a step out of a chain leaves the chain connected.
      for (const o of outs) {
        const [wire, other] = ins
          .map((i) => ({ from: i.from, out: i.out, to: o.to, in: o.in }))
          .filter((w) => !wireProblem(this.kit, g, w));
        if (wire && !other) plug(this.kit, g, wire);
      }
    });
  }
  setParam(id: string, key: string, value: Value, step = true) {
    this.change((g) => {
      const n = g.nodes.find((v) => v.id === id);
      if (!n) return;
      n.params = { ...n.params, [key]: value };
      this.adjust(n, g, key);
    }, step);
  }
  /** Brings a node, and what goes with it, back in line after one of its settings changed. */
  protected adjust(_node: N, _graph: Graph<N>, _key: string) {}

  /** The step before or after this one in its chain. */
  beside(id: string, by: -1 | 1) {
    const kind = this.def(id).step,
      way = this.graph.wires.find((w) =>
        by < 0
          ? w.to === id && portOf(this.kit, this.graph, id, "inputs", w.in)?.kind === kind
          : w.from === id && portOf(this.kit, this.graph, id, "outputs", w.out)?.kind === kind,
      ),
      other = way && (by < 0 ? way.from : way.to);
    return kind !== undefined && other !== undefined && this.def(other).step === kind
      ? other
      : undefined;
  }
  /** Trades places with the step before or after it. */
  shift(id: string, by: -1 | 1) {
    const other = this.beside(id, by);
    if (other === undefined) return;
    const swap = (v: string) => (v === id ? other : v === other ? id : v);
    this.change((g) => {
      g.wires = g.wires.map((w) => ({ ...w, from: swap(w.from), to: swap(w.to) }));
      const a = g.nodes.find((n) => n.id === id)!,
        b = g.nodes.find((n) => n.id === other)!;
      [a.x, a.y, b.x, b.y] = [b.x, b.y, a.x, a.y];
    });
  }

  /** Copies a node and everything after it next to the original, fed by the same source. */
  duplicate(id: string) {
    const ids = new Set([id]);
    for (const a of ids) for (const w of this.graph.wires) if (w.from === a) ids.add(w.to);
    // What exists once is shared by both copies.
    const copied = [...ids].filter((a) => a === id || !this.def(a).single),
      fresh = new Map(copied.map((a) => [a, freshId()]));
    this.change((g) => {
      const right = Math.max(...g.nodes.map((n) => n.x)) + COLUMN,
        left = Math.min(...copied.map((a) => this.node(a)!.x));
      for (const a of copied) {
        const n = this.node(a)!;
        g.nodes.push({ ...structuredClone(n), id: fresh.get(a)!, x: n.x - left + right });
      }
      for (const w of g.wires.filter((w) => fresh.has(w.to) || fresh.has(w.from))) {
        const wire = {
            ...w,
            from: fresh.get(w.from) ?? w.from,
            to: fresh.get(w.to) ?? w.to,
          },
          into = this.def(w.to).inputs.find((p) => p.id === w.in)!;
        // A shared node cannot take the copy's wire where it already has the original's.
        if (fresh.has(w.to) || into.many) g.wires.push(wire);
      }
    });
    this.selected = fresh.get(id);
    this.tell("select");
  }
  /** Adds a node, wired to `near` when that is given: after a port, before one, or on a wire. */
  add(def: D, at: { x: number; y: number }, near?: Near) {
    const node = this.build(def, { x: Math.round(at.x), y: Math.round(at.y) });
    this.change((g) => {
      g.nodes.push(node);
      const kind = (side: "inputs" | "outputs", id: string, port: string) =>
        this.def(id)[side].find((p) => p.id === port)!.kind;
      const wire = near?.wire ?? (near?.from && this.onward(def, near.from)),
        from = wire ? { id: wire.from, port: wire.out } : near?.from,
        to = wire ? { id: wire.to, port: wire.in } : near?.to;
      if (wire) g.wires = g.wires.filter((w) => !sameWire(w, wire));
      for (const end of [from, near?.also]) {
        const into = end && def.inputs.find((p) => p.kind === kind("outputs", end.id, end.port));
        if (into) g.wires.push({ from: end.id, out: end.port, to: node.id, in: into.id });
      }
      if (to) {
        const out = def.outputs.find((p) => p.kind === kind("inputs", to.id, to.port));
        if (out) plug(this.kit, g, { from: node.id, out: out.id, to: to.id, in: to.port });
      }
      this.adjust(g.nodes.at(-1)!, g, "");
    });
    this.selected = node.id;
    this.wire = undefined;
    this.tell("select");
    return node;
  }
  /** The wire that a new node after this port has to go into, because the port has one way on. */
  private onward(def: D, from: { readonly id: string; readonly port: string }) {
    const port = portOf(this.kit, this.graph, from.id, "outputs", from.port),
      fits = (p: Port) => p.kind === port?.kind;
    return port?.one && def.inputs.some(fits) && def.outputs.some(fits)
      ? this.graph.wires.find((w) => w.from === from.id && w.out === from.port)
      : undefined;
  }
  tidy(heightOf: (id: string) => number, step = true) {
    this.change(
      (g) =>
        tidy(
          g,
          heightOf,
          (id) => this.def(id).main === true,
          (id) => this.def(id).floor === true,
        ),
      step,
    );
  }
}

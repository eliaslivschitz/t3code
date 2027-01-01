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

/** The kind of a port that goes with every other kind. */
export const ANY = "any";
export interface Port {
  readonly id: string;
  readonly kind: string;
  /** An input that takes these kinds too. */
  readonly takes?: readonly string[];
  readonly label: string;
  /** An input that takes any number of wires. Without it a new wire replaces the old one. */
  readonly many?: true;
  /** An output with one way on. A new step after it goes in between. */
  readonly one?: true;
  /** An output that may feed many. A new step after it that passes the same on feeds them all. */
  readonly through?: true;
  /** An input whose wires always stand for something true, so they cannot be cut or moved. */
  readonly fixed?: true;
  /** Fine without a wire. */
  readonly optional?: true;
  /** An output for a special case. What goes on by itself takes another one, when there is one. */
  readonly aside?: true;
  /** Only there while the node's settings make it matter, such as the way on after one answer. */
  readonly when?: (params: Params) => boolean;
  /** Its name, when the node's settings decide it. */
  readonly named?: (params: Params) => string;
}
export type Params = Readonly<Record<string, Value>>;
export type Options = readonly (readonly [value: string, label: string])[];
interface FieldBase {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  /** For an agent that fills it, and for nobody else: what the page does not say. */
  readonly agents?: string;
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
        /** Can be set on the card itself. The first one that matters now is the one shown. */
        readonly compact?: true | ((params: Params) => boolean);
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
        /** Holds a keyboard shortcut, so pressing one writes it. */
        readonly keys?: true;
      }
    | {
        readonly type: "area";
        readonly value: string;
        readonly placeholder: string;
        /** Program code, which reads from left to right on every page. */
        readonly code?: true;
      }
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
        /** Only the models of the provider that it has now. */
        readonly same?: true;
      }
    /** Rows of a model and when to use it. */
    | { readonly type: "models"; readonly value: readonly Value[] }
    /** The owner's projects. The value holds the ids that each one has on all of the computers. */
    | { readonly type: "projects"; readonly value: readonly string[] }
    /** One conversation, by its id. `none` is what leaving it empty means. */
    | {
        readonly type: "thread";
        readonly value: string;
        readonly none: string;
        /** The field of the same card that holds the project, when only its chats fit. */
        readonly project?: string;
        /** Takes the chats of all computers, and not only of the one that the canvas is about. */
        readonly anywhere?: true;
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
  /**
   * The settings behind the canvas do not know it. A way through it is wired past it too, and that
   * wire is what they get, so what happens goes on as if the card was not there.
   */
  readonly extra?: true;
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
  /** The type of the card where the way ends. A step that leads nowhere can be put before it. */
  readonly end?: string;
}
export const kitOf = <D extends NodeDef>(kit: Omit<Kit<D>, "defs">): Kit<D> => ({
  ...kit,
  defs: new Map(kit.nodes.map((d) => [d.type, d])),
});

export const COLUMN = 236,
  ROW = 176;
export const freshId = () => Math.random().toString(36).slice(2, 9);
export const wireKey = (w: Wire) => `${w.from}:${w.out}->${w.to}:${w.in}`;
export const sameWire = (a: Wire, b: Wire) =>
  a.from === b.from && a.out === b.out && a.to === b.to && a.in === b.in;
export const defaults = <D extends NodeDef>(def: D) =>
  Object.fromEntries(def.fields.map((f) => [f.id, f.value])) as Record<
    string,
    D["fields"][number]["value"]
  >;

type Side = "inputs" | "outputs";
/** The ports that a node has now. */
const portsOn = (kit: Kit, node: BoardNode | undefined, side: Side): readonly Port[] =>
  (node && kit.defs.get(node.type)?.[side].filter((p) => p.when?.(node.params) ?? true)) ?? [];
const portOf = (kit: Kit, graph: Graph, id: string, side: Side, port: string) =>
  portsOn(
    kit,
    graph.nodes.find((n) => n.id === id),
    side,
  ).find((p) => p.id === port);
/** Whether what comes out of the first can go into the second. */
export const meets = (out: Pick<Port, "kind">, into: Pick<Port, "kind" | "takes">) =>
  out.kind === into.kind ||
  out.kind === ANY ||
  into.kind === ANY ||
  into.takes?.includes(out.kind) === true;

/** Whether the settings do not know this card. */
export const isExtra = (kit: Kit, graph: Graph, id: string) =>
  kit.defs.get(graph.nodes.find((n) => n.id === id)?.type ?? "")?.extra === true;
/** Whether a wire starts or ends at such a card. */
const atExtra = (kit: Kit, graph: Graph, wire: Wire) =>
  isExtra(kit, graph, wire.from) || isExtra(kit, graph, wire.to);
/** The canvas as the settings know it. */
export const known = <N extends BoardNode>(kit: Kit, graph: Graph<N>): Graph<N> => ({
  nodes: graph.nodes.filter((n) => !kit.defs.get(n.type)?.extra),
  wires: graph.wires.filter((w) => !atExtra(kit, graph, w)),
});
/** Every way through such cards: the wire that leads past them, and the last one of the way. */
function ways(kit: Kit, graph: Graph) {
  const extra = new Set(graph.nodes.flatMap((n) => (kit.defs.get(n.type)?.extra ? [n.id] : []))),
    found: { readonly past: Wire; readonly last: Wire }[] = [];
  for (const last of graph.wires) {
    if (!extra.has(last.from) || extra.has(last.to)) continue;
    const seen = new Set([last.from]);
    for (const at of seen)
      for (const { from, out, to } of graph.wires) {
        if (to !== at) continue;
        if (extra.has(from)) seen.add(from);
        else found.push({ past: { ...last, from, out }, last });
      }
  }
  return found;
}
/** The wires that are drawn: one that leads past a card, where a way goes through it, is not. */
export function drawn(kit: Kit, graph: Graph): readonly Wire[] {
  const over = ways(kit, graph);
  return graph.wires.filter((w) => !over.some(({ past }) => sameWire(past, w)));
}

/** Wires written as lines, such as "mic > ear > gate/door", where a stop is "[into/]card[.out]". */
export const wiresOf = (lines: readonly string[]): readonly Wire[] => [
  ...new Map(
    lines.flatMap((line) => {
      const stops = line.split(" > ").map((stop) => {
        const [, into = "in", id, out = "out"] = /^(?:(\w+)\/)?([\w-]+)(?:\.(\w+))?$/.exec(stop)!;
        return { into, id: id!, out };
      });
      return stops.slice(1).map((to, i) => {
        const wire = { from: stops[i]!.id, out: stops[i]!.out, to: to.id, in: to.into };
        return [Object.values(wire).join(" "), wire] as const;
      });
    }),
  ).values(),
];
/** The kind of a card that such a line names. A number behind it tells two of them apart. */
export const kindOfStop = (id: string) => id.replace(/-\d+$/, "");

/** What a port is called on this node now. */
export const portName = (port: Port, params: Params) => port.named?.(params) ?? port.label;
/** Those that are not for a special case, or else all of them. */
export const usualPorts = (ports: readonly Port[]) => {
  const usual = ports.filter((p) => !p.aside);
  return usual.length ? usual : ports;
};
/** The output that what comes next, with this input, is wired to by itself. */
export const onwardPort = (ports: readonly Port[], into: Pick<Port, "kind" | "takes">) =>
  usualPorts(ports.filter((p) => meets(p, into)))[0];

/** The node this wire has to go through, when its ends are of two kinds that only meet in one. */
function between<D extends NodeDef>(kit: Kit<D>, graph: Graph, wire: Wire): D | undefined {
  const a = portOf(kit, graph, wire.from, "outputs", wire.out)?.kind,
    b = portOf(kit, graph, wire.to, "inputs", wire.in)?.kind,
    to = graph.nodes.find((n) => n.id === wire.to);
  // A node with an input of its own for the first kind takes it there.
  if (portsOn(kit, to, "inputs").some((p) => p.kind === a)) return undefined;
  return kit.defs.get(kit.between?.[`${a}>${b}`] ?? "");
}
/** A card and all that comes after it. */
function onFrom(graph: Graph, id: string): ReadonlySet<string> {
  const seen = new Set([id]);
  for (const at of seen) for (const w of graph.wires) if (w.from === at) seen.add(w.to);
  return seen;
}
/** Why two ports cannot be connected, in words, or nothing. `via` is the node they meet through. */
export function wireProblem(kit: Kit, graph: Graph, wire: Wire, via?: NodeDef): string | undefined {
  const a = portOf(kit, graph, wire.from, "outputs", wire.out),
    b = portOf(kit, graph, wire.to, "inputs", wire.in);
  if (!a || !b) return "החיבור לא קיים";
  if (
    b.fixed &&
    !b.many &&
    !isExtra(kit, graph, wire.from) &&
    graph.wires.some((w) => w.to === wire.to && w.in === wire.in && !isExtra(kit, graph, w.from))
  )
    return "החיבור הזה קבוע";
  if (!meets(a, b) && !via) return `לכאן אפשר לחבר רק ${kit.kinds[b.kind]!.name}`;
  if (onFrom(graph, wire.to).has(wire.from)) return "החיבור הזה היה סוגר מעגל";
  return undefined;
}
/** A wire that always stands for something true, so nobody can cut it. */
export const isFixed = (kit: Kit, graph: Graph, wire: Wire) =>
  portOf(kit, graph, wire.to, "inputs", wire.in)?.fixed === true && !isExtra(kit, graph, wire.from);
/**
 * Adds a wire. A port that takes one wire lets go of the one it had. Wires of cards that the
 * settings do not know take nobody's place, and neither do they give it to one that leads past them.
 */
function plug(kit: Kit, graph: Graph, wire: Wire, past = false) {
  const many = portOf(kit, graph, wire.to, "inputs", wire.in)!.many,
    one = portOf(kit, graph, wire.from, "outputs", wire.out)!.one,
    own = atExtra(kit, graph, wire),
    // Such a card has inputs of its own, where the usual rule holds.
    into = !many && isExtra(kit, graph, wire.to);
  graph.wires = graph.wires.filter((w) =>
    own || (past && atExtra(kit, graph, w))
      ? !sameWire(w, wire) && !(into && w.to === wire.to && w.in === wire.in)
      : !(many ? sameWire(w, wire) : w.to === wire.to && w.in === wire.in) &&
        !(one && w.from === wire.from && w.out === wire.out),
  );
  graph.wires.push(wire);
}
/**
 * Edits wires, and keeps the settings in step with the ways through cards that they do not know: a
 * new one is wired past those cards too, and one that is cut loses that wire.
 */
function rewire(kit: Kit, graph: Graph, edit: () => void) {
  const all = () => ways(kit, graph).map((w) => w.past),
    has = (wires: readonly Wire[], wire: Wire) => wires.some((w) => sameWire(w, wire)),
    before = all();
  edit();
  const now = all();
  graph.wires = graph.wires.filter((w) => !has(before, w) || has(now, w) || isFixed(kit, graph, w));
  for (const wire of now) {
    if (has(graph.wires, wire) || wireProblem(kit, graph, wire)) continue;
    const { fixed, many } = portOf(kit, graph, wire.to, "inputs", wire.in)!,
      { one } = portOf(kit, graph, wire.from, "outputs", wire.out)!,
      rivals = graph.wires.filter(
        (w) =>
          !atExtra(kit, graph, w) &&
          ((!many && w.to === wire.to && w.in === wire.in) ||
            (one && w.from === wire.from && w.out === wire.out)),
      );
    // It takes the place of others only when it is new, and never that of another such way.
    if (fixed || (rivals.length && (has(before, wire) || rivals.some((w) => has(now, w)))))
      continue;
    plug(kit, graph, wire, true);
  }
}
/** Drops what no longer makes sense, so a graph saved by another version still opens. */
export function clean<N extends BoardNode>(kit: Kit, graph: Graph<N>): Graph<N> {
  const nodes = graph.nodes.flatMap((n) => {
    const def = kit.defs.get(n.type);
    return def ? [{ ...n, params: { ...defaults(def), ...n.params } }] : [];
  });
  const out: Graph<N> = { nodes, wires: [] };
  for (const w of graph.wires) {
    const many =
      isExtra(kit, out, w.from) ||
      kit.defs.get(nodes.find((n) => n.id === w.to)?.type ?? "")?.inputs.find((p) => p.id === w.in)
        ?.many;
    if (
      !wireProblem(kit, out, w) &&
      !out.wires.some((o) =>
        many || isExtra(kit, out, o.from) ? sameWire(o, w) : o.to === w.to && o.in === w.in,
      )
    )
      out.wires.push(w);
  }
  return out;
}

export const fits = (kit: Kit, graph: Graph) => {
  const known = clean(kit, graph);
  return known.nodes.length === graph.nodes.length && known.wires.length === graph.wires.length;
};

/** Puts back the fixed steps and wires that a canvas from another version does not have. */
export function mend(kit: Kit, graph: Graph, like: Graph) {
  for (const n of like.nodes)
    if (kit.defs.get(n.type)?.fixed && !graph.nodes.some((o) => o.id === n.id))
      // The phone app runs this too, and its engine has no `structuredClone`.
      graph.nodes.push({ ...n, params: { ...n.params } });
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
  // The floor is one row, right under the last of what stands above it.
  const below = new Set(graph.nodes.filter((n) => isFloor(n.id)).map((n) => n.id));
  for (const id of below) for (const w of graph.wires) if (w.from === id) below.add(w.to);
  const above = [...row].flatMap(([id, r]) => (below.has(id) ? [] : [r])),
    top = Math.max(-1, ...above) + 1,
    under = (id: string): number =>
      Math.max(
        top - 1,
        ...feeds(id)
          .filter((from) => below.has(from))
          .map(under),
      ) + 1;
  for (const id of below) row.set(id, under(id));
  // A second source joining lower down sits right above what it feeds.
  for (const n of graph.nodes)
    if (!below.has(n.id) && !feeds(n.id).length) {
      const next = graph.wires.filter((w) => w.from === n.id).map((w) => row.get(w.to)!);
      if (next.length) row.set(n.id, Math.min(...next) - 1);
    }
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
interface Step {
  readonly pipelineId: string | undefined;
  readonly graph: string;
  readonly name: string;
}
export type Part = "graph" | "status" | "select" | "panel" | "takes" | "voices";

/** One canvas that a person edits: its graph, what is selected, and every step back. */
export abstract class Board<N extends BoardNode = BoardNode, D extends NodeDef = NodeDef> {
  readonly kit: Kit<D>;
  graph: Graph<N> = { nodes: [], wires: [] };
  selected: string | undefined;
  wire: Wire | undefined;
  /** Says why an edit is not possible, or what came along with it. The page shows it for a moment. */
  say: (text: string) => void = toast;
  /** What the ready-made or saved canvas on screen is called. Undoing brings it back too. */
  pipelineName = "";
  pipelineId: string | undefined;
  private undoStack: Step[] = [];
  private redoStack: Step[] = [];
  private readonly listeners = new Set<(part: Part) => void>();

  constructor(kit: Kit<D>) {
    this.kit = kit;
  }
  /** Follows an edit: saves it, and passes it on to whatever runs. */
  protected abstract edited(): void;
  /** Puts the cards in their order after an edit, on a canvas that has one. */
  protected order(_graph: Graph<N>) {}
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
  /** The ports that a node has now, which its settings can change. */
  ports = (id: string, side: Side) => portsOn(this.kit, this.node(id), side);

  /** Every edit goes through here, so all of them can be undone and reach a live run. */
  change(edit: (g: Graph<N>) => void, step = true) {
    const before = this.snapshot();
    edit(this.graph);
    this.order(this.graph);
    if (
      this.pipelineId === before.pipelineId &&
      this.pipelineName === before.name &&
      JSON.stringify(this.graph) === before.graph
    )
      return;
    if (step) {
      this.undoStack.push(before);
      if (this.undoStack.length > 80) this.undoStack.shift();
      this.redoStack = [];
    }
    this.changed();
  }
  private snapshot(): Step {
    return {
      graph: JSON.stringify(this.graph),
      name: this.pipelineName,
      pipelineId: this.pipelineId,
    };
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
  private step(from: Step[], to: Step[]) {
    const next = from.pop();
    if (!next) return;
    to.push(this.snapshot());
    this.graph = JSON.parse(next.graph) as Graph<N>;
    this.pipelineName = next.name;
    this.pipelineId = next.pipelineId;
    this.changed();
  }
  undo = () => this.step(this.undoStack, this.redoStack);
  redo = () => this.step(this.redoStack, this.undoStack);
  replace(graph: Graph<N>, name = this.pipelineName, pipelineId = this.pipelineId) {
    this.change((g) => {
      g.nodes = graph.nodes;
      g.wires = graph.wires;
      this.pipelineName = name;
      this.pipelineId = pipelineId;
    });
  }
  /** Whether the first card comes somewhere after the second, so that wiring them closes a loop. */
  follows = (id: string, of: string) => onFrom(this.graph, of).has(id);
  /** Why these two ports cannot be connected, in words, or nothing. */
  problem = (wire: Wire) =>
    wireProblem(this.kit, this.graph, wire, between(this.kit, this.graph, wire));
  /** Connects two ports, and returns the node that had to go between them, if there is one. */
  connect(wire: Wire): N | undefined {
    const via = between(this.kit, this.graph, wire),
      problem = wireProblem(this.kit, this.graph, wire, via);
    if (via && !problem) return this.join(via, wire);
    if (problem) this.say(problem);
    else
      this.change((g) => {
        // Drawn straight, so what led there through other cards ends before it.
        const last = ways(this.kit, g).flatMap((w) => (sameWire(w.past, wire) ? [w.last] : []));
        g.wires = g.wires.filter((w) => !last.includes(w));
        rewire(this.kit, g, () => plug(this.kit, g, wire));
      });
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
    this.say(`"${via.title}" נוסף באמצע`);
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
      this.say("החיבור הזה קבוע");
      return;
    }
    this.change((g) =>
      rewire(this.kit, g, () => {
        g.wires = g.wires.filter((w) => !sameWire(w, wire));
      }),
    );
  }
  remove(id: string) {
    if (this.def(id).fixed) {
      this.say("הצעד הזה תמיד קורה, אז אי אפשר למחוק אותו");
      return;
    }
    this.change((g) => {
      const { extra } = this.def(id),
        ins = g.wires.filter((w) => w.to === id),
        all = g.wires.filter((w) => w.from === id),
        usual = all.filter((w) => !this.ports(id, "outputs").find((p) => p.id === w.out)?.aside),
        outs = usual.length ? usual : all;
      g.nodes = g.nodes.filter((n) => n.id !== id);
      g.wires = g.wires.filter((w) => w.from !== id && w.to !== id);
      // Taking a step out of a chain leaves the chain connected.
      for (const o of outs) {
        const links = ins
            .map((i) => ({ from: i.from, out: i.out, to: o.to, in: o.in }))
            .filter((w) => !wireProblem(this.kit, g, w)),
          own = links.filter((w) => atExtra(this.kit, g, w)),
          [wire, other] = links.filter((w) => !own.includes(w));
        // Past a card that the settings do not know there is a wire already.
        if (wire && !other && !extra) plug(this.kit, g, wire);
        for (const w of own) plug(this.kit, g, w);
      }
    });
  }
  setParam(id: string, key: string, value: Value, step = true) {
    this.change((g) => {
      const n = g.nodes.find((v) => v.id === id);
      if (!n) return;
      n.params = { ...n.params, [key]: value };
      this.adjust(n, g, key);
      // What hung on a port that is gone now goes with it.
      const has = (side: Side, port: string) =>
        portsOn(this.kit, n, side).some((p) => p.id === port);
      g.wires = g.wires.filter(
        (w) => (w.from !== id || has("outputs", w.out)) && (w.to !== id || has("inputs", w.in)),
      );
    }, step);
  }
  /** Brings a node, and what goes with it, back in line after one of its settings changed. */
  protected adjust(_node: N, _graph: Graph<N>, _key: string) {}

  /** The step before or after this one in its chain. */
  beside(id: string, by: -1 | 1) {
    const kind = this.def(id).step,
      way = this.graph.wires.find(
        (w) =>
          !atExtra(this.kit, this.graph, w) &&
          (by < 0
            ? w.to === id && portOf(this.kit, this.graph, id, "inputs", w.in)?.kind === kind
            : w.from === id && portOf(this.kit, this.graph, id, "outputs", w.out)?.kind === kind),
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
    // What exists once is shared by both copies.
    const copied = [...onFrom(this.graph, id)].filter((a) => a === id || !this.def(a).single),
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
    this.change(() => this.put(def, node, near));
    this.selected = node.id;
    this.wire = undefined;
    this.tell("select");
    return node;
  }
  /** Whether a new node stays on this wire, also where a canvas puts its cards in an order. */
  stays(def: D, wire: Wire) {
    const { graph } = this,
      node = this.build(def, { x: 0, y: 0 });
    this.graph = structuredClone(graph);
    try {
      this.put(def, node, { wire });
      this.order(this.graph);
      const { wires } = this.graph;
      return (
        wires.some((w) => w.from === wire.from && w.to === node.id) &&
        wires.some((w) => w.from === node.id && w.to === wire.to)
      );
    } finally {
      this.graph = graph;
    }
  }
  private put(def: D, node: N, near?: Near) {
    const g = this.graph,
      port = (side: Side, end: End) => this.def(end.id)[side].find((p) => p.id === end.port)!,
      wire = near?.wire ?? (near?.from && !near.to ? this.onward(def, near.from) : undefined),
      from = wire ? { id: wire.from, port: wire.out } : near?.from,
      to = wire ? { id: wire.to, port: wire.in } : near?.to;
    rewire(this.kit, g, () => {
      g.nodes.push(node);
      // The settings keep the wire that they know, also when it goes through such a card.
      if (wire && (!def.extra || atExtra(this.kit, g, wire)))
        g.wires = g.wires.filter((w) => !sameWire(w, wire));
      for (const end of [from, near?.also]) {
        const out = end && port("outputs", end),
          into =
            out &&
            (def.inputs.find((p) => p.kind === out.kind) ?? def.inputs.find((p) => meets(out, p)));
        if (into) g.wires.push({ from: end!.id, out: end!.port, to: node.id, in: into.id });
      }
      const outs = this.ports(node.id, "outputs"),
        source = from && port("outputs", from);
      if (to) {
        const out = onwardPort(outs, port("inputs", to));
        if (out) plug(this.kit, g, { from: node.id, out: out.id, to: to.id, in: to.port });
      } else if (from && source?.through) {
        const out = onwardPort(outs, source),
          moves = (w: Wire) =>
            w.from === from.id && w.out === from.port && w.to !== node.id && out !== undefined,
          moved = (w: Wire) => ({ ...w, from: node.id, out: out!.id });
        g.wires = def.extra
          ? [...g.wires, ...g.wires.filter(moves).map(moved)]
          : g.wires.map((w) => (moves(w) ? moved(w) : w));
      }
    });
    this.adjust(g.nodes.at(-1)!, g, "");
  }
  /** The wire that a new node after this port has to go into, because the port has one way on. */
  private onward(def: D, from: End) {
    const port = portOf(this.kit, this.graph, from.id, "outputs", from.port);
    return port?.one &&
      def.inputs.some((p) => meets(port, p)) &&
      def.outputs.some((p) => meets(p, port))
      ? drawn(this.kit, this.graph).find((w) => w.from === from.id && w.out === from.port)
      : undefined;
  }
  /**
   * What would put a card on the way: what it can hear, and when it leads nowhere also where its
   * answer goes. `straight` is false when that changes what is there more than a step in between.
   */
  private wayFor(id: string) {
    const { graph, kit } = this,
      end = graph.nodes.find((n) => n.type === kit.end),
      on = graph.wires.find((w) => w.from === id),
      ins = this.ports(id, "inputs");
    if (!end || end.id === id) return undefined;
    const kindIn = (w: Wire) => portOf(kit, graph, w.to, "inputs", w.in)?.kind,
      fits = (w: Wire) => !this.problem(w),
      /** Where each kind that it takes comes from, for a card right before `at`. */
      hears = (at: string, into?: Wire): readonly Wire[] => {
        const later = new Set([...onFrom(graph, id), ...onFrom(graph, at)]),
          loose = graph.nodes
            .toSorted((a, b) => b.y - a.y)
            .flatMap((n) =>
              this.ports(n.id, "outputs")
                .filter((p) => !graph.wires.some((w) => w.from === n.id && w.out === p.id))
                .map(({ id: out, kind, through }) => ({ from: n.id, out, kind, through })),
            );
        return ins
          .filter(
            (p, i) =>
              ins.findIndex((o) => o.kind === p.kind) === i &&
              !graph.wires.some((w) => w.to === id && w.in === p.id),
          )
          .flatMap((p) => {
            const free = loose.filter((o) => o.kind === p.kind),
              from = [
                into && kindIn(into) === p.kind ? into : undefined,
                free.find((o) => !o.through),
                this.upstream(at, p.kind),
                ...free,
              ].find((o) => o && !later.has(o.from));
            return from ? [{ from: from.from, out: from.out, to: id, in: p.id }] : [];
          });
      },
      onto = (kind: string, out: Port) => {
        const wire = this.upstream(end.id, kind),
          next = wire && { from: id, out: out.id, to: wire.to, in: wire.in };
        return next && fits(next) ? { next, hears: hears(next.to, wire) } : undefined;
      };
    for (const out of on ? [] : usualPorts(this.ports(id, "outputs"))) {
      const waiting = graph.nodes
        .flatMap((n) =>
          this.ports(n.id, "inputs")
            .filter((p) => p.kind === out.kind && !p.optional)
            .map((p) => ({ from: id, out: out.id, to: n.id, in: p.id })),
        )
        .find((w) => fits(w) && !graph.wires.some((o) => o.to === w.to && o.in === w.in));
      if (waiting) return { next: waiting, hears: hears(waiting.to), straight: true };
      const link = ins.some((p) => p.kind === out.kind) ? onto(out.kind, out) : undefined;
      if (link) return { ...link, straight: true };
      const ways = Object.keys(kit.between ?? {}).map((key) => key.split(">")),
        kinds = ways.flatMap(([from, to]) => (from === out.kind ? [to!] : []));
      for (const kind of [...kinds, out.kind]) {
        const other = onto(kind, out);
        if (other) return { ...other, straight: false };
      }
    }
    const only = hears(on?.to ?? end.id);
    return only.length ? { next: undefined, hears: only, straight: true } : undefined;
  }
  /** Whether a card could be put on the way, because it hears nothing or leads nowhere now. */
  canLead = (id: string) => this.wayFor(id) !== undefined;
  /**
   * Puts a card on the way. Right after it was added this is the same step back as adding it, and
   * a way that changes more than that is left for a person to ask for.
   */
  lead(id: string, added = false) {
    const way = this.wayFor(id);
    if (!way) return;
    const { next, hears, straight } = way,
      joined = next !== undefined && !straight && !added;
    if (joined) this.connect(next);
    this.change((g) => {
      for (const w of hears) plug(this.kit, g, w);
      if (next && straight) plug(this.kit, g, next);
    }, !joined && !added);
    if (!joined) return;
    this.selected = id;
    this.tell("select");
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

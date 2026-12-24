import { equalJson } from "@t3tools/client-runtime/studio/changes";
import type { Json } from "@t3tools/client-runtime/studio/protocol";
import type { StudioStep } from "../agent.d.ts";
import { few, Impossible, valueFor } from "./agent-fields.ts";
import {
  COLUMN,
  meets,
  portName,
  ROW,
  sameWire,
  usualPorts,
  type Board,
  type BoardNode,
  type Field,
  type Graph,
  type Near,
  type NodeDef,
  type Port,
  type Wire,
} from "./board.ts";
import type { See } from "./see.ts";
import type { Server } from "./server.ts";
import type { Preset } from "./shell.ts";

/** A canvas that steps work on, whatever it is about. */
export interface Bench {
  readonly board: Board;
  readonly see: See;
  readonly server: Server;
  readonly presets: readonly Preset[];
  /** Whether a step can be added here and now. */
  offers(def: NodeDef): boolean;
  /** Whether adding this one puts it in the place of another. */
  trades(def: NodeDef): boolean;
  title(id: string): string;
  load(graph: Graph): void;
}
type Side = "inputs" | "outputs";

export const written = (w: Wire) => `${w.from}.${w.out} > ${w.to}.${w.in}`;
export const shownOf = (def: NodeDef, node: BoardNode) =>
  def.fields.filter((f) => f.when?.(node.params) !== false);
/** What the list of steps on the page would show now. */
export const addable = ({ board, offers, trades }: Bench) =>
  board.kit.nodes.filter(
    (d) =>
      (!d.fixed || trades(d)) &&
      !(d.single && board.graph.nodes.some((n) => n.type === d.type)) &&
      offers(d),
  );
const needed = (step: StudioStep, key: "card" | "type" | "from" | "to" | "title") => {
  const value = step[key];
  if (!value) throw new Impossible(`It needs "${key}".`);
  return value;
};

/** Does the steps of an agent one after the other, or says why one of them cannot be done. */
export class Steps {
  /** What came along with a step, in the words of the canvas. */
  readonly notes: string[] = [];
  private readonly bench: Bench;
  private readonly board: Board;
  private readonly names = new Map<string, string>();
  private refusal: string | undefined;

  constructor(bench: Bench) {
    this.bench = bench;
    this.board = bench.board;
    this.board.say = (text) => {
      this.refusal = text;
    };
  }

  async take(step: StudioStep) {
    this.refusal = undefined;
    switch (step.do) {
      case "set":
        await this.set(this.card(needed(step, "card")).id, step.values);
        break;
      case "add":
        await this.add(step);
        break;
      case "remove":
        this.remove(this.card(needed(step, "card")).id);
        break;
      case "connect":
        this.connect(needed(step, "from"), needed(step, "to"));
        break;
      case "disconnect":
        this.disconnect(needed(step, "from"), needed(step, "to"));
        break;
      case "move":
        this.move(step);
        break;
      case "preset":
        this.preset(needed(step, "title"));
        break;
      default:
        throw new Impossible(`"${step.do}" has to be the first step, on a canvas of its own.`);
    }
    // It worked, so what the canvas said is about what came along.
    if (this.refusal !== undefined) this.notes.push(this.refusal);
  }

  private find(ref: string) {
    const { nodes } = this.board.graph,
      id = this.names.get(ref) ?? ref;
    return nodes.find((n) => n.id === id);
  }
  card(ref: string): BoardNode {
    const { nodes } = this.board.graph,
      list = (cards: readonly BoardNode[]) =>
        cards.map((n) => `${n.id} (${this.bench.title(n.id)})`),
      like = nodes.filter((n) => n.type === ref || this.bench.title(n.id) === ref),
      found = this.find(ref) ?? (like.length === 1 ? like[0] : undefined);
    if (found) return found;
    throw like.length
      ? new Impossible(`More than one card is "${ref}", so it takes an id.`, list(like))
      : new Impossible(`No card is "${ref}".`, list(nodes));
  }
  /** The ports that `card` or `card.port` stands for. */
  private ends(ref: string, side: Side): { readonly id: string; readonly ports: readonly Port[] } {
    const dot = ref.lastIndexOf("."),
      whole = this.find(ref);
    if (whole || dot < 1) {
      const { id } = whole ?? this.card(ref);
      return { id, ports: this.board.ports(id, side) };
    }
    const { id } = this.card(ref.slice(0, dot)),
      all = this.board.ports(id, side),
      port = all.find((p) => p.id === ref.slice(dot + 1));
    if (!port)
      throw new Impossible(
        `"${id}" has no such ${side === "inputs" ? "input" : "output"} now.`,
        this.called(id, all),
      );
    return { id, ports: [port] };
  }
  private called = (id: string, ports: readonly Port[]) =>
    ports.map((p) => `${id}.${p.id} (${portName(p, this.board.node(id)!.params)})`);

  private async set(id: string, values: StudioStep["values"]) {
    const def = this.board.def(id),
      known = (fields: readonly Field[]) => fields.map((f) => `${f.id} (${f.label})`),
      shown = () => shownOf(this.board.def(id), this.board.node(id)!);
    let left = Object.entries(values ?? {});
    if (!left.length) throw new Impossible('It needs "values".', known(shown()));
    for (const [key] of left)
      if (!def.fields.some((f) => f.id === key))
        throw new Impossible(`This card has no field "${key}".`, known(shown()));
    // One field can bring in another, so the order that they were written in does not matter.
    const kept: [string, Json][] = [];
    while (left.length) {
      const later: typeof left = [];
      for (const [key, raw] of left) {
        const field = shown().find((f) => f.id === key);
        if (!field) {
          later.push([key, raw]);
          continue;
        }
        const value = await valueFor(field, raw, this.board.node(id)!.params, this.bench);
        this.board.setParam(id, key, value);
        kept.push([key, (value ?? null) as Json]);
      }
      if (later.length === left.length)
        throw new Impossible(
          `${later.map(([key]) => `"${key}"`).join(", ")} does nothing with the other settings of this card, so the canvas does not show it.`,
          known(shown()),
        );
      left = later;
    }
    const params = this.board.node(id)?.params;
    for (const [key, value] of kept)
      if (!params || !equalJson((params[key] ?? null) as Json, value))
        throw new Impossible(
          `The canvas does not keep "${key}" like that with the other settings.`,
        );
  }

  private async add(step: StudioStep) {
    const { board, bench } = this,
      type = needed(step, "type"),
      can = addable(bench),
      def = can.find((d) => d.type === type) ?? can.find((d) => d.title === type);
    if (!def) {
      const known = board.kit.defs.get(type),
        there = known && board.graph.nodes.find((n) => n.type === known.type);
      throw new Impossible(
        there && known.single
          ? `"${known.title}" can be there only once, and it is: ${there.id}.`
          : known
            ? `"${known.title}" cannot be added here now.`
            : `No card is called "${type}".`,
        can.map((d) => `${d.type} (${d.title})`),
      );
    }
    const near = this.near(def, step),
      old = bench.trades(def)
        ? board.graph.nodes.find((n) => bench.trades(board.def(n.id)))
        : undefined,
      { id } = board.add(def, old ?? this.spot(near), near);
    if (!board.node(id)) throw new Impossible(`The canvas does not take "${def.title}" now.`);
    for (const [from, to] of [
      [near.wire?.from ?? near.from?.id, id],
      [id, near.wire?.to ?? near.to?.id],
    ])
      if (
        from !== undefined &&
        to !== undefined &&
        !board.graph.wires.some((w) => w.from === from && w.to === to)
      )
        throw new Impossible(`"${def.title}" cannot stand there.`);
    if (step.as) this.names.set(step.as, id);
    if (step.values) await this.set(id, step.values);
    const wires = this.told((w) => w.from === id || w.to === id);
    if (wires.length) this.notes.push(`"${def.title}" is connected: ${few(wires).join(", ")}.`);
  }
  /** Where a new card goes: after one, before one, or on the wire between them. */
  private near(def: NodeDef, { after, before }: StudioStep): Near {
    const pick = (ref: string, side: Side) => {
        const { id, ports } = this.ends(ref, side),
          fit = usualPorts(
            ports.filter((p) =>
              side === "outputs"
                ? def.inputs.some((into) => meets(p, into))
                : def.outputs.some((out) => meets(out, p)),
            ),
          ),
          [port] = fit;
        if (!port || fit.length > 1)
          throw new Impossible(
            port
              ? `"${def.title}" fits more than one port of "${id}".`
              : `"${def.title}" does not connect ${side === "outputs" ? "after" : "before"} "${id}".`,
            this.called(id, fit),
          );
        return { id, port: port.id, kind: port.kind, many: port.many, takes: port.takes };
      },
      from = after ? pick(after, "outputs") : undefined,
      to = before ? pick(before, "inputs") : undefined,
      { wires } = this.board.graph,
      into = to && wires.filter((w) => w.to === to.id && w.in === to.port),
      // A card that passes on what it gets goes in between, or it would cut off what was there.
      passes =
        to &&
        def.inputs.some((p) => meets(to, p)) &&
        def.outputs.some((p) => meets(p, { kind: to.kind, ...(to.takes && { takes: to.takes }) })),
      wire = from
        ? into?.find((w) => w.from === from.id && w.out === from.port)
        : passes && !to.many
          ? into?.[0]
          : undefined;
    return wire ? { wire } : { ...(from ? { from } : {}), ...(to ? { to } : {}) };
  }
  private spot({ from, to, wire }: Near) {
    const { graph, node } = this.board,
      above = node(wire?.from ?? from?.id),
      below = node(wire?.to ?? to?.id);
    if (above && below) return { x: (above.x + below.x) / 2, y: (above.y + below.y) / 2 };
    const at = above
      ? { x: above.x, y: above.y + ROW }
      : below
        ? { x: below.x, y: below.y - ROW }
        : { x: 0, y: 0 };
    while (graph.nodes.some((n) => Math.abs(n.x - at.x) < 200 && Math.abs(n.y - at.y) < 100))
      at.x += COLUMN;
    return at;
  }

  private remove(id: string) {
    this.board.remove(id);
    if (this.board.node(id))
      throw new Impossible(this.refusal ?? "The canvas puts this card there by itself.");
  }

  private wires(from: string, to: string) {
    const a = this.ends(from, "outputs"),
      b = this.ends(to, "inputs");
    return a.ports.flatMap((out) =>
      b.ports.map((into): Wire => ({ from: a.id, out: out.id, to: b.id, in: into.id })),
    );
  }
  private get drawn() {
    const { wires } = this.board.graph;
    return (w: Wire) => wires.some((o) => sameWire(o, w));
  }
  /** Some of the wires, with the names that the steps gave to new cards. */
  private told(which: (w: Wire) => boolean) {
    const name = (id: string) => [...this.names].find(([, named]) => named === id)?.[0] ?? id;
    return this.board.graph.wires
      .filter(which)
      .map((w) => written({ ...w, from: name(w.from), to: name(w.to) }));
  }
  private connect(from: string, to: string) {
    const { board } = this,
      all = this.wires(from, to),
      fit = all.filter((w) => !this.drawn(w) && !board.problem(w)),
      usual = fit.filter((w) => !board.ports(w.from, "outputs").find((p) => p.id === w.out)!.aside),
      free = usual.length ? usual : fit,
      [wire] = free;
    if (!wire) {
      const there = all.find(this.drawn);
      throw there
        ? new Impossible(
            `They are connected already. "after" and "before" of a new card do that by themselves, so leave this step out.`,
          )
        : new Impossible(
            (all.length === 1 && board.problem(all[0]!)) ||
              "No output of one fits an input of the other.",
          );
    }
    if (free.length > 1)
      throw new Impossible("There is more than one way to connect them.", free.map(written));
    const via = board.connect(wire);
    if (via ? !board.node(via.id) : !this.drawn(wire))
      throw new Impossible("The canvas does not keep this wire.");
  }
  private disconnect(from: string, to: string) {
    const there = this.wires(from, to).filter(this.drawn),
      [wire] = there;
    if (!wire)
      throw new Impossible(
        "They are not connected.",
        this.told(() => true),
      );
    if (there.length > 1)
      throw new Impossible("More than one wire connects them.", there.map(written));
    this.board.disconnect(wire);
    if (this.drawn(wire))
      throw new Impossible(this.refusal ?? "The canvas puts this wire back by itself.");
  }

  /** Moves a link along its chain, one trade of places at a time, like the buttons on the page. */
  private move(step: StudioStep) {
    const { board } = this,
      { id } = this.card(needed(step, "card")),
      { after } = step,
      ref = after ?? step.before;
    if (!ref) throw new Impossible('It needs "after" or "before".');
    const other = this.card(ref).id,
      way = (by: -1 | 1) => {
        const out: string[] = [];
        let at = board.beside(id, by);
        while (at !== undefined && !out.includes(at)) {
          out.push(at);
          at = board.beside(at, by);
        }
        return out;
      },
      behind = way(-1),
      ahead = way(1),
      by = ahead.includes(other) ? 1 : -1,
      there = () => board.beside(id, after ? -1 : 1) === other;
    if (![...behind, ...ahead].includes(other))
      throw new Impossible(
        board.def(id).step === undefined
          ? "This card is no link of a chain, so it only moves by its wires."
          : `"${other}" is not in the same chain.`,
        board.def(id).step === undefined ? [] : [...behind.toReversed(), id, ...ahead],
      );
    for (let left = (by > 0 ? ahead : behind).length; left > 0 && !there(); left--)
      board.shift(id, by);
    if (!there()) throw new Impossible("The canvas does not keep this order.");
  }

  private preset(title: string) {
    const { presets } = this.bench,
      found = presets.find((p) => p.title === title);
    if (!found)
      throw new Impossible(
        `No ready-made one is called "${title}".`,
        presets.map((p) => p.title),
      );
    this.bench.load(found.graph());
  }
}

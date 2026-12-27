import {
  known,
  portName,
  sameWire,
  type BoardNode,
  type Graph,
  type Kit,
  type Wire,
} from "./board.ts";
import type { PipeEdit } from "./pipe-edit.ts";
import type { Note, Values } from "./pipe.ts";

/** Which card of the first canvas is which of the second. A step can move, so its place says nothing. */
function pairs(kit: Kit, a: Graph, b: Graph) {
  const found = new Map<BoardNode, BoardNode>(),
    left = new Set(b.nodes),
    pair = (n: BoardNode, like: (o: BoardNode) => boolean) => {
      const other = [...left].find((o) => o.type === n.type && like(o));
      if (!other) return;
      left.delete(other);
      found.set(n, other);
    };
  for (const n of a.nodes) pair(n, (o) => o.id === n.id);
  for (const n of a.nodes) if (!found.has(n) && kit.defs.get(n.type)?.step) pair(n, () => true);
  return { found, added: [...left] };
}
export interface Difference extends Note {
  readonly title: string;
  /** A new card, by its id on the canvas of the second settings. */
  readonly added?: string;
  readonly removed?: true;
  /** The new texts, which are too long to stand in `text`. */
  readonly long?: readonly string[];
}
/** What is different between two sets of settings, in the words that the cards use. */
export function differences(edit: PipeEdit, saved: Values, next: Values): readonly Difference[] {
  const { pipe, see } = edit,
    { kit } = edit.board,
    a = edit.toGraph(saved),
    b = edit.toGraph(next),
    { found, added } = pairs(kit, a, b),
    out: Difference[] = [],
    title = (n: BoardNode) => edit.nameOf(n),
    fixed = (n: BoardNode) => (kit.defs.get(n.type)!.fixed ? { node: n.id } : {}),
    texts = (n: BoardNode) =>
      kit.defs
        .get(n.type)!
        .fields.flatMap((f) => (f.type === "area" ? ((n.params[f.id] as string) ?? []) : []))
        .filter(Boolean),
    removed = a.nodes.filter((n) => !found.has(n)),
    /** A card that the canvas puts there by itself follows from another one, which tells the change. */
    follows = (all: Graph, n: BoardNode) => {
      const graph = known(kit, all),
        rest = structuredClone({ ...graph, nodes: graph.nodes.filter((o) => o !== n) });
      pipe.arrange?.(rest, all === a ? saved : next);
      return rest.nodes.some(
        (o) => o.type === n.type && JSON.stringify(o.params) === JSON.stringify(n.params),
      );
    };
  for (const n of removed)
    if (!follows(a, n)) out.push({ title: title(n), text: "יוסר", removed: true });
  for (const n of added)
    if (!follows(b, n)) out.push({ title: title(n), text: "יתווסף", added: n.id, long: texts(n) });
  for (const [was, now] of found)
    for (const f of kit.defs.get(now.type)!.fields) {
      const before = was.params[f.id] ?? null,
        after = now.params[f.id] ?? null;
      if (JSON.stringify(before) === JSON.stringify(after)) continue;
      const long = f.type === "area",
        [from, to] = [see.say(f, was.params), see.say(f, now.params)];
      out.push({
        ...fixed(now),
        title: title(now),
        ...(long && typeof after === "string" ? { long: [after] } : {}),
        text:
          f.type === "toggle"
            ? `${f.label}: ${after === true ? "כן" : "לא"}`
            : long || from === to
              ? `${f.label}: השתנה`
              : `${f.label}: ${from || "ריק"} ← ${to || "ריק"}`,
      });
    }
  const nameOf = new Map([...found].map(([was, now]) => [was.id, now.id])),
    moved = (w: Wire): Wire | undefined => {
      const from = nameOf.get(w.from),
        to = nameOf.get(w.to);
      return from !== undefined && to !== undefined ? { ...w, from, to } : undefined;
    },
    /** Wires that follow from the cards say nothing that the cards did not say. */
    drawn = ({ nodes }: Graph, base: Values) => {
      const bare: Graph = { nodes: structuredClone(nodes), wires: [] };
      pipe.arrange?.(bare, base);
      return (w: Wire) => !bare.wires.some((o) => sameWire(o, w));
    },
    [was, is] = [known(kit, a), known(kit, b)],
    old = was.wires.filter(drawn(was, saved)).flatMap((w) => moved(w) ?? []),
    kept = new Set(nameOf.values()),
    now = is.wires.filter(drawn(is, next)).filter((w) => kept.has(w.from) && kept.has(w.to)),
    node = (id: string) => b.nodes.find((n) => n.id === id)!,
    chain = (w: Wire) =>
      kit.nodes.some(
        (d) =>
          d.step !== undefined &&
          kit.defs.get(node(w.from).type)!.outputs.some((p) => p.id === w.out && p.kind === d.step),
      ),
    cut = old.filter((w) => !now.some((o) => sameWire(o, w))),
    made = now.filter((w) => !old.some((o) => sameWire(o, w))),
    /** The way on in a special case, which the order of the steps does not tell. */
    branch = (w: Wire) => {
      const port = kit.defs.get(node(w.from).type)!.outputs.find((p) => p.id === w.out);
      return port?.aside && port;
    };
  const own = (n: BoardNode) => kit.defs.get(n.type)!.extra === true;
  if ([...added, ...removed].every(own) && [...cut, ...made].some((w) => chain(w) && !branch(w)))
    out.push({ title: "הדרך", text: "השתנתה" });
  for (const [wires, text] of [
    [cut, "כבר לא מוביל אל"],
    [made, "מוביל אל"],
  ] as const)
    for (const w of wires) {
      const port = branch(w);
      if (port)
        out.push({
          title: title(node(w.from)),
          text: `"${portName(port, node(w.from).params)}" ${text} ${title(node(w.to))}`,
        });
    }
  for (const [wires, text] of [
    [cut, "ינותק מ"],
    [made, "יחובר אל"],
  ] as const)
    for (const w of wires)
      if (!chain(w) && !branch(w))
        out.push({
          ...fixed(node(w.to)),
          title: title(node(w.to)),
          text: `${text}: ${title(node(w.from))}`,
        });
  for (const n of b.nodes) {
    if (!own(n) || added.includes(n)) continue;
    const [before, after] = [a, b].map((graph) =>
      graph.wires.filter((w) => w.from === n.id || w.to === n.id),
    ) as [Wire[], Wire[]];
    if (before.length !== after.length || !after.every((w) => before.some((o) => sameWire(o, w))))
      out.push({ title: title(n), text: "מחובר אחרת" });
  }
  return out;
}

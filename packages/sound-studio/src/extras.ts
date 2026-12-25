/**
 * Cards that the settings behind a canvas do not know, such as a step that the owner wrote in words.
 * They are saved next to those settings, with the wires that touch them.
 */
import { equalJson, isItems, type Item } from "@t3tools/client-runtime/studio/changes";
import type { Json } from "@t3tools/client-runtime/studio/protocol";
import {
  ANY,
  defaults,
  isExtra,
  kitOf,
  known,
  ROW,
  wireProblem,
  type Graph,
  type Kit,
  type NodeDef,
  type Wire,
} from "./board.ts";
import type { Pipe } from "./pipe.ts";

/** A step in the owner's words. It goes with every kind of wire, so it can stand anywhere. */
export const OWN: NodeDef = {
  type: "own",
  group: "own",
  title: "צעד משלך",
  hint: "כותבים במילים מה צריך לקרות כאן, גם אם המערכת עוד לא יודעת לעשות את זה.",
  icon: "edit",
  extra: true,
  inputs: [{ id: "in", kind: ANY, label: "מה שמגיע לכאן", many: true, optional: true }],
  outputs: [{ id: "out", kind: ANY, label: "מה שיוצא מכאן" }],
  fields: [
    {
      id: "ask",
      type: "area",
      label: "מה צריך לקרות",
      value: "",
      placeholder: "למשל: לתרגם לאנגלית לפני שממשיכים",
    },
  ],
};
/** What such a step says about itself, the same on every canvas. */
export const ownFace: Pick<Pipe, "name" | "hint" | "says" | "idle" | "lacks" | "above" | "below"> =
  {
    says: ({ params }) => String(params.ask ?? "").trim() || "עוד לא כתוב מה צריך לקרות",
    idle: ({ id }, { board }) =>
      board.graph.wires.some((w) => w.from === id || w.to === id)
        ? undefined
        : "עוד לא מחובר לכלום",
    lacks: () => "עוד לא קורה באמת. הדרך ממשיכה כאילו הכרטיס לא כאן",
  };
export const withOwn = (kit: Kit): Kit =>
  kitOf({
    ...kit,
    groups: [...kit.groups, [OWN.group, "משלך"]],
    nodes: [...kit.nodes, OWN],
    kinds: { ...kit.kinds, [ANY]: { name: "כל דבר", color: "--muted-foreground" } },
  });

/** Adds cards and wires to a canvas, as far as what they were wired to is there. */
export function together(kit: Kit, graph: Graph, more: Graph): Graph {
  const all: Graph = {
    nodes: [...graph.nodes, ...more.nodes.filter((n) => !graph.nodes.some((o) => o.id === n.id))],
    wires: [...graph.wires],
  };
  for (const w of more.wires) if (!wireProblem(kit, all, w)) all.wires.push(w);
  return all;
}
/** The cards of a canvas that the settings do not know, with their wires. */
export const extrasOn = (kit: Kit, graph: Graph): Graph => {
  const { nodes, wires } = known(kit, graph);
  return {
    nodes: graph.nodes.filter((n) => !nodes.includes(n)),
    wires: graph.wires.filter((w) => !wires.includes(w)),
  };
};
/** Runs an edit that knows only the cards of the settings, with the others out of its way. */
export function apart(kit: Kit, graph: Graph, edit: (graph: Graph) => void) {
  const more = extrasOn(kit, graph);
  if (!more.nodes.length) return edit(graph);
  const rest = known(kit, graph);
  edit(rest);
  Object.assign(graph, together(kit, rest, more));
}

const typeOf = ({ nodes }: Graph, id: string) => nodes.find((n) => n.id === id)?.type;
/** A wire with the type of the card at its other end. */
type SavedWire = Wire & { readonly beside: string };
const written = (
  kit: Kit,
  graph: Graph,
  ids: ReadonlyMap<string, string> = new Map(),
): readonly Item[] => {
  const { nodes, wires } = extrasOn(kit, graph),
    name = (id: string) => ids.get(id) ?? id;
  return nodes.map(({ id, type, params }) => ({
    id,
    type,
    params: params as { readonly [key: string]: Json },
    // Each wire once: with the card that it goes into, or else with the one that it comes from.
    wires: wires
      .filter((w) => w.to === id || (w.from === id && !isExtra(kit, graph, w.to)))
      .map(({ from, out, to, in: into }) => ({
        from: name(from),
        out,
        to: name(to),
        in: into,
        // Some ids only count the cards, so later another one can stand there.
        beside: typeOf(graph, from === id ? to : from)!,
      }))
      .toSorted((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)),
  }));
};
/** Puts saved cards on the canvas that the settings gave. */
export function withSaved(kit: Kit, graph: Graph, saved: Json): Graph {
  const items = isItems(saved)
      ? saved.filter((item) => kit.defs.get(String(item.type))?.extra)
      : [],
    wires = items.flatMap(({ id, wires: all }) =>
      Array.isArray(all)
        ? (all as readonly (SavedWire | null)[]).flatMap((w): Wire[] => {
            if (!w) return [];
            const { from, out, to, in: into, beside } = w,
              there = typeOf(graph, from === id ? to : from);
            return there === undefined || there === beside ? [{ from, out, to, in: into }] : [];
          })
        : [],
    );
  if (!items.length) return graph;
  const nodes = items.map(({ id, type, params }) => {
    const near = graph.nodes.find((n) =>
      wires.some((w) => (w.from === n.id && w.to === id) || (w.from === id && w.to === n.id)),
    );
    return {
      id,
      type: String(type),
      x: near?.x ?? 0,
      y: (near?.y ?? 0) + ROW,
      params: { ...defaults(kit.defs.get(String(type))!), ...(params as object) },
    };
  });
  return together(kit, graph, { nodes, wires });
}
/**
 * What to save for the cards on `graph`, whose neighbours are called `ids` once they are saved.
 * `was` is the canvas of what is saved now: a card that looks as it did there stays exactly as it
 * was saved, with all that could not be shown of it.
 */
export function toSave(
  kit: Kit,
  graph: Graph,
  ids: ReadonlyMap<string, string> | undefined,
  saved: Json,
  was: Graph,
): readonly Item[] {
  const old = isItems(saved) ? saved : [],
    before = written(kit, was),
    now = written(kit, graph, ids),
    find = (list: readonly Item[], id: string) => list.find((item) => item.id === id);
  return [
    ...old.flatMap((item) => {
      const shown = find(before, item.id),
        next = find(now, item.id);
      if (!shown) return [item];
      return next ? [equalJson(next, shown) ? item : next] : [];
    }),
    ...now.filter((item) => !find(old, item.id)),
  ];
}

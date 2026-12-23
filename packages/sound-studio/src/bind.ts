import { equalJson } from "@t3tools/client-runtime/studio/changes";
import type { Json, StudioValues } from "@t3tools/client-runtime/studio/protocol";
import type { BoardNode, Graph, Params } from "./board.ts";
import type { Note } from "./pipe.ts";

/** One field of one card that stands for one saved setting. */
export interface Bind {
  readonly node: string;
  readonly field: string;
  readonly path: string;
  /** What the card shows for what is saved. `null` is a setting that is not saved. */
  show(saved: Json): Json;
  /** What to save for what the card shows. `null` clears it, so that what is usual applies. */
  read(shown: Json, saved: Json): Json;
}
const same = (value: Json) => value;
export const bind = (
  node: string,
  field: string,
  path: string,
  show: Bind["show"] = same,
  read: Bind["read"] = same,
): Bind => ({ node, field, path, show, read });
/** A setting that may be missing. The card then shows what that means, and choosing that clears it. */
export const optional = (node: string, field: string, path: string, usual: Json) =>
  bind(
    node,
    field,
    path,
    (saved) => saved ?? usual,
    (shown) => (equalJson(shown, usual) ? null : shown),
  );

/** The fields of one card, as its settings are saved. */
export const shownOn = (binds: readonly Bind[], node: string, values: StudioValues) =>
  Object.fromEntries(
    binds.filter((b) => b.node === node).map((b) => [b.field, b.show(values[b.path] ?? null)]),
  );
/** Every setting as the cards say now. One that nobody touched stays exactly as it was saved. */
export function readFrom(binds: readonly Bind[], graph: Graph, base: StudioValues) {
  const next: Record<string, Json> = { ...base };
  for (const { node, field, path, show, read } of binds) {
    const params: Params | undefined = graph.nodes.find((n) => n.id === node)?.params;
    if (!params) continue;
    const shown = (params[field] ?? null) as Json,
      saved = base[path] ?? null;
    if (!equalJson(shown, show(saved))) next[path] = read(shown, saved);
  }
  return next;
}

/** The steps between two fixed cards, in the order they run, and what is wrong with the way. */
export function chainOf(
  graph: Graph,
  { from, to, port }: { readonly from: string; readonly to: string; readonly port: string },
  isStep: (node: BoardNode) => boolean,
) {
  const steps: BoardNode[] = [],
    problems: Note[] = [];
  for (let at = from; at !== to;) {
    const wire = graph.wires.find((w) => w.from === at && w.out === port),
      next = graph.nodes.find((n) => n.id === wire?.to);
    if (!next || (next.id !== to && !isStep(next))) {
      problems.push({ text: "המסלול נקטע כאן. צריך לחבר לשלב הבא", node: at });
      break;
    }
    if (next.id !== to) steps.push(next);
    at = next.id;
  }
  for (const n of graph.nodes)
    if (isStep(n) && !steps.includes(n))
      problems.push({ text: "השלב הזה לא מחובר למסלול", node: n.id });
  return { steps, problems };
}

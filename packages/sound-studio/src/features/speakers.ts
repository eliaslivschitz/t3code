import type { Graph } from "../board.ts";

const WORDS = ["zipformer", "gate-text", "whisper"];

/** Which card ends in this person's draft, on a canvas that also shows what others said. */
export function speakersOf({
  nodes,
  wires,
}: Pick<Graph, "nodes" | "wires">): ReadonlyMap<string, "mine" | "other"> {
  const other = nodes.find((n) => n.type === "other-voices");
  if (!other) return new Map();
  const mine =
    nodes.find((n) => n.type === "draft") ??
    nodes.find((n) => WORDS.includes(n.type) && !wires.some((w) => w.from === n.id));
  return new Map([[other.id, "other"], ...(mine ? ([[mine.id, "mine"]] as const) : [])]);
}

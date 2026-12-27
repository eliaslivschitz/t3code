import type { Board, BoardNode, Graph, NodeDef, Options } from "../board.ts";
import { button, toast } from "../dom.ts";
import { personalVoice } from "../focus.ts";
import { DEFS } from "../registry.ts";

const acceptsPerson = (node: BoardNode) => DEFS.get(node.type)?.voice === "person";

/** Never replace a choice when a canvas opens. Optional diarization may stay anonymous. */
export function fillPerson(graph: Graph, people: Options) {
  const required = graph.nodes.filter((n) => acceptsPerson(n) && n.type !== "diarize");
  const known = new Set(required.flatMap((n) => (n.params.who ? [n.params.who] : [])));
  const who = known.size ? people.find(([id]) => known.has(id))?.[0] : personalVoice(people);
  if (!who || known.size > 1) return;
  for (const node of required) if (!node.params.who) node.params.who = who;
}

/** One explicit choice, one undo step. Keyword samples are never speaker references. */
export function personAction<N extends BoardNode, D extends NodeDef>(
  board: Board<N, D>,
  node: BoardNode,
  people: Options,
) {
  const targets = board.graph.nodes.filter(acceptsPerson);
  if (!targets.length || (!acceptsPerson(node) && node.type !== "mic")) return;
  const who = people.find(([id]) => id === node.params.who)?.[0] ?? personalVoice(people);
  const name = people.find(([id]) => id === who)?.[1];
  if (!who || !name) return;
  return button(
    `החל את ״${name}״ על כל צומתי הקול (${targets.length})`,
    "person",
    () => {
      board.change((graph) => {
        for (const target of graph.nodes) if (acceptsPerson(target)) target.params.who = who;
      });
      toast(`״${name}״ נבחר בכל צומתי הקול`);
    },
    { class: "b" },
  );
}

import type { Json } from "@t3tools/client-runtime/studio/protocol";
import { sameCanvas } from "../bind.ts";
import { defaults, portName, wiresOf, type BoardNode, type Graph, type Wire } from "../board.ts";
import type { Note, Values } from "../pipe.ts";
import { DEFS } from "../registry.ts";
import type { See } from "../see.ts";
import { DRAFT, isOwn, MIDDLE, needsVoice, voiceKind } from "./dictation-cards.ts";
import { savedSteps, STEPS, voicesFor, voicesOf } from "./dictation-voices.ts";

const ENGINE = "engine";
/** A dictation without steps of its own. */
const USUAL: Graph = {
  nodes: [{ id: ENGINE, type: ENGINE, x: 0, y: 0, params: {} }],
  wires: [...wiresOf(["mic > engine > draft"])],
};
const MOST = 40;

/** The saved way between the microphone and the draft, and whether the usual recognition is on it. */
export function drawn(values: Values): Graph & { readonly recognizes: boolean } {
  const { nodes, wires } = savedSteps(values) ?? USUAL;
  return {
    nodes: nodes.flatMap(({ id, type, params }): readonly BoardNode[] => {
      const def = MIDDLE.get(type);
      return def ? [{ id, type, x: 0, y: 0, params: { ...defaults(def), ...params } }] : [];
    }),
    wires: wires.map((w) => ({ ...w })),
    recognizes:
      nodes.some((n) => n.type === ENGINE) ||
      wires.some((w) => w.from === ENGINE || w.to === ENGINE),
  };
}
/** What stands between the microphone and the draft on a canvas. */
const between = ({ nodes, wires }: Graph) => ({
  nodes: nodes.flatMap(({ id, type, params }) =>
    type === ENGINE
      ? [{ id, type, params: {} }]
      : MIDDLE.has(type)
        ? [{ id, type, params: params as Record<string, Json> }]
        : [],
  ),
  wires: wires.filter((w) => w.out !== DRAFT),
});

/** What to save for the way on a canvas. `before` is the canvas of what is saved now. */
export function stepsOf(graph: Graph, before: Graph, base: Values, see: See): Json {
  const way = between(graph);
  if (sameCanvas(way, between(before))) return base[STEPS] ?? null;
  if (sameCanvas(way, between(USUAL))) return null;
  const voices = voicesFor(
    way.nodes.flatMap(({ type, params }) =>
      voiceKind(type) && typeof params.who === "string" && params.who ? [params.who] : [],
    ),
    base,
    see,
  );
  return { ...way, ...(Object.keys(voices).length ? { voices } : {}) } as unknown as Json;
}

/** The cards that the microphone reaches and that lead on to the draft, or to a card that ends there. */
export function onTheWay({ nodes, wires }: Graph): ReadonlySet<string> {
  const reached = (from: readonly string[], ends: (w: Wire) => readonly [string, string]) => {
      const seen = new Set(from);
      for (const id of seen)
        for (const w of wires) {
          const [a, b] = ends(w);
          if (a === id) seen.add(b);
        }
      return seen;
    },
    after = reached(["mic"], (w) => [w.from, w.to]),
    before = reached(
      ["draft", ...nodes.filter((n) => DEFS.get(n.type)?.role === "sink").map((n) => n.id)],
      (w) => [w.to, w.from],
    );
  return new Set([...after].filter((id) => before.has(id)));
}

/** The steps that the computer that recognizes can run. Nothing until it told. */
export const running = (see: See) => see.get("voice.status")?.steps;
/** What a step does not do yet, as far as anyone knows. */
export function lacking(type: string, see: See) {
  if (isOwn(type)) return "עוד לא קורה באמת. ההכתבה ממשיכה כאילו הכרטיס לא כאן";
  const def = DEFS.get(type),
    steps = running(see),
    runs = steps ? steps.includes(type) : !def?.tool && !def?.role && !def?.speaks;
  return !MIDDLE.has(type) || runs
    ? undefined
    : "עוד לא עובד בהכתבה. היא ממשיכה כאילו הכרטיס לא כאן";
}

/** What cannot be saved like this. */
export function stepProblems(graph: Graph, values: Values, base: Values, see: See) {
  const way = onTheWay(graph),
    problems: Note[] = [];
  if (!way.has("draft"))
    problems.push({ node: "draft", text: "המילים לא מגיעות לכאן. צריך לחבר כרטיס שמוציא טקסט" });
  if (between(graph).nodes.length > MOST)
    problems.push({ text: `אפשר לשים באמצע עד ${MOST} כרטיסים` });
  if (values[STEPS] === base[STEPS]) return problems;
  if (values[STEPS] !== null && running(see) === null)
    problems.push({
      text: `הדרך הזאת צריכה גרסה חדשה יותר של T3 Code ${see.at}, אז אי אפשר לשמור אותה עדיין`,
    });
  if (savedSteps(base)?.nodes.some((n) => n.type !== ENGINE && !MIDDLE.has(n.type)))
    problems.push({
      text: "יש בדרך השמורה כרטיס מגרסה חדשה יותר. כדי לא לאבד אותו צריך לעדכן את האפליקציה הזאת",
    });
  return problems;
}

/** What each card on the way is missing, so that dictation goes on without it. */
export function stepWarnings(graph: Graph, values: Values, base: Values, see: See) {
  const way = onTheWay(graph),
    out: Note[] = [],
    { failures = [] } = see.get("voice.status") ?? {};
  for (const node of graph.nodes) {
    const def = MIDDLE.get(node.type),
      { params } = node;
    if (!def || !way.has(node.id) || lacking(node.type, see) !== undefined) continue;
    const warn = (text: string) => out.push({ node: node.id, text }),
      loose = def.inputs.filter((p) => !graph.wires.some((w) => w.to === node.id && w.in === p.id)),
      kind = voiceKind(node.type),
      // It tells how the saved way went, not the one that is being drawn.
      failed = values[STEPS] === base[STEPS] && failures.find((f) => f.id === node.id);
    if (loose.length)
      warn(
        `חסר חיבור: ${loose.map((p) => portName(p, params)).join(", ")}. עד אז ההכתבה מדלגת עליו`,
      );
    else if (kind && params.who && !voicesOf(see, kind).some(([id]) => id === params.who))
      warn("הקול שנבחר כבר לא שמור, אז ההכתבה מדלגת עליו");
    else if (needsVoice(node.type) && !params.who)
      warn(
        kind === "word"
          ? "עוד לא נבחרה מילה, אז ההכתבה מדלגת עליו"
          : "עוד לא נבחר קול, אז ההכתבה מדלגת עליו",
      );
    else if (node.type === "rewrite" && !String(params.ask ?? "").trim())
      warn("לא כתוב מה לעשות, אז הטקסט עובר כמו שהוא");
    else if (failed)
      warn(
        failed.downloading
          ? "המודל שלו יורד עכשיו. עד שזה מוכן ההכתבה מדלגת עליו"
          : "לא הצליח לעבוד, אז ההכתבה מדלגת עליו",
      );
  }
  return out;
}

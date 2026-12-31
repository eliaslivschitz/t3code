import type { Json } from "@t3tools/client-runtime/studio/protocol";
import { deviceDictationSteps } from "@t3tools/client-runtime/voice-input/drawn-steps";
import {
  REHEARING,
  REHEARING_CARD as AGAIN,
  rehearingOf,
} from "@t3tools/client-runtime/voice-input/rehearing";
import type { SpeechSteps } from "@t3tools/contracts/speechSteps";
import { PORTABLE } from "@t3tools/sound-studio/chain";
import { sameCanvas } from "../bind.ts";
import {
  defaults,
  freshId,
  portName,
  ROW,
  wiresOf,
  type BoardNode,
  type Graph,
  type Wire,
} from "../board.ts";
import type { Note, Values } from "../pipe.ts";
import { DEFS } from "../registry.ts";
import type { See } from "../see.ts";
import { shapeForDevice } from "../steps.ts";
import { DRAFT, isOwn, MIDDLE, needsVoice, voiceKind } from "./dictation-cards.ts";
import { savedSteps, STEPS, voicesFor, voicesOf } from "./dictation-voices.ts";
import { onDevice, unavailableRoute } from "./dictation-way.ts";

const ENGINE = "engine";
/** A computer pipeline with just its selected recognition node. */
export const COMPUTER_STEPS: SpeechSteps = {
  nodes: [{ id: ENGINE, type: ENGINE, params: {} }],
  wires: wiresOf(["mic > engine > draft"]),
};
const MOST = 40;
const END = "draft";
/** What a new card for rewriting asks, so that it works before anyone writes something in it. */
export const TIDY = "לסדר את מה שנאמר לטקסט כתוב וקצר, בלי חזרות ובלי מילות גמגום. לא להוסיף כלום.";

const savedDraft = (values: Values) =>
  savedSteps(values)?.nodes.find((n) => n.type === END)?.params ?? {};
/** The words wait for the end, and enter the draft together. */
export const entersOnce = (values: Values) => savedDraft(values).enter === "once";
/** What the card that hears the words again was left at, or undefined where it is not there. */
export function savedRehearing(values: Values) {
  const { again, around, wait } = savedDraft(values);
  return again === REHEARING.again
    ? { around: around ?? REHEARING.around, wait: wait ?? REHEARING.wait }
    : undefined;
}
/** The wire that brings the words, past the cleanup that only the message box does. */
export const intoDraft = ({ wires }: Graph) => {
  const last = wires.find((w) => w.to === END && w.out !== DRAFT);
  return last?.from === "cleanup" ? wires.find((w) => w.to === "cleanup") : last;
};

/** Cleanup runs in the composer after the shared transcription steps. */
export function attachCleanup(graph: Graph) {
  if (graph.wires.some((w) => w.from === "cleanup" || w.to === "cleanup")) return;
  const wire = intoDraft(graph);
  if (!wire) return;
  graph.wires = graph.wires.map((w) => (w === wire ? { ...w, to: "cleanup" } : w));
  graph.wires.push({ from: "cleanup", out: "out", to: END, in: "in" });
}
/** The card that replaces the words right before they enter. */
export const lastRewrite = (graph: Graph) =>
  graph.nodes.find((n) => n.type === "rewrite" && n.id === intoDraft(graph)?.from);
/** Follows the choice of how the words enter: processing them at the end is a card of its own. */
export function enter(graph: Graph, draft: BoardNode) {
  const last = lastRewrite(graph),
    wire = intoDraft(graph);
  if (draft.params.enter === "redo" && !last && wire) {
    const id = freshId(),
      { x, y } = graph.nodes.find((n) => n.id === wire.to) ?? draft;
    for (const n of graph.nodes) if (n.y >= y) n.y += ROW;
    const params = { ...defaults(MIDDLE.get("rewrite")!), ask: TIDY };
    graph.nodes.push({ id, type: "rewrite", x, y, params });
    graph.wires = [
      ...graph.wires.filter((w) => w !== wire),
      { ...wire, to: id, in: "in" },
      { from: id, out: "out", to: wire.to, in: wire.in },
    ];
  } else if (draft.params.enter === "live" && last && wire) {
    const before = graph.wires.find((w) => w.to === last.id);
    graph.nodes = graph.nodes.filter((n) => n !== last);
    if (draft.y >= last.y + ROW) for (const n of graph.nodes) if (n.y > last.y) n.y -= ROW;
    graph.wires = [
      ...graph.wires.filter((w) => w.from !== last.id && w.to !== last.id),
      ...(before ? [{ ...before, to: wire.to, in: wire.in }] : []),
    ];
  }
}
/** Shows on the draft what the cards before it do. */
export function showEnter(graph: Graph) {
  const draft = graph.nodes.find((n) => n.id === END);
  if (draft && draft.params.enter !== "once")
    draft.params = { ...draft.params, enter: lastRewrite(graph) ? "redo" : "live" };
}

/** Draw, test, and compare the same explicit route that receives microphone frames. */
export const effectiveSteps = (values: Values, see: See) =>
  onDevice(see) ? deviceDictationSteps(savedSteps(values)) : (savedSteps(values) ?? COMPUTER_STEPS);

export function drawn(values: Values, see: See): Graph & { readonly recognizes: boolean } {
  const { nodes, wires } = effectiveSteps(values, see);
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
/** What stands between the microphone and the draft on a canvas, and what the draft adds to it. */
const between = ({ nodes, wires }: Graph) => {
  const again = nodes.find((n) => n.type === AGAIN)?.params,
    draft = (params: BoardNode["params"]) =>
      ({
        ...(params.enter === "once" && { enter: "once" }),
        ...(again && { again: REHEARING.again, around: again.around, wait: again.wait }),
      }) as Record<string, Json>;
  return {
    nodes: nodes.flatMap(({ id, type, params }) => {
      const kept =
        type === ENGINE
          ? {}
          : type === END
            ? draft(params)
            : MIDDLE.has(type)
              ? (params as Record<string, Json>)
              : undefined;
      return kept && (type !== END || Object.keys(kept).length) ? [{ id, type, params: kept }] : [];
    }),
    wires: wires
      .filter((w) => w.out !== DRAFT && w.from !== "cleanup")
      .map((w) => (w.to === "cleanup" ? { ...w, to: END } : w)),
  };
};
/** Whether the words of this way are heard again, by what stands before the draft. */
export const rehears = (graph: Graph) => rehearingOf(between(graph)) !== undefined;

/** What to save for the way on a canvas. `before` is the canvas of what is saved now. */
export function stepsOf(graph: Graph, before: Graph, base: Values, see: See): Json {
  const way = between(graph);
  const missingRecording = way.nodes.some(
    ({ type, params }) =>
      needsVoice(type) &&
      typeof params.who === "string" &&
      !savedSteps(base)?.voices?.[params.who] &&
      see.recorded.some((voice) => voice.id === params.who),
  );
  const changedEngine = graph.nodes.some(
    ({ type, params }) => type === ENGINE && params.speechEngine !== base.speechEngine,
  );
  if (!changedEngine && !missingRecording && sameCanvas(way, between(before)))
    return base[STEPS] ?? null;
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

/** A device that runs the cards does it with the code of this same page. */
const ON_DEVICE: readonly string[] = [...PORTABLE, "rewrite", "other-voices"];
/** The steps that the computer that recognizes can run. Nothing until it told. */
export const running = (see: See) => see.get("voice.status")?.steps;
/** What a step does not do yet, as far as anyone knows. */
export function lacking(type: string, see: See) {
  if (type === "other-voices") return undefined;
  if (isOwn(type)) return "עוד לא קורה באמת. ההכתבה ממשיכה כאילו הכרטיס לא כאן";
  const def = DEFS.get(type),
    steps = onDevice(see) ? ON_DEVICE : running(see),
    runs = steps ? steps.includes(type) : !def?.tool && !def?.role && !def?.speaks;
  return !MIDDLE.has(type) || runs
    ? undefined
    : "עוד לא עובד בהכתבה. היא ממשיכה כאילו הכרטיס לא כאן";
}

/** Why Hex does not hear the words of this way again, or undefined when it does. */
export function unheard(graph: Graph, values: Values, see: See) {
  if (!rehears(graph))
    return onTheWay(graph).has(ENGINE)
      ? "התמלול כבר קורה במחשב, אז אין מה לתקן אחריו"
      : "עובד רק כשהמילים עוברות לטיוטה ישר מ־Zipformer או מ־Whisper";
  const device = onDevice(see);
  if (device) return device.hex === false ? "אין עכשיו מחשב מחובר עם Hex" : undefined;
  if (running(see)?.includes(AGAIN) === false) return `צריך גרסה חדשה יותר של T3 Code ${see.at}`;
  return values.speechEngine === "hex" ? undefined : `מנוע התמלול ${see.at} הוא לא Hex`;
}

const checksVoice = (graph: Graph) =>
  graph.nodes.some(
    (n) => n.type === "voiceprint" && (n.params.verify === true || n.params.continuous === true),
  );

/** What cannot be saved like this. */
export function stepProblems(graph: Graph, values: Values, base: Values, see: See) {
  const way = onTheWay(graph),
    problems: Note[] = [];
  const unavailable = unavailableRoute(see);
  if (unavailable) problems.push({ node: "mic", text: unavailable });
  if (checksVoice(graph)) {
    const voices = voicesOf(see, "person");
    const checks = graph.nodes.filter((n) => needsVoice(n.type) && voiceKind(n.type) === "person");
    const who = checks[0]?.params.who;
    if (!who || !voices.some(([id]) => id === who) || checks.some((n) => n.params.who !== who))
      problems.push({
        ...(checks[0] ? { node: checks[0].id } : {}),
        text: voices.length
          ? "בחרו קול שמור בצומת אחד ולחצו על ״החל על כל צומתי הקול״."
          : "אין כאן קול שמור. ודאו שהקלטת ״אני״ זמינה באולפן הקול במכשיר הזה.",
      });
    if (
      checks.some((n) => !way.has(n.id)) ||
      graph.nodes.some(
        (n) =>
          way.has(n.id) &&
          MIDDLE.get(n.type)?.inputs.some(
            (p) => !graph.wires.some((w) => w.to === n.id && w.in === p.id),
          ),
      )
    )
      problems.push({ text: "חסר חיבור בדרך לאימות הקול." });
  }
  if (
    graph.nodes.some((n) => n.type === "cleanup") &&
    (!way.has("cleanup") ||
      !graph.wires.some((w) => w.from === "cleanup" && w.to === END) ||
      graph.wires.some((w) => w.from === "cleanup" && w.to !== END))
  )
    problems.push({ node: "cleanup", text: "את ניקוי התמלול מחברים ישירות לפני הטיוטה" });
  if (!way.has("draft"))
    problems.push({ node: "draft", text: "המילים לא מגיעות לכאן. צריך לחבר כרטיס שמוציא טקסט" });
  if (onDevice(see) && !problems.length) {
    const steps = effectiveSteps(values, see);
    if (graph.nodes.some((node) => node.type === "engine"))
      problems.push({
        node: "engine",
        text: "צריך לבחור נוד תמלול מקומי או לעבור למחשב בהגדרות הקול.",
      });
    else if (
      steps.nodes.some(
        (n) => n.type === "voiceprint" || n.type === "keyword" || n.type === "isolate",
      )
    ) {
      const [problem] = shapeForDevice(steps).problems;
      if (problem) problems.push({ node: problem.id, text: problem.message });
    }
  }
  if (between(graph).nodes.length > MOST)
    problems.push({ text: `אפשר לשים באמצע עד ${MOST} כרטיסים` });
  if (values[STEPS] === base[STEPS]) return problems;
  if (!onDevice(see) && values[STEPS] !== null && running(see) === null)
    problems.push({
      text: `הדרך הזאת צריכה גרסה חדשה יותר של T3 Code ${see.at}, אז אי אפשר לשמור אותה עדיין`,
    });
  if (savedSteps(base)?.nodes.some((n) => ![ENGINE, END].includes(n.type) && !MIDDLE.has(n.type)))
    problems.push({
      text: "יש בדרך השמורה כרטיס מגרסה חדשה יותר. כדי לא לאבד אותו צריך לעדכן את האפליקציה הזאת",
    });
  return problems;
}

/** What each card on the way is missing, so that dictation goes on without it. */
export function stepWarnings(graph: Graph, values: Values, base: Values, see: See) {
  const way = onTheWay(graph),
    out: Note[] = [],
    { failures } = onDevice(see) ?? see.get("voice.status") ?? { failures: [] };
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
    else if (failed && checksVoice(graph))
      warn(
        failed.downloading
          ? "המודל יורד. מחכים לו לפני ההכתבה"
          : "ההכתבה נעצרה כי לא ניתן לאמת את הקול",
      );
    else if (failed)
      warn(
        failed.downloading
          ? "המודל שלו יורד עכשיו. עד שזה מוכן ההכתבה מדלגת עליו"
          : "לא הצליח לעבוד, אז ההכתבה מדלגת עליו",
      );
  }
  return out;
}

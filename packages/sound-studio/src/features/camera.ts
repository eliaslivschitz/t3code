import {
  builtInPipeline,
  createPipeline,
  type CameraAiPipeline,
} from "@t3tools/client-runtime/camera/pipelines";
import type { Json } from "@t3tools/client-runtime/studio/protocol";
import { freshId, kitOf, type Graph } from "../board.ts";
import type { Docs, Note, Pipe, PipeDesk, Values } from "../pipe.ts";
import type { See } from "../see.ts";
import {
  briefly,
  drawLive,
  effectName,
  isLive,
  LIVE,
  liveNotes,
  planOf,
  readLive,
  samePipeline,
  saysLive,
  settleLive,
  WAY,
  type General,
} from "./camera-live.ts";
import { openCamera, TAKES } from "./camera-runs.ts";
import {
  arrange,
  at,
  CONTENT,
  drawSteps,
  readSteps,
  saysStep,
  START,
  stepNotes,
  STEP_PATHS,
  stepProblems,
  summary,
  withSteps,
  WORDS,
  type Step,
} from "./camera-steps.ts";

const PIPELINES = "camera.pipelines",
  PHONE_PATHS = [
    PIPELINES,
    // Read only here: what a step without a value of its own follows, and who gets the next video.
    "camera.general",
    "camera.receiver",
    "camera.clipTap",
    "camera.deleteAfterUpload",
    "camera.autoDownload",
  ];
/** The phone keeps its own names for the pipelines that it comes with. */
const NAMES: Readonly<Record<string, string>> = {
  "builtin-portrait": "רקע מטושטש",
  "builtin-depth": "עומק כמו בקולנוע",
  "builtin-night": "צילום בלילה",
  "builtin-creator": "פילם וספירת פנים",
  "builtin-scout": "מתאר מה רואים",
  "builtin-director": "במאי עם קול",
};

/** Only the phone that films has pipelines. On another device the canvas starts at the upload. */
const onPhone = (values: Values) => PIPELINES in values,
  pipelinesIn = (values: Values) =>
    (values[PIPELINES] ?? []) as unknown as readonly CameraAiPipeline[],
  nameOf = (p: CameraAiPipeline) => NAMES[p.id] ?? p.name;
/** The saved pipeline, or the beginning of a new one. */
function pipelineOf(values: Values, doc: string): CameraAiPipeline {
  const all = pipelinesIn(values),
    saved = all.find((p) => p.id === doc);
  if (saved) return saved;
  let number = 1;
  while (all.some((p) => p.name === `פייפליין ${number}`)) number++;
  return { ...createPipeline([]), id: doc, name: `פייפליין ${number}` };
}
const planFor = (values: Values, see: See, doc: string) =>
  planOf(pipelineOf(values, doc), values["camera.general"] as General, see.get("phone.models"));

function draw(values: Values, live: CameraAiPipeline | undefined): Graph {
  const { nodes, wires } = live ? drawLive(live) : { nodes: [], wires: [] },
    graph: Graph = {
      nodes: [
        {
          id: START.type,
          type: START.type,
          x: 0,
          y: 0,
          params: { name: live && !builtInPipeline(live.id) ? live.name : null },
        },
        ...nodes,
        ...drawSteps(values, live !== undefined),
      ],
      wires,
    };
  arrange(graph);
  return graph;
}

const DOCS: Docs = {
  title: "הפייפליינים בטלפון הזה",
  list: (_see, base) =>
    base &&
    (onPhone(base)
      ? pipelinesIn(base).map((p) => {
          const original = builtInPipeline(p.id);
          return {
            id: p.id,
            title: nameOf(p),
            note: `${briefly(p)}${original && !samePipeline(p, original) ? " · שונה" : ""}`,
          };
        })
      : null),
  first: (values) => pipelinesIn(values)[0]?.id,
  newId: () => `custom-${freshId()}`,
  has: (values, id) => !onPhone(values) || pipelinesIn(values).some((p) => p.id === id),
  without: (values, id) =>
    onPhone(values) && !builtInPipeline(id)
      ? {
          ...values,
          [PIPELINES]: pipelinesIn(values).filter((p) => p.id !== id) as unknown as Json,
        }
      : undefined,
  starts: [
    {
      title: "פייפליין חדש",
      note: "המצלמה והתמונה, ומוסיפים שלבים ביניהן",
      graph: (_see, values) => draw(values, pipelineOf(values, "")),
    },
  ],
};

const PRESETS: readonly (readonly [title: string, note: string, steps: readonly Step[]])[] = [
  ["רק תמלול", "טקסט ושם לכל סרטון, בלי לגעת בסרטון עצמו", ["transcribe"]],
  [
    "מוכן לפרסום",
    "בלי שקט בהתחלה ובסוף, קול נקי וכתוביות",
    ["transcribe", "silence", "sound", "captions"],
  ],
  [
    "עריכה עם סוכן",
    "אותו דבר, ואז סוכן ממשיך לערוך כל סרטון שמגיע",
    ["transcribe", "silence", "sound", "captions", "agent"],
  ],
];

export const camera: Pipe = {
  id: "camera",
  title: "מצלמה ותוכן",
  note: "מהתמונה בטלפון ועד הסרטון הערוך",
  icon: "camera",
  about:
    "הדרך של כל סרטון: מה קורה לתמונה בזמן הצילום, איך הסרטון מגיע למחשב, ומה המחשב עושה איתו לבד. מה שמשתנה כאן חל על הסרטונים הבאים, לא על מה שכבר הגיע.",
  sources: (_doc, server) => [
    { from: "settings", paths: STEP_PATHS },
    ...(server.has("phone") ? [{ from: "phone" as const, paths: PHONE_PATHS }] : []),
  ],
  topics: ["envs", "models", "phone.models"],
  docs: DOCS,
  offers: (def, desk) => !isLive(def.type) || desk.server.has("phone"),
  kit: () =>
    kitOf({
      groups: [
        ["start", "איפה זה מתחיל"],
        ["live", "בזמן הצילום"],
        ["out", "לאן זה יוצא בטלפון"],
        ["take", "הדרך למחשב"],
        ["edit", "מה המחשב עושה לבד"],
        ["after", "אחרי העריכה"],
      ],
      nodes: [START, ...LIVE, ...CONTENT],
      kinds: {
        [WAY]: { name: "הסרטון", color: "--audio" },
        video: { name: "התמונה", color: "--speakers" },
        filter: { name: "תמונה עם פילטר", color: "--gate" },
        mask: { name: "אפקט", color: "--gate" },
        audio: { name: "קול", color: "--events" },
        text: { name: "טקסט", color: "--text" },
        meta: { name: "מה שזוהה", color: "--events" },
        [WORDS]: { name: "מילים", color: "--text" },
      },
    }),
  toGraph: (values, _see, doc) =>
    draw(values, onPhone(values) ? pipelineOf(values, doc) : undefined),
  fromGraph(graph, base, see, doc) {
    const values = readSteps(graph, base),
      problems: Note[] = [...stepProblems(graph, base)],
      warnings: Note[] = [];
    if (onPhone(base)) {
      const all = pipelinesIn(base),
        was = pipelineOf(base, doc),
        typed = graph.nodes.find((n) => n.type === START.type)?.params.name ?? was.name,
        // A built-in pipeline keeps its name, whatever canvas was put in its place.
        name = builtInPipeline(doc) || typed === was.name ? was.name : String(typed).trim(),
        next = readLive(graph, was, name),
        saved = all.some((p) => p.id === doc);
      if (!name && name !== was.name)
        problems.push({ text: "צריך לתת שם לפייפליין", node: START.type });
      if (next !== was || !saved)
        values[PIPELINES] = (saved
          ? all.map((p) => (p.id === doc ? next : p))
          : [...all, next]) as unknown as Json;
      const models = see.get("phone.models");
      warnings.push(...liveNotes(next, planFor(values, see, doc), models));
    }
    return { values, problems, warnings: [...warnings, ...stepNotes(values, see)] };
  },
  settle: settleLive,
  arrange,
  says(node, see, desk) {
    const { values } = desk.reading;
    if (!onPhone(values))
      return node.type === START.type ? "החלק הזה נערך בטלפון עצמו" : saysStep(node, see);
    const plan = planFor(values, see, desk.doc);
    if (isLive(node.type)) return saysLive(node, plan, values["camera.general"] as General);
    if (node.type === START.type) return nameOf(pipelineOf(values, desk.doc));
    if (node.type === "record") {
      const effect = effectName(plan);
      return effect ? `נשמר עם האפקט: ${effect}` : "נשמר כמו שצולם";
    }
    return saysStep(node, see);
  },
  below: (node, desk) =>
    node.type === START.type && desk.server.has("phone") ? openCamera(desk) : undefined,
  headline: summary,
  presets(desk: PipeDesk) {
    const { base, doc } = desk,
      original = builtInPipeline(doc),
      now = base && onPhone(base) ? pipelineOf(desk.reading.values, doc) : undefined;
    return [
      ...(original && now && !samePipeline(original, now)
        ? [
            {
              title: "הצורה המקורית",
              note: `מחזיר את "${nameOf(original)}" למה שהיה. מה שקורה במחשב נשאר`,
              graph: () => {
                const { nodes, wires } = drawLive(original),
                  { graph } = desk.board,
                  rest = structuredClone(graph.nodes.filter((n) => !isLive(n.type)));
                return { nodes: [...rest, ...nodes], wires };
              },
            },
          ]
        : []),
      ...PRESETS.map(([title, note, steps]) => ({
        title,
        note,
        graph: () => withSteps(structuredClone(desk.board.graph), steps),
      })),
    ];
  },
  tabs: [TAKES],
  main: { label: "הסרטונים", icon: "play", run: (desk) => desk.openTab(TAKES.id) },
  starts: (_values, changes) => changes.some((c) => c.path === at("agent") && c.next !== null),
};

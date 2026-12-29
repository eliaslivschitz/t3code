import {
  BUILT_IN_PIPELINES,
  builtInPipeline,
  createPipeline,
  pipelineTitle,
  type CameraAiPipeline,
} from "@t3tools/client-runtime/camera/pipelines";
import type { Json } from "@t3tools/client-runtime/studio/protocol";
import { button } from "../dom.ts";
import { COLUMN, freshId, kitOf, type Graph } from "../board.ts";
import type { PipeEdit } from "../pipe-edit.ts";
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
} from "./camera-live.ts";
import { openCamera, TAKES } from "./camera-runs.ts";
import { picturesOf, saysView, VIEW, withViews } from "./camera-look.ts";
import {
  AGENT_PATHS,
  arrange,
  CONTENT,
  drawSteps,
  readSteps,
  saysStep,
  START,
  stepNotes,
  STEP_PATHS,
  stepProblems,
  summary,
  WAYS,
  withSteps,
  WORDS,
} from "./camera-steps.ts";

const canPreview = (desk: PipeDesk) =>
  desk.server.has("camera.live") && desk.offers(VIEW) && !!desk.board.node("camera_video");

function togglePreview(desk: PipeDesk) {
  if (desk.pictures?.showing) desk.pictures.pause(true);
  else {
    const next = withViews(structuredClone(desk.board.graph));
    const added = next.nodes.filter((n) => !desk.board.node(n.id));
    if (added.length === 2) {
      // Compare the two new pictures side by side, keeping the existing layout above them.
      const sources = next.wires
        .filter((w) => added.some((n) => n.id === w.to))
        .map((w) => desk.board.node(w.from)!);
      const y = Math.max(...sources.map((n) => n.y + desk.shell.canvas.height(n.id))) + 72;
      const center = sources.reduce((sum, n) => sum + n.x, 0) / sources.length;
      added.forEach((n, i) => {
        n.x = Math.round(center + (0.5 - i) * COLUMN);
        n.y = y;
      });
      desk.load(next);
      const gap = Math.max(...added.map((n) => desk.shell.canvas.height(n.id))) + 72;
      desk.board.change((graph) => {
        for (const n of graph.nodes)
          if (n.y >= y && !added.some((view) => view.id === n.id)) n.y += gap;
      }, false);
    } else if (added.length) desk.shell.load(next);
    desk.pictures?.pause(false);
    const { nodes, wires } = desk.board.graph;
    const focus = new Set(nodes.filter((n) => n.type === VIEW.type).map((n) => n.id));
    for (const wire of wires)
      if (focus.has(wire.to) && desk.board.node(wire.to)?.type === VIEW.type) focus.add(wire.from);
    desk.shell.canvas.fit(nodes.filter((n) => focus.has(n.id)));
  }
  void desk.shell.close();
  desk.shell.tick();
}

function previewToggle(desk: PipeDesk, inline = false) {
  const el = button(
    "תצוגה לפני ואחרי",
    "play",
    () => {
      togglePreview(desk);
      update();
    },
    { class: inline ? "sample" : "b main", "data-act": "" },
  );
  const update = () => {
    const live = desk.pictures?.showing === true;
    const label = live ? "עצירת התצוגה" : "תצוגה לפני ואחרי";
    if (el.textContent !== label) el.textContent = label;
    el.disabled = !canPreview(desk);
  };
  return { el, update };
}

const PIPELINES = "camera.pipelines",
  PHONE_PATHS = [
    PIPELINES,
    // Read only here: who gets the next video.
    "camera.receiver",
    "camera.clipTap",
    "camera.deleteAfterUpload",
    "camera.autoDownload",
  ];

/** An older computer keeps no pipelines. From there the canvas starts at the upload. */
const hasPipelines = (values: Values) => PIPELINES in values,
  onPhone = (values: Values) => "camera.clipTap" in values,
  pipelinesIn = (values: Values) =>
    (values[PIPELINES] ?? []) as unknown as readonly CameraAiPipeline[];
/** The saved pipeline, or the beginning of a new one. */
function pipelineOf(values: Values, doc: string): CameraAiPipeline {
  const all = pipelinesIn(values),
    saved = all.find((p) => p.id === doc);
  if (saved) return saved;
  let number = 1;
  while (all.some((p) => p.name === `פייפליין ${number}`)) number++;
  return { ...createPipeline([]), id: doc, name: `פייפליין ${number}` };
}
/** A pipeline that the camera comes with, as a new one of the owner. */
function copyOf(values: Values, original: CameraAiPipeline): CameraAiPipeline {
  const name = `${pipelineTitle(original)}, שלי`,
    taken = (own: string) => pipelinesIn(values).some((p) => p.name === own);
  let number = 1;
  while (taken(number > 1 ? `${name} ${number}` : name)) number++;
  return { ...original, id: "", name: number > 1 ? `${name} ${number}` : name };
}
const planFor = (values: Values, see: See, doc: string) =>
  planOf(pipelineOf(values, doc), see.get("phone.models"));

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
        ...drawSteps(values, onPhone(values)),
      ],
      wires,
    };
  arrange(graph);
  return graph;
}

const DOCS: Docs = {
  title: "הפייפליינים של המצלמה",
  list: (_see, base) =>
    base &&
    (hasPipelines(base)
      ? pipelinesIn(base).map((p) => {
          const original = builtInPipeline(p.id);
          return {
            id: p.id,
            title: pipelineTitle(p),
            note: `${briefly(p)}${original && !samePipeline(p, original) ? " · שונה" : ""}`,
          };
        })
      : null),
  first: (values) => pipelinesIn(values)[0]?.id,
  newId: () => `custom-${freshId()}`,
  has: (values, id) => !hasPipelines(values) || pipelinesIn(values).some((p) => p.id === id),
  without: (values, id) =>
    hasPipelines(values) && !builtInPipeline(id)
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
    ...BUILT_IN_PIPELINES.map((original) => ({
      title: `עותק של "${pipelineTitle(original)}"`,
      note: briefly(original),
      graph: (_see: See, values: Values, extras: boolean) => {
        const graph = draw(values, copyOf(values, original));
        // A pipeline that leaves the picture as it is has no before and after.
        return extras && effectName(planOf(original, undefined)) ? withViews(graph) : graph;
      },
    })),
  ],
};

export const camera: Pipe = {
  id: "camera",
  title: "מצלמה ותוכן",
  note: "מהתמונה בטלפון ועד הפוסט",
  icon: "camera",
  code: "apps/server/src/cameraTakes, packages/client-runtime/src/camera, apps/mobile/src/features/camera",
  about:
    "הדרך של כל סרטון: מה קורה לתמונה בזמן הצילום, איך הסרטון מגיע למחשב, ומה המחשב עושה איתו לבד. מה שמשתנה כאן חל על הסרטונים הבאים, לא על מה שכבר הגיע.",
  sources: (_doc, server) => [
    { from: "settings", paths: STEP_PATHS },
    // The phone that films works on its own copy. Any other device works on the one of the computer.
    ...(server.has("phone")
      ? [{ from: "phone" as const, paths: PHONE_PATHS }]
      : server.has("canvases")
        ? [{ from: "canvases" as const, paths: [PIPELINES] }]
        : []),
  ],
  topics: ["models", "phone.models"],
  docs: DOCS,
  offers: (def, desk) => !isLive(def.type) || hasPipelines(desk.reading.values),
  kit: () =>
    kitOf({
      groups: [
        ["start", "איפה זה מתחיל"],
        ["live", "בזמן הצילום"],
        ["out", "לאן זה יוצא בטלפון"],
        ["take", "הדרך למחשב"],
        ["edit", "מה המחשב עושה לבד"],
        ["after", "אחרי העריכה"],
        ["post", "הפרסום"],
      ],
      nodes: [START, ...LIVE, VIEW, ...CONTENT],
      kinds: {
        [WAY]: { name: "סרטון", color: "--audio" },
        video: { name: "תמונה", color: "--speakers" },
        filter: { name: "תמונה עם פילטר", color: "--gate" },
        mask: { name: "אפקט", color: "--gate" },
        still: { name: "תמונה מוגדלת", color: "--speakers" },
        audio: { name: "קול", color: "--events" },
        text: { name: "טקסט", color: "--text" },
        meta: { name: "מה שזוהה", color: "--events" },
        [WORDS]: { name: "מילים", color: "--text" },
      },
    }),
  toGraph: (values, _see, doc) =>
    draw(values, hasPipelines(values) ? pipelineOf(values, doc) : undefined),
  fromGraph(graph, base, see, doc) {
    const values = readSteps(graph, base),
      problems: Note[] = [...stepProblems(graph, base)],
      warnings: Note[] = [];
    if (hasPipelines(base)) {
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
    if (!hasPipelines(values))
      return node.type === START.type ? "החלק הזה נערך בטלפון עצמו" : saysStep(node, see);
    const plan = planFor(values, see, desk.doc);
    if (node.type === VIEW.type) return saysView(desk.board.graph, node.id, plan);
    if (isLive(node.type)) return saysLive(node, plan);
    if (node.type === START.type) return pipelineTitle(pipelineOf(values, desk.doc));
    if (node.type === "upload") {
      // Where the videos go, when there is more than one computer that they could go to.
      const to = see.nameOf(values["camera.receiver"] as string | null | undefined);
      return [saysStep(node, see), to && `אל ${to}`].filter(Boolean).join(", ");
    }
    if (node.type === "record") {
      const effect = effectName(plan);
      return effect ? `נשמר עם האפקט: ${effect}` : "נשמר כמו שצולם";
    }
    return saysStep(node, see);
  },
  pictures: (server) =>
    picturesOf(server, ({ base, reading, doc }) =>
      base && hasPipelines(base) ? pipelineOf(reading.values, doc) : undefined,
    ),
  below: (node, desk) =>
    node.type === START.type && desk.server.has("phone") ? openCamera(desk) : undefined,
  headline: summary,
  presets(desk: PipeEdit) {
    const { base, doc } = desk,
      original = builtInPipeline(doc),
      now = base && hasPipelines(base) ? pipelineOf(desk.reading.values, doc) : undefined;
    return [
      ...(original && now && !samePipeline(original, now)
        ? [
            {
              operation: "restore" as const,
              title: "הצורה המקורית",
              note: `מחזיר את "${pipelineTitle(original)}" למה שהיה. מה שקורה במחשב נשאר`,
              graph: () => {
                const next = drawLive(original),
                  { graph } = desk.board,
                  rest = structuredClone(graph.nodes.filter((n) => !isLive(n.type)));
                return { nodes: [...rest, ...next.nodes], wires: next.wires };
              },
            },
          ]
        : []),
      ...(now && desk.offers(VIEW)
        ? [
            {
              operation: "append" as const,
              title: "תצוגה לפני ואחרי",
              note: "רואים כאן את התמונה של המצלמה, כמו שהיא ואחרי מה שמשנה אותה. הסרטונים לא משתנים",
              graph: () => withViews(structuredClone(desk.board.graph)),
            },
          ]
        : []),
      ...WAYS.map((way) => ({
        title: way.title,
        note: way.note,
        graph: () => withSteps(structuredClone(desk.board.graph), way),
      })),
    ];
  },
  cardAction: (id, desk) =>
    id === "camera_video" && desk.server.has("camera.live") && desk.offers(VIEW)
      ? previewToggle(desk, true)
      : undefined,
  tabs: [
    {
      id: "preview",
      title: "תצוגה",
      open: (desk) => previewToggle(desk),
    },
    TAKES,
  ],
  main: {
    draft: true,
    label: "תצוגה וסרטונים",
    icon: "play",
    stopping: (desk) => !!desk.pictures?.showing && canPreview(desk),
    run: (desk) => (canPreview(desk) ? togglePreview(desk) : desk.openTab(TAKES.id)),
  },
  starts: (_values, changes) =>
    changes.some((c) => AGENT_PATHS.includes(c.path) && c.next !== null),
};

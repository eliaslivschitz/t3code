import {
  addNode,
  builtInPipeline,
  CAMERA_AI_DEFAULTS,
  compilePipelines,
  joinsItself,
  maskEffectsFor,
  NODE_SPECS,
  NODE_TYPES,
  wireStream,
  type CameraAiEffect,
  type CameraAiPipeline,
  type ComputeBackend,
  type PipelineNode,
  type PipelineNodeType,
  type PipelinePlan,
  type PipelineWire,
  type SkipReason,
  type StreamKind,
  type VisionModelId,
} from "@t3tools/client-runtime/camera/pipelines";
import { equalJson } from "@t3tools/client-runtime/studio/changes";
import type { Json, StudioPhoneModel } from "@t3tools/client-runtime/studio/protocol";
import { bind, readFrom, shownOn, type Bind } from "../bind.ts";
import {
  COLUMN,
  type BoardNode,
  type Field,
  type Graph,
  type NodeDef,
  type Options,
  type Params,
  type Port,
} from "../board.ts";
import { megabytes } from "../dom.ts";
import type { Note, Values } from "../pipe.ts";

/** The way of a video, from the camera to the finished edit. It follows from which cards there are. */
export const WAY = "way";
export const wayIn: Port = { id: WAY, kind: WAY, label: "הסרטון", fixed: true },
  wayOut: Port = { id: WAY, kind: WAY, label: "הסרטון" };

export const isLive = (type: string): type is PipelineNodeType => Object.hasOwn(NODE_SPECS, type);

const STREAMS: Readonly<Record<StreamKind, string>> = {
    video: "תמונה",
    filter: "פילטר",
    mask: "אפקט",
    still: "זום",
    audio: "קול",
    text: "טקסט",
    meta: "מה שזוהה",
  },
  BACKENDS: Readonly<Record<ComputeBackend, string>> = {
    npu: "שבב ה־AI, הכי מהיר",
    gpu: "המעבד הגרפי",
    cpu: "המעבד הרגיל, הכי איטי",
  },
  EFFECTS: Readonly<Record<CameraAiEffect, string>> = {
    none: "לא משנה את התמונה",
    night: "לילה",
    film: "פילם",
    edge: "קווים",
    own: "אפקט משלך",
    subjectBlur: "רקע מטושטש",
    subjectPop: "רק האדם בצבע",
    subjectStudio: "רקע של סטודיו",
    depthBokeh: "מה שרחוק מטושטש",
    depthSpotlight: "מה שרחוק חשוך",
    depthMap: "מפת מרחקים",
  },
  MODELS: Readonly<Record<VisionModelId, string>> = {
    selfie: "אדם",
    depth_v2: "עומק",
    depth_v3: "עומק, גרסה 3",
    face: "פנים",
  };
const pairs = <K extends string>(names: Readonly<Record<K, string>>, keys: readonly K[]): Options =>
  keys.map((key) => [key, names[key]] as const);

const USUAL = "הערך הרגיל",
  usual = { unset: USUAL } as const,
  amount = (id: string, label: string, value: number) => ({
    id,
    type: "range" as const,
    label,
    min: 0,
    max: 100,
    step: 5,
    unit: "%",
    value,
    ...usual,
  }),
  yesNo = (id: string, label: string, hint: string): Field => ({
    id,
    type: "select",
    label,
    hint,
    options: [
      ["yes", "כן"],
      ["no", "לא"],
    ],
    value: "yes",
    ...usual,
  }),
  answer = (hint: string): readonly Field[] => [
    {
      id: "prompt",
      type: "area",
      label: "מה לבקש",
      hint,
      placeholder: "תיאור של מה שרואים",
      value: "",
    },
    {
      id: "language",
      type: "select",
      label: "שפת התשובה",
      options: [
        ["he", "עברית"],
        ["en", "אנגלית"],
        ["auto", "לפי השאלה"],
      ],
      value: "he",
      ...usual,
    },
    {
      id: "length",
      type: "range",
      label: "אורך התשובה",
      min: 32,
      max: 512,
      step: 32,
      unit: "טוקנים",
      value: 160,
      ...usual,
    },
  ];

/** A card of the live half. Its wires and processors are the ones that the camera itself knows. */
function live(
  type: PipelineNodeType,
  { fields = [], ...def }: Pick<NodeDef, "title" | "hint" | "icon" | "main"> & Partial<NodeDef>,
): NodeDef {
  const { column, inputs, outputs, backends } = NODE_SPECS[type];
  return {
    ...def,
    type,
    group: column === 2 ? "out" : "live",
    single: true,
    power: "on",
    inputs: [
      ...(type === "camera_video" ? [wayIn] : []),
      ...inputs.map((kind) => ({
        id: kind,
        kind,
        label: type === "shader_effect" && kind === "mask" ? "אזור" : STREAMS[kind],
        ...(column === 2 && kind === "text" ? { many: true as const } : {}),
      })),
    ],
    outputs: [
      ...outputs.map((kind) => ({ id: kind, kind, label: STREAMS[kind] })),
      ...(type === "preview_out" ? [wayOut] : []),
    ],
    fields: [
      { id: "on", type: "toggle", label: "השלב פועל", value: true },
      ...fields,
      ...(backends.length > 1
        ? [
            {
              id: "backend",
              type: "select",
              label: "איפה זה רץ בטלפון",
              options: pairs(BACKENDS, backends),
              value: backends[0],
            } as const,
          ]
        : []),
    ],
  };
}
/** What a new effect begins with, so that it already shows something. */
const FIRST_EFFECT = `vec3 effect(vec2 uv) {
  vec3 c = camera(uv);
  float wave = 0.5 + 0.5 * sin(uv.y * 12.0 - time * 2.0);
  vec3 tint = mix(vec3(0.2, 0.7, 1.0), vec3(1.0, 0.4, 0.7), wave);
  return mix(c, c * tint * 1.6, strength);
}`,
  /** The same names as in `OwnEffect.kt` of the camera. */
  EFFECT_CODE = `GLSL ES 3.00. Define \`vec3 effect(vec2 uv)\`, which answers the colour (0 to 1) of each point of the picture; helper functions and #define may stand above it. No main, no uniforms, no #version. uv is upright, as people see the picture, in the viewfinder and in the saved video: (0,0) is the bottom left, (1,1) the top right. Ready to use:
vec3 camera(vec2 uv): the picture before the effect, at any point
float mask(vec2 uv): what the card vision_model finds, 1 on the person or on what is near, 0 behind. It needs a wire from vision_model to this card, and is 1 everywhere without one
float time: seconds since the effect started
float strength: 0 to 1, the field "strength"
float sound: 0 to 1, how loud the microphone hears it now, also before recording; 0 where no microphone is open, as in a view on the canvas
float aspect: width / height
vec2 pixel: one step to the next point, the same width in every size of the picture
These names are taken, also inside effect.
Drawn for every frame, up to 60 a second in 4K on a phone, so prefer few camera() calls (up to about 16), and give every loop a fixed number of rounds: one that does not end can take the camera down. Before saving, try it in html_preview: a WebGL2 page takes the same language, with these names as uniforms and functions of your own and a drawn test picture as the camera. The camera on the phone says it when the code cannot run, so ask the owner what they see.`;
const changes = (p: Params) => p.model !== "face" && p.effect !== "none";

export const LIVE: readonly NodeDef[] = [
  live("camera_video", {
    main: true,
    title: "המצלמה",
    hint: "התמונה לפני כל שינוי. זה גם מה שהמודלים רואים.",
    icon: "camera",
  }),
  live("mic_audio", {
    title: "המיקרופון",
    hint: "כדי לשאול את Gemma בקול. בזמן הקלטה המיקרופון תפוס, ואז אי אפשר.",
    icon: "mic",
    fields: [
      {
        id: "seconds",
        type: "range",
        label: "כמה זמן להקשיב",
        min: 2,
        max: 8,
        step: 1,
        unit: "שניות",
        value: 4,
        ...usual,
      },
    ],
  }),
  live("shader_effect", {
    main: true,
    title: "פילטר",
    hint: "משנה את התמונה, גם בסרטון שנשמר.",
    icon: "wand",
    fields: [
      {
        id: "effect",
        type: "select",
        label: "הפילטר",
        options: pairs(EFFECTS, ["night", "film", "edge", "own"]),
        value: "night",
      },
      {
        id: "code",
        type: "area",
        code: true,
        label: "הקוד של האפקט",
        hint: "לא צריך לכתוב את זה לבד. מבקשים מסוכן בשיחה איך התמונה צריכה להיראות, והוא כותב. המצלמה מראה את זה מיד, ואם זה לא יכול לרוץ היא אומרת למה.",
        agents: EFFECT_CODE,
        placeholder: FIRST_EFFECT,
        value: "",
        when: (p) => p.effect === "own",
      },
      { ...amount("strength", "עוצמה", 80), compact: true },
      { ...amount("denoise", "ניקוי גרעיניות", 50), when: (p) => p.effect === "night" },
    ],
  }),
  live("vision_model", {
    main: true,
    title: "זיהוי בתמונה",
    hint: "מוצא אדם, מרחק או פנים, ויכול לשנות לפי זה את התמונה.",
    icon: "person",
    fields: [
      {
        id: "model",
        type: "select",
        label: "מה לזהות",
        options: pairs(MODELS, ["selfie", "depth_v2", "depth_v3", "face"]),
        value: "selfie",
      },
      {
        id: "effect",
        type: "select",
        label: "מה לעשות בתמונה",
        when: (p) => p.model !== "face",
        options: (p) => pairs(EFFECTS, [...maskEffectsFor(p.model as VisionModelId), "none"]),
        value: "subjectBlur",
      },
      {
        ...amount("blur", "כמה טשטוש", 65),
        compact: true,
        when: (p) => p.effect === "subjectBlur" || p.effect === "depthBokeh",
      },
      {
        ...amount("feather", "קצוות רכים", 50),
        compact: true,
        when: (p) => changes(p) && p.effect !== "depthMap",
      },
      {
        ...yesNo("invert", "להפוך", "האפקט חל על מה שנבחר במקום על מה שמסביב."),
        when: changes,
      },
      {
        id: "every",
        type: "range",
        label: "בדיקה כל",
        compact: true,
        hint: "מספר קטן עוקב טוב יותר אחרי תנועה, וצורך יותר סוללה.",
        min: 50,
        max: 500,
        step: 10,
        unit: "אלפיות שנייה",
        value: 100,
        ...usual,
      },
    ],
  }),
  live("ai_zoom", {
    title: "זום חכם ×4",
    hint: "מוסיף למצלמה כפתור. לחיצה לוקחת את אמצע התמונה ומציירת אותו מחדש פי 4 יותר גדול, ואפשר לשמור את זה לגלריה. הסרטון לא משתנה, ובזמן הקלטה הכפתור מחכה.",
    icon: "zoomin",
  }),
  live("fastvlm", {
    title: "תיאור מהיר",
    hint: "FastVLM. כותב כל כמה שניות מה רואים, ועונה כשלוחצים במצלמה על תיאור.",
    icon: "image",
    fields: [
      {
        id: "every",
        type: "range",
        label: "תיאור חדש כל",
        min: 1.5,
        max: 15,
        step: 0.5,
        unit: "שניות",
        value: 3.5,
        ...usual,
      },
      ...answer("רק כשלוחצים על תיאור. אם גם Gemma פועלת, מה שכתוב אצלה קובע."),
    ],
  }),
  live("gemma4", {
    title: "Gemma",
    hint: "מודל שיושב בטלפון ועונה כששואלים, בלחיצה או בקול.",
    icon: "chat",
    fields: [
      ...answer("אם גם התיאור המהיר פועל, מה שכתוב כאן קובע גם בשבילו."),
      yesNo("memory", "לזכור את השיחה", "אחרת כל שאלה מתחילה מאפס."),
    ],
  }),
  live("preview_out", {
    main: true,
    title: "התמונה",
    hint: "מה שרואים על המסך, וגם מה שנשמר בסרטון.",
    icon: "phone",
  }),
  live("bubble_out", {
    title: "בועה על המסך",
    hint: "מראה את מה שהמודלים כותבים. היא לא נשמרת בסרטון.",
    icon: "quote",
    fields: [
      {
        id: "seconds",
        type: "range",
        label: "כמה זמן להשאיר",
        hint: "0 משאיר אותה על המסך.",
        min: 0,
        max: 30,
        step: 1,
        unit: "שניות",
        value: 8,
        ...usual,
      },
    ],
  }),
  live("tts_out", {
    title: "הקראה בקול",
    hint: "קוראת תשובות לשאלות ולתיאור שביקשו. מה שנכתב לבד כל כמה שניות לא נקרא.",
    icon: "volume",
  }),
  live("sidecar_out", {
    title: "הערות",
    hint: "מה שהמודלים ראו נשמר בטלפון ליד הסרטון. עוד אין באפליקציה מסך שמראה את זה.",
    icon: "page",
  }),
];
export const titleOf = (type: string) => LIVE.find((d) => d.type === type)?.title ?? type;

const share = (node: PipelineNodeType, field: string, key: string) =>
    bind(
      node,
      field,
      key,
      (saved) => (saved === null ? null : Math.round(Number(saved) * 1000) / 10),
      (shown) => (shown === null ? null : Number(shown) / 100),
    ),
  yes = (node: PipelineNodeType, field: string, key: string) =>
    bind(
      node,
      field,
      key,
      (saved) => (saved === null ? null : saved === true ? "yes" : "no"),
      (shown) => (shown === null ? null : shown === "yes"),
    ),
  asked = (node: PipelineNodeType) => [
    bind(
      node,
      "prompt",
      "prompt",
      (saved) => saved ?? "",
      (shown) => shown || null,
    ),
    bind(node, "language", "language"),
    bind(node, "length", "maxOutputTokens"),
  ];
/** The fields of the live cards. A path is a key of the step itself, or of what it is set to. */
const BINDS: readonly Bind[] = [
  ...NODE_TYPES.flatMap((type) => [
    bind(type, "on", "enabled"),
    ...(NODE_SPECS[type].backends.length > 1 ? [bind(type, "backend", "backend")] : []),
  ]),
  bind("mic_audio", "seconds", "voiceSeconds"),
  // What a missing filter, model or effect means is fixed in the camera, and is never empty here.
  bind("shader_effect", "effect", "shaderEffect", (saved) => saved ?? "night"),
  bind(
    "shader_effect",
    "code",
    "effectCode",
    (saved) => saved ?? "",
    (shown) => shown || null,
  ),
  share("shader_effect", "strength", "strength"),
  share("shader_effect", "denoise", "nightDenoise"),
  bind("vision_model", "model", "visionModelId", (saved) => saved ?? "selfie"),
  bind("vision_model", "effect", "maskEffect", (saved) => saved ?? "none"),
  share("vision_model", "blur", "blurRadius"),
  share("vision_model", "feather", "maskFeather"),
  yes("vision_model", "invert", "invertMask"),
  bind("vision_model", "every", "visionIntervalMs"),
  bind(
    "fastvlm",
    "every",
    "scoutIntervalMs",
    (saved) => (saved === null ? null : Number(saved) / 1000),
    (shown) => (shown === null ? null : Math.round(Number(shown) * 1000)),
  ),
  ...asked("fastvlm"),
  ...asked("gemma4"),
  yes("gemma4", "memory", "keepMemory"),
  bind("bubble_out", "seconds", "bubbleHoldSec"),
];

/** The steps by their kind. When one is there twice, the camera runs the last that is on. */
function stepsIn({ nodes }: CameraAiPipeline) {
  const steps = new Map<PipelineNodeType, PipelineNode>();
  for (const step of nodes)
    if (step.enabled || !steps.get(step.type)?.enabled) steps.set(step.type, step);
  return steps;
}
function wiresIn(pipeline: CameraAiPipeline): readonly PipelineWire[] {
  const steps = stepsIn(pipeline),
    seen = new Set<string>();
  return pipeline.wires.filter(({ from, to }) => {
    const wire = `${from}>${to}`;
    if (seen.has(wire) || !steps.has(from) || !steps.has(to) || !wireStream(from, to)) return false;
    seen.add(wire);
    return true;
  });
}
/** Everything about a pipeline that matters, in one order. */
const meaning = (p: CameraAiPipeline) => {
  const steps = stepsIn(p);
  return {
    name: p.name,
    steps: NODE_TYPES.map((type) => steps.get(type) ?? null),
    wires: wiresIn(p)
      .map(({ from, to }) => `${from}>${to}`)
      .toSorted(),
  } as unknown as Json;
};
export const samePipeline = (a: CameraAiPipeline, b: CameraAiPipeline) =>
  equalJson(meaning(a), meaning(b));

/** A new step, the way the camera itself adds it. */
const freshStep = (type: PipelineNodeType) =>
  addNode({ id: "", name: "", nodes: [], wires: [] }, type).nodes[0]!;
const paramsOf = ({ type, enabled, backend, config }: PipelineNode) =>
  shownOn(BINDS, type, { ...config, enabled, backend } as Values);

/** What the cards show of a pipeline. Its name is not on them when it is a built-in one. */
const cardsOf = (pipeline: CameraAiPipeline) => {
  const steps = stepsIn(pipeline);
  return {
    ...(meaning(pipeline) as Values),
    name: null,
    steps: NODE_TYPES.map((type) => (steps.has(type) ? paramsOf(steps.get(type)!) : null)),
  } as Json;
};

/** Where a card stands before the first tidying: it only decides who is left of whom. */
const COLUMNS: Partial<Record<PipelineNodeType, number>> = {
  fastvlm: -1,
  gemma4: -1,
  bubble_out: -2,
  tts_out: -1,
  mic_audio: 1,
  sidecar_out: 1,
};
export const drawLive = (pipeline: CameraAiPipeline): Graph => ({
  nodes: [...stepsIn(pipeline).values()].map((step) => ({
    id: step.type,
    type: step.type,
    x: (COLUMNS[step.type] ?? 0) * COLUMN,
    y: 0,
    params: paramsOf(step),
  })),
  wires: wiresIn(pipeline).map(({ from, to }) => {
    const stream = wireStream(from, to)!;
    return { from, out: stream, to, in: stream };
  }),
});

/**
 * The pipeline as the cards say now. One that means what was saved stays the saved one, and a
 * built-in one that is back to its original form becomes the original.
 */
export function readLive(graph: Graph, was: CameraAiPipeline, name: string): CameraAiPipeline {
  const had = stepsIn(was),
    types = graph.nodes.flatMap((n) => (isLive(n.type) ? [n.type] : [])),
    wires = graph.wires.flatMap(({ from, to }): PipelineWire[] =>
      isLive(from) && isLive(to) ? [{ from, to }] : [],
    ),
    inList = (list: readonly PipelineWire[], { from, to }: PipelineWire) =>
      list.some((w) => w.from === from && w.to === to),
    next: CameraAiPipeline = {
      ...was,
      name,
      nodes: [
        ...[...had.keys()].filter((type) => types.includes(type)),
        ...types.filter((type) => !had.has(type)),
      ].map((type) => {
        const step = had.get(type) ?? freshStep(type),
          { enabled, backend, ...config } = readFrom(
            BINDS.filter((b) => b.node === type),
            graph,
            { ...step.config, enabled: step.enabled, backend: step.backend } as Values,
          );
        return {
          ...step,
          enabled: enabled === true,
          backend: backend as ComputeBackend,
          // A field without a value of its own is not saved at all.
          config: Object.fromEntries(Object.entries(config).filter(([, v]) => v !== null)),
        };
      }),
      wires: [
        ...wiresIn(was).filter((w) => inList(wires, w)),
        ...wires.filter((w) => !inList(was.wires, w)),
      ],
    },
    original = builtInPipeline(was.id);
  if (samePipeline(next, was)) return was;
  return original && equalJson(cardsOf(next), cardsOf(original)) ? original : next;
}

/** Follows a change of one live card with what goes along with it. */
export function settleLive(graph: Graph, node: BoardNode, key: string) {
  const { type } = node;
  if (!isLive(type)) return;
  if (key === "model") {
    const fits = maskEffectsFor(node.params.model as VisionModelId);
    if (!fits.some((effect) => effect === node.params.effect))
      node.params = { ...node.params, effect: fits[0] ?? "none" };
  }
  if (key === "effect" && node.params.effect === "own" && !node.params.code)
    node.params = { ...node.params, code: FIRST_EFFECT };
  if (key !== "") return;
  node.params = paramsOf(freshStep(type));
  // A new step works before any wire is drawn. One that was put on a wire keeps to that.
  const into = new Set(graph.wires.filter((w) => w.to === type).map((w) => w.in)),
    leads = graph.wires.some((w) => w.from === type);
  for (const { type: other } of graph.nodes) {
    if (!isLive(other) || other === type) continue;
    const feeds = joinsItself(other, type) && wireStream(other, type),
      fed = joinsItself(type, other) && wireStream(type, other);
    if (feeds && !into.has(feeds))
      graph.wires.push({ from: other, out: feeds, to: type, in: feeds });
    if (fed && !leads) graph.wires.push({ from: type, out: fed, to: other, in: fed });
  }
}

/** What the phone would run if this pipeline were started alone. */
export const planOf = (
  pipeline: CameraAiPipeline,
  models: readonly StudioPhoneModel[] | undefined,
) =>
  compilePipelines([pipeline], [pipeline.id], (id) =>
    models?.some((m) => m.id === id && !m.ready) ? "no-model" : null,
  );

const SKIPPED: Readonly<Record<SkipReason, string>> = {
  "no-camera": "לא מחובר למצלמה, אז זה לא יפעל",
  "no-output": "לא מוביל לשום מקום, אז זה לא יפעל",
  "no-effect": "לא נבחר מה לשנות בתמונה",
  waiting: "מוסר מילים רק ל־Gemma, והיא לא פועלת כאן",
  "picture-taken": "הפילטר כבר משנה את התמונה, והיא מקבלת רק שינוי אחד",
  "no-model": "עוד לא בטלפון. מפעילים את הפייפליין במצלמה, והיא מורידה אותו",
  busy: "",
  failed: "",
};
export function liveNotes(
  pipeline: CameraAiPipeline,
  { skipped, running }: PipelinePlan,
  models: readonly StudioPhoneModel[] | undefined,
): readonly Note[] {
  const steps = stepsIn(pipeline),
    wires = wiresIn(pipeline),
    out: Note[] = [],
    on = (type: PipelineNodeType) => steps.get(type)?.enabled === true,
    runs = (type: PipelineNodeType) => running.some((r) => r.type === type);
  if (!on("camera_video"))
    out.push({
      text: "המצלמה לא חלק מהפייפליין הזה, אז שום דבר בו לא יפעל",
      node: steps.has("camera_video") ? "camera_video" : "phone",
    });
  else
    for (const { type, reason, modelId } of skipped) {
      if (type === "shader_effect" && reason === "no-effect") {
        out.push({ text: "עוד אין קוד לאפקט", node: type });
        continue;
      }
      const size = models?.find((m) => m.id === modelId)?.sizeBytes,
        who = modelId === undefined ? "" : `המודל של "${titleOf(type)}" `;
      out.push({
        text: `${who}${SKIPPED[reason]}${size ? `, ${megabytes(size)}` : ""}`,
        node: type,
      });
    }
  for (const type of ["bubble_out", "tts_out", "sidecar_out"] as const)
    if (on(type) && !wires.some((w) => w.to === type && on(w.from)))
      out.push({ text: "שום דבר לא מגיע לכאן", node: type });
  if (on("mic_audio") && !wires.some((w) => w.from === "mic_audio" && on(w.to)))
    out.push({ text: "צריך לחבר את המיקרופון ל־Gemma", node: "mic_audio" });
  if (runs("gemma4") && runs("fastvlm") && steps.get("fastvlm")!.config.prompt)
    out.push({ text: "Gemma פועלת, אז מה שכתוב אצלה קובע ולא מה שכתוב כאן", node: "fastvlm" });
  if (!out.length && !running.length)
    out.push({ text: "עוד אין כאן שלב שעושה משהו עם התמונה", node: "camera_video" });
  return out;
}

/** What a live card says in the middle: the one or two settings that matter. */
export function saysLive({ type, params }: BoardNode, plan: PipelinePlan) {
  const { effect } = plan,
    seconds = (own: unknown, usually: number) => (own === null ? usually : Number(own)),
    model = MODELS[params.model as VisionModelId];
  switch (type as PipelineNodeType) {
    case "camera_video":
      return "התמונה כמו שהיא";
    case "mic_audio":
      return "לשאול את Gemma בקול";
    case "shader_effect":
      return `${EFFECTS[params.effect as CameraAiEffect]}${params.strength === null ? "" : ` · ${params.strength}%`}`;
    case "vision_model":
      if (effect === "own" && plan.maskModelId === params.model) return `${model} · בשביל הפילטר`;
      return params.model === "face"
        ? "סופר פנים"
        : `${model} · ${EFFECTS[params.effect as CameraAiEffect]}`;
    case "ai_zoom":
      return "מגדיל את האמצע בלחיצה";
    case "fastvlm":
      return `אומר מה רואים, כל ${seconds(params.every, CAMERA_AI_DEFAULTS.scoutIntervalMs / 1000)} שניות`;
    case "gemma4":
      return String(params.prompt || "עונה כששואלים");
    case "preview_out":
      return effect === "none" ? "כמו שהמצלמה רואה" : EFFECTS[effect];
    case "bubble_out": {
      const hold = seconds(params.seconds, CAMERA_AI_DEFAULTS.bubbleHoldSec);
      return hold === 0 ? "נשארת על המסך" : `נעלמת אחרי ${hold} שניות`;
    }
    case "tts_out":
      return "תשובות לשאלות";
    case "sidecar_out":
      return "מה שהמודלים ראו";
  }
}
export const effectName = ({ effect }: PipelinePlan) =>
  effect === "none" ? undefined : EFFECTS[effect];
/** A pipeline in a few words, by its steps. */
export const briefly = (pipeline: CameraAiPipeline) =>
  [...stepsIn(pipeline).values()]
    .filter((step) => step.enabled && NODE_SPECS[step.type].column === 1)
    .map(({ type }) => titleOf(type))
    .join(" · ") || "רק התמונה";

import { equalJson } from "@t3tools/client-runtime/studio/changes";
import type { Json } from "@t3tools/client-runtime/studio/protocol";
import { bind, readFrom, shownOn, type Bind } from "../bind.ts";
import type { BoardNode, Graph, NodeDef, Options, Port } from "../board.ts";
import type { Note, Values } from "../pipe.ts";
import type { Chosen, See } from "../see.ts";
import { WAY, wayIn, wayOut } from "./camera-live.ts";

/** What a computer does with every new video. A step is on the canvas exactly when it is on. */
export const STEPS = [
  "transcribe",
  "silence",
  "sound",
  "captions",
  "agent",
  "post",
  "instagram",
] as const;
export type Step = (typeof STEPS)[number];
export const isStep = (type: string): type is Step => STEPS.includes(type as Step);
/** What can make another version of the video. */
const EDITS = ["silence", "sound", "captions", "agent"] as const;
/** These come after the version that is there in the end, next to its way back to the phone. */
const POSTING = ["post", "instagram"] as const;
export const at = (key: string) => `cameraTakes.${key}`,
  TITLE = at("title"),
  STEP_PATHS = [...STEPS.map(at), TITLE],
  /** These start an agent, so turning one on takes the permission for that. */
  AGENT_PATHS: readonly string[] = ["agent", ...POSTING].map(at);

/** The words of a video with their times. They are not the live text of the phone. */
export const WORDS = "words";
const words: Port = { id: WORDS, kind: WORDS, label: "המילים" };

const STYLES: Options = [
  ["classic", "קלאסי"],
  ["tiktok", "טיקטוק"],
  ["box", "קופסה"],
  ["pill", "תווית"],
  ["bold", "בולט"],
  ["soft", "עדין"],
  ["highlight", "המילה שנאמרת מודגשת"],
];
const PROMPT_LIMIT = 4000,
  EDIT =
    "לצפות בסרטון ולקרוא את התמלול. להוריד טעויות, חזרות והפסקות ארוכות, ולהכין גרסה קצרה עם כתוביות שמתאימה לפרסום.",
  SUM_UP =
    "לקרוא את התמלול ולכתוב סיכום קצר: על מה דיברו, מה הוחלט, ומה צריך לעשות עכשיו. לא לערוך את הסרטון.";

/** What a step begins with. */
const USUAL: Readonly<Record<Step, Values>> = {
  transcribe: { language: "auto" },
  silence: { mode: "edges", minSeconds: 0.5, pad: 0.1 },
  sound: { denoise: true, loudness: true },
  captions: { style: "classic", position: null },
  agent: { prompt: "", modelSelection: null },
  post: { prompt: "", modelSelection: null },
  instagram: { account: "", phone: "", share: true },
};
const trimmed = (shown: Json) => String(shown).trim();
/** The fields of the steps. A path is a key of what is saved for that step. */
const BINDS: readonly Bind[] = [
  bind("transcribe", "language", "language"),
  bind("silence", "mode", "mode"),
  bind("silence", "over", "minSeconds"),
  bind("silence", "pad", "pad"),
  bind("sound", "denoise", "denoise"),
  bind("sound", "loudness", "loudness"),
  bind("captions", "style", "style"),
  bind(
    "captions",
    "height",
    "position",
    (saved) => (saved === null ? null : Math.round(Number(saved) * 1000) / 10),
    (shown) => (shown === null ? null : Number(shown) / 100),
  ),
  bind("agent", "prompt", "prompt", (saved) => saved, trimmed),
  bind("agent", "model", "modelSelection"),
  bind("post", "prompt", "prompt", (saved) => saved, trimmed),
  bind("post", "model", "modelSelection"),
  bind(
    "instagram",
    "account",
    "account",
    (saved) => saved,
    (shown) => trimmed(shown).replace(/^@/u, ""),
  ),
  bind("instagram", "phone", "phone", (saved) => saved, trimmed),
  bind("instagram", "share", "share"),
];
/** The cards that are always there. On a computer the settings of the phone are missing. */
const ALWAYS: readonly Bind[] = [
  bind("record", "taps", "camera.clipTap"),
  bind("upload", "clear", "camera.deleteAfterUpload"),
  bind("chat", "title", TITLE),
  bind("home", "on", "camera.autoDownload"),
];

const always = (def: Omit<NodeDef, "fixed" | "single" | "main">): NodeDef => ({
    ...def,
    fixed: true,
    single: true,
    main: true,
  }),
  step = (def: Omit<NodeDef, "single" | "main" | "inputs" | "outputs"> & Partial<NodeDef>) =>
    ({ inputs: [wayIn], outputs: [wayOut], ...def, single: true, main: true }) as NodeDef,
  onPhone = (field: string) => (p: BoardNode["params"]) => p[field] !== null;

export const START: NodeDef = always({
  type: "phone",
  group: "start",
  title: "מצלמים בטלפון",
  hint: "פייפליין פועל מהרגע שמפעילים אותו במסך המצלמה, ועד שעוצרים אותו או יוצאים משם.",
  icon: "phone",
  inputs: [],
  outputs: [wayOut],
  fields: [
    {
      id: "name",
      type: "text",
      label: "השם של הפייפליין",
      placeholder: "למשל: סרטוני הדרכה",
      value: "",
      when: onPhone("name"),
    },
  ],
});
export const CONTENT: readonly NodeDef[] = [
  {
    ...always({
      type: "record",
      group: "take",
      title: "ההקלטה",
      hint: "הסרטון נשמר בטלפון, עם התמונה שרואים ועם קול.",
      icon: "record",
      inputs: [wayIn],
      outputs: [wayOut],
      fields: [
        {
          id: "taps",
          type: "toggle",
          label: "כל נגיעה היא קטע",
          hint: "נגיעה מתחילה קטע ונגיעה עוצרת אותו. בסוף בוחרים מה לשמור.",
          value: false,
        },
      ],
    }),
    floor: true,
  },
  always({
    type: "upload",
    group: "take",
    title: "העלאה למחשב",
    hint: "מתחילה לבד כשהצילום נגמר. אם אין חיבור, היא ממשיכה אחר כך מאותו מקום.",
    icon: "upload",
    inputs: [wayIn],
    outputs: [wayOut],
    fields: [
      {
        id: "clear",
        type: "toggle",
        label: "למחוק מהטלפון אחרי שהגיע",
        hint: "רק אחרי שהמחשב אישר שיש אצלו עותק זהה.",
        value: true,
        when: onPhone("clear"),
      },
    ],
  }),
  step({
    type: "transcribe",
    group: "edit",
    title: "תמלול",
    hint: "כותב את מה שנאמר, עם הזמן של כל מילה.",
    icon: "text",
    outputs: [wayOut, words],
    fields: [
      {
        id: "language",
        type: "select",
        label: "השפה",
        hint: "מחשב שלא יודע לזהות שפה לבד מתמלל כעברית.",
        options: [
          ["auto", "לזהות לבד"],
          ["he", "עברית"],
          ["en", "אנגלית"],
        ],
        value: "auto",
      },
    ],
  }),
  step({
    type: "silence",
    group: "edit",
    title: "חיתוך שקט",
    hint: "מוריד קטעים שאף אחד לא מדבר בהם. המקור נשאר שלם במחשב.",
    icon: "cut",
    fields: [
      {
        id: "mode",
        type: "select",
        label: "איפה לחתוך",
        options: [
          ["edges", "רק בהתחלה ובסוף"],
          ["all", "בכל הסרטון"],
        ],
        value: "edges",
      },
      {
        id: "over",
        type: "range",
        label: "שקט ארוך מ־",
        min: 0.1,
        max: 5,
        step: 0.1,
        unit: "שניות",
        value: 0.5,
      },
      {
        id: "pad",
        type: "range",
        label: "כמה להשאיר סביב הדיבור",
        min: 0,
        max: 2,
        step: 0.05,
        unit: "שניות",
        value: 0.1,
        when: (p) => p.mode === "all",
      },
    ],
  }),
  step({
    type: "sound",
    group: "edit",
    title: "ניקוי הקול",
    hint: "מתקן את הקול של הסרטון.",
    icon: "sounds",
    fields: [
      { id: "denoise", type: "toggle", label: "פחות רעש ברקע", value: true },
      { id: "loudness", type: "toggle", label: "עוצמה אחידה", value: true },
    ],
  }),
  step({
    type: "captions",
    group: "edit",
    title: "כתוביות",
    hint: "חלק מהתמונה בגרסה הערוכה, אז אי אפשר לכבות אותן אחר כך. המקור נשאר בלי.",
    icon: "quote",
    inputs: [wayIn, { ...words, fixed: true, optional: true }],
    fields: [
      { id: "style", type: "select", label: "הסגנון", options: STYLES, value: "classic" },
      {
        id: "height",
        type: "range",
        label: "הגובה על המסך",
        hint: "0 למעלה, 100 למטה.",
        min: 5,
        max: 95,
        step: 1,
        unit: "%",
        value: 72,
        unset: "במקום הרגיל של הסגנון",
      },
    ],
  }),
  always({
    type: "chat",
    group: "after",
    title: "השיחה של הסרטון",
    hint: "נפתחת כשהסרטון מגיע. בדף שלה נמצאים הסרטון, התמלול והגרסאות.",
    icon: "chat",
    inputs: [wayIn],
    outputs: [wayOut],
    fields: [{ id: "title", type: "toggle", label: "לתת לה שם לפי מה שנאמר", value: true }],
  }),
  step({
    type: "agent",
    group: "after",
    title: "סוכן",
    hint: "מתחיל לעבוד בשיחה של כל סרטון שמגיע, אחרי שהשלבים שלפניו הצליחו. מחיקה של הכרטיס מוחקת גם את ההנחיה.",
    icon: "robot",
    fields: [
      {
        id: "prompt",
        type: "area",
        label: "מה לעשות עם כל סרטון",
        placeholder: "למשל: לבחור את הקטע הכי חזק ולהכין ממנו סרטון של חצי דקה",
        value: "",
      },
      { id: "model", type: "model", label: "המודל", none: "המודל הרגיל", value: null },
    ],
  }),
  always({
    type: "home",
    group: "after",
    title: "חזרה לטלפון",
    hint: "כל גרסה ערוכה נשמרת בתיקיית ההורדות. גם כאלה שכבר מוכנות, וגם על חשבון חבילת הגלישה.",
    icon: "download",
    inputs: [wayIn],
    outputs: [],
    power: "on",
    fields: [{ id: "on", type: "toggle", label: "להוריד לבד", value: false }],
  }),
  step({
    type: "post",
    group: "post",
    title: "הטקסט של הפוסט",
    hint: "סוכן כותב אותו בשיחה של הסרטון, לפי מה שנאמר בו. בלי הנחיה הוא מחליט לבד איך.",
    icon: "edit",
    fields: [
      {
        id: "prompt",
        type: "area",
        label: "איך לכתוב",
        placeholder: "למשל: קצר ובגוף ראשון, עם שאלה בסוף ועד שלושה האשטגים",
        value: "",
      },
      { id: "model", type: "model", label: "המודל", none: "המודל הרגיל", value: null },
    ],
  }),
  step({
    type: "instagram",
    group: "post",
    title: "אינסטגרם",
    hint: "הסוכן מראה את הפוסט בשיחה ומחכה. רק אחרי אישור שלך הוא פותח את אינסטגרם בטלפון ומעלה, כמו שמעלים ביד.",
    icon: "send",
    outputs: [],
    fields: [
      {
        id: "account",
        type: "text",
        label: "החשבון",
        hint: "צריך להיות מחובר כבר באפליקציה. הסוכן לא מתחבר לחשבונות.",
        placeholder: "השם באינסטגרם",
        value: "",
      },
      {
        id: "phone",
        type: "text",
        label: "הטלפון שמעלה",
        hint: "טלפון שמחובר למחשב. המסך שלו תפוס לכמה דקות בזמן ההעלאה.",
        placeholder: "למשל: Note20 Ultra",
        value: "",
      },
      {
        id: "share",
        type: "toggle",
        label: "לשתף לבד אחרי האישור",
        hint: "כשזה כבוי הסוכן מכין הכול ועוצר, והלחיצה על שיתוף נשארת לך.",
        value: true,
      },
    ],
  }),
];
export const titleOfStep = (step: string) => CONTENT.find((d) => d.type === step)!.title;

const card = (type: string, params: BoardNode["params"]): BoardNode => ({
  id: type,
  type,
  x: 0,
  y: 0,
  params,
});
/** The cards from the camera on. `onPhone` says that this is the phone that films. */
export const drawSteps = (values: Values, phone: boolean) => [
  ...["record", "upload", "chat", "home"]
    .filter((type) => phone || (type !== "record" && type !== "home"))
    .map((type) => card(type, shownOn(ALWAYS, type, values))),
  ...STEPS.flatMap((type) => {
    const saved = values[at(type)] as Values | null | undefined;
    return saved ? [card(type, shownOn(BINDS, type, saved))] : [];
  }),
];
/** Everything from the camera on, as the cards say now. */
export function readSteps(graph: Graph, base: Values) {
  const values = readFrom(ALWAYS, graph, base);
  for (const type of STEPS) {
    const saved = (base[at(type)] ?? null) as Values | null,
      there = graph.nodes.some((n) => n.type === type);
    values[at(type)] = there
      ? readFrom(
          BINDS.filter((b) => b.node === type),
          graph,
          saved ?? USUAL[type],
        )
      : null;
  }
  return values;
}
/** A ready way for every video: the steps that are on, and what it asks of each of them. */
export interface Way {
  readonly title: string;
  readonly note: string;
  readonly steps: Readonly<Partial<Record<Step, Values>>>;
}
export const WAYS: readonly Way[] = [
  {
    title: "רק תמלול",
    note: "טקסט ושם לכל סרטון, בלי לגעת בסרטון עצמו. ככה זה בהתחלה",
    steps: { transcribe: {} },
  },
  {
    title: "רק קול נקי",
    note: "הסרטון נשאר שלם, עם פחות רעש ועוצמה אחידה. בלי תמלול",
    steps: { sound: { denoise: true, loudness: true } },
  },
  {
    title: "מוכן לפרסום",
    note: "בלי שקט בהתחלה ובסוף, קול נקי וכתוביות",
    steps: { transcribe: {}, silence: { mode: "edges" }, sound: {}, captions: {} },
  },
  {
    title: "סרטון קצבי",
    note: "בלי הפסקות בכל הסרטון, קול נקי, וכתוביות שמדגישות כל מילה כשהיא נאמרת",
    steps: {
      transcribe: {},
      silence: { mode: "all", minSeconds: 0.4, pad: 0.1 },
      sound: {},
      captions: { style: "highlight" },
    },
  },
  {
    title: "עריכה עם סוכן",
    note: "מוכן לפרסום, ואז סוכן ממשיך לערוך כל סרטון שמגיע",
    steps: {
      transcribe: {},
      silence: { mode: "edges" },
      sound: {},
      captions: {},
      agent: {},
    },
  },
  {
    title: "עד אינסטגרם",
    note: "מוכן לפרסום, ואז סוכן כותב פוסט, מחכה לאישור שלך ומעלה מהטלפון",
    steps: {
      transcribe: {},
      silence: { mode: "edges" },
      sound: {},
      captions: {},
      post: {},
      instagram: {},
    },
  },
  {
    title: "סיכום של מה שנאמר",
    note: "סוכן קורא את התמלול וכותב מה הוחלט ומה צריך לעשות. הסרטון לא משתנה, וההנחיה שכתובה לסוכן מתחלפת",
    steps: { transcribe: {}, agent: { prompt: SUM_UP } },
  },
];
/** Turns exactly these steps on. What a way does not ask for stays as it was. */
export function withSteps(graph: Graph, { steps }: Way): Graph {
  const kept = graph.nodes.filter((n) => !isStep(n.type) || steps[n.type]),
    asked = STEPS.flatMap((type) => {
      const wish = steps[type];
      return wish ? [{ type, wish }] : [];
    });
  return {
    nodes: [
      ...kept.map((n) => {
        // A name comes from the words, so there is none without them.
        if (n.type === "chat")
          return { ...n, params: { ...n.params, title: steps.transcribe !== undefined } };
        const wish = isStep(n.type) ? steps[n.type] : undefined;
        if (!wish) return n;
        const asks = BINDS.filter((b) => b.node === n.type && b.path in wish),
          // What a person wrote stays, and what another ready way wrote does not.
          prompt = n.params.prompt === SUM_UP ? { prompt: EDIT } : {};
        return { ...n, params: { ...n.params, ...prompt, ...shownOn(asks, n.type, wish) } };
      }),
      ...asked
        .filter(({ type }) => !kept.some((n) => n.type === type))
        .map(({ type, wish }) =>
          card(
            type,
            shownOn(BINDS, type, {
              ...USUAL[type],
              ...(type === "agent" ? { prompt: EDIT } : {}),
              ...wish,
            }),
          ),
        ),
    ],
    wires: graph.wires,
  };
}

/** Connects the way of the video by the order that things really happen in. */
export function arrange(graph: Graph) {
  const has = (type: string) => graph.nodes.some((n) => n.type === type),
    wire = (from: string, to: string, kind = WAY) => ({ from, out: kind, to, in: kind }),
    after = POSTING.filter(has),
    line = ["record", "upload", "chat", "transcribe", ...EDITS].filter(has);
  line.unshift(has("preview_out") ? "preview_out" : "phone");
  graph.wires = [
    ...graph.wires.filter((w) => w.out !== WAY && w.out !== WORDS),
    ...(has("camera_video") ? [wire("phone", "camera_video")] : []),
    ...line.slice(1).map((type, i) => wire(line[i]!, type)),
    ...(has("home") ? [wire(line.at(-1)!, "home")] : []),
    ...after.map((type, i) => wire(after[i - 1] ?? line.at(-1)!, type)),
    ...(has("transcribe") && has("captions") ? [wire("transcribe", "captions", WORDS)] : []),
  ];
}

export function stepProblems(graph: Graph, base: Values): readonly Note[] {
  const out: Note[] = [],
    card = (type: Step) => graph.nodes.find((n) => n.type === type)?.params,
    written = (type: Step, field: string) => String(card(type)?.[field] ?? "").trim(),
    agent = written("agent", "prompt"),
    was = base[at("agent")] as { readonly prompt?: Json } | null | undefined;
  if (card("agent") && !equalJson(agent, was?.prompt ?? null)) {
    if (!agent) out.push({ text: "צריך לכתוב לסוכן מה לעשות", node: "agent" });
    if (agent.length > PROMPT_LIMIT)
      out.push({ text: "ההנחיה לסוכן ארוכה מדי. עד 4,000 תווים", node: "agent" });
  }
  if (written("post", "prompt").length > PROMPT_LIMIT)
    out.push({ text: "ההנחיה לטקסט ארוכה מדי. עד 4,000 תווים", node: "post" });
  if (card("instagram")) {
    if (!written("instagram", "account"))
      out.push({ text: "צריך לכתוב לאיזה חשבון מעלים", node: "instagram" });
    if (!written("instagram", "phone"))
      out.push({ text: "צריך לכתוב מאיזה טלפון מעלים", node: "instagram" });
  }
  return out;
}
export function stepNotes(values: Values, see: See): readonly Note[] {
  const out: Note[] = [],
    on = (type: Step) => (values[at(type)] ?? null) !== null,
    sound = values[at("sound")] as { readonly denoise: boolean; readonly loudness: boolean } | null;
  if (!on("transcribe")) {
    if (on("captions"))
      out.push({ text: "בלי שלב של תמלול אין מילים, אז לא יהיו כתוביות", node: "captions" });
    if (values[TITLE] !== false)
      out.push({ text: "בלי שלב של תמלול אין לפי מה לתת שם", node: "chat" });
  }
  if (sound && !sound.denoise && !sound.loudness)
    out.push({ text: "לא נבחר מה לתקן, אז השלב הזה לא עושה כלום", node: "sound" });
  for (const node of ["agent", "post"] as const) {
    const model = (values[at(node)] as { readonly modelSelection?: Chosen | null } | null)
      ?.modelSelection;
    if (model && see.providers.length && !see.providers.some((p) => p.id === model.instanceId))
      out.push({ text: `המודל שנבחר לא זמין ${see.at}`, node });
  }
  if (on("post") && !on("instagram"))
    out.push({ text: "עוד לא נבחר לאן לפרסם, אז לא נכתב פוסט", node: "post" });
  if (values["camera.autoDownload"] === true && !EDITS.some(on))
    out.push({ text: "אף שלב לא מכין גרסה ערוכה, אז אין מה להוריד", node: "home" });
  return out;
}

export function saysStep({ type, params }: BoardNode, see: See): string | undefined {
  switch (type) {
    case "upload":
      return params.clear === true ? "לבד, ואז נמחק מהטלפון" : "לבד, כשהצילום נגמר";
    case "transcribe":
      return params.language === "auto" ? "מזהה לבד את השפה" : undefined;
    case "silence":
      return params.mode === "edges" ? "רק בהתחלה ובסוף" : `כל שקט ארוך מ־${params.over} שניות`;
    case "sound":
      return params.denoise || params.loudness ? undefined : "לא נבחר מה לתקן";
    case "chat":
      return params.title === true ? "מקבלת שם לפי מה שנאמר" : "השם שלה הוא שם הקובץ";
    case "agent":
      return params.model === null
        ? String(params.prompt)
        : `${see.model(params.model as unknown as Chosen)} · ${params.prompt}`;
    case "post": {
      const how = String(params.prompt).trim() || "לפי מה שנאמר בסרטון";
      return params.model === null
        ? how
        : `${see.model(params.model as unknown as Chosen)} · ${how}`;
    }
    case "instagram":
      return [
        params.share === true ? "רק אחרי אישור שלך" : "מכין, והשיתוף נשאר לך",
        String(params.account).trim(),
      ]
        .filter(Boolean)
        .join(" · ");
    case "home":
      return params.on === true ? "כל גרסה ערוכה יורדת לבד" : "מורידים ביד, מהסרטונים במצלמה";
    default:
      return undefined;
  }
}
/** What happens on the computer by itself, in a word or two. */
export const summary = (values: Values) => {
  const on = (type: Step) => (values[at(type)] ?? null) !== null;
  if (on("instagram")) return "עד אינסטגרם";
  if (on("agent")) return "עם סוכן";
  if (on("silence") || on("sound") || on("captions")) return "עורך לבד";
  return on("transcribe") ? "רק מתמלל" : "רק מעלה";
};

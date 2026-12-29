import type { Json } from "@t3tools/client-runtime/studio/protocol";
import { sameCanvas } from "../bind.ts";
import {
  ANY,
  clean,
  defaults,
  freshId,
  kindOfStop,
  kitOf,
  wiresOf,
  type BoardNode,
  type Graph,
  type NodeDef,
  type Params,
  type Port,
} from "../board.ts";
import type { Pipe, Values } from "../pipe.ts";
import type { Preset } from "../shell.ts";
import { speakersOf } from "./speakers.ts";
import { localSteps, tryGeneral } from "./general-trial.ts";

interface SavedGeneralCanvas {
  readonly id: string;
  readonly name: string;
  readonly graph: Graph;
}

const PATH = "named.general";
const BLANK_ID = "general-blank";

const p = (id: string, kind: string, label: string, more: Partial<Port> = {}): Port => ({
  id,
  kind,
  label,
  ...more,
});

const AUDIO_IN = p("in", "audio", "שמע"),
  AUDIO_OUT = p("out", "audio", "שמע"),
  VIDEO_IN = p("in", "video", "וידאו"),
  VIDEO_OUT = p("out", "video", "וידאו"),
  TEXT_IN = p("in", "text", "טקסט", { takes: [ANY] }),
  TEXT_OUT = p("out", "text", "טקסט"),
  GATE_IN = p("gate", "gate", "תנאי"),
  GATE_OUT = p("out", "gate", "תנאי"),
  ANY_IN = p("in", ANY, "קלט", { many: true }),
  ANY_OUT = p("out", ANY, "פלט");

const GENERAL_GROUPS: readonly (readonly [string, string])[] = [
  ["source", "מקורות"],
  ["audio", "שמע"],
  ["vision", "תמונה ווידאו"],
  ["text", "טקסט"],
  ["agent", "סוכנים"],
  ["logic", "תנאים והוקים"],
  ["out", "פלטים"],
];

const GENERAL_NODES: readonly NodeDef[] = [
  {
    type: "test-switch",
    group: "source",
    title: "תנאי לניסוי",
    hint: "בחירה מקומית של כן או לא לבדיקת שערים וניתוב.",
    icon: "gate",
    inputs: [],
    outputs: [GATE_OUT],
    fields: [{ id: "on", type: "toggle", label: "התנאי מתקיים", value: true }],
  },
  // Sources
  {
    type: "mic",
    group: "source",
    title: "מיקרופון",
    hint: "קלט שמע חי מהמיקרופון.",
    icon: "mic",
    inputs: [],
    outputs: [AUDIO_OUT],
    fields: [
      { id: "saveTake", label: "שמירת הקלטה", type: "toggle", value: false },
      { id: "echo", label: "ביטול הד", type: "toggle", value: false },
    ],
  },
  {
    type: "camera",
    group: "source",
    title: "מצלמה",
    hint: "זרימת וידאו או צילום ממצלמת המכשיר.",
    icon: "camera",
    inputs: [],
    outputs: [VIDEO_OUT],
    fields: [
      {
        id: "facing",
        label: "מצלמה",
        type: "select",
        value: "back",
        options: [
          ["back", "אחורית"],
          ["front", "קדמית"],
        ],
      },
      {
        id: "mode",
        label: "מצב",
        type: "select",
        value: "live",
        options: [
          ["live", "זרם חי"],
          ["photo", "צילום פריים"],
          ["video", "הקלטת וידאו"],
        ],
      },
    ],
  },
  {
    type: "media-file",
    group: "source",
    title: "קובץ שמע / וידאו",
    hint: "טעינת קובץ קיים, הקלטת Zoom או וידאו.",
    icon: "file",
    inputs: [],
    outputs: [AUDIO_OUT, { ...VIDEO_OUT, id: "video" }],
    fields: [
      {
        id: "path",
        label: "מקור / תבנית קובץ",
        type: "text",
        value: "",
        placeholder: "למשל: הקלטת Zoom או קובץ מצורף",
      },
    ],
  },
  {
    type: "typed-text",
    group: "source",
    title: "טקסט / פרומפט",
    hint: "טקסט התחלתי, הנחיה או שאילתה.",
    icon: "text",
    inputs: [],
    outputs: [TEXT_OUT],
    fields: [
      {
        id: "text",
        label: "תוכן",
        type: "area",
        value: "",
        placeholder: "מה מתחיל את הפייפליין?",
      },
    ],
  },
  {
    type: "schedule-trigger",
    group: "source",
    title: "טריגר תזמון / אירוע",
    hint: "מפעיל את הפייפליין לפי שעה, מחזוריות או Webhook.",
    icon: "calendar",
    inputs: [],
    outputs: [ANY_OUT],
    fields: [
      {
        id: "when",
        label: "מתי להפעיל",
        type: "select",
        value: "manual",
        options: [
          ["manual", "ידני"],
          ["daily", "כל יום"],
          ["hourly", "כל שעה"],
          ["webhook", "Webhook חיצוני"],
        ],
      },
      {
        id: "time",
        label: "שעה",
        type: "text",
        input: "time",
        value: "09:00",
        placeholder: "09:00",
      },
    ],
  },
  {
    type: "thread-trigger",
    group: "source",
    title: "אירוע טרד",
    hint: "מופעל ברגע מסוים בטרד (פתיחה, סיום ריצה, PR מוזג).",
    icon: "hook",
    inputs: [],
    outputs: [ANY_OUT],
    fields: [
      {
        id: "event",
        label: "רגע",
        type: "select",
        value: "run_settled",
        options: [
          ["thread_opened", "פתיחת טרד"],
          ["run_settled", "הסוכן סיים"],
          ["pr_merged", "PR מוזג"],
          ["stalled", "טרד נתקע"],
        ],
      },
    ],
  },

  // Audio
  {
    type: "gtcrn",
    group: "audio",
    title: "ניקוי רעש (NPU)",
    hint: "ניקוי רעש מהיר על ה־NPU (GTCRN).",
    icon: "noise",
    inputs: [AUDIO_IN],
    outputs: [AUDIO_OUT],
    fields: [
      { id: "strength", label: "עוצמה", type: "range", min: 0.1, max: 1, step: 0.1, value: 1 },
      { id: "adaptive", label: "הסתגלות לרעש רקע", type: "toggle", value: true },
    ],
  },
  {
    type: "dpdfnet",
    group: "audio",
    title: "ניקוי רעש מתקדם",
    hint: "ניקוי רעש עמוק להקלטות ופגישות (DPDFNet).",
    icon: "noise",
    inputs: [AUDIO_IN],
    outputs: [AUDIO_OUT],
    fields: [
      { id: "strength", label: "עוצמה", type: "range", min: 0.1, max: 1, step: 0.1, value: 1 },
    ],
  },
  {
    type: "voiceprint",
    group: "audio",
    title: "טביעת קול (NPU)",
    hint: "מזהה אם הדובר הוא הקול השמור שלך על ה־NPU.",
    icon: "fingerprint",
    inputs: [AUDIO_IN],
    outputs: [GATE_OUT],
    fields: [
      {
        id: "model",
        label: "מודל",
        type: "select",
        value: "spk-base",
        options: [
          ["spk-base", "ERes2Net בסיסי · NPU"],
          ["spk-v2", "ERes2Net v2 · NPU"],
        ],
      },
      {
        id: "threshold",
        label: "סף התאמה",
        type: "range",
        min: 0.2,
        max: 0.85,
        step: 0.01,
        value: 0.46,
      },
    ],
  },
  {
    type: "diarize",
    group: "audio",
    title: "הפרדת דוברים",
    hint: "מזהה מי דיבר מתי לאורך ההקלטה.",
    icon: "people",
    inputs: [AUDIO_IN],
    outputs: [p("out", "speakers", "דוברים")],
    fields: [],
  },
  {
    type: "vad",
    group: "audio",
    title: "זיהוי דיבור (VAD)",
    hint: "פותח תנאי רק כשיש דיבור אנושי.",
    icon: "wave",
    inputs: [AUDIO_IN],
    outputs: [GATE_OUT],
    fields: [
      { id: "level", label: "רגישות", type: "range", min: 0.1, max: 0.9, step: 0.05, value: 0.45 },
    ],
  },
  {
    type: "zipformer",
    group: "audio",
    title: "תמלול עברית חי (Zipformer)",
    hint: "תמלול מהיר במכשיר בעברית.",
    icon: "text",
    inputs: [AUDIO_IN],
    outputs: [TEXT_OUT],
    fields: [
      {
        id: "pause",
        label: "הפסקה למשפט",
        type: "range",
        min: 0.4,
        max: 3,
        step: 0.1,
        unit: "שנ׳",
        value: 1.2,
      },
    ],
  },
  {
    type: "whisper",
    group: "audio",
    title: "תמלול מדויק (Whisper Turbo)",
    hint: "תמלול מדויק רב־שפתי להקלטות ופגישות.",
    icon: "globe",
    inputs: [AUDIO_IN],
    outputs: [TEXT_OUT],
    fields: [
      {
        id: "lang",
        label: "שפה",
        type: "select",
        value: "he",
        options: [
          ["he", "עברית"],
          ["en", "אנגלית"],
          ["auto", "אוטומטי"],
        ],
      },
    ],
  },
  {
    type: "listen",
    group: "audio",
    title: "האזנה חיה",
    hint: "משמיע את השמע באוזניות בזמן אמת.",
    icon: "headphones",
    inputs: [AUDIO_IN],
    outputs: [],
    fields: [
      { id: "volume", label: "עוצמה", type: "range", min: 0, max: 1, step: 0.05, value: 0.25 },
    ],
  },

  // Vision
  {
    type: "camera-shader",
    group: "vision",
    title: "עיבוד תמונה / Shader",
    hint: "פילטר, חידוד, עומק או ייצוב על זרם המצלמה.",
    icon: "image",
    inputs: [VIDEO_IN],
    outputs: [VIDEO_OUT],
    fields: [
      {
        id: "effect",
        label: "אפקט",
        type: "select",
        value: "enhance",
        options: [
          ["enhance", "שיפור תאורה וחדות"],
          ["blur-bg", "טשטוש רקע"],
          ["crop", "חיתוך ומסגור"],
        ],
      },
      { id: "intensity", label: "עוצמה", type: "range", min: 0, max: 1, step: 0.05, value: 0.6 },
    ],
  },
  {
    type: "vision-model",
    group: "vision",
    title: "מודל ראייה (Vision)",
    hint: "מזהה אובייקטים, טקסט או תנועה מהמצלמה והופך לתיאור/אירוע.",
    icon: "search",
    inputs: [VIDEO_IN],
    outputs: [TEXT_OUT, { ...GATE_OUT, id: "gate" }],
    fields: [
      {
        id: "task",
        label: "מה לזהות",
        type: "area",
        value: "תיאור הסצנה וזיהוי טקסט או פעולה חשובה",
        placeholder: "מה מודל הראייה צריך לחפש?",
      },
    ],
  },

  // Text
  {
    type: "rewrite",
    group: "text",
    title: "ניסוח מחדש",
    hint: "מודל משכתב, מקצר או מנקה את הטקסט.",
    icon: "edit",
    inputs: [TEXT_IN],
    outputs: [TEXT_OUT],
    fields: [
      { id: "ask", label: "הנחיה", type: "area", value: "", placeholder: "איך לעבד את הטקסט?" },
      { id: "model", label: "מודל", type: "model", none: "ברירת מחדל", answers: true, value: null },
    ],
  },
  {
    type: "summarize",
    group: "text",
    title: "סיכום ונקודות",
    hint: "מסכם תמלול, הקשר או קלט משולב לנקודות ברורות.",
    icon: "wand",
    inputs: [ANY_IN],
    outputs: [TEXT_OUT],
    fields: [
      {
        id: "style",
        label: "סגנון סיכום",
        type: "select",
        value: "concise",
        options: [
          ["concise", "קצר וחד לסריקה בנייד"],
          ["decisions", "החלטות ומשימות המשך"],
          ["detailed", "מפורט"],
        ],
      },
    ],
  },
  {
    type: "translate",
    group: "text",
    title: "תרגום",
    hint: "מתרגם טקסט לשפה אחרת.",
    icon: "globe",
    inputs: [TEXT_IN],
    outputs: [TEXT_OUT],
    fields: [
      {
        id: "to",
        label: "שפת יעד",
        type: "select",
        value: "en",
        options: [
          ["en", "אנגלית"],
          ["he", "עברית"],
        ],
      },
    ],
  },

  // Agents & Memory
  {
    type: "agent-step",
    group: "agent",
    title: "סוכן (Agent)",
    hint: "מריץ סוכן על הקלט (טקסט, שמע מתומלל, ראייה או אירוע).",
    icon: "robot",
    inputs: [ANY_IN],
    outputs: [TEXT_OUT, { ...ANY_OUT, id: "data" }],
    fields: [
      { id: "model", label: "מודל", type: "model", none: "ברירת מחדל", value: null },
      {
        id: "prompt",
        label: "מה הסוכן עושה",
        type: "area",
        value: "",
        placeholder: "הוראות מדויקות לסוכן",
      },
    ],
  },
  {
    type: "decision-engine",
    group: "agent",
    title: "מנוע החלטות",
    hint: "מחליט אם להמשיך, לעצור או לנתב לפי הקשר.",
    icon: "shield",
    inputs: [ANY_IN],
    outputs: [GATE_OUT, { ...TEXT_OUT, id: "text" }],
    fields: [
      {
        id: "question",
        label: "שאלת ההחלטה",
        type: "area",
        value: "",
        placeholder: "למשל: האם נדרשת פעולה של המשתמש?",
      },
    ],
  },
  {
    type: "memory-node",
    group: "agent",
    title: "זיכרון (Lobu / Honcho)",
    hint: "שולף הקשר אישי או שומר עובדה חדשה בזיכרון המשותף.",
    icon: "memory",
    inputs: [ANY_IN],
    outputs: [TEXT_OUT],
    fields: [
      {
        id: "mode",
        label: "פעולה",
        type: "select",
        value: "recall",
        options: [
          ["recall", "שליפת זיכרון רלוונטי"],
          ["store", "שמירת עובדה לזיכרון"],
        ],
      },
    ],
  },
  {
    type: "adaptive-dev",
    group: "agent",
    title: "שיטת פיתוח אדפטיבי",
    hint: "מפעיל זרימת פיתוח אדפטיבי (תכנון → ביצוע → הערכה → אימות).",
    icon: "tidy",
    inputs: [ANY_IN],
    outputs: [TEXT_OUT],
    fields: [
      {
        id: "pipeline",
        label: "שיטה",
        type: "text",
        value: "adaptive-development",
        placeholder: "adaptive-development",
      },
    ],
  },

  // Logic & Hooks
  {
    type: "gate-audio",
    group: "logic",
    title: "שער שמע",
    hint: "מעביר שמע רק כשהתנאי פתוח (או הפוך).",
    icon: "gate",
    inputs: [AUDIO_IN, GATE_IN],
    outputs: [AUDIO_OUT],
    fields: [{ id: "invert", label: "הפוך (להעביר כשלא)", type: "toggle", value: false }],
  },
  {
    type: "gate-text",
    group: "logic",
    title: "שער טקסט",
    hint: "מעביר טקסט רק כשהתנאי פתוח (או הפוך).",
    icon: "gate",
    inputs: [TEXT_IN, GATE_IN],
    outputs: [TEXT_OUT],
    fields: [{ id: "invert", label: "הפוך (להעביר כשלא)", type: "toggle", value: false }],
  },
  {
    type: "logic",
    group: "logic",
    title: "שני תנאים",
    hint: "משלב שני תנאים (וגם / או).",
    icon: "merge",
    inputs: [p("a", "gate", "תנאי א׳"), p("b", "gate", "תנאי ב׳")],
    outputs: [GATE_OUT],
    fields: [
      {
        id: "mode",
        label: "שילוב",
        type: "select",
        value: "and",
        options: [
          ["and", "שניהם יחד (AND)"],
          ["or", "אחד מהם (OR)"],
        ],
      },
    ],
  },
  {
    type: "router",
    group: "logic",
    title: "ניתוב (Router)",
    hint: "מפצל זרימה לשני ענפים לפי תנאי.",
    icon: "branch",
    inputs: [ANY_IN, p("gate", "gate", "תנאי", { optional: true })],
    outputs: [p("yes", ANY, "מתאים"), p("no", ANY, "אחר")],
    fields: [
      {
        id: "rule",
        label: "כשאין תנאי מחובר, הטקסט מכיל",
        type: "text",
        value: "",
        placeholder: "מילה או ביטוי",
      },
    ],
  },

  // Outputs
  {
    type: "draft-out",
    group: "out",
    title: "טיוטת הודעה",
    hint: "מכניס את הפלט אל תיבת ההודעה.",
    icon: "text",
    inputs: [TEXT_IN],
    outputs: [],
    fields: [],
  },
  {
    type: "other-voices",
    group: "out",
    title: "קולות אחרים (תצוגה)",
    hint: "מציג תמלול של דוברים אחרים בנפרד, בלי לזהם את הטיוטה.",
    icon: "people",
    inputs: [TEXT_IN],
    outputs: [],
    fields: [],
  },
  {
    type: "notify",
    group: "out",
    title: "התראה / צלצול",
    hint: "שולח התראה או צלצול כשמתקבל פלט.",
    icon: "bell",
    inputs: [ANY_IN],
    outputs: [],
    fields: [
      { id: "message", label: "כותרת התראה", type: "text", value: "", placeholder: "מה להציג?" },
    ],
  },
  {
    type: "project-script",
    group: "out",
    title: "סקריפט פרויקט",
    hint: "מריץ פקודה או סקריפט בפרויקט הנבחר.",
    icon: "code",
    inputs: [ANY_IN],
    outputs: [TEXT_OUT],
    fields: [
      {
        id: "command",
        label: "פקודה",
        type: "area",
        code: true,
        value: "",
        placeholder: "pnpm ...",
      },
    ],
  },
  {
    type: "create-bead",
    group: "out",
    title: "יצירת Bead / משימה",
    hint: "פותח פריט מעקב חדש ב־Beads מתוך תוצאת הפייפליין.",
    icon: "check",
    inputs: [ANY_IN],
    outputs: [],
    fields: [{ id: "title", label: "כותרת משימה", type: "text", value: "", placeholder: "כותרת" }],
  },
  {
    type: "send-output",
    group: "out",
    title: "שליחה לטרד / פרסום",
    hint: "שולח את התוצאה אל טרד, Thread Page או ערוץ יעד.",
    icon: "send",
    inputs: [ANY_IN],
    outputs: [],
    fields: [
      {
        id: "target",
        label: "יעד",
        type: "select",
        value: "thread",
        options: [
          ["thread", "הטרד הפעיל"],
          ["thread-page", "עדכון Thread Page"],
          ["new-thread", "פתיחת טרד חדש"],
        ],
      },
    ],
  },
];

const GENERAL_KIT = kitOf({
  groups: GENERAL_GROUPS,
  nodes: GENERAL_NODES,
  kinds: {
    audio: { name: "שמע", color: "--audio" },
    video: { name: "וידאו", color: "--events" },
    text: { name: "טקסט", color: "--text" },
    gate: { name: "תנאי", color: "--gate" },
    speakers: { name: "דוברים", color: "--speakers" },
    [ANY]: { name: "נתונים", color: "--primary-ink" },
  },
});

function buildTemplate(
  way: readonly string[],
  cards: Readonly<Record<string, Params>> = {},
): Graph {
  const wires = wiresOf(way);
  const ids = new Set(wires.flatMap((w) => [w.from, w.to]));
  const nodes: BoardNode[] = [...ids].map((id) => {
    const type = kindOfStop(id);
    const def = GENERAL_KIT.defs.get(type);
    return {
      id,
      type,
      x: 0,
      y: 0,
      params: {
        ...(def ? defaults(def) : {}),
        ...cards[id],
      },
    };
  });
  return { nodes, wires: [...wires] };
}

const TEMPLATES: readonly {
  readonly id: string;
  readonly title: string;
  readonly note: string;
  readonly graph: () => Graph;
}[] = [
  {
    id: "blank",
    title: "קנבס ריק חדש",
    note: "לוח חופשי בסגנון n8n: מוסיפים ומחברים כל שילוב של צמתים",
    graph: () => ({ nodes: [], wires: [] }),
  },
  {
    id: "text-gate",
    title: "ניסוי מקומי · טקסט דרך שער",
    note: "שנו את התנאי ובדקו אם הטקסט מגיע לפלט. אין שליחה לשיחה.",
    graph: () =>
      buildTemplate(["typed-text > gate-text > draft-out", "test-switch > gate/gate-text"], {
        "typed-text": { text: "בדיקת שער" },
      }),
  },
  {
    id: "camera-mic-agent",
    title: "מצלמה + מיקרופון + סוכן",
    note: "מחבר וידאו מהמצלמה ושמע מהמיקרופון אל סוכן אחד שמפיק פלט",
    graph: () =>
      buildTemplate(
        [
          "camera > vision-model > agent-step > send-output",
          "mic > gtcrn > zipformer > agent-step",
        ],
        {
          "agent-step": {
            prompt: "שלב בין מה שנראה במצלמה לבין מה שנאמר במיקרופון והחזר סיכום קצר.",
          },
        },
      ),
  },
  {
    id: "meeting-summary",
    title: "הקלטת פגישה → סיכום + Bead",
    note: "מנקה ומתמלל הקלטה, מסכם החלטות ויוצר משימת המשך",
    graph: () =>
      buildTemplate(
        ["media-file > dpdfnet > whisper > summarize > create-bead", "summarize > send-output"],
        { whisper: { lang: "he" }, summarize: { style: "decisions" } },
      ),
  },
  {
    id: "scheduled-agent",
    title: "טריגר מתוזמן → זיכרון → סוכן",
    note: "רץ לפי שעה, שולף הקשר מ־Lobu/Honcho ומעדכן טרד",
    graph: () =>
      buildTemplate(["schedule-trigger > memory-node > agent-step > send-output"], {
        "schedule-trigger": { when: "daily", time: "09:00" },
        "agent-step": { prompt: "הכן תקציר יומי קצר לפי ההקשר השמור." },
      }),
  },
];

const listOf = (values: Values | undefined): readonly SavedGeneralCanvas[] => {
  const raw = values?.[PATH];
  if (!Array.isArray(raw)) return [];
  return (raw as unknown as readonly SavedGeneralCanvas[]).filter(
    (c) =>
      typeof c?.id === "string" &&
      typeof c.name === "string" &&
      Array.isArray(c.graph?.nodes) &&
      Array.isArray(c.graph?.wires),
  );
};

export const general: Pipe = {
  id: "general",
  title: "קנבס כללי",
  note: "לוח חופשי (n8n) לכל שילוב של מצלמה, קול, סוכנים והוקים",
  icon: "boards",
  about:
    "אפשר לבדוק כאן טקסט, תנאים, שערים וניתוב עד לתצוגת הטיוטה. יתר הכרטיסים מיועדים לתכנון בלבד. ניסוי לא שולח הודעות ולא מפעיל סוכנים.",
  sources: (_doc, server) => (server.has("canvases") ? [{ from: "canvases", paths: [PATH] }] : []),
  topics: ["models"],
  speakers: speakersOf,
  kit: () => GENERAL_KIT,
  docs: {
    title: "הקנבסים שלי",
    none: "לוח ריק. לחץ על + כדי להוסיף כל צומת (מיקרופון, מצלמה, סוכן, תנאי או פלט).",
    list: (_see, base) => {
      if (!base) return undefined;
      const saved = listOf(base);
      return [
        ...(saved.some((c) => c.id === BLANK_ID)
          ? []
          : [
              {
                id: BLANK_ID,
                title: "קנבס ריק חדש",
                start: "blank",
                note: "התחלה נקייה · הוסף כל צומת מכל תחום",
              },
            ]),
        ...saved.map((c) => ({
          id: c.id,
          title: c.name,
          note: `${c.graph.nodes.length} צמתים`,
        })),
      ];
    },
    first: (values) => listOf(values)[0]?.id ?? BLANK_ID,
    newId: () => `general-${freshId()}`,
    has: (values, id) => id === BLANK_ID || listOf(values).some((c) => c.id === id),
    without: (values, id) => {
      const saved = listOf(values);
      if (!saved.some((c) => c.id === id)) return undefined;
      return { ...values, [PATH]: saved.filter((c) => c.id !== id) as unknown as Json };
    },
    starts: TEMPLATES.map((t) => ({
      id: t.id,
      title: t.title,
      note: t.note,
      graph: () => t.graph(),
    })),
  },
  toGraph(values, _see, doc) {
    if (!doc) return { nodes: [], wires: [] };
    const found = listOf(values).find((c) => c.id === doc)?.graph;
    return found ? clean(GENERAL_KIT, structuredClone(found)) : { nodes: [], wires: [] };
  },
  fromGraph(graph, base, _see, doc) {
    if (!doc) return { values: base, problems: [], warnings: [] };
    const saved = listOf(base);
    const isBlank = doc === BLANK_ID;
    if (isBlank && graph.nodes.length === 0 && !saved.some((c) => c.id === doc)) {
      return { values: base, problems: [], warnings: [] };
    }
    const existing = saved.find((c) => c.id === doc);
    if (existing && sameCanvas(existing.graph, graph))
      return { values: base, problems: [], warnings: [] };
    const nextItem: SavedGeneralCanvas = {
      id: doc,
      name: existing?.name ?? `קנבס חופשי ${saved.length + 1}`,
      graph,
    };
    const nextList = existing
      ? saved.map((c) => (c.id === doc ? nextItem : c))
      : [...saved, nextItem];
    return {
      values: { ...base, [PATH]: nextList as unknown as Json },
      problems: [],
      warnings: [],
    };
  },
  lacks: (node) => (localSteps.has(node.type) ? undefined : "תכנון בלבד · לא מופעל בניסוי המקומי"),
  main: {
    label: "ניסוי מקומי",
    icon: "play",
    playWhileEditing: true,
    run(desk) {
      desk.look(tryGeneral(desk.board.graph));
      desk.openTab("verify");
    },
  },
  says(node) {
    switch (node.type) {
      case "agent-step":
        return String(node.params.prompt || "סוכן חופשי: הגדר הוראה בכרטיס");
      case "typed-text":
        return String(node.params.text || "הוסף טקסט התחלתי");
      case "schedule-trigger":
        return node.params.when === "manual"
          ? "הפעלה ידנית"
          : `${String(node.params.when)} · ${String(node.params.time ?? "")}`;
      case "other-voices":
        return "קולות אחרים בנפרד מהטיוטה";
      default:
        return undefined;
    }
  },
  headline: (values) => {
    const count = listOf(values).length;
    return count ? `${count} קנבסים שמורים` : "לוח חופשי";
  },
  presets: (): readonly Preset[] =>
    TEMPLATES.map((t) => ({
      id: t.id,
      title: t.title,
      note: t.note,
      graph: () => t.graph(),
    })),
  tabs: [],
};

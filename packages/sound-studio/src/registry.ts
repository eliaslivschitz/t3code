import {
  clean as cleanGraph,
  defaults,
  kitOf,
  type BoardNode,
  type Field as BoardField,
  type Graph as BoardGraph,
  type NodeDef as BoardDef,
  type Port as BoardPort,
} from "./board.ts";
import { megabytes } from "./dom.ts";
import { MODELS } from "./models.ts";
import { READERS, SOUND_NAMES } from "./names.ts";
import type { Device, Kind, Params, ParamValue, Tool } from "./types.ts";

export interface Port extends BoardPort {
  readonly kind: Kind;
}
export type Field = Extract<
  BoardField,
  { readonly type: "range" | "select" | "text" | "area" | "toggle" | "voice" }
>;
export type VoiceKind = "person" | "word";
/** The place in the sound canvas where voices and words are recorded. */
export const VOICES = "voices";
export type Group = "source" | "clean" | "split" | "detect" | "text" | "join" | "out";
export const GROUPS: readonly (readonly [Group, string])[] = [
  ["source", "מאיפה מתחילים"],
  ["clean", "ניקוי וצליל"],
  ["split", "הפרדת קולות"],
  ["detect", "זיהוי"],
  ["text", "טקסט ושפה"],
  ["join", "חיבור ותנאים"],
  ["out", "מה קורה בסוף"],
];
export interface NodeDef extends BoardDef {
  readonly group: Group;
  readonly inputs: readonly Port[];
  readonly outputs: readonly Port[];
  readonly fields: readonly Field[];
  /** The models it needs, which can depend on its settings. */
  readonly models?: (params: Params) => readonly string[];
  /** A ready-made tool of the app instead of a model of the page. Works only inside T3Code+. */
  readonly tool?: Tool;
  /** Rough share of one phone core it takes on the CPU, used only to spread nodes over workers. */
  readonly cost?: number;
  /** It waits for whole sentences or windows, so its answer comes this many seconds later. */
  readonly wait?: number;
  /** It learns from something recorded in the voices list: a person speaking, or one word repeated. */
  readonly voice?: VoiceKind;
  /** Handled by the engine itself, not by a processor. */
  readonly role?: "source" | "sink";
  /** Answers only once, when all the sound has come in. */
  readonly late?: true;
  /** Its sound is as long as what it has to say, so the engine decides when each part is heard. */
  readonly speaks?: true;
}

const AUDIO_IN: Port = { id: "in", kind: "audio", label: "שמע" },
  AUDIO_OUT: Port = { id: "out", kind: "audio", label: "שמע" },
  TEXT_IN: Port = { id: "in", kind: "text", label: "טקסט" },
  TEXT_OUT: Port = { id: "out", kind: "text", label: "טקסט" },
  GATE_IN: Port = { id: "gate", kind: "gate", label: "תנאי" },
  GATE_OUT: Port = { id: "out", kind: "gate", label: "תנאי" },
  EVENT_OUT: Port = { id: "out", kind: "events", label: "אירוע" };
const VOICE: Field = { id: "who", label: "הקול של מי", type: "voice", value: "" };
const PRINTS = {
  id: "model",
  label: "מודל טביעת קול",
  hint: "המודל משווה דיבור לדגימה שנבחרה. התמיכה ב־NPU תלויה גם במכשיר. אחרי ניסיון אפשר לבדוק על מה המודל רץ בפועל.",
  type: "select",
  value: "spk-base",
  options: [
    ["spk-base", "בסיסי, מתאים ל‑NPU"],
    ["spk-v2", "כבד יותר, מתאים ל‑NPU"],
    ["spk-en", "קל, CPU או GPU"],
    ["spk-redim", "ReDimNet, קטן וחדש, CPU"],
  ],
} as const satisfies Field;
const range = (
  id: string,
  label: string,
  value: number,
  min: number,
  max: number,
  step: number,
  unit?: string,
  hint?: string,
): Extract<Field, { type: "range" }> => ({
  id,
  label,
  type: "range",
  value,
  min,
  max,
  step,
  ...(unit ? { unit } : {}),
  ...(hint ? { hint } : {}),
});

const STRENGTH = range(
  "strength",
  "כמה לנקות",
  1,
  0.1,
  1,
  0.1,
  undefined,
  "פחות מזה משאיר חלק מהרעש, והקול נשמע טבעי יותר.",
);

/** Only whoever shows the words reads it. The recognizer writes the same with any value. */
const doubt = (scale: string) =>
  range(
    "doubt",
    "לסמן מילים שהמודל בטוח בהן פחות מ",
    0,
    0,
    100,
    5,
    "%",
    `0 לא מסמן כלום. הסימון לא משנה את הטקסט ולא מתקן אותו. האחוז הוא הציון שהמודל נתן לעצמו, ולא הסיכוי שהמילה נכונה. ${scale}`,
  );

const WHEN: readonly Field[] = [
  {
    id: "when",
    label: "מתי לנקות",
    type: "select",
    value: "always",
    options: [
      ["always", "כל הזמן"],
      ["noisy", "רק כשיש רעש"],
    ],
    hint: "רק כשיש רעש: בשקט המודל לא רץ והקול עובר כמו שהוא. ההחלטה מתחלפת בהפסקות בדיבור.",
  },
  {
    ...range(
      "below",
      "לנקות כשהדיבור חזק מהרעש בפחות מ",
      8,
      0,
      20,
      1,
      "דציבל",
      "גבוה יותר מנקה גם ברעש חלש. ניקוי מלא יכול לפגוע במילים, ולכן כדאי להשוות בניסיון.",
    ),
    when: (p) => p.when === "noisy",
  },
];

const LANGUAGE_FIELDS: readonly Field[] = [
  {
    id: "want",
    label: "התנאי נדלק כשמדברים",
    type: "select",
    value: "iw",
    options: [
      ["iw", "עברית"],
      ["ar", "ערבית"],
      ["en", "אנגלית"],
      ["ru", "רוסית"],
      ["fr", "צרפתית"],
      ["es", "ספרדית"],
      ["yi", "יידיש"],
      ["am", "אמהרית"],
    ],
  },
  range("level", "כמה בטוח", 0.5, 0.1, 0.95, 0.05),
];

export const NODES: readonly NodeDef[] = [
  {
    type: "mic",
    group: "source",
    title: "מיקרופון",
    hint: "מריץ את הפייפליין חי מהמיקרופון. שמירת הקלטה כבויה כברירת מחדל.",
    icon: "mic",
    inputs: [],
    outputs: [AUDIO_OUT],
    fields: [
      {
        id: "saveTake",
        label: "שמירת הקלטה בסיום",
        hint: "כשכבוי, המיקרופון פתוח רק להרצת הפייפליין בלי לשמור עותק קבוע.",
        type: "toggle",
        value: false,
      },
      { id: "echo", label: "ביטול הד של הטלפון", type: "toggle", value: false },
      { id: "noise", label: "ניקוי רעש של הטלפון", type: "toggle", value: false },
      { id: "gain", label: "עוצמה אוטומטית של הטלפון", type: "toggle", value: false },
    ],
    role: "source",
  },
  {
    type: "clip",
    group: "source",
    title: "קובץ או הקלטה",
    hint: "הדוגמה המובנית, הקלטה שמורה או קובץ מהטלפון.",
    icon: "file",
    inputs: [],
    outputs: [AUDIO_OUT],
    fields: [{ id: "clip", label: "מה לנגן", type: "text", value: "demo", placeholder: "" }],
    role: "source",
  },
  {
    type: "typed",
    group: "source",
    title: "טקסט כתוב",
    hint: "כותבים או מדביקים טקסט, ומחברים אותו להקראה.",
    icon: "edit",
    inputs: [],
    outputs: [TEXT_OUT],
    fields: [
      {
        id: "text",
        label: "מה להקריא",
        type: "area",
        value: "",
        placeholder: "לדוגמה: שלום, מה שלומכם היום?",
      },
    ],
    role: "source",
  },

  {
    type: "gtcrn",
    group: "clean",
    title: "ניקוי רעש קל",
    hint: "GTCRN. קטן ומהיר, מוריד רעשי רקע קבועים.",
    icon: "funnel",
    inputs: [AUDIO_IN],
    outputs: [AUDIO_OUT],
    fields: [
      STRENGTH,
      { id: "adaptive", type: "toggle", label: "להחליש את הניקוי בסביבה שקטה", value: false },
      ...WHEN,
    ],
    models: () => ["gtcrn"],
    cost: 0.2,
  },
  {
    type: "dpdfnet",
    group: "clean",
    title: "ניקוי רעש חזק",
    hint: "DPDFNet. מוריד יותר רעש, ועדיין חי.",
    icon: "funnel",
    inputs: [AUDIO_IN],
    outputs: [AUDIO_OUT],
    fields: [STRENGTH, ...WHEN],
    models: () => ["dpdfnet"],
    cost: 0.5,
  },
  {
    type: "zipenhancer",
    group: "clean",
    title: "ניקוי אולפן",
    hint: "ZipEnhancer. הכי איטי ומדויק, מתאים להקלטה שכבר קיימת או ל‑GPU.",
    icon: "funnel",
    inputs: [AUDIO_IN],
    outputs: [AUDIO_OUT],
    fields: [STRENGTH],
    models: () => ["zipenhancer"],
    cost: 3,
    wait: 2,
  },
  {
    type: "clear",
    group: "clean",
    title: "ניקוי Clear",
    hint: "DesertAnt Clear. מנקה קטע שלם בכל פעם, גם על ה‑NPU.",
    icon: "funnel",
    inputs: [AUDIO_IN],
    outputs: [AUDIO_OUT],
    fields: [
      STRENGTH,
      range(
        "piece",
        "אורך כל קטע",
        10,
        5,
        30,
        5,
        "שנ׳",
        "ארוך יותר מדויק יותר, וגם מגיע מאוחר יותר.",
      ),
    ],
    tool: "clear",
    wait: 11,
  },
  {
    type: "highpass",
    group: "clean",
    title: "חיתוך תדרים",
    hint: "מוריד זמזום נמוך ורחש גבוה.",
    icon: "wave",
    inputs: [AUDIO_IN],
    outputs: [AUDIO_OUT],
    fields: [
      { ...range("low", "לחתוך מתחת ל", 90, 20, 400, 10, "הרץ"), compact: true },
      range("high", "לחתוך מעל", 7800, 2000, 7800, 100, "הרץ"),
    ],
  },
  {
    type: "gain",
    group: "clean",
    title: "עוצמה",
    hint: "מיישר עוצמה אוטומטית, או מגביר בכמות קבועה.",
    icon: "volume",
    inputs: [AUDIO_IN],
    outputs: [AUDIO_OUT],
    fields: [
      { id: "auto", label: "יישור אוטומטי", type: "toggle", value: true },
      {
        ...range("db", "הגברה קבועה", 0, -24, 24, 1, "דציבל", "פועלת כשהיישור האוטומטי כבוי."),
        compact: (p) => !p.auto,
      },
    ],
  },

  {
    type: "pitch",
    group: "clean",
    title: "שינוי גובה הקול",
    hint: "מעבה או מדקיק את הקול.",
    icon: "tune",
    inputs: [AUDIO_IN],
    outputs: [AUDIO_OUT],
    fields: [range("steps", "כמה", 4, -12, 12, 1, "חצאי טונים", "מינוס מעבה, פלוס מדקיק.")],
  },
  {
    type: "noise",
    group: "clean",
    title: "הוספת רעש",
    hint: "לבדיקה: מקלקל את הקול בכוונה, כדי לראות מי מתמודד.",
    icon: "noise",
    inputs: [AUDIO_IN],
    outputs: [AUDIO_OUT],
    fields: [
      {
        id: "kind",
        label: "איזה רעש",
        type: "select",
        value: "pink",
        options: [
          ["pink", "רחש של חדר"],
          ["white", "רחש חד"],
          ["hum", "זמזום חשמל"],
        ],
      },
      range("snr", "כמה הקול חזק מהרעש", 10, -5, 30, 1, "דציבל"),
    ],
  },

  {
    type: "isolate",
    group: "split",
    title: "רק הקול הזה",
    hint: "VoxLock. משאיר את הקול השמור ומסיר קולות אחרים. כבד.",
    icon: "person",
    inputs: [AUDIO_IN],
    outputs: [AUDIO_OUT],
    fields: [VOICE],
    models: () => ["iso-enroll", "iso-chunk"],
    cost: 1.6,
    voice: "person",
  },

  {
    type: "pick-speaker",
    group: "split",
    title: "רק דובר מספר…",
    hint: "משמיע דובר אחד מתוך מי שזוהו, ומשתיק את השאר.",
    icon: "person",
    inputs: [AUDIO_IN, { id: "speakers", kind: "speakers", label: "דוברים" }],
    outputs: [AUDIO_OUT, { id: "on", kind: "gate", label: "מדבר עכשיו" }],
    fields: [
      range("speaker", "איזה דובר", 1, 1, 8, 1),
      { id: "alone", label: "להשתיק גם כשמדברים ביחד", type: "toggle", value: false },
    ],
  },

  {
    type: "vad",
    group: "detect",
    title: "יש דיבור?",
    hint: "Silero. נדלק כשמישהו מדבר.",
    icon: "ear",
    inputs: [AUDIO_IN],
    outputs: [GATE_OUT],
    fields: [
      range("level", "רגישות", 0.5, 0.1, 0.9, 0.05, undefined, "נמוך יותר תופס גם לחש."),
      range("hang", "להישאר דלוק אחרי הדיבור", 0.4, 0, 2, 0.1, "שנ׳"),
    ],
    models: () => ["vad"],
    cost: 0.05,
  },
  {
    type: "voiceprint",
    group: "detect",
    title: "זה הקול?",
    hint: "נדלק רק כשהקול השמור מדבר.",
    icon: "fingerprint",
    inputs: [AUDIO_IN],
    outputs: [GATE_OUT],
    fields: [
      VOICE,
      PRINTS,
      {
        id: "verify",
        type: "toggle",
        label: "אימות של כל חצי שנייה בנפרד",
        hint: "גם קטע קצר צריך להתאים לקול השמור, אפילו אם הקטע הקודם התאים.",
        value: false,
      },
      range(
        "threshold",
        "סף דמיון לקול השמור",
        0.45,
        0.1,
        0.9,
        0.01,
        undefined,
        "גבוה יותר חוסם יותר זרים, ולפעמים גם את הקול הנכון.",
      ),
      range("span", "על כמה דיבור להחליט", 1.5, 0.5, 5, 0.5, "שנ׳"),
    ],
    models: (p) => [String(p.model ?? "spk-base")],
    cost: 0.25,
    wait: 0.5,
    voice: "person",
  },
  {
    type: "diarize",
    group: "detect",
    title: "מי מדבר?",
    hint: "מפריד בין דוברים תוך כדי, כולל דיבור חופף.",
    icon: "people",
    inputs: [AUDIO_IN],
    outputs: [{ id: "out", kind: "speakers", label: "דוברים" }],
    fields: [
      VOICE,
      PRINTS,
      range(
        "same",
        "מתי זה אותו דובר",
        0.4,
        0.2,
        0.8,
        0.05,
        undefined,
        "נמוך יותר מאחד יותר, גבוה יותר מפצל יותר.",
      ),
      range("most", "לכל היותר דוברים", 8, 1, 12, 1),
    ],
    models: (p) => ["seg", String(p.model ?? "spk-base")],
    cost: 0.35,
    wait: 1,
    voice: "person",
  },
  {
    type: "who",
    late: true,
    group: "detect",
    title: "מי מדבר, בסוף",
    hint: "DesertAnt Who. שומע את כל ההקלטה ועונה כשהיא נגמרת. עד 20 דקות.",
    icon: "people",
    inputs: [AUDIO_IN],
    outputs: [{ id: "out", kind: "speakers", label: "דוברים" }],
    fields: [],
    tool: "who",
  },
  {
    type: "keyword",
    group: "detect",
    title: "מילת הפעלה שלך",
    hint: "לומד מילה מההקלטה שלך ונדלק כשהיא נאמרת. בלי תמלול.",
    icon: "quote",
    inputs: [AUDIO_IN],
    outputs: [EVENT_OUT, { id: "on", kind: "gate", label: "עכשיו" }],
    fields: [
      { id: "who", label: "איזו מילה", type: "voice", value: "" },
      range(
        "level",
        "כמה דומה",
        0.55,
        0.3,
        0.95,
        0.01,
        undefined,
        "נמוך יותר מגיב יותר, גם בטעות.",
      ),
    ],
    models: () => ["keyword", "vad"],
    cost: 0.2,
    voice: "word",
  },
  {
    type: "sounds",
    group: "detect",
    title: "איזה צליל זה?",
    hint: "EfficientAT. מזהה בכי, דפיקה, מוזיקה, כלב, אזעקה ועוד.",
    icon: "sounds",
    inputs: [AUDIO_IN],
    outputs: [EVENT_OUT, { id: "on", kind: "gate", label: "נשמע עכשיו" }],
    fields: [
      {
        id: "want",
        label: "מה לחפש",
        type: "select",
        value: "",
        options: [["", "הכול"], ...SOUND_NAMES.map(([name]) => [name, name] as const)],
      },
      range("level", "כמה בטוח", 0.3, 0.05, 0.9, 0.05),
    ],
    models: () => ["sounds"],
    cost: 0.3,
    wait: 1,
  },
  {
    type: "language",
    group: "detect",
    title: "באיזו שפה?",
    hint: "VoxLingua. מזהה 107 שפות לפי הצליל.",
    icon: "globe",
    inputs: [AUDIO_IN],
    outputs: [EVENT_OUT, { id: "on", kind: "gate", label: "זו השפה" }],
    fields: LANGUAGE_FIELDS,
    models: () => ["language", "vad"],
    cost: 0.4,
    wait: 2,
  },
  {
    type: "ear",
    group: "detect",
    title: "באיזו שפה? Ear",
    hint: "DesertAnt Ear. אותה שאלה, מודל אחר, גם על ה‑NPU.",
    icon: "globe",
    inputs: [AUDIO_IN],
    outputs: [EVENT_OUT, { id: "on", kind: "gate", label: "זו השפה" }],
    fields: LANGUAGE_FIELDS,
    models: () => ["vad"],
    tool: "ear",
    wait: 2,
  },
  {
    type: "uhm",
    group: "detect",
    title: "היסוסים",
    hint: "DesertAnt Uhm. מוצא בקול אה ואמ. לא נבדק עדיין בעברית. כדי להוריד אותם מהטקסט יש ״בלי היסוסים״.",
    icon: "ear",
    inputs: [AUDIO_IN],
    outputs: [EVENT_OUT],
    fields: [
      {
        id: "bias",
        label: "מה עדיף",
        type: "select",
        value: "balanced",
        options: [
          ["precision", "רק מה שבטוח"],
          ["balanced", "באמצע"],
          ["recall", "לא לפספס"],
        ],
      },
    ],
    tool: "uhm",
    wait: 10,
  },
  {
    type: "turn",
    group: "detect",
    title: "סיים לדבר?",
    hint: "Smart Turn. בכל הפסקה מבדיל בין סוף משפט לעצירה באמצע.",
    icon: "turn",
    inputs: [AUDIO_IN],
    outputs: [EVENT_OUT, { id: "on", kind: "gate", label: "סיים" }],
    fields: [
      range("pause", "אחרי כמה שקט לשאול", 0.3, 0.1, 1.5, 0.1, "שנ׳"),
      range("level", "כמה בטוח", 0.5, 0.1, 0.9, 0.05),
    ],
    models: () => ["turn", "vad"],
    cost: 0.15,
  },

  {
    type: "zipformer",
    group: "text",
    title: "תמלול עברית חי",
    hint: "Zipformer של ivrit.ai. הטקסט מופיע תוך כדי דיבור.",
    icon: "text",
    inputs: [AUDIO_IN],
    outputs: [TEXT_OUT],
    fields: [
      range(
        "pause",
        "אחרי כמה שקט נגמר משפט",
        1,
        0.3,
        3,
        0.1,
        "שנ׳",
        "קצר יותר: המשפטים קצרים יותר, ומה שבא אחריהם, כמו תרגום, מגיע מהר יותר.",
      ),
      {
        id: "early",
        label: "טיוטה מוקדמת",
        type: "toggle",
        value: false,
        hint: "המילים הראשונות מופיעות לפני שהחלון של המודל מתמלא, כניחוש שהתמלול הרגיל מחליף. עולה יותר חישוב, ומדלג כשהמכשיר לא עומד בקצב.",
      },
      {
        ...range("every", "כל כמה זמן לנחש", 0.32, 0.2, 1, 0.04, "שנ׳"),
        when: (p) => p.early === true,
      },
      // Of 300 words in three recordings, 40% marked 36 (19 wrong) and 70% marked 131 (34 wrong). With
      // GTCRN before it, 40% marked 35 (26 wrong) and 70% marked 134 (43 wrong).
      doubt(
        "מילה ארוכה מקבלת ציון נמוך יותר. כדאי להתחיל ב־40%. כבר ב־70% כמעט חצי מהמילים מסומנות, ורובן נכונות.",
      ),
    ],
    models: () => ["asr-enc", "asr-dec", "asr-join"],
    cost: 0.6,
    wait: 1.4,
  },
  {
    type: "tinyasr",
    group: "text",
    title: "תמלול TinyASR",
    hint: "TinyASR של טלגרם. הטקסט מופיע תוך כדי דיבור, עם פיסוק. רץ על המעבד, בהורדה של כ־40MB.",
    icon: "text",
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
        ],
      },
      {
        id: "known",
        label: "מילים שכדאי להכיר",
        type: "text",
        value: "",
        placeholder: "שמות ומונחים",
      },
      {
        id: "place",
        label: "על מה לרוץ",
        type: "select",
        value: "cpu",
        options: [
          ["cpu", "CPU"],
          ["npu", "NPU בניסיון"],
        ],
        hint: "NPU עובד רק ב־T3Code+ בטלפון עם השבב המתאים, ובעברית בלבד. הפעם הראשונה מורידה ברקע עוד כ־450MB דרך הרשת הפרטית, ועד שההורדה מסתיימת התמלול רץ על ה־CPU. כך גם בכל מכשיר אחר, במשפט ארוך מ־24 שניות, או אם ה־NPU נעצר באמצע.",
        when: (p) => p.lang !== "en",
      },
    ],
    cost: 1,
    wait: 1,
  },
  {
    type: "whisper",
    group: "text",
    title: "תמלול מדויק",
    hint: "Whisper Turbo של ivrit.ai. כותב אחרי כל הפסקה. איטי מאוד בלי GPU.",
    icon: "text",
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
          ["auto", "לזהות לבד"],
          ["en", "אנגלית"],
          ["ar", "ערבית"],
          ["ru", "רוסית"],
          ["fr", "צרפתית"],
        ],
      },
      // Of 296 words in the same recordings, with nothing before it, 60% marked 45 (35 wrong).
      doubt(
        "הציונים כאן גבוהים מאלה של Zipformer, אז אותו אחוז לא אומר אותו דבר. כדאי להתחיל ב־60%.",
      ),
    ],
    models: () => ["whisper-enc", "whisper-dec", "vad"],
    cost: 6,
    wait: 5,
  },
  {
    type: "translate",
    group: "text",
    title: "תרגום לאנגלית",
    hint: "Opus. מתרגם כל משפט עברי שהסתיים.",
    icon: "globe",
    inputs: [TEXT_IN],
    outputs: [TEXT_OUT],
    fields: [],
    models: () => ["he-en-enc", "he-en-dec"],
    cost: 0.8,
    wait: 2,
  },
  {
    type: "fluent",
    group: "text",
    title: "בלי היסוסים",
    hint: "מוריד מהטקסט אה, אממ, um וכדומה, בלי מודל ובלי מחשב. שאר המילים נשארות. אחרי התמלול הרגיל של המחשב, הטקסט מופיע משפט אחרי משפט.",
    icon: "cut",
    inputs: [TEXT_IN],
    outputs: [TEXT_OUT],
    fields: [],
  },
  {
    type: "punctuate",
    group: "text",
    title: "פיסוק בקול",
    hint: "כותב סימן במקום המילה: פסיק, נקודה, נקודתיים, סימן שאלה, סימן קריאה, שורה חדשה, פסקה חדשה, וגם comma, period, question mark, new line וכדומה. כשהמילה נשמעת כחלק מהמשפט, כמו ״נקודה חשובה״, היא נשארת. בלי מודל ובלי מחשב. אחרי התמלול הרגיל של המחשב, הטקסט מופיע משפט אחרי משפט.",
    icon: "quote",
    inputs: [TEXT_IN],
    outputs: [TEXT_OUT],
    fields: [],
  },
  {
    type: "speak",
    group: "text",
    title: "הקראה",
    hint: "Blue. קורא טקסט בקול, בעברית ובאנגלית, בלי לשלוח אותו לשום מקום.",
    icon: "volume",
    inputs: [TEXT_IN],
    outputs: [AUDIO_OUT],
    fields: [
      {
        id: "voice",
        label: "הקול",
        type: "select",
        value: "noa",
        options: READERS.map(
          ([file, name, woman]) => [file, `${name} · ${woman ? "אישה" : "גבר"}`] as const,
        ),
      },
      range("speed", "מהירות", 1, 0.7, 1.5, 0.05),
      {
        id: "listener",
        label: "אל מי מדברים",
        type: "select",
        value: "0",
        options: [
          ["0", "לא משנה"],
          ["1", "אל גבר"],
          ["2", "אל אישה"],
        ],
        hint: "קובע איך להגות מילים כמו שלך, אותך ולך.",
      },
    ],
    models: () => ["say-he", "speak-text", "speak-time", "speak-draw", "speak-wave"],
    cost: 1,
    wait: 2,
    speaks: true,
  },
  {
    type: "phrase",
    group: "text",
    title: "נאמר משפט",
    hint: "מופעל כשמישהו אומר את המשפט שכתוב כאן.",
    icon: "quote",
    inputs: [TEXT_IN],
    outputs: [{ id: "out", kind: "events", label: "אירוע" }],
    fields: [
      {
        id: "phrase",
        label: "המשפט",
        type: "text",
        value: "אבא תפתח",
        placeholder: "לדוגמה: אבא תפתח",
      },
      range("level", "כמה מדויק", 0.75, 0.5, 1, 0.05),
    ],
  },

  {
    type: "who-said",
    group: "join",
    title: "מי אמר מה",
    hint: "מחבר תמלול עם דוברים.",
    icon: "chat",
    inputs: [TEXT_IN, { id: "speakers", kind: "speakers", label: "דוברים" }],
    outputs: [TEXT_OUT],
    fields: [],
  },
  {
    type: "gate-audio",
    group: "join",
    title: "מעבר שמע לפי תנאי",
    hint: "מעביר שמע רק כשהתנאי דלוק, ומשתיק את השאר.",
    icon: "gate",
    inputs: [AUDIO_IN, GATE_IN],
    outputs: [AUDIO_OUT],
    fields: [
      { id: "invert", label: "הפוך: להעביר כשהתנאי כבוי", type: "toggle", value: false },
      range(
        "before",
        "לפתוח מעט לפני ואחרי",
        1,
        0,
        2,
        0.05,
        "שנ׳",
        "נמוך יותר עלול לחתוך מילה ראשונה. גבוה יותר מגיע מאוחר יותר, ומכניס קצת ממי שדיבר לפני ואחרי.",
      ),
    ],
  },
  {
    type: "gate-text",
    group: "join",
    title: "טקסט רק כש…",
    hint: "משאיר רק מילים שנאמרו כשהתנאי דלוק.",
    icon: "gate",
    inputs: [TEXT_IN, GATE_IN],
    outputs: [TEXT_OUT],
    fields: [
      { id: "invert", label: "הפוך: להשאיר כשהתנאי כבוי", type: "toggle", value: false },
      range(
        "before",
        "לקחת גם מעט לפני ואחרי",
        0,
        0,
        2,
        0.05,
        "שנ׳",
        "עוזר כשהמילה הראשונה או האחרונה נעלמת.",
      ),
    ],
  },
  {
    type: "logic",
    group: "join",
    title: "שני תנאים",
    hint: "נדלק כששניהם דלוקים, או כשאחד מהם דלוק.",
    icon: "merge",
    inputs: [
      { id: "a", kind: "gate", label: "תנאי א" },
      { id: "b", kind: "gate", label: "תנאי ב" },
    ],
    outputs: [GATE_OUT],
    fields: [
      {
        id: "mode",
        label: "מתי להידלק",
        type: "select",
        value: "and",
        options: [
          ["and", "כששניהם דלוקים"],
          ["or", "כשאחד מהם דלוק"],
        ],
      },
    ],
  },
  {
    type: "mix",
    group: "join",
    title: "ערבוב קולות",
    hint: "מחבר שני מקורות לשמע אחד.",
    icon: "merge",
    inputs: [
      { id: "a", kind: "audio", label: "א" },
      { id: "b", kind: "audio", label: "ב" },
    ],
    outputs: [AUDIO_OUT],
    fields: [range("a", "עוצמה של א", 1, 0, 3, 0.05), range("b", "עוצמה של ב", 1, 0, 3, 0.05)],
  },
  {
    type: "unlock",
    group: "join",
    title: "סיסמת קול",
    hint: "נפתח רק כשהמשפט נאמר בזמן שהתנאי היה דלוק.",
    icon: "lock",
    inputs: [{ id: "in", kind: "events", label: "אירוע" }, GATE_IN],
    outputs: [{ id: "out", kind: "events", label: "אירוע" }],
    fields: [range("share", "כמה מהמשפט חייב להתאים", 0.6, 0.2, 1, 0.05)],
  },

  {
    type: "listen",
    group: "out",
    title: "השמעה חיה",
    hint: "משמיע תוך כדי הקלטה. כדאי עם אוזניות, אחרת המיקרופון שומע את הרמקול.",
    icon: "headphones",
    inputs: [AUDIO_IN],
    outputs: [],
    fields: [{ ...range("volume", "עוצמה", 0.8, 0, 1.5, 0.05), compact: true }],
    role: "sink",
  },
  {
    type: "other-voices",
    group: "out",
    title: "קולות אחרים",
    hint: "מציג ומתמלל קולות של דוברים אחרים בנפרד, בלי להכניס אותם לטיוטה שלך.",
    icon: "people",
    inputs: [TEXT_IN],
    outputs: [],
    fields: [],
    role: "sink",
  },
  {
    type: "signal",
    group: "out",
    title: "צליל ורטט",
    hint: "מגיב כשמגיע אירוע, למשל סיסמה שנפתחה.",
    icon: "bell",
    inputs: [{ id: "in", kind: "events", label: "אירוע" }],
    outputs: [],
    fields: [
      { id: "sound", label: "להשמיע צליל", type: "toggle", value: true },
      { id: "buzz", label: "לרטוט בטלפון", type: "toggle", value: true },
    ],
    role: "sink",
  },
];

export const KIT = kitOf<NodeDef>({
  groups: GROUPS,
  nodes: NODES,
  kinds: {
    audio: { name: "שמע", color: "--audio" },
    gate: { name: "תנאי", color: "--gate" },
    text: { name: "טקסט", color: "--text" },
    speakers: { name: "דוברים", color: "--speakers" },
    events: { name: "אירוע", color: "--events" },
  } satisfies Record<Kind, unknown>,
  between: { "gate>audio": "gate-audio", "gate>text": "gate-text" },
});
export const DEFS = KIT.defs;

export interface GraphNode extends BoardNode {
  device: Device;
  params: Record<string, ParamValue>;
}
export type Graph = BoardGraph<GraphNode>;

export const modelsOf = (node: Pick<GraphNode, "type" | "params">) =>
  DEFS.get(node.type)?.models?.(node.params) ?? [];
/** What choosing a node will download, when that is worth a word. */
export function downloadOf(def: NodeDef) {
  const size = (def.models?.(defaults(def)) ?? []).reduce((a, m) => a + MODELS[m]!.cpu.bytes, 0);
  return size > 5e6 ? `הורדה של ${megabytes(size)}.` : undefined;
}
/** What this device can compute on, beyond the page's own CPU. */
export interface Here {
  /** The page can use the graphics chip by itself. */
  readonly gpu: boolean;
  /** Processors that T3Code+ runs models on for the page. */
  readonly native: ReadonlySet<Device>;
  /** The phone's chip, from an app that can open a model compiled for it. */
  readonly chip?: string | undefined;
  readonly tools: ReadonlySet<Tool>;
}
/** The devices that at least one of the node's models can use here. */
export function devicesOf(node: Pick<GraphNode, "type" | "params">, here: Here): Device[] {
  const names = modelsOf(node),
    { tool } = DEFS.get(node.type)!;
  if (tool) return here.tools.has(tool) ? ["npu", "gpu", "cpu"] : [];
  return (["cpu", "gpu", "npu", "npu-trial", "npu-checked"] as const).filter((d) =>
    names.some((name) => {
      const m = MODELS[name];
      if (!m) return false;
      if (d === "npu") return m.npu !== undefined && here.native.has("npu");
      if (d === "npu-trial") return m.trial !== undefined && here.native.has("npu-trial");
      if (d === "npu-checked") return m.checked !== undefined && here.native.has("npu-checked");
      return m.devices.includes(d) && (d === "cpu" || here.gpu || here.native.has("gpu"));
    }),
  );
}
export const missingHere = (def: NodeDef, here: Here) =>
  def.tool !== undefined && !here.tools.has(def.tool);

export const clean = (graph: Graph) => cleanGraph(KIT, graph);

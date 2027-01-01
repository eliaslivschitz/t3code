import { REHEARING, REHEARING_CARD } from "@t3tools/client-runtime/voice-input/rehearing";
import type { SPEECH_CORRECTION_THRESHOLDS } from "@t3tools/contracts/settings";
import type { Field, NodeDef, Options, Params, Port } from "../board.ts";
import { DEFS, NODES, type VoiceKind } from "../registry.ts";
import { PLACE } from "../npu.ts";
import type { See } from "../see.ts";
import { voicesOf } from "./dictation-voices.ts";
import { builtinSays, hexModels, hexName, LANGUAGES, listedHexModels } from "./dictation-way.ts";

type Thresholds = typeof SPEECH_CORRECTION_THRESHOLDS;
/** Only the types can come from the contracts, so a number that changes there is an error here. */
export const ALWAYS: Thresholds["always"] = 0,
  DOUBTFUL: Thresholds["doubtful"] = 0.45;
/** What runs from the draft to the cards after it. The page draws those wires by itself. */
export const DRAFT = "draft";

const AUDIO = { id: "audio", label: "שמע" },
  TEXT = { id: "text", label: "טקסט" },
  port = (id: string, { id: kind, label }: typeof AUDIO): Port => ({ id, kind, label }),
  /** Sound and words go on through whatever a person puts after them. */
  through = (p: Port): Port =>
    p.kind === AUDIO.id || p.kind === TEXT.id ? { ...p, through: true } : p,
  drafts: Port = { id: DRAFT, kind: DRAFT, label: "הטיוטה", fixed: true };

const isHex = (p: Params) => p.speechEngine === "hex",
  isBuiltin = (p: Params) => p.speechEngine === "builtin";

/** Steps that are no node of the sound canvas. The last three only exist in the owner's words. */
const OWN: readonly NodeDef[] = [
  {
    type: "rewrite",
    group: "text",
    title: "ניסוח מחדש",
    hint: "מודל כותב מחדש את מה שנאמר, לפי מה שביקשת. קורה כשמסיימים לדבר, על הטקסט כולו. עד אז רואים את המילים כמו שנאמרו. כל עוד הכרטיס כאן, המילים נשלחות למודל מכל מכשיר שמכתיבים בו, גם אם התיקונים כבויים בו.",
    icon: "edit",
    inputs: [port("in", TEXT)],
    outputs: [port("out", TEXT)],
    fields: [
      {
        id: "ask",
        type: "area",
        label: "מה לעשות עם הטקסט",
        value: "",
        placeholder: "למשל: לקצר, לסדר בנקודות, או לתקן פיסוק",
      },
      {
        id: "model",
        type: "model",
        label: "המודל",
        none: "כמו בתיקון",
        answers: true,
        value: null,
      },
    ],
  },
  ...(
    [
      ["own-sound", "clean", "צעד משלך על הקול", AUDIO, AUDIO, "למשל: להוריד את הקול של הטלוויזיה"],
      [
        "own-detect",
        "detect",
        "זיהוי משלך",
        AUDIO,
        { id: "gate", label: "תנאי" },
        "למשל: להידלק כשמדברים בלחש",
      ],
      ["own-words", "text", "צעד משלך על הטקסט", TEXT, TEXT, "למשל: לכתוב מספרים בספרות"],
    ] as const
  ).map(([type, group, title, takes, gives, placeholder]): NodeDef => ({
    type,
    group,
    title,
    hint: "כותבים במילים מה צריך לקרות כאן, גם אם המערכת עוד לא יודעת לעשות את זה.",
    icon: "edit",
    inputs: [port("in", takes)],
    outputs: [port("out", gives)],
    fields: [{ id: "ask", type: "area", label: "מה צריך לקרות", value: "", placeholder }],
  })),
];
export const isOwn = (type: string) => type.startsWith("own-");

/** Everything that can stand between the microphone and the draft, next to the usual recognition. */
export const MIDDLE: ReadonlyMap<string, NodeDef> = new Map(
  [...NODES.filter((d) => d.role !== "source"), ...OWN].map((d) => [d.type, d] as const),
);
/** Whose voice, or which word, this kind of card listens for. */
export const voiceKind = (type: string): VoiceKind | undefined => DEFS.get(type)?.voice;
/** Telling speakers apart works without a known voice. */
export const needsVoice = (type: string) => voiceKind(type) !== undefined && type !== "diarize";

/** A step with one way in and one way out, of one kind, can trade places with the one next to it. */
function link({ inputs, outputs }: NodeDef) {
  const [one, more] = inputs,
    kind = one?.kind;
  return more === undefined && kind !== undefined && outputs[0]?.kind === kind && !outputs[1]
    ? { step: kind }
    : {};
}
const middleOn = (see: See): readonly NodeDef[] =>
  [...MIDDLE.values()].map((def) => ({
    ...def,
    ...link(def),
    outputs: def.outputs.map(through),
    fields: [
      ...def.fields.map((f): Field => {
        if (f.type !== "voice") return f;
        const kind = voiceKind(def.type)!;
        return {
          id: f.id,
          label: f.label,
          hint: "אפשר להקליט דגימה חדשה ולבחור אותה כאן. שמירת הפייפליין מעתיקה את הדגימה שנבחרה להגדרות המשותפות.",
          type: "select",
          value: "",
          options: () => [
            ["", !needsVoice(def.type) ? "בלי קול מוכר" : "עוד לא נבחר"],
            ...voicesOf(see, kind),
          ],
        };
      }),
      ...(def.type === "voiceprint"
        ? [
            {
              id: "continuous",
              type: "toggle" as const,
              value: false,
              label: "זיהוי ברצף",
              hint: "ממתינים עוד חצי שנייה כדי לזהות הברות חלשות לפי ההקשר. במעבר בין דוברים עלול להיכנס גם קול אחר.",
              when: (p: Params) => p.verify !== true,
            },
            {
              id: "learn",
              type: "toggle" as const,
              value: false,
              label: "ללמוד מקטעים ברורים בהודעות שנשלחו",
              hint: "רק אחרי שליחה מהטלפון. נשמרת טביעת קול מקומית בלי ההקלטה. גם ברעש אפשר ללמוד מרצף שתואם היטב לקול המקורי. איפוס באולפן קול תחת קולות.",
              when: (p: Params) => p.verify === true,
            },
          ]
        : []),
      ...(def.type === "zipformer"
        ? [
            {
              id: PLACE,
              type: "select" as const,
              value: "cpu",
              label: "על מה לרוץ",
              hint: "NPU עובד רק ב־T3Code+ בטלפון Android, ורק אחרי שהבדיקה כאן למטה עברה בו. בכל מכשיר אחר, גם באייפון ובמחשב, התמלול ממשיך על ה־CPU.",
              options: [
                ["cpu", "CPU"],
                ["npu", "NPU"],
              ] as const,
            },
          ]
        : []),
    ],
  }));

const END = { single: true, main: true } as const;
const endsOn = (see: See): readonly NodeDef[] => {
  const builtin = () => see.get("voice.status")?.builtin,
    /** While a list cannot be read, what is saved is offered too, because nothing says it is gone. */
    orSaved = (list: Options, readable: boolean, saved: unknown, name: string): Options =>
      readable || !saved || list.some(([id]) => id === saved)
        ? list
        : [...list, [String(saved), name]],
    hexChoices = (path: string) => (p: Params) =>
      orSaved(
        hexModels(see).map((m) => [m.id, hexName(m.id)] as const),
        listedHexModels(see).length > 0,
        p[path],
        hexName(p[path]),
      );
  return [
    {
      ...END,
      type: "mic",
      group: "ends",
      title: "המיקרופון",
      hint: "המקור הוא המיקרופון שנבחר במכשיר הזה. כאן אפשר לבדוק לאן השמע נשלח ולפתוח את הגדרות הקול.",
      icon: "mic",
      fixed: true,
      inputs: [],
      outputs: [port("out", AUDIO)],
      fields: [],
    },
    {
      ...END,
      type: "engine",
      group: "ends",
      title: "תמלול במחשב",
      hint: "כאן הקול הופך למילים. אפשר גם להוציא את הכרטיס, ולשים במקומו כרטיס תמלול אחר.",
      icon: "wave",
      inputs: [port("in", AUDIO)],
      outputs: [port("out", TEXT)],
      fields: [
        {
          id: "speechEngine",
          type: "select",
          label: "מנוע התמלול במחשב",
          hint: "Hex כותב תוך כדי דיבור ומזהה שפות. המודל המקומי במחשב מתמלל את כל ההקלטה בסוף.",
          options: [
            ["hex", "Hex"],
            ["builtin", "מודל מקומי במחשב"],
          ],
          value: "builtin",
        },
        {
          id: "hexLive",
          type: "toggle",
          label: "המילים נכנסות תוך כדי דיבור",
          hint: "כשזה כבוי הטקסט נכנס בבת אחת כשמסיימים, ואז אין בדיקה ואין תיקון.",
          value: true,
          when: isHex,
        },
        {
          id: "hexLanguage",
          type: "select",
          label: "באיזו שפה מדברים",
          options: LANGUAGES,
          value: "auto",
          when: isHex,
        },
        {
          id: "hexModel",
          type: "select",
          label: "המודל הראשי",
          options: hexChoices("hexModel"),
          value: "ivrit_whisper_large_v3_turbo",
          when: isHex,
        },
        {
          id: "hexOtherModelEnabled",
          type: "toggle",
          label: "מודל שני, לשפות אחרות",
          hint: "למה שהמודל הראשי לא יודע. כך אפשר לעבור בין עברית לאנגלית באותה הכתבה.",
          value: true,
          when: isHex,
        },
        {
          id: "hexOtherModel",
          type: "select",
          label: "המודל השני",
          options: hexChoices("hexOtherModel"),
          value: "whisper_large_v3_turbo",
          when: (p) => isHex(p) && p.hexOtherModelEnabled === true,
        },
        {
          id: "speechModelId",
          type: "select",
          label: "המודל",
          hint: "מודלים אחרים מורידים בעמוד ההגדרות.",
          options: (p) =>
            orSaved(
              (builtin()?.models ?? [])
                .filter((m) => m.state === "installed" || m.id === p.speechModelId)
                .map((m) => [m.id, m.state === "installed" ? m.name : builtinSays(m.id, see)]),
              builtin() != null,
              p.speechModelId,
              String(p.speechModelId),
            ),
          value: "",
          when: isBuiltin,
        },
        {
          id: "speechAcceleration",
          type: "select",
          label: "על מה הוא רץ",
          options: (p) =>
            orSaved(
              [
                ["auto", "בחירה אוטומטית"],
                ["cpu", "המעבד הרגיל"],
                ...(builtin()?.gpus ?? []).map((g) => [`gpu:${g.id}`, g.name] as const),
              ],
              builtin()?.supported === true,
              p.speechAcceleration,
              "כרטיס המסך שנבחר",
            ),
          value: "auto",
          when: isBuiltin,
        },
        {
          id: "speechModelUnloadTimeout",
          type: "select",
          label: "מתי לפנות את הזיכרון",
          hint: "אחרי זמן כזה בלי הכתבה המודל יוצא מהזיכרון, וההכתבה הבאה מתחילה לאט יותר.",
          options: [
            ["immediately", "מיד"],
            ["min_2", "אחרי 2 דקות"],
            ["min_5", "אחרי 5 דקות"],
            ["min_10", "אחרי 10 דקות"],
            ["min_15", "אחרי 15 דקות"],
            ["hour_1", "אחרי שעה"],
            ["never", "אף פעם"],
          ],
          value: "min_15",
          when: isBuiltin,
        },
        {
          id: "words",
          type: "area",
          label: "מילים שכדאי להכיר",
          hint: "מילה בכל שורה. אחרי נקודתיים אפשר לכתוב איך היא יוצאת בטעות, והיא תוחלף.",
          value: "",
          placeholder: "קובנטיס: קוונטיס, קבנטיס",
          when: isBuiltin,
        },
      ],
    },
    {
      ...END,
      type: "draft",
      group: "ends",
      title: "הטקסט נכנס לטיוטה",
      hint: "בצומת התמלול רואים מה המנוע שמע. כאן רואים מה נכנס לטיוטה אחרי העיבוד. בניסיון בסטודיו זו תצוגה מקדימה בלבד.",
      icon: "text",
      fixed: true,
      inputs: [port("in", TEXT)],
      outputs: [drafts],
      fields: [
        {
          id: "enter",
          type: "select",
          label: "איך הטקסט נכנס",
          hint: "בסיום הדיבור, ״ניסוח מחדש״ שולח את כל התמלול פעם אחת למודל שבחרת בצומת. אם אין תשובה, הטקסט המקורי נשמר.",
          options: [
            ["live", "תוך כדי דיבור"],
            ["once", "הכול בבת אחת, בסוף"],
            ["redo", "תוך כדי דיבור ובסוף ניסוח מחדש"],
          ],
          value: "live",
        },
      ],
    },
    {
      ...END,
      type: "cleanup",
      group: "text",
      title: "ניקוי תמלול",
      hint: "לפני הכניסה לטיוטה, מודל מסדר פיסוק, מספרים ותיקונים שנאמרו בקול. התמלול והטקסט שסביבו נשלחים למודל בלי ההקלטה. ההפעלה וההוראות נשמרות במכשיר הזה.",
      icon: "wand",
      inputs: [port("in", TEXT)],
      outputs: [port("out", TEXT)],
      fields: [
        {
          id: "model",
          type: "model",
          label: "המודל שמסדר",
          hint: "אותו מודל עושה גם את התיקון.",
          none: "המודל הכללי לטקסטים קצרים",
          answers: true,
          value: null,
        },
        {
          id: "mode",
          type: "select",
          label: "הוראות",
          options: [
            ["default", "מובנות"],
            ["custom", "משלי"],
          ],
          value: "",
          when: (p) => Boolean(p.mode),
        },
        {
          id: "instructions",
          type: "area",
          label: "איך לנקות את התמלול",
          placeholder: "למשל: להוסיף פיסוק ולשמור על הניסוח המקורי",
          value: "",
          when: (p) => p.mode === "custom",
        },
        {
          id: "cue",
          type: "text",
          label: "מילה שמסמנת תיקון",
          placeholder: "למשל: בעצם",
          value: "",
          when: (p) => Boolean(p.mode),
        },
      ],
    },
    {
      ...END,
      type: REHEARING_CARD,
      group: "fix",
      title: "תיקון ברקע מהמחשב",
      hint: "המילים נכנסות לטיוטה מיד. אחרי כל כמה משפטים Hex במחשב שומע שוב את הקול שלהם, ומחליף את מה ששמע אחרת. מילים שהשתנו בינתיים בטיוטה נשארות. כשאין מחשב מחובר עם Hex, הטקסט נשאר כמו שנכתב.",
      icon: "computer",
      inputs: [drafts],
      outputs: [drafts],
      fields: [
        {
          id: "wait",
          type: "range",
          label: "כמה להמתין בסוף",
          hint: "כשמסיימים לדבר, הקטע האחרון עוד נשמע שוב. מה שלא תוקן עד אז נשאר כמו שנכתב. באפס לא ממתינים.",
          min: 0,
          max: 10,
          step: 0.5,
          unit: "שנ׳",
          value: REHEARING.wait,
        },
        {
          id: "around",
          type: "range",
          label: "כמה לשמוע מסביב לדיבור",
          hint: "רק כשיש שער לפני התמלול. שער חותך התחלות וסופים של מילים, ולכן Hex שומע לפחות את הזמן הזה לפני הדיבור ואחריו.",
          min: 0,
          max: 2,
          step: 0.1,
          unit: "שנ׳",
          value: REHEARING.around,
        },
      ],
    },
    {
      ...END,
      type: "check",
      group: "fix",
      title: "צריך תיקון?",
      hint: "מנוע ההחלטות קורא את הקטע והטקסט סביבו ומעריך אם יש טעות כתיב או תמלול. הציון מתייחס לקטע כולו, בנפרד מציוני המילים של מנוע התמלול.",
      icon: "shield",
      inputs: [drafts],
      outputs: [drafts],
      fields: [
        {
          id: "strict",
          type: "range",
          label: "סף לשליחה לתיקון",
          hint: "מהסף ומעלה הקטע נשלח למודל. מתחת לסף הטיוטה נשארת כמו שהיא. אם אין תשובה בתוך 2.5 שניות, הקטע עובר לתיקון.",
          min: 5,
          max: 95,
          step: 5,
          unit: "%",
          value: DOUBTFUL * 100,
        },
      ],
    },
    {
      ...END,
      type: "correct",
      group: "fix",
      title: "התיקון",
      hint: "המודל מציע עד שלושה תיקונים לקטע. תיקון שהתקבל מחליף את המילים בטיוטה המקורית. אם ערכת את הטיוטה בינתיים, השינויים שלך נשמרים.",
      icon: "wand",
      fixed: true,
      power: "on",
      inputs: [drafts],
      outputs: [],
      fields: [
        {
          id: "on",
          type: "toggle",
          label: "לתקן טעויות של התמלול",
          hint: "המילים והטקסט שסביבן נשלחים למודל. נבחר בכל מכשיר לעצמו.",
          value: false,
          when: (p) => typeof p.on === "boolean",
        },
        {
          id: "model",
          type: "model",
          label: "המודל שמתקן",
          hint: "אותו מודל גם מסדר טקסט שנכנס בבת אחת.",
          none: "בחירה אוטומטית, קודם Haiku",
          answers: true,
          value: null,
        },
      ],
    },
  ];
};
export const cardsOn = (see: See): readonly NodeDef[] => [
  ...endsOn(see).map((def) => ({ ...def, outputs: def.outputs.map(through) })),
  ...middleOn(see),
];

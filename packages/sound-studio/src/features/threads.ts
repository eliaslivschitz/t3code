import { equalJson } from "@t3tools/client-runtime/studio/changes";
import type { Json } from "@t3tools/client-runtime/studio/protocol";
import { bind, readFrom, shownOn } from "../bind.ts";
import {
  COLUMN,
  kitOf,
  type BoardNode,
  type Field,
  type Graph,
  type NodeDef,
  type Options,
  type Params,
  type Port,
} from "../board.ts";
import { button, h, icon } from "../dom.ts";
import type { PipeEdit } from "../pipe-edit.ts";
import type { Note, Pipe, PipeDesk, Values } from "../pipe.ts";
import type { Chosen, See } from "../see.ts";
import {
  MODEL,
  MODEL_BINDS,
  MODEL_FIELDS,
  MODEL_HINT,
  modelBelow,
  modelSays,
  modelWarnings,
} from "./threads-model.ts";
import {
  ACT,
  ANSWER,
  arrangeRules,
  DECISIONS,
  DONE,
  drawRules,
  emptyOn,
  FLOWS,
  linksOf,
  MOMENTS,
  READY,
  readRules,
  RULE,
  ruleCards,
  ruleNodes,
  RULES,
  ruleSays,
  rulesIn,
  ruleWarnings,
  savedRuleIds,
  settleRules,
  withRule,
} from "./threads-rules.ts";
import { RUNS } from "./threads-runs.ts";

const LIFE = "life",
  AUTO = "auto";
const port = (id: string, kind: string, label: string, more: Partial<Port> = {}): Port => ({
    id,
    kind,
    label,
    ...more,
  }),
  FIXED = { fixed: true } as const,
  prev = port("prev", LIFE, "מה שקדם", FIXED),
  next = port("next", LIFE, "ההמשך"),
  does = port("does", AUTO, "מה קורה לבד"),
  on = port("on", AUTO, "הרגע", FIXED),
  rules = port("rules", RULE, "כללים", { optional: true });

const TRIGGERS: Options = [
  ["cut_by_restart", "נקטעה כשהשרת הופעל מחדש"],
  ["failed_run", "הריצה האחרונה נכשלה"],
  ["unanswered_message", "הודעה שלא קיבלה תשובה"],
  ["promised_next_step", "הסוכן כתב מה הצעד הבא ולא עשה אותו"],
  ["cut_mid_sentence", "ההודעה האחרונה נקטעה באמצע"],
  ["silent_run", "ריצה שלא רשמה כלום הרבה זמן (רק נרשמת לך)"],
  ["wait_cycle", "שתי שיחות שמחכות זו לזו (רק נרשמות לך)"],
];
/** The two that never get a message are nothing without the note to the owner. */
const NOTED = ["silent_run", "wait_cycle"],
  LIMITS: Options = [
    ["wait", "השיחה מחכה לך"],
    ["snooze", "השיחה חוזרת לרשימה"],
    ["resume", "הסוכן ממשיך לבד"],
    ["both", "השיחה חוזרת, והסוכן ממשיך לבד"],
  ];
const judged = (p: Params) => p.judge === true,
  nudged = (p: Params) => p.response !== "owner",
  minutes = (id: string, label: string, min: number, max: number, value: number): Field => ({
    id,
    type: "number",
    label,
    min,
    max,
    unit: "דקות",
    value,
  }),
  sure = (id: string, label: string, min: number, value: number): Field => ({
    id,
    type: "range",
    label,
    min,
    max: 95,
    step: 1,
    unit: "%",
    value,
    when: judged,
  });

const nodes = (see: See): readonly NodeDef[] => {
  const moment = (
      type: string,
      title: string,
      hint: string,
      icon: string,
      more: Partial<NodeDef> = {},
    ): NodeDef => ({
      type,
      group: "life",
      title,
      hint,
      icon,
      inputs: [prev],
      outputs: [next],
      fields: [],
      fixed: true,
      single: true,
      main: true,
      ...more,
    }),
    /** Something the system does by itself at one moment. A lone switch is the card's power. */
    side = (
      type: string,
      title: string,
      hint: string,
      icon: string,
      fields: readonly Field[],
      more: Partial<NodeDef> = {},
    ): NodeDef => ({
      type,
      group: "auto",
      title,
      hint,
      icon,
      inputs: [on],
      outputs: [],
      fields,
      fixed: true,
      single: true,
      ...(fields[0]?.id === "on" ? { power: "on" } : {}),
      ...more,
    }),
    power = (label: string, value: boolean): Field => ({ id: "on", type: "toggle", label, value });
  return [
    moment(
      "sent",
      "השיחה נפתחת",
      "ההודעה הראשונה פותחת שיחה, והשיחה מקבלת לפיה שם. הודעה שנשלחת בזמן שהסוכן עובד מגיעה אליו מיד או מחכה שיסיים, לפי ההגדרה באפליקציה.",
      "send",
      {
        inputs: [],
        outputs: [does, next, rules],
        fields: [
          {
            id: "model",
            type: "model",
            label: "המודל שנותן שם לשיחה",
            hint: "אותו מודל כותב גם נושאים של פרויקט, וגם הודעות קומיט כשלא נבחר להן מודל אחר.",
            none: "לא נבחר מודל",
            answers: true,
            value: null,
          },
          {
            id: "how",
            type: "area",
            label: "איך לקרוא לשיחות",
            value: "",
            placeholder: "למשל: שם קצר בעברית, בלי המילה באג",
          },
        ],
      },
    ),
    moment(
      "works",
      "הסוכן עובד",
      "הסוכן קורא, כותב ומריץ פקודות, עד שהוא מסיים או צריך משהו.",
      "robot",
      {
        outputs: [does, next],
        fields: [
          {
            id: "awake",
            type: "toggle",
            label: "להשאיר את המחשב ער כל עוד סוכן עובד",
            hint: "סגירה של המחשב הנייד עדיין מרדימה אותו.",
            value: true,
          },
          {
            id: "restart",
            type: "toggle",
            label: "להמשיך לבד ריצה שנקטעה בעדכון של השרת",
            hint: "לפרויקט יכולה להיות הגדרה משלו.",
            value: true,
          },
        ],
      },
    ),
    moment(
      "asks",
      "מחכה לך",
      "כשהסוכן צריך אישור או תשובה הוא עוצר, והשיחה מסומנת עד שעונים לו. אפשר לתלות כאן כלל, למשל סקריפט ששולח הודעה.",
      "bell",
      { outputs: [next, rules] },
    ),
    moment(
      DONE,
      "הסוכן סיים",
      "הריצה נגמרה: כרגיל, בכישלון, בעצירה או בביטול. רוב הכללים נתלים כאן.",
      "check",
      {
        outputs: [does, next, rules],
        fields: [
          {
            id: "max",
            type: "number",
            label: "כמה פעולות של כללים בבת אחת",
            hint: "בכל שיחה, בכל הרגעים יחד. כלל שמגיע כשאין מקום מדולג, הוא לא מחכה.",
            min: 1,
            max: 20,
            value: 3,
          },
        ],
      },
    ),
    moment(
      "merged",
      "ה־PR מוזג",
      "רק בשיחה שיש לה PR. מזהים את זה כשהמצב של ה־PR מתעדכן, אז זה יכול לקחת כמה דקות.",
      "branch",
      {
        outputs: [next, rules],
        fields: [
          {
            id: "close",
            type: "select",
            label: "מה עושים עם השיחה",
            value: "close",
            options: [
              ["close", "סוגרים אותה"],
              ["stay", "משאירים אותה פתוחה"],
            ],
          },
        ],
      },
    ),
    moment(
      "closed",
      "השיחה נסגרה",
      "שיחה שנסגרה יורדת מהרשימה של השיחות הפעילות. אפשר לפתוח אותה שוב.",
      "lock",
      {
        outputs: [rules],
        fields: [
          { id: "idle", type: "toggle", label: "לסגור לבד שיחה שלא נגעו בה", value: true },
          {
            id: "days",
            type: "number",
            label: "אחרי כמה זמן",
            min: 1,
            max: 90,
            unit: "ימים",
            value: 7,
            when: (p) => p.idle === true,
          },
          {
            id: "keep",
            type: "toggle",
            label: "שיחה עם PR לא נסגרת בגלל הזמן",
            value: false,
            when: (p) => p.idle === true,
          },
        ],
      },
    ),
    side(MODEL, "המודל של שיחה חדשה", MODEL_HINT, "tune", MODEL_FIELDS),
    side(
      "memory",
      "זיכרון בין שיחות",
      "מה שנאמר בשיחות נשמר, ומה שקשור להודעה חדשה מצורף אליה.",
      "memory",
      [
        power("לזכור בין שיחות", false),
        {
          id: "model",
          type: "model",
          label: "המודל ששולף מה לזכור",
          none: "נבחר לבד",
          value: null,
        },
      ],
    ),
    side(
      "compact",
      "קיצור השיחה",
      "שיחה ארוכה מסוכמת, כדי שההמשך שלה יהיה מהיר וזול יותר.",
      "cut",
      [
        {
          id: "when",
          type: "select",
          label: "מתי לקצר שיחה שנחה",
          value: "onReturn",
          options: [
            ["onReturn", "כשחוזרים אליה"],
            ["beforeCacheExpires", "לבד, לפני שהמטמון שלה פג (בטא)"],
            ["off", "אף פעם"],
          ],
        },
        { id: "beside", type: "toggle", label: "לקצר גם ברקע, בזמן העבודה (בטא)", value: false },
      ],
    ),
    side(
      "limit",
      "כשנגמרת המכסה",
      "מה קורה לשיחה שנעצרה כי נגמרה מכסת השימוש אצל הספק.",
      "pause",
      [
        {
          id: "way",
          type: "select",
          label: "מה קורה כשהמכסה מתחדשת",
          hint: "שיחה שחוזרת לרשימה מושהית עד אז, ולא מופיעה בה.",
          value: "wait",
          options: LIMITS,
        },
      ],
      { outputs: [rules] },
    ),
    side(
      "stall",
      "שיחות שנתקעו",
      "בסוף כל ריצה, ואחר כך כל כמה דקות, נבדק אם השיחה נעצרה באמצע עבודה. כאן בוחרים מה לעשות איתה.",
      "ear",
      [
        power("לחפש שיחות שנתקעו", true),
        {
          id: "response",
          type: "select",
          label: "מה עושים כשנמצאת כזאת",
          hint: "לדחוף זה לשלוח לה הודעה. מה שנרשם לך מופיע ב־Beads.",
          value: "nudge_then_owner",
          options: [
            ["nudge_then_owner", "דוחפים, ואם לא עזר רושמים לך"],
            ["nudge", "רק דוחפים"],
            ["owner", "רק רושמים לך"],
          ],
        },
        {
          id: "text",
          type: "area",
          label: "מה לכתוב לשיחה כשדוחפים אותה",
          hint: "יחד עם זה תמיד נשלחים הסיבה שהשיחה נראית תקועה, ובקשה לבדוק לפני שחוזרים על פעולה ולא להפעיל מחדש את השרת. כשהשדה ריק המערכת מבקשת להמשיך את העבודה.",
          value: "",
          placeholder: "למשל: להמשיך מהמקום שבו נעצרת, ולכתוב מה נשאר",
          when: nudged,
        },
        {
          id: "most",
          type: "number",
          label: "כמה פעמים לדחוף שיחה",
          min: 1,
          max: 5,
          value: 2,
          when: nudged,
        },
        {
          ...minutes("quiet", "אחרי כמה זמן של שקט", 2, 120, 10),
          hint: "זה לבדיקה שחוזרת כל כמה דקות. כשריצה מסתיימת בודקים מיד.",
        },
        { ...minutes("gap", "הפסקה בין דחיפה לדחיפה", 5, 240, 30), when: nudged },
        {
          id: "signs",
          type: "many",
          label: "מה נחשב תקוע",
          options: (p) =>
            TRIGGERS.filter(
              ([sign]) =>
                p.response !== "nudge" ||
                !NOTED.includes(sign) ||
                (p.signs as readonly string[]).includes(sign),
            ),
          value: [],
        },
        {
          id: "judge",
          type: "toggle",
          label: "מנוע ההחלטות בודק אם השיחה באמת תקועה",
          hint: "בלי זה מטפלים רק בשיחה שנקטעה בהפעלה מחדש.",
          value: true,
        },
        {
          id: "always",
          type: "toggle",
          label: "לבדוק כל סיום, גם בלי סימן לתקיעה",
          hint: "גם כשהכול נראה גמור, מנוע ההחלטות בודק אם נשארה עבודה.",
          value: false,
          when: judged,
        },
        sure("stuck", "כמה בטוח שהשיחה תקועה", 50, 70),
        sure("act", "כמה בטוח במה לעשות", 30, 60),
        minutes("every", "כל כמה זמן לבדוק", 1, 60, 5),
        {
          id: "recent",
          type: "number",
          label: "רק שיחות שהיו פעילות ב־",
          min: 1,
          max: 72,
          unit: "השעות האחרונות",
          value: 6,
        },
        {
          ...minutes("silent", "ריצה שקטה נחשבת תקועה אחרי", 5, 240, 20),
          hint: "היא לא מקבלת הודעה, רק נרשמת לך ב־Beads. כשיש עבודה ברקע מחכים לפחות 45 דקות.",
        },
        {
          id: "window",
          type: "number",
          label: "הדחיפות נספרות לאורך",
          min: 1,
          max: 24,
          unit: "שעות",
          value: 3,
          when: nudged,
        },
        {
          id: "kept",
          type: "number",
          label: "כמה שורות היסטוריה לשמור",
          min: 50,
          max: 5000,
          value: 500,
        },
      ],
    ),
    side("suggest", "הצעה להמשך", "אחרי שהסוכן מסיים מופיעה בתיבה הצעה למה לכתוב עכשיו.", "quote", [
      power("להציע את ההודעה הבאה", true),
    ]),
    ...ruleNodes(see),
  ];
};

const WATCH = "stallWatchdog.",
  DAYS = "sidebarAutoSettleAfterDays",
  TITLE_MODEL = "textGenerationModelSelection",
  /** A setting that the server always has. Where nothing is saved, this is what it uses. */
  usual = (node: string, field: string, path: string, value: Json) =>
    bind(node, field, path, (saved) => saved ?? value),
  share = (field: string, key: string, value: number) =>
    bind(
      "stall",
      field,
      WATCH + key,
      (saved) => Math.round(Number(saved ?? value) * 100),
      (shown) => Number(shown) / 100,
    );
const BINDS = [
  ...MODEL_BINDS,
  usual(DONE, "max", "lifecycleHooks.maxActiveRunsPerThread", 3),
  bind("sent", "model", TITLE_MODEL),
  bind(
    "sent",
    "how",
    "threadTitleInstructions",
    (saved) => saved ?? "",
    (shown) => String(shown).trim(),
  ),
  usual("memory", "on", "enableContinuityMemory", false),
  bind("memory", "model", "continuityMemoryExtractionModelSelection"),
  usual("works", "awake", "keepAwakeWhileAgentsWork", true),
  usual("compact", "when", "idleCompaction", "onReturn"),
  usual("compact", "beside", "backgroundCompactionEnabled", false),
  usual("works", "restart", "continueThreadsAfterServerUpdate", true),
  usual("stall", "on", "nudgeStalledThreads", true),
  usual("stall", "response", `${WATCH}response`, "nudge_then_owner"),
  bind(
    "stall",
    "text",
    `${WATCH}nudgeText`,
    (saved) => saved ?? "",
    (shown) => String(shown).trim(),
  ),
  usual("stall", "most", `${WATCH}maxNudges`, 2),
  usual("stall", "quiet", `${WATCH}quietMinutes`, 10),
  usual("stall", "gap", `${WATCH}nudgeCooldownMinutes`, 30),
  bind(
    "stall",
    "signs",
    `${WATCH}triggers`,
    (saved) =>
      TRIGGERS.map(([sign]) => sign).filter(
        (sign) => (saved as Record<string, Json> | null)?.[sign] !== false,
      ),
    (shown, saved) => ({
      ...(saved as Record<string, Json> | null),
      ...Object.fromEntries(TRIGGERS.map(([sign]) => [sign, (shown as string[]).includes(sign)])),
    }),
  ),
  usual("stall", "judge", `${WATCH}useJudge`, true),
  share("stuck", "stalledThreshold", 0.7),
  share("act", "actionConfidence", 0.6),
  usual("stall", "every", `${WATCH}tickMinutes`, 5),
  usual("stall", "recent", `${WATCH}recentHours`, 6),
  usual("stall", "silent", `${WATCH}silentRunMinutes`, 20),
  usual("stall", "window", `${WATCH}nudgeWindowHours`, 3),
  usual("stall", "kept", `${WATCH}historyKept`, 500),
  usual("suggest", "on", "promptSuggestionsEnabled", true),
  usual("closed", "keep", "sidebarAutoSettleKeepPullRequests", false),
  bind(
    "merged",
    "close",
    "sidebarAutoSettleOnMerge",
    (saved) => (saved === false ? "stay" : "close"),
    (shown) => shown === "close",
  ),
];
const SNOOZE = "snoozeLimitedThreads",
  RESUME = "autoResumeLimitedThreads",
  EVERY = `${WATCH}judgeEveryTurn`,
  BOOK = "beads.enabled",
  SIGNS = `${WATCH}triggers`,
  /** The server checks every end only when both of these are on. The canvas has one switch. */
  checksEvery = (values: Values) =>
    values[EVERY] === true &&
    (values[SIGNS] as Record<string, Json> | null | undefined)?.turn_ended !== false;
const PATHS = [
  ...new Set(BINDS.map((b) => b.path)),
  EVERY,
  DAYS,
  SNOOZE,
  RESUME,
  RULES,
  FLOWS,
  DECISIONS,
  // Read only here: a rule that starts a workflow fails while they are off.
  "workflowsEnabled",
  // Read only here: a stalled chat is written down in Beads.
  BOOK,
];

/** Two switches of the server that together say one thing. */
const limitOf = (values: Values) =>
  values[SNOOZE] === true
    ? values[RESUME] === true
      ? "both"
      : "snooze"
    : values[RESUME] === true
      ? "resume"
      : "wait";

/**
 * Where a fixed card stands before the first tidying: only who is left of whom. What the system
 * does by itself stands left of the main line, and the rules come to its right.
 */
const PLACES: Readonly<Record<string, number>> = {
  sent: 0,
  memory: -2,
  [MODEL]: -1,
  works: 0,
  compact: -2,
  limit: -1,
  asks: 0,
  [DONE]: 0,
  stall: -2,
  suggest: -1,
  merged: 0,
  closed: 0,
};
const wire = (from: string, out: string, to: string, into: string) => ({ from, out, to, in: into }),
  WAY = ["sent", "works", "asks", DONE, "merged", "closed"],
  WIRES = [
    ...WAY.slice(1).map((to, i) => wire(WAY[i]!, "next", to, "prev")),
    ...(
      [
        ["sent", ["memory", MODEL]],
        ["works", ["compact", "limit"]],
        [DONE, ["stall", "suggest"]],
      ] as const
    ).flatMap(([moment, sides]) => sides.map((id) => wire(moment, "does", id, "on"))),
  ];

/** What is worth knowing about the things the system does by itself. */
function sideWarnings(values: Values, see: See): readonly Note[] {
  const out: Note[] = [],
    watch = see.get("hooks.watchdog"),
    stall = (text: string) => out.push({ text, node: "stall" });
  if ((values.nudgeStalledThreads ?? true) !== true) return out;
  if (String(values[`${WATCH}nudgeText`] ?? "").length > 2000)
    stall("הטקסט לדחיפה ארוך מדי. עד 2,000 תווים");
  if (values[BOOK] !== true && values[`${WATCH}response`] !== "nudge")
    stall("Beads כבוי, אז שיחה תקועה לא נרשמת לך. מפעילים אותו בקנבס Beads");
  const judges = (values[`${WATCH}useJudge`] ?? true) === true;
  if (judges && see.get("magic.engine")?.ready === false)
    stall("אין מפתח למנוע ההחלטות, אז מטפלים רק בשיחה שנקטעה בהפעלה מחדש");
  else if (watch?.health === "stale") stall("הבדיקה לא רצה בזמן האחרון");
  else if (watch?.health === "error") stall("הבדיקה האחרונה נכשלה");
  else if (judges && watch && watch.counts24h.errors > Math.max(2, watch.counts24h.judgeCalls))
    stall(
      `הבדיקה נכשלה ${watch.counts24h.errors} פעמים ביממה האחרונה, אז שיחות תקועות כמעט לא מתגלות`,
    );
  return out;
}

const activeRules = (values: Values) =>
    rulesIn(values).filter((rule) => rule.enabled && rule.action !== "off").length,
  some = (n: number, one: string, many: string) => (n === 1 ? one : `${n} ${many}`);
function sideSays(node: BoardNode, see: See, desk: PipeEdit): string | undefined {
  const p = node.params;
  switch (node.type) {
    case MODEL:
      return modelSays(desk.reading.values, see);
    case "sent": {
      const model = p.model as unknown as Chosen | null;
      return model
        ? `מקבלת שם מ־${see.model(model)}${p.how ? ", לפי ההנחיה שלך" : ""}`
        : "לא נבחר מודל שנותן שם";
    }
    case "works":
      return `${p.awake === true ? "המחשב נשאר ער" : "המחשב יכול להירדם"} · אחרי עדכון של השרת ${p.restart === true ? "ממשיכים לבד" : "מחכים לך"}`;
    case "asks":
      return "רק כשהוא צריך אישור או תשובה";
    case "merged":
      return p.close === "close" ? "השיחה נסגרת" : "השיחה נשארת פתוחה";
    case DONE: {
      const cards = ruleCards(desk.board.graph),
        active = cards.filter((n) => n.params.on === true && linksOf(desk.board.graph, n).action);
      return cards.length
        ? `${some(active.length, "כלל אחד פועל", "כללים פועלים")}${active.length < cards.length ? ` מתוך ${cards.length}` : ""}`
        : "עוד אין כללים. אפשר להוסיף כלל שבודק כל תשובה";
    }
    case "closed":
      return p.idle === true
        ? `לבד אחרי ${some(Number(p.days), "יום אחד", "ימים")} בלי שינוי${p.keep === true ? ", חוץ משיחה עם PR" : ""}`
        : "רק כשסוגרים אותה";
    case "memory": {
      const model = p.model as unknown as Chosen | null;
      return model ? `שולף: ${see.model(model)}` : "המודל ששולף נבחר לבד";
    }
    case "stall": {
      const most = some(Number(p.most), "דחיפה אחת", "דחיפות"),
        what =
          p.response === "owner"
            ? "נרשמת לך ב־Beads בלי לדחוף אותה"
            : p.response === "nudge"
              ? `עד ${most}, ובלי לרשום לך`
              : `עד ${most}, ואז נרשמת לך ב־Beads`;
      return `${what}${p.judge === true ? "" : " · בלי מנוע ההחלטות"}`;
    }
    case "limit":
      return p.way === "wait"
        ? "השיחה נעצרת ומחכה לך"
        : `כשהיא מתחדשת, ${LIMITS.find(([way]) => way === p.way)?.[1] ?? ""}`;
    case "suggest":
      return "מופיעה בתיבה, ואפשר להתעלם ממנה";
    default:
      return undefined;
  }
}

/** Ways for a chat to go, over the rules that the canvas has. */
const WAYS: readonly {
  readonly title: string;
  readonly note: string;
  readonly cards: Readonly<Record<string, Params>>;
}[] = [
  {
    title: "כמו שהמערכת מגיעה",
    note: "שיחה תקועה מקבלת עד שתי דחיפות ואז נרשמת לך, שיחה שנגמרה לה המכסה מחכה לך, ושיחות ישנות נסגרות אחרי שבוע. הכללים שלך נשארים",
    cards: {
      works: { awake: true, restart: true },
      limit: { way: "wait" },
      stall: { on: true, response: "nudge_then_owner", most: 2, judge: true, always: false },
      merged: { close: "close" },
      closed: { idle: true, days: 7, keep: false },
    },
  },
  {
    title: "הסוכנים ממשיכים לבד",
    note: "כשהמכסה מתחדשת הסוכן ממשיך, כל סיום נבדק, ושיחה תקועה מקבלת עד ארבע דחיפות לפני שהיא נרשמת לך. הכללים שלך נשארים",
    cards: {
      works: { awake: true, restart: true },
      limit: { way: "both" },
      stall: { on: true, response: "nudge_then_owner", most: 4, judge: true, always: true },
    },
  },
  {
    title: "שום דבר לא ממשיך בלי לשאול",
    note: "אף סוכן לא מקבל דחיפה ולא ממשיך אחרי עדכון או אחרי המכסה. מה שנתקע רק נרשם לך, ושיחות נסגרות רק ביד. הכללים שלך נשארים",
    cards: {
      works: { restart: false },
      limit: { way: "wait" },
      stall: { on: true, response: "owner" },
      merged: { close: "stay" },
      closed: { idle: false },
    },
  },
];
const goWay = (graph: Graph, cards: (typeof WAYS)[number]["cards"]): Graph => ({
  ...graph,
  nodes: graph.nodes.map((n) => ({ ...n, params: { ...n.params, ...cards[n.id] } })),
});

/** Adds one of the ready rules to the canvas as it is now, and opens its card. */
function addRule(desk: PipeDesk, ready: (typeof READY)[number]) {
  const { graph, card } = withRule(structuredClone(desk.board.graph), ready, desk.see);
  desk.shell.load(graph);
  desk.goTo(card);
}

export const threads: Pipe = {
  id: "threads",
  title: "שיחות והוקים",
  note: "מה קורה בשיחה לבד, ומה לעשות בכל רגע שלה",
  icon: "hook",
  about:
    "הדרך של שיחה מההודעה הראשונה ועד הסגירה, ומה שהמערכת עושה לבד בכל רגע. על כמעט כל רגע אפשר לתלות כללים: מתי, באיזה תנאי, ומה לעשות. למשל סוכנים שבודקים את העבודה, סקריפט של הפרויקט או תהליך.",
  settings: "hooks",
  code: "apps/server/src/lifecycleHooks, apps/server/src/stallWatchdog, packages/contracts/src/lifecycleHooks.ts",
  sources: () => [{ from: "settings", paths: PATHS }],
  topics: ["projects.all", "projects", "models", "workflows", "magic.engine", "hooks.watchdog"],
  kit: (see) =>
    kitOf({
      groups: [
        ["rule", "כלל"],
        ["do", "מה הכלל עושה"],
        ["life", "הדרך של שיחה"],
        ["auto", "מה קורה לבד"],
      ],
      nodes: nodes(see),
      kinds: {
        [LIFE]: { name: "שלב של השיחה", color: "--audio" },
        [AUTO]: { name: "מה שקורה לבד", color: "--speakers" },
        [RULE]: { name: "כלל", color: "--gate" },
        [ACT]: { name: "פעולה", color: "--text" },
        [ANSWER]: { name: "תשובה", color: "--events" },
      },
    }),
  toGraph(values) {
    const days = values[DAYS] ?? null,
      rules = drawRules(rulesIn(values)),
      fixed = Object.entries(PLACES).map(([type, column]): BoardNode => ({
        id: type,
        type,
        x: column * COLUMN,
        y: 0,
        params: shownOn(BINDS, type, values),
      }));
    // No number of days means that time alone never closes a chat.
    Object.assign(fixed.find((n) => n.id === "closed")!.params, {
      idle: days !== null,
      days: days ?? 7,
    });
    fixed.find((n) => n.id === "limit")!.params.way = limitOf(values);
    fixed.find((n) => n.id === "stall")!.params.always = checksEvery(values);
    return { nodes: [...fixed, ...rules.nodes], wires: [...WIRES, ...rules.wires] };
  },
  fromGraph(graph, base, see) {
    const values = readFrom(BINDS, graph, base),
      { rules, flows, decisions, problems } = readRules(graph, base),
      wrong: Note[] = [...problems],
      close = graph.nodes.find((n) => n.id === "closed")?.params,
      way = graph.nodes.find((n) => n.id === "limit")?.params.way ?? limitOf(base),
      stall = graph.nodes.find((n) => n.id === "stall")?.params,
      every = stall ? stall.always === true : checksEvery(base);
    if (every !== checksEvery(base)) {
      values[EVERY] = every;
      if (every) values[SIGNS] = { ...(values[SIGNS] as object | null), turn_ended: true };
    }
    if (close) {
      const days = close.idle === true ? ((close.days ?? 7) as Json) : null;
      if (!equalJson(days, base[DAYS] ?? null)) values[DAYS] = days;
    }
    if (way !== limitOf(base)) {
      values[SNOOZE] = way === "snooze" || way === "both";
      values[RESUME] = way === "resume" || way === "both";
    }
    if (!equalJson(rules, base[RULES] ?? [])) values[RULES] = rules;
    if (!equalJson(flows, base[FLOWS] ?? [])) values[FLOWS] = flows;
    if (!equalJson(decisions, base[DECISIONS] ?? [])) values[DECISIONS] = decisions;
    if (values[TITLE_MODEL] === null && (base[TITLE_MODEL] ?? null) !== null)
      wrong.push({ node: "sent", text: "צריך לבחור מודל שנותן שמות לשיחות" });
    return {
      values,
      problems: wrong,
      warnings: [
        ...modelWarnings(values, see),
        ...ruleWarnings(graph, values, see),
        ...sideWarnings(values, see),
      ],
    };
  },
  settle: (graph, node, key, base) => settleRules(graph, node, key, base ?? {}),
  arrange: arrangeRules,
  savedIds: savedRuleIds,
  name: (node) => (node.type === "rule" ? String(node.params.name || "כלל בלי שם") : undefined),
  says: (node, see, desk) => ruleSays(node, see, desk) ?? sideSays(node, see, desk),
  below: (node, desk) => {
    const on = MOMENTS.find(([, card]) => card === node.type)?.[0];
    return on
      ? h(
          "div",
          { class: "actions" },
          button("כלל חדש לרגע הזה", "plus", () => addRule(desk, emptyOn(on)), { class: "b" }),
        )
      : modelBelow(node, desk);
  },
  headline: (values) => {
    const n = activeRules(values);
    return n ? some(n, "כלל אחד", "כללים") : "אין כללים";
  },
  presets: (desk: PipeEdit) => [
    {
      operation: "restore",
      title: "מה ששמור עכשיו",
      note: "איך שזה עובד היום, בלי שינויים שעוד לא נשמרו",
      graph: () => (desk.base ? desk.toGraph(desk.base) : structuredClone(desk.board.graph)),
    },
    ...WAYS.map(({ title, note, cards }) => ({
      title,
      note,
      graph: () => goWay(structuredClone(desk.board.graph), cards),
    })),
    ...READY.map((ready) => ({
      operation: "append",
      title: `עוד כלל: ${ready.title}`,
      note: ready.note,
      graph: () => withRule(structuredClone(desk.board.graph), ready, desk.see).graph,
    })),
  ],
  tabs: [RUNS],
  main: {
    label: "כלל חדש",
    icon: "plus",
    run: (desk) =>
      desk.shell.sheet(
        "כלל חדש",
        READY.map((ready) =>
          h(
            "button",
            { type: "button", class: "item", onclick: () => addRule(desk, ready) },
            icon("plus"),
            h("span", { class: "grow" }, h("strong", {}, ready.title), h("small", {}, ready.note)),
          ),
        ),
      ),
  },
  // Only saving rules that hold an action asks for more than the permission to change settings.
  starts: (values, changes) =>
    changes.some((c) => [RULES, FLOWS, DECISIONS].includes(c.path)) &&
    rulesIn(values).some(
      (rule) =>
        rule.action === "decision" ||
        rule.decision !== undefined ||
        [rule, ...(rule.next ?? [])].some((step) => step.agents ?? step.script ?? step.workflow),
    ),
};

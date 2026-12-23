import { equalJson } from "@t3tools/client-runtime/studio/changes";
import type { Json } from "@t3tools/client-runtime/studio/protocol";
import { bind, readFrom, shownOn } from "../bind.ts";
import {
  COLUMN,
  kitOf,
  type BoardNode,
  type Field,
  type NodeDef,
  type Options,
  type Port,
} from "../board.ts";
import { h, icon } from "../dom.ts";
import type { Note, Pipe, PipeDesk, Values } from "../pipe.ts";
import type { Chosen, See } from "../see.ts";
import {
  ACT,
  ANSWER,
  arrangeRules,
  DONE,
  drawRules,
  linksOf,
  READY,
  readRules,
  RULE,
  ruleCards,
  ruleNodes,
  RULES,
  ruleSays,
  rulesIn,
  ruleWarnings,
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
  on = port("on", AUTO, "הרגע", FIXED);

const TRIGGERS: Options = [
  ["cut_by_restart", "נקטעה כשהשרת הופעל מחדש"],
  ["failed_run", "הריצה האחרונה נכשלה"],
  ["unanswered_message", "הודעה שלא קיבלה תשובה"],
  ["promised_next_step", "הסוכן כתב מה הצעד הבא ולא עשה אותו"],
  ["cut_mid_sentence", "ההודעה האחרונה נקטעה באמצע"],
  ["silent_run", "ריצה שלא רשמה כלום הרבה זמן (רק מסומנת לך)"],
  ["wait_cycle", "שתי שיחות שמחכות זו לזו (רק מסומנות לך)"],
];
const judged = (p: Readonly<Record<string, unknown>>) => p.judge === true,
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
    moment("sent", "הודעה נשלחה", "כל הודעה שנשלחת בשיחה, מהתיבה או מסוכן אחר.", "send", {
      inputs: [],
      outputs: [does, next],
    }),
    moment(
      "queue",
      "מחכה בתור",
      "כשהסוכן עוד עובד על משהו, ההודעה מחכה שהוא יסיים ואז נכנסת.",
      "turn",
    ),
    moment(
      "works",
      "הסוכן עובד",
      "הסוכן קורא, כותב ומריץ פקודות, עד שהוא מסיים או צריך משהו.",
      "robot",
      { outputs: [does, next] },
    ),
    moment(
      "asks",
      "מחכה לך",
      "כשהסוכן צריך אישור או תשובה הוא עוצר, והשיחה מסומנת עד שעונים לו.",
      "bell",
    ),
    moment(
      DONE,
      "הסוכן סיים",
      "הריצה נגמרה: כרגיל, בכישלון, בעצירה או בביטול. על הרגע הזה תולים כללים.",
      "check",
      {
        outputs: [does, next, port("rules", RULE, "כללים")],
        fields: [
          {
            id: "max",
            type: "number",
            label: "כמה פעולות של כללים בבת אחת",
            hint: "בכל שיחה. כלל שמגיע כשאין מקום מדולג, הוא לא מחכה.",
            min: 1,
            max: 20,
            value: 3,
          },
        ],
      },
    ),
    moment(
      "closed",
      "השיחה נסגרה",
      "שיחה שנסגרה יורדת מהרשימה של השיחות הפעילות. אפשר לפתוח אותה שוב.",
      "lock",
      { outputs: [does] },
    ),
    side("title", "שם לשיחה", "שיחה חדשה מקבלת שם לפי ההודעה הראשונה שלה.", "edit", [
      {
        id: "model",
        type: "model",
        label: "המודל",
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
    ]),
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
      "awake",
      "מחשב ער",
      "כל עוד סוכן עובד המחשב לא נרדם. סגירת המכסה עדיין מרדימה אותו.",
      "bolt",
      [power("להשאיר את המחשב ער", true)],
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
      "restart",
      "אחרי עדכון",
      "ריצה שנקטעה כי השרת עודכן והופעל מחדש ממשיכה לבד. לפרויקט יכולה להיות הגדרה משלו.",
      "retry",
      [power("להמשיך אחרי עדכון של השרת", true)],
    ),
    side("limit", "כשנגמרת המכסה", "מה קורה לשיחה שנעצרה כי נגמרה מכסת השימוש אצל הספק.", "pause", [
      { id: "snooze", type: "toggle", label: "להשהות את השיחה עד שהמכסה מתחדשת", value: false },
      { id: "resume", type: "toggle", label: "להמשיך לבד כשהמכסה מתחדשת", value: false },
    ]),
    side(
      "stall",
      "שיחות שנתקעו",
      "בסוף כל ריצה, ואחר כך כל כמה דקות, נבדק אם השיחה נעצרה באמצע עבודה. אם כן, היא מקבלת הודעה להמשיך.",
      "ear",
      [
        power("לדחוף שיחות שנתקעו", true),
        { id: "most", type: "number", label: "כמה פעמים לדחוף שיחה", min: 1, max: 5, value: 2 },
        {
          ...minutes("quiet", "אחרי כמה זמן של שקט", 2, 120, 10),
          hint: "זה לבדיקה שחוזרת כל כמה דקות. כשריצה מסתיימת בודקים מיד.",
        },
        minutes("gap", "הפסקה בין דחיפה לדחיפה", 5, 240, 30),
        { id: "signs", type: "many", label: "מה נחשב תקוע", options: TRIGGERS, value: [] },
        {
          id: "judge",
          type: "toggle",
          label: "מנוע ההחלטות בודק לפני שדוחפים",
          hint: "בלי זה רק שיחה שנקטעה בהפעלה מחדש מקבלת דחיפה.",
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
    side(
      "autoclose",
      "סגירה אוטומטית",
      "שיחות שנגמרו נסגרות לבד, כדי שהרשימה תישאר קצרה.",
      "calendar",
      [
        { id: "idle", type: "toggle", label: "לסגור שיחה שלא נגעו בה", value: true },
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
        { id: "merged", type: "toggle", label: "לסגור כשה־PR של השיחה מוזג", value: true },
      ],
    ),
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
  usual(DONE, "max", "lifecycleHooks.maxActiveRunsPerThread", 3),
  bind("title", "model", TITLE_MODEL),
  bind(
    "title",
    "how",
    "threadTitleInstructions",
    (saved) => saved ?? "",
    (shown) => String(shown).trim(),
  ),
  usual("memory", "on", "enableContinuityMemory", false),
  bind("memory", "model", "continuityMemoryExtractionModelSelection"),
  usual("awake", "on", "keepAwakeWhileAgentsWork", true),
  usual("compact", "when", "idleCompaction", "onReturn"),
  usual("compact", "beside", "backgroundCompactionEnabled", false),
  usual("restart", "on", "continueThreadsAfterServerUpdate", true),
  usual("limit", "snooze", "snoozeLimitedThreads", false),
  usual("limit", "resume", "autoResumeLimitedThreads", false),
  usual("stall", "on", "nudgeStalledThreads", true),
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
  usual("autoclose", "keep", "sidebarAutoSettleKeepPullRequests", false),
  usual("autoclose", "merged", "sidebarAutoSettleOnMerge", true),
];
const EVERY = `${WATCH}judgeEveryTurn`,
  SIGNS = `${WATCH}triggers`,
  /** The server checks every end only when both of these are on. The canvas has one switch. */
  checksEvery = (values: Values) =>
    values[EVERY] === true &&
    (values[SIGNS] as Record<string, Json> | null | undefined)?.turn_ended !== false;
const PATHS = [
  ...new Set(BINDS.map((b) => b.path)),
  EVERY,
  DAYS,
  RULES,
  // Read only here: a rule that starts a workflow fails while they are off.
  "workflowsEnabled",
];

/**
 * Where a fixed card stands before the first tidying: only who is left of whom. What the system
 * does by itself stands left of the main line, and the rules come to its right.
 */
const PLACES: Readonly<Record<string, number>> = {
  sent: 0,
  title: -2,
  memory: -1,
  queue: 0,
  works: 0,
  awake: -4,
  compact: -3,
  restart: -2,
  limit: -1,
  asks: 0,
  [DONE]: 0,
  stall: -2,
  suggest: -1,
  closed: 0,
  autoclose: 0,
};
const wire = (from: string, out: string, to: string, into: string) => ({ from, out, to, in: into }),
  WAY = ["sent", "queue", "works", "asks", DONE, "closed"],
  WIRES = [
    ...WAY.slice(1).map((to, i) => wire(WAY[i]!, "next", to, "prev")),
    ...(
      [
        ["sent", ["title", "memory"]],
        ["works", ["awake", "compact", "restart", "limit"]],
        [DONE, ["stall", "suggest"]],
        ["closed", ["autoclose"]],
      ] as const
    ).flatMap(([moment, sides]) => sides.map((id) => wire(moment, "does", id, "on"))),
  ];

/** What is worth knowing about the things the system does by itself. */
function sideWarnings(values: Values, see: See): readonly Note[] {
  const out: Note[] = [],
    watch = see.get("hooks.watchdog"),
    stall = (text: string) => out.push({ text, node: "stall" });
  if ((values.nudgeStalledThreads ?? true) !== true) return out;
  const judges = (values[`${WATCH}useJudge`] ?? true) === true;
  if (judges && see.get("magic.engine")?.ready === false)
    stall("אין מפתח למנוע ההחלטות, אז רק שיחה שנקטעה בהפעלה מחדש מקבלת דחיפה");
  else if (watch?.health === "stale") stall("הבדיקה לא רצה בזמן האחרון");
  else if (watch?.health === "error") stall("הבדיקה האחרונה נכשלה");
  else if (judges && watch && watch.counts24h.errors > Math.max(2, watch.counts24h.judgeCalls))
    stall(
      `הבדיקה נכשלה ${watch.counts24h.errors} פעמים ביממה האחרונה, אז שיחות תקועות כמעט לא מקבלות דחיפה`,
    );
  return out;
}

const activeRules = (values: Values) =>
    rulesIn(values).filter((rule) => rule.enabled && rule.action !== "off").length,
  some = (n: number, one: string, many: string) => (n === 1 ? one : `${n} ${many}`);
function sideSays(node: BoardNode, see: See, desk: PipeDesk): string | undefined {
  const p = node.params;
  switch (node.type) {
    case "sent":
      return "מהתיבה, מסוכן אחר או ממשימה מתוזמנת";
    case "queue":
      return "רק כשהסוכן עוד עסוק";
    case "works":
      return "קורא, כותב ומריץ פקודות";
    case "asks":
      return "רק כשהוא צריך אישור או תשובה";
    case DONE: {
      const cards = ruleCards(desk.board.graph),
        active = cards.filter((n) => n.params.on === true && linksOf(desk.board.graph, n).action);
      return cards.length
        ? `${some(active.length, "כלל אחד פועל", "כללים פועלים")}${active.length < cards.length ? ` מתוך ${cards.length}` : ""}`
        : "עוד אין כללים. אפשר להוסיף כלל שבודק כל תשובה";
    }
    case "closed":
      return "יורדת מהרשימה, ואפשר לפתוח אותה שוב";
    case "title": {
      const model = p.model as unknown as Chosen | null;
      return model ? `${see.model(model)}${p.how ? " · לפי ההנחיה שלך" : ""}` : "לא נבחר מודל";
    }
    case "memory": {
      const model = p.model as unknown as Chosen | null;
      return model ? `שולף: ${see.model(model)}` : "המודל ששולף נבחר לבד";
    }
    case "awake":
      return "כל עוד סוכן עובד";
    case "restart":
      return "ריצה שנקטעה ממשיכה לבד";
    case "limit": {
      const said = [p.snooze === true && "מושהית", p.resume === true && "ממשיכה לבד"].filter(
        Boolean,
      );
      return said.length ? `השיחה ${said.join(" ו")}` : "השיחה נעצרת ומחכה לך";
    }
    case "stall":
      return `עד ${some(Number(p.most), "דחיפה אחת", "דחיפות")}, בסוף ריצה או אחרי ${p.quiet} דקות של שקט${p.judge === true ? "" : " · בלי מנוע ההחלטות"}`;
    case "suggest":
      return "מופיעה בתיבה, ואפשר להתעלם ממנה";
    case "autoclose": {
      const said = [
        p.idle === true && `אחרי ${some(Number(p.days), "יום אחד", "ימים")} בלי שינוי`,
        p.merged === true && "כשה־PR מוזג",
      ].filter(Boolean);
      return said.length ? said.join(" · ") : "שיחות לא נסגרות לבד";
    }
    default:
      return undefined;
  }
}

/** Adds one of the ready rules to the canvas as it is now, and opens its card. */
function addRule(desk: PipeDesk, ready: (typeof READY)[number]) {
  const { graph, card } = withRule(structuredClone(desk.board.graph), ready, desk.see);
  desk.shell.load(graph);
  desk.goTo(card);
}

export const threads: Pipe = {
  id: "threads",
  title: "שיחות והוקים",
  note: "מה קורה בשיחה לבד, ומה לעשות כשהסוכן מסיים",
  icon: "hook",
  about:
    "הדרך של שיחה מההודעה ועד הסגירה, ומה שהמערכת עושה לבד בכל רגע. על הרגע שבו הסוכן מסיים תולים כללים: סוכנים שבודקים את העבודה, סקריפט של הפרויקט או תהליך.",
  settings: "hooks",
  sources: () => [{ from: "settings", paths: PATHS }],
  topics: ["projects", "models", "workflows", "magic.engine", "hooks.watchdog"],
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
        [LIFE]: { name: "הדרך של השיחה", color: "--audio" },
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
    Object.assign(fixed.find((n) => n.id === "autoclose")!.params, {
      idle: days !== null,
      days: days ?? 7,
    });
    fixed.find((n) => n.id === "stall")!.params.always = checksEvery(values);
    return { nodes: [...fixed, ...rules.nodes], wires: [...WIRES, ...rules.wires] };
  },
  fromGraph(graph, base, see) {
    const values = readFrom(BINDS, graph, base),
      { rules, problems } = readRules(graph, base),
      wrong: Note[] = [...problems],
      close = graph.nodes.find((n) => n.id === "autoclose")?.params,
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
    if (!equalJson(rules, base[RULES] ?? [])) values[RULES] = rules;
    if (values[TITLE_MODEL] === null && (base[TITLE_MODEL] ?? null) !== null)
      wrong.push({ node: "title", text: "צריך לבחור מודל שנותן שמות לשיחות" });
    return {
      values,
      problems: wrong,
      warnings: [...ruleWarnings(graph, values, see), ...sideWarnings(values, see)],
    };
  },
  settle: (graph, node, key, base) => settleRules(graph, node, key, base ?? {}),
  arrange: arrangeRules,
  name: (node) => (node.type === "rule" ? String(node.params.name || "כלל בלי שם") : undefined),
  says: (node, see, desk) => ruleSays(node, see, desk) ?? sideSays(node, see, desk),
  headline: (values) => {
    const n = activeRules(values);
    return n ? some(n, "כלל אחד", "כללים") : "אין כללים";
  },
  presets: (desk: PipeDesk) =>
    READY.map((ready) => ({
      title: ready.title,
      note: ready.note,
      graph: () => withRule(structuredClone(desk.board.graph), ready, desk.see).graph,
    })),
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
    changes.some((c) => c.path === RULES) &&
    rulesIn(values).some((rule) => rule.agents ?? rule.script ?? rule.workflow),
};

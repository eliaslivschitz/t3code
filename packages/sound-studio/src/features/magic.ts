import type { Json } from "@t3tools/client-runtime/studio/protocol";
import { bind, optional, readFrom, shownOn } from "../bind.ts";
import { COLUMN, kitOf, type BoardNode, type Graph, type NodeDef, type Port } from "../board.ts";
import type { Note, Pipe, PipeDesk, Values } from "../pipe.ts";
import type { Chosen, ModelRow, See } from "../see.ts";
import { HISTORY, TRY } from "./magic-runs.ts";
import { DESTINATIONS, isStage, PREFIX, stagesOf, type Stage } from "./magic-stages.ts";

const at = (key: string) => PREFIX + key;

const TEXT = "text",
  KNOW = "know",
  PLAN = "plan",
  SEND = "send",
  DONE = "done";
const port = (id: string, kind: string, label: string, more: Partial<Port> = {}): Port => ({
    id,
    kind,
    label,
    ...more,
  }),
  FIXED = { fixed: true } as const,
  planIn = port("plan", PLAN, "התוכנית", FIXED),
  planOut = port("plan", PLAN, "התוכנית");

const EFFORTS = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "ultracode",
  "ultrathink",
  "persistent",
] as const;

const nodes = (see: See): readonly NodeDef[] => {
  const step = (def: Omit<NodeDef, "fixed" | "single">): NodeDef => ({
    ...def,
    fixed: true,
    single: true,
  });
  return [
    step({
      type: "from-thread",
      group: "start",
      title: "הודעה בשיחה קיימת",
      hint: "מה שכתבת או הכתבת בשיחה פתוחה.",
      icon: "chat",
      inputs: [],
      outputs: [port("text", TEXT, "הטקסט")],
      power: "on",
      fields: [{ id: "on", type: "toggle", label: "לבדוק לאן לשלוח", value: false }],
    }),
    step({
      type: "from-draft",
      group: "start",
      title: "טיוטה של שיחה חדשה",
      hint: "מה שכתבת לפני שהשיחה נפתחה. גם סוכן שמבקש עוזר של ספק אחר בלי לבחור מודל מקבל מכאן הצעה.",
      icon: "edit",
      inputs: [],
      outputs: [port("text", TEXT, "הטקסט")],
      power: "on",
      fields: [{ id: "on", type: "toggle", label: "לבדוק לאן לשלוח", value: false }],
    }),
    step({
      type: "skip",
      main: true,
      group: "start",
      title: "מה עובר ישר",
      hint: "הודעה עם קובץ, או פקודה שמתחילה ב־/ או ב־!, נשלחת כרגיל בלי בדיקה.",
      icon: "funnel",
      inputs: [port("text", TEXT, "הטקסט", { many: true, ...FIXED })],
      outputs: [port("text", TEXT, "הטקסט")],
      fields: [],
    }),
    step({
      type: "memory",
      group: "know",
      title: "הזיכרון",
      hint: "מה שהזיכרון יודע וקשור להודעה. מחכים לו קצת יותר משנייה.",
      icon: "memory",
      inputs: [],
      outputs: [port("know", KNOW, "מידע")],
      power: "on",
      fields: [{ id: "on", type: "toggle", label: "להשתמש בזיכרון", value: true }],
    }),
    step({
      type: "guide",
      group: "know",
      title: "ההנחיות שלך",
      hint: "הכללים שלך במילים. קוראים אותם כשבוחרים יעד ומודל. רק כשהמנוע מחלק למשימות הוא עוד לא רואה אותם.",
      icon: "text",
      inputs: [],
      outputs: [port("know", KNOW, "מידע")],
      fields: [
        {
          id: "all",
          type: "area",
          label: "כללי",
          value: "",
          placeholder: "למשל: באגים שמצאתי תמיד הולכים לשיחה חדשה",
        },
        {
          id: "projects",
          type: "area",
          label: "על פרויקטים",
          value: "",
          placeholder: "איך לבחור פרויקט",
        },
        {
          id: "models",
          type: "area",
          label: "על מודלים",
          value: "",
          placeholder: "איך לבחור מודל",
        },
      ],
    }),
    step({
      type: "projects",
      group: "know",
      title: "פרויקטים נוספים",
      hint: "אפשר לשלוח אליהם מכל שיחה. אם לא בחרת, הפרויקט של T3 Code נוסף לבד, אם הוא במחשב הזה.",
      icon: "folder",
      inputs: [],
      outputs: [port("know", KNOW, "מידע")],
      fields: [{ id: "list", type: "many", label: "הפרויקטים", options: see.projects, value: [] }],
    }),
    step({
      type: "models",
      group: "know",
      title: "המודלים לבחירה",
      hint: "מהם בוחרים מודל לשיחה חדשה, לפיצול ולשיחת צד.",
      icon: "tune",
      inputs: [],
      outputs: [port("know", KNOW, "מידע")],
      fields: [
        { id: "list", type: "models", label: "המודלים", value: [] },
        {
          id: "efforts",
          type: "many",
          label: "רמות מאמץ מותרות",
          hint: "הבחירה היא בין הרמות שסומנו. בלי סימון, או כשאין למודל אף אחת מהן, הוא עובד ברמה הרגילה שלו.",
          options: EFFORTS.map((e) => [e, e] as const),
          value: [],
        },
      ],
    }),
    step({
      type: "context",
      main: true,
      group: "know",
      title: "אוסף את המצב",
      hint: "השיחה הזאת, השיחות הפתוחות, הפרויקטים והמודלים הזמינים.",
      icon: "search",
      inputs: [
        port("text", TEXT, "ההודעה", FIXED),
        port("know", KNOW, "מה שידוע", { many: true, ...FIXED }),
      ],
      outputs: [port("plan", PLAN, "התוכנית", { one: true })],
      fields: [],
    }),
    {
      type: "engine",
      main: true,
      group: "decide",
      title: "מנוע ההחלטות",
      hint: "מחלק למשימות אם עוד לא חילקו, ובוחר לאן לשלוח ועם איזה מודל. מהיר וזול.",
      icon: "gate",
      inputs: [port("plan", PLAN, "התוכנית")],
      outputs: [port("plan", PLAN, "התוכנית", { one: true })],
      step: PLAN,
      fields: [],
    },
    {
      type: "agent",
      main: true,
      group: "decide",
      title: "סוכן",
      hint: "מודל שקורא הכול, מחלק למשימות ובוחר לאן ועם איזה מודל. איטי ויסודי יותר.",
      icon: "robot",
      inputs: [port("plan", PLAN, "התוכנית")],
      outputs: [port("plan", PLAN, "התוכנית", { one: true })],
      step: PLAN,
      fields: [
        {
          id: "model",
          type: "model",
          label: "המודל",
          hint: "אותו מודל לכל שלבי הסוכן.",
          none: "לא נבחר מודל",
          answers: true,
          value: null,
        },
      ],
    },
    step({
      type: "stuck",
      main: true,
      group: "safety",
      title: "אם אין החלטה",
      hint: "כששלב נכשל או לא ענה בזמן, קופצים ישר לכאן.",
      icon: "retry",
      inputs: [port("plan", PLAN, "התוכנית")],
      outputs: [planOut],
      fields: [
        {
          id: "then",
          type: "select",
          label: "מה עושים",
          value: "",
          options: [
            ["", "מראה שגיאה, והטיוטה נשארת"],
            ["hold", "משאיר את ההודעה בתיבה"],
            ["continue", "שולח כרגיל, לשיחה הזאת"],
          ],
        },
      ],
    }),
    step({
      type: "linked",
      main: true,
      group: "safety",
      title: "משימות שתלויות זו בזו",
      hint: "כשמשימה אחת צריכה לחכות לאחרת.",
      icon: "branch",
      inputs: [planIn],
      outputs: [planOut],
      fields: [
        {
          id: "then",
          type: "select",
          label: "מה עושים",
          value: "",
          options: [
            ["", "שואל רק אם משימה צריכה תוצאה של אחרת"],
            ["review", "שואל גם אם רק הסדר חשוב"],
            ["hold", "משאיר בתיבה"],
            ["together", "שולח יחד לאותו מקום"],
          ],
        },
      ],
    }),
    step({
      type: "gate",
      main: true,
      group: "safety",
      title: "כמה בטוח צריך להיות",
      hint: "מתחת לזה הוא שואל אותך לפני שהוא שולח.",
      icon: "shield",
      inputs: [planIn],
      outputs: [planOut],
      fields: [
        { id: "always", type: "toggle", label: "תמיד לשאול", value: false },
        {
          id: "sure",
          type: "range",
          label: "לשלוח לבד מ־",
          min: 0,
          max: 100,
          step: 1,
          unit: "%",
          value: 85,
          when: (p) => p.always !== true,
        },
      ],
    }),
    step({
      type: "view",
      group: "after",
      title: "הפרטים ליד ההודעה",
      hint: "מה הוא מתכוון לעשות ולמה. כשהם נפתחים לבד, הבדיקה מתחילה עוד בזמן הכתיבה.",
      icon: "text",
      inputs: [planIn],
      outputs: [],
      fields: [
        {
          id: "details",
          type: "select",
          label: "מתי לראות אותם",
          value: "compact",
          options: [
            ["compact", "נפתחים בלחיצה"],
            ["expanded", "נפתחים לבד"],
          ],
        },
      ],
    }),
    step({
      type: "undo",
      main: true,
      group: "safety",
      title: "זמן לביטול",
      hint: "סופר לאחור לפני שליחה למקום אחר. מה שנשאר בשיחה הזאת נשלח מיד.",
      icon: "undo",
      inputs: [planIn],
      outputs: [port("send", SEND, "משלוח")],
      fields: [
        {
          id: "seconds",
          type: "number",
          label: "כמה זמן",
          min: 0,
          max: 3600,
          unit: "שניות",
          value: 6,
        },
        {
          id: "back",
          type: "select",
          label: "אחרי ביטול",
          value: "sendHere",
          options: [
            ["sendHere", "נשלחת לשיחה הזאת"],
            ["keepDraft", "חוזרת לתיבה"],
          ],
        },
      ],
    }),
    ...DESTINATIONS.map(([, type, icon, title, hint]) =>
      step({
        type,
        group: "where",
        title,
        hint: `${hint}.`,
        icon,
        inputs: [port("send", SEND, "משלוח", FIXED)],
        outputs: [port("done", DONE, "מה שנשלח")],
        power: "on",
        fields: [{ id: "on", type: "toggle", label: "מותר לשלוח לכאן", value: true }],
      }),
    ),
    step({
      type: "record",
      main: true,
      group: "after",
      title: "רישום משימות",
      hint: "פותח משימה ב־Beads אחרי שההודעה התקבלה.",
      icon: "check",
      inputs: [port("done", DONE, "מה שנשלח", { many: true, ...FIXED })],
      outputs: [port("done", DONE, "מה שנשלח")],
      fields: [
        {
          id: "when",
          type: "select",
          label: "מתי",
          value: "",
          options: [
            ["", "רק על הודעות שלי"],
            ["all", "גם על הודעות של סוכנים"],
            ["never", "אף פעם"],
          ],
        },
      ],
    }),
    step({
      type: "open",
      main: true,
      group: "after",
      title: "לעבור ליעד",
      hint: "פותח את השיחה שקיבלה את ההודעה, אם יש רק אחת כזאת.",
      icon: "play",
      inputs: [port("done", DONE, "מה שנשלח", FIXED)],
      outputs: [],
      power: "on",
      fields: [{ id: "on", type: "toggle", label: "לעבור לשיחה שנבחרה", value: false }],
    }),
  ];
};

const rows = (value: Json) => (Array.isArray(value) ? value : []) as readonly Json[],
  ALL = DESTINATIONS.map(([kind]) => kind as string),
  // What the saved settings hold for one model, and the row that shows it.
  toRow = (r: Json) => {
    const { instanceId, model, note, effort } = r as Record<string, Json>;
    return { model: { instanceId: instanceId!, model: model! }, note: note!, effort: effort! };
  },
  fromRow = (r: Json) => {
    const { model, note, effort } = r as unknown as ModelRow & { readonly effort?: Json };
    return {
      instanceId: model?.instanceId ?? "",
      model: model?.model ?? "",
      note,
      effort: effort ?? null,
    };
  };
const BINDS = [
  bind("from-thread", "on", at("enabled")),
  bind("from-draft", "on", at("newThreadEnabled")),
  optional("memory", "on", at("useMemory"), true),
  bind("guide", "all", at("instructions")),
  bind("guide", "projects", at("projectInstructions")),
  bind("guide", "models", at("modelInstructions")),
  bind("projects", "list", at("systemProjectIds")),
  bind(
    "models",
    "list",
    at("modelRotation"),
    (saved) => rows(saved).map(toRow),
    (shown) => rows(shown).map(fromRow),
  ),
  bind("models", "efforts", at("allowedEfforts")),
  optional("stuck", "then", at("onNoDecision"), ""),
  optional("linked", "then", at("onDependency"), ""),
  bind(
    "gate",
    "sure",
    at("autoConfidence"),
    (saved) => Math.round(Number(saved) * 1000) / 10,
    (shown) => Number(shown) / 100,
  ),
  optional("gate", "always", at("requireConfirmation"), false),
  bind("view", "details", at("detailLevel")),
  bind(
    "undo",
    "seconds",
    at("undoMs"),
    (saved) => Number(saved ?? 6000) / 1000,
    (shown) => (shown === 6 ? null : Math.round(Number(shown) * 1000)),
  ),
  optional("undo", "back", at("undoAction"), "sendHere"),
  bind(
    "record",
    "when",
    at("recordTasks"),
    (saved) => (saved === null ? "" : saved === true ? "all" : "never"),
    (shown) => (shown === "" ? null : shown === "all"),
  ),
  optional("open", "on", at("openDestination"), false),
];
const PATHS = [
  ...new Set(BINDS.map((b) => b.path)),
  at("pipeline"),
  at("agentModelSelection"),
  at("allowedDestinations"),
  // Read only here: without it the memory card has nothing to give.
  "enableContinuityMemory",
];

/** Where a card stands before the first tidying: it only decides who is left of whom. */
const COLUMNS: Readonly<Record<string, number>> = {
  "from-draft": 0,
  "from-thread": 1,
  guide: -2,
  memory: -1,
  skip: 0,
  projects: 1,
  models: 2,
  "to-here": -2,
  "to-thread": -1,
  "to-side": 0,
  "to-fork": 1,
  "to-new": 2,
  view: 1,
};
const wire = (from: string, out: string, to: string, into: string) => ({ from, out, to, in: into }),
  WIRES = [
    wire("from-thread", "text", "skip", "text"),
    wire("from-draft", "text", "skip", "text"),
    wire("skip", "text", "context", "text"),
    ...["memory", "guide", "projects", "models"].map((id) => wire(id, "know", "context", "know")),
    wire("stuck", "plan", "linked", "plan"),
    wire("linked", "plan", "gate", "plan"),
    wire("gate", "plan", "view", "plan"),
    wire("gate", "plan", "undo", "plan"),
    ...DESTINATIONS.flatMap(([, id]) => [
      wire("undo", "send", id, "send"),
      wire(id, "done", "record", "done"),
    ]),
    wire("record", "done", "open", "done"),
  ];

/** Puts other deciding stages in the same canvas. */
function withStages(graph: Graph, stages: readonly Stage[], model: Json): Graph {
  const rest = graph.nodes.filter((n) => !isStage(n)),
    kept = new Set(rest.map((n) => n.id)),
    added = stages.map((type, i): BoardNode => ({
      id: `stage-${i}`,
      type,
      x: 0,
      y: 0,
      params: type === "agent" ? { model } : {},
    })),
    way = ["context", ...added.map((n) => n.id), "stuck"];
  return {
    nodes: [...rest, ...added],
    wires: [
      ...graph.wires.filter((w) => kept.has(w.from) && kept.has(w.to) && w.to !== "stuck"),
      ...way.slice(1).map((to, i) => wire(way[i]!, "plan", to, "plan")),
    ],
  };
}

const PRESETS: readonly (readonly [title: string, note: string, stages: readonly Stage[]])[] = [
  ["פשוט", "מנוע ההחלטות לבד. זו ברירת המחדל", ["engine"]],
  ["מנוע ואז סוכן", "הסוכן מחליט אחרון, ורואה מה המנוע בחר", ["engine", "agent"]],
  ["סוכן ואז מנוע", "הסוכן מחלק למשימות, והמנוע בוחר לאן", ["agent", "engine"]],
  ["בדיקה נוספת", "המנוע בוחר שוב אחרי הסוכן", ["engine", "agent", "engine"]],
];

function warningsOf(values: Values, graph: Graph, see: See): readonly Note[] {
  const out: Note[] = [],
    get = (key: string) => values[at(key)] ?? null,
    may = (rows(get("allowedDestinations") ?? ALL) as readonly string[]).filter((k) =>
      ALL.includes(k),
    ),
    goesOn = get("onNoDecision") === "continue",
    asks = get("requireConfirmation") === true,
    engine = see.get("magic.engine");
  if (get("enabled") !== true && get("newThreadEnabled") !== true)
    out.push({ text: "הודעות נשלחות כרגיל, בלי בדיקה", node: "from-thread" });
  for (const n of stagesOf(graph).steps) {
    const chosen = n.params.model as unknown as Chosen | null | undefined,
      provider = see.get("models")?.find((p) => p.id === chosen?.instanceId);
    if (n.type === "agent" && !chosen)
      out.push({
        node: n.id,
        text:
          goesOn && may.includes("here") && !asks
            ? "לא נבחר מודל, אז כל הודעה תישלח לשיחה הזאת בלי בדיקה"
            : "לא נבחר מודל, אז השלב הזה תמיד ייכשל",
      });
    else if (n.type === "agent" && see.get("models") && !provider?.ready)
      out.push({ node: n.id, text: "הספק של המודל הזה לא זמין עכשיו במחשב הזה" });
    else if (n.type === "engine" && engine?.ready === false)
      out.push({ node: n.id, text: "אין מפתח למנוע ההחלטות, אז השלב הזה ייכשל" });
  }
  if (!may.length) out.push({ node: "undo", text: "אין לאן לשלוח. כל הודעה תישאר בתיבה" });
  if (
    !rows(get("modelRotation")).length &&
    ["new", "fork", "sideChat"].some((k) => may.includes(k))
  )
    out.push({ node: "models", text: "אין מודלים ברשימה, אז לא ייפתחו שיחות חדשות לבד" });
  if (goesOn && (asks || !may.includes("here")))
    out.push({
      node: "stuck",
      text: asks
        ? "בחרת תמיד לשאול, אז ההודעה תישאר בתיבה"
        : "אסור לשלוח לשיחה הזאת, אז ההודעה תישאר בתיבה",
    });
  if (get("undoAction") !== "keepDraft" && may.length && !may.includes("here"))
    out.push({ node: "undo", text: "אסור לשלוח לשיחה הזאת, אז אחרי ביטול ההודעה חוזרת לתיבה" });
  if (get("useMemory") !== false && values.enableContinuityMemory === false)
    out.push({ node: "memory", text: "הזיכרון כבוי בהגדרות הכלליות, אז אין ממנו מידע" });
  return out;
}

export const magic: Pipe = {
  id: "magic",
  title: "Magic Composer",
  note: "לאן הולכת כל הודעה, ומי מחליט",
  icon: "wand",
  about:
    "כל הודעה ששולחים עוברת כאן קודם: מחלקים אותה למשימות, ובוחרים לכל משימה לאן היא הולכת ועם איזה מודל. אפשר להוסיף, להזיז ולהוריד שלבים של מנוע ושל סוכן.",
  settings: "magic-composer",
  sources: () => [{ from: "settings", paths: PATHS }],
  topics: ["projects", "models", "magic.engine"],
  kit: (see) =>
    kitOf({
      groups: [
        ["start", "מאיפה זה מתחיל"],
        ["know", "מה הוא יודע"],
        ["decide", "מי מחליט"],
        ["safety", "מתי לעצור"],
        ["where", "לאן זה הולך"],
        ["after", "מה קורה אחרי"],
      ],
      nodes: nodes(see),
      kinds: {
        [TEXT]: { name: "טקסט", color: "--text" },
        [KNOW]: { name: "מידע", color: "--speakers" },
        [PLAN]: { name: "תוכנית", color: "--audio" },
        [SEND]: { name: "משלוח", color: "--gate" },
        [DONE]: { name: "מה שנשלח", color: "--events" },
      },
    }),
  toGraph(values, see) {
    const may = (values[at("allowedDestinations")] ?? ALL) as readonly string[],
      place = (type: string): BoardNode => ({
        id: type,
        type,
        x: (COLUMNS[type] ?? 0) * COLUMN,
        y: 0,
        params: shownOn(BINDS, type, values),
      });
    const fixed: Graph = {
      nodes: nodes(see)
        .filter((d) => d.fixed)
        .map((d) => place(d.type)),
      wires: [...WIRES],
    };
    for (const [kind, id] of DESTINATIONS)
      fixed.nodes.find((n) => n.id === id)!.params = { on: may.includes(kind) };
    return withStages(
      fixed,
      (values[at("pipeline")] ?? ["engine"]) as readonly Stage[],
      values[at("agentModelSelection")] ?? null,
    );
  },
  fromGraph(graph, base, see) {
    const values = readFrom(BINDS, graph, base),
      { steps, problems } = stagesOf(graph),
      node = (id: string) => graph.nodes.find((n) => n.id === id)!,
      wrong: Note[] = [...problems],
      put = (key: string, now: Json, usual: Json) => {
        const was = base[at(key)] ?? null,
          text = JSON.stringify(now);
        if (text === JSON.stringify(was ?? usual)) return;
        values[at(key)] = text === JSON.stringify(usual) ? null : now;
      };
    if (!steps.length && !problems.length)
      wrong.push({ text: "צריך לפחות שלב אחד שמחליט", node: "context" });
    if (!wrong.length)
      put(
        "pipeline",
        steps.map((n) => n.type),
        ["engine"],
      );
    const agents = steps.filter((n) => n.type === "agent");
    if (agents.length) {
      const model = (agents[0]!.params.model ?? null) as Json;
      if (JSON.stringify(model) !== JSON.stringify(base[at("agentModelSelection")] ?? null))
        values[at("agentModelSelection")] = model;
    }
    const allowed = DESTINATIONS.filter(([, id]) => node(id).params.on === true).map(([k]) => k);
    // Its order in the settings means nothing, so only another choice counts as a change.
    if (
      JSON.stringify(allowed) !==
      JSON.stringify(
        ALL.filter((k) => ((base[at("allowedDestinations")] ?? ALL) as string[]).includes(k)),
      )
    )
      put("allowedDestinations", allowed, ALL);
    for (const [key, field] of [
      ["instructions", "all"],
      ["projectInstructions", "projects"],
      ["modelInstructions", "models"],
    ] as const)
      if (String(values[at(key)]).length > 4000)
        wrong.push({
          node: "guide",
          text: `"${{ all: "כללי", projects: "על פרויקטים", models: "על מודלים" }[field]}" ארוך מדי. עד 4,000 תווים`,
        });
    const list = node("models").params.list as unknown as readonly ModelRow[];
    if (list.some((r) => !r.model)) wrong.push({ node: "models", text: "יש שורה בלי מודל" });
    if (list.some((r) => r.note.length > 600))
      wrong.push({ node: "models", text: "ההסבר על מודל ארוך מדי. עד 600 תווים" });
    if (list.length > 64) wrong.push({ node: "models", text: "אפשר עד 64 מודלים" });
    if (rows(node("projects").params.list as Json).length > 8)
      wrong.push({ node: "projects", text: "אפשר עד 8 פרויקטים" });
    return { values, problems: wrong, warnings: warningsOf(values, graph, see) };
  },
  /** The server keeps one agent model, so every agent stage shows the same one. */
  settle(graph, node, key, base) {
    if (node.type !== "agent") return;
    const others = graph.nodes.filter((n) => n.type === "agent" && n !== node);
    if (key === "model")
      for (const n of others) n.params = { ...n.params, model: node.params.model };
    else if (key === "")
      node.params = {
        ...node.params,
        model: others[0]?.params.model ?? base?.[at("agentModelSelection")] ?? null,
      };
  },
  says(node, see, desk) {
    const { params } = node;
    switch (node.type) {
      case "from-thread":
      case "from-draft":
        return params.on === true ? "בודק לאן לשלוח" : "נשלחת כרגיל";
      case "skip":
        return "קובץ מצורף, או פקודה שמתחילה ב־/ או ב־!";
      case "context":
        return "שיחות פתוחות, פרויקטים ומודלים";
      case "memory":
        return "מה שקשור להודעה";
      case "guide":
        return (
          [params.all, params.projects, params.models].find(Boolean)?.toString() ?? "עוד אין הנחיות"
        );
      case "projects":
        return (params.list as readonly string[]).length
          ? undefined
          : ["to-new", "to-thread"].some((id) => desk.board.node(id)?.params.on === true)
            ? "T3 Code נוסף לבד, אם הוא כאן"
            : "לא נבחרו פרויקטים";
      case "models": {
        const { length } = params.list as readonly unknown[];
        return length > 1 ? `${length} מודלים` : length ? "מודל אחד" : "עוד אין מודלים";
      }
      case "engine": {
        const { engine } = see.get("magic.engine") ?? {};
        return engine === undefined ? "" : engine === "jev" ? "Jev" : "Gemini";
      }
      case "agent": {
        const chosen = params.model as unknown as Chosen | null,
          effort = chosen?.options?.find((o) => typeof o.value === "string")?.value;
        return chosen
          ? `${see.model(chosen)}${effort === undefined ? "" : ` · ${effort}`}`
          : "לא נבחר מודל";
      }
      case "gate":
        return params.always === true ? "תמיד שואל אותך" : `שולח לבד מ־${params.sure}%`;
      case "undo":
        return params.seconds === 0 ? "בלי זמן לביטול" : `${params.seconds} שניות לפני שליחה`;
      case "open":
        return params.on === true ? "עובר לשיחה שנבחרה" : "נשאר במקום";
      default: {
        const to = DESTINATIONS.find(([, id]) => id === node.type);
        return to?.[4];
      }
    }
  },
  headline: (values) => {
    const on = [values[at("enabled")], values[at("newThreadEnabled")]].filter((v) => v === true);
    return on.length === 2 ? "פועל" : on.length ? "פועל חלקית" : "כבוי";
  },
  presets: (desk: PipeDesk) =>
    PRESETS.map(([title, note, stages]) => ({
      title,
      note,
      graph: () => {
        const { graph } = desk.board,
          agent = graph.nodes.find((n) => n.type === "agent"),
          model = agent?.params.model ?? desk.base?.[at("agentModelSelection")] ?? null;
        return withStages(structuredClone(graph), stages, model as Json);
      },
    })),
  tabs: [TRY, HISTORY],
  main: { label: "לנסות", icon: "play", run: (desk) => desk.openTab(TRY.id) },
};

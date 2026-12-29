import type {
  MagicComposerAnswerEffect,
  MagicComposerFlow,
} from "@t3tools/contracts/magicComposer";
import { equalJson } from "@t3tools/client-runtime/studio/changes";
import { isMagicComposerStepType } from "@t3tools/client-runtime/studio/magic-flow";
import type { Json } from "@t3tools/client-runtime/studio/protocol";
import { bind, optional, readFrom, sameCanvas, shownOn } from "../bind.ts";
import {
  COLUMN,
  defaults,
  kindOfStop,
  kitOf,
  wiresOf,
  type BoardNode,
  type Graph,
  type NodeDef,
} from "../board.ts";
import { button, complain, h } from "../dom.ts";
import type { PipeEdit } from "../pipe-edit.ts";
import type { Note, Pipe, Values } from "../pipe.ts";
import type { Chosen, See } from "../see.ts";
import type { Preset } from "../shell.ts";
import { effectWarning } from "./magic-questions.ts";
import { HISTORY, trialCard, TRY } from "./magic-runs.ts";
import {
  DESTINATIONS,
  ENDS,
  isStage,
  PREFIX,
  reached,
  STARTS,
  TAIL,
  TRIAL,
} from "./magic-stages.ts";
import { DOCS, originOf, sourcesOf } from "./magic-scopes.ts";
import {
  cardOf,
  changesFor,
  into,
  KNOW,
  LATER,
  on,
  OWN,
  savedWay,
  stepDefs,
  stepProblems,
  stepSays,
  WAY,
  WAY_PATHS,
  wayOn,
} from "./magic-steps.ts";

const at = (key: string) => PREFIX + key;
const SEND = "send",
  DONE = "done",
  ALL = DESTINATIONS.map(([kind]) => kind as string);

/** The cards that are always there: where a message comes from, and what becomes of it. */
const edgeDefs = (): readonly NodeDef[] => {
  const sample = { id: "sample", kind: TRIAL, label: "ניסיון", fixed: true } as const;
  const card = (def: Omit<NodeDef, "fixed" | "single">): NodeDef => ({
      ...def,
      fixed: true,
      single: true,
    }),
    end = (type: string, title: string, hint: string, icon: string) =>
      card({
        type,
        group: "end",
        floor: true,
        title,
        hint,
        icon,
        inputs: [{ ...into, optional: true }],
        outputs: [],
        fields: [],
      });
  return [
    card({
      type: TRIAL,
      group: "start",
      title: "קלט לניסיון",
      hint: "הדוגמה לא נשמרת בקנבס או בהגדרות.",
      icon: "play",
      inputs: [],
      outputs: [{ id: "sample", kind: TRIAL, label: "הודעה לדוגמה" }],
      fields: [],
    }),
    card({
      type: "from-thread",
      group: "start",
      title: "הודעה בשיחה קיימת",
      hint: "מה שכתבת או הכתבת בשיחה פתוחה. הודעה עם קובץ, או פקודה שמתחילה ב־/ או ב־!, תמיד נשלחת כרגיל בלי לעבור כאן.",
      icon: "chat",
      inputs: [sample],
      outputs: [on()],
      power: "on",
      fields: [
        { id: "on", type: "toggle", label: "לבדוק לאן לשלוח", value: false },
        {
          id: "shadow",
          type: "toggle",
          label: "מצב צל (בדיקה ברקע בלי לעצור שליחה)",
          value: false,
        },
      ],
    }),
    card({
      type: "from-draft",
      group: "start",
      title: "טיוטה של שיחה חדשה",
      hint: "מה שכתבת לפני שהשיחה נפתחה. גם סוכן שמבקש עוזר של ספק אחר בלי לבחור מודל מקבל מכאן הצעה. הודעה עם קובץ, או פקודה, תמיד נשלחת כרגיל.",
      icon: "edit",
      inputs: [sample],
      outputs: [on()],
      power: "on",
      fields: [{ id: "on", type: "toggle", label: "לבדוק לאן לשלוח", value: false }],
    }),
    {
      ...end(
        "send",
        "נשלחת ליעד שנבחר",
        "לפני שליחה למקום אחר יש זמן לבטל. מה שנשאר בשיחה הזאת נשלח מיד, ורק הודעה שנוסחה מחדש מחכה גם כאן.",
        "undo",
      ),
      main: true,
      outputs: [{ id: "send", kind: SEND, label: "משלוח" }],
      fields: [
        {
          id: "seconds",
          type: "number",
          label: "כמה זמן אפשר לבטל",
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
        {
          id: "details",
          type: "select",
          label: "הפרטים ליד ההודעה",
          hint: "מה עומד לקרות ולמה. כשהם נפתחים לבד, הבדיקה מתחילה עוד בזמן הכתיבה.",
          value: "compact",
          options: [
            ["compact", "נפתחים בלחיצה"],
            ["expanded", "נפתחים לבד"],
          ],
        },
      ],
    },
    end("straight", "נשלחת כרגיל", "לאן שהיא נכתבה, בלי לבחור ובלי לשאול.", "send"),
    end("stay", "נשארת בתיבה", "לא נשלחת. היא מחכה לך במקום שבו היא נכתבה.", "pause"),
    ...DESTINATIONS.map(([, type, icon, title, hint]) =>
      card({
        type,
        group: "where",
        title,
        hint: `${hint}.`,
        icon,
        inputs: [{ id: "send", kind: SEND, label: "משלוח", fixed: true }],
        outputs: [{ id: "done", kind: DONE, label: "מה שנשלח" }],
        power: "on",
        fields: [{ id: "on", type: "toggle", label: "מותר לשלוח לכאן", value: true }],
      }),
    ),
    card({
      type: "record",
      main: true,
      group: "after",
      title: "רישום משימות",
      hint: "פותח משימה ב־Beads אחרי שההודעה התקבלה.",
      icon: "check",
      inputs: [{ id: "done", kind: DONE, label: "מה שנשלח", many: true, fixed: true }],
      outputs: [{ id: "done", kind: DONE, label: "מה שנשלח" }],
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
    card({
      type: "open",
      main: true,
      group: "after",
      title: "לעבור ליעד",
      hint: "פותח את השיחה שקיבלה את ההודעה, אם יש רק אחת כזאת.",
      icon: "play",
      inputs: [{ id: "done", kind: DONE, label: "מה שנשלח", fixed: true }],
      outputs: [],
      power: "on",
      fields: [{ id: "on", type: "toggle", label: "לעבור לשיחה שנבחרה", value: false }],
    }),
  ];
};

/** The settings that hold for every message, whichever way it takes. */
const BINDS = [
  bind("from-thread", "on", at("enabled")),
  optional("from-thread", "shadow", at("shadowMode"), false),
  bind("from-draft", "on", at("newThreadEnabled")),
  bind(
    "send",
    "seconds",
    at("undoMs"),
    (saved) => Number(saved ?? 6000) / 1000,
    (shown) => (shown === 6 ? null : Math.round(Number(shown) * 1000)),
  ),
  optional("send", "back", at("undoAction"), "sendHere"),
  bind("send", "details", at("detailLevel")),
  bind(
    "record",
    "when",
    at("recordTasks"),
    (saved) => (saved === null ? "" : saved === true ? "all" : "never"),
    (shown) => (shown === "" ? null : shown === "all"),
  ),
  optional("open", "on", at("openDestination"), false),
];
const RULES = [...BINDS.map((b) => b.path), ...WAY_PATHS, at("allowedDestinations")],
  // Read only here: without it the memory card has nothing to give.
  SHARED = ["enableContinuityMemory"];
/** The rules that one card holds. */
const rulesOn = (type: string) => {
  const own = BINDS.filter((b) => b.node === type).map((b) => b.path);
  if (own.length) return own;
  if (DESTINATIONS.some(([, id]) => id === type)) return [at("allowedDestinations")];
  return TAIL.has(type) || type === TRIAL || (ENDS as readonly string[]).includes(type)
    ? []
    : WAY_PATHS;
};

/** Where a card stands before the first tidying: it only decides who is left of whom. */
const COLUMNS: Readonly<Record<string, number>> = {
  "from-draft": 0,
  "from-thread": 1,
  guide: -2,
  memory: -1,
  projects: 1,
  models: 2,
  straight: -1,
  stay: 1,
  "to-here": -2,
  "to-thread": -1,
  "to-side": 0,
  "to-fork": 1,
  "to-new": 2,
};
const wire = (from: string, out: string, to: string, into: string) => ({ from, out, to, in: into }),
  AFTER = [
    ...DESTINATIONS.flatMap(([, id]) => [
      wire("send", "send", id, "send"),
      wire(id, "done", "record", "done"),
    ]),
    wire("record", "done", "open", "done"),
  ];
const allowedIn = (values: Values) =>
  ALL.filter((k) => ((values[at("allowedDestinations")] ?? ALL) as readonly string[]).includes(k));

/** Draws a way between the cards that are always there. */
function draw(flow: MagicComposerFlow, values: Values): Graph {
  let trialId = TRIAL;
  while (flow.nodes.some((n) => n.id === trialId)) trialId += "-";
  const may = allowedIn(values),
    edges = edgeDefs().map(({ type }): BoardNode => ({
      id: type === TRIAL ? trialId : type,
      type,
      x: 0,
      y: 0,
      params: shownOn(BINDS, type, values),
    })),
    nodes = [
      ...edges,
      ...flow.nodes
        .filter((s) => !edges.some((n) => n.id === s.id))
        .map((s) => cardOf(s, isMagicComposerStepType(s.type) || s.type === OWN)),
    ];
  for (const [kind, id] of DESTINATIONS)
    nodes.find((n) => n.id === id)!.params = { on: may.includes(kind) };
  for (const n of nodes) n.x = (COLUMNS[n.type] ?? 0) * COLUMN;
  return {
    nodes,
    wires: [...STARTS.map((id) => wire(trialId, "sample", id, "sample")), ...flow.wires, ...AFTER],
  };
}

type Step = Readonly<Record<string, Json>>;
interface Made {
  readonly title: string;
  readonly note: string;
  /** What differs from the usual on each step. A number behind a type tells two of them apart. */
  readonly steps: Readonly<Record<string, Step>>;
  /** What follows what. Both starts are "start", and "a.b > c" leaves a through its output b. */
  readonly way: readonly string[];
}
const FROM = "start > context > ",
  END = " > linked > gate > send";
const MADE: readonly Made[] = [
  {
    title: "הרגיל",
    note: "מחלקים למשימות, והמנוע בוחר לאן ועם איזה מודל. שואלים אותך רק כשהוא לא בטוח",
    steps: {},
    way: [`${FROM}split > engine${END}`],
  },
  {
    title: "הודעות קצרות עוברות ישר",
    note: "הודעה כמו ״תמשיך״ נשלחת מיד לאן שהיא נכתבה. על השאר מחליטים כרגיל",
    steps: {},
    way: [`start > check.no > context > split > engine${END}`, "check.yes > straight"],
  },
  {
    title: "מהיר וזול",
    note: "רק המנוע, עם פחות מידע ובלי לחלק למשימות. הודעות קצרות עוברות ישר",
    steps: { context: { threads: 10, previews: false } },
    way: ["start > check.no > context > engine > gate > send", "check.yes > straight"],
  },
  {
    title: "קודם זול, ומודל רק כשצריך",
    note: "המנוע מחליט. כשהוא לא בטוח או לא ענה, מודל קורא את ההודעה ומחליט במקומו. בלי תשובה, היא מחכה לך",
    steps: {},
    way: [
      `${FROM}split > engine${END}`,
      "engine.failed > agent",
      "gate.unsure > agent > gate-2 > send",
      "agent.failed > stay",
    ],
  },
  {
    title: "שתי דעות",
    note: "המנוע בוחר, ואז מודל קורא ומחליט אחרון. אם המודל לא ענה, נשארים עם מה שהמנוע בחר",
    steps: {},
    way: [`${FROM}split > engine > agent${END}`, "agent.failed > linked"],
  },
  {
    title: "מודל שקורא ומחלק",
    note: "מודל קורא הכול, מחלק למשימות ומחליט על כל אחת. איטי יותר, וטוב להודעות ארוכות",
    steps: {},
    way: [`${FROM}agent${END}`, "agent.failed > engine > linked"],
  },
  {
    title: "לפי סוג ההודעה",
    note: "קודם שואלים מה היא מבקשת, וכל תשובה מובילה לדרך אחרת",
    steps: {
      question: {
        ask: "מה ההודעה הזאת מבקשת?",
        answers: [
          { text: "המשך של העבודה שבשיחה הזאת", effect: { _tag: "nothing" } },
          {
            text: "שאלה קצרה, בלי לשנות כלום",
            effect: { _tag: "destinations", kinds: ["here", "sideChat"] },
          },
          {
            text: "עבודה אחרת, שלא קשורה לשיחה הזאת",
            effect: { _tag: "destinations", kinds: ["thread", "new"] },
          },
        ] satisfies readonly { text: string; effect: MagicComposerAnswerEffect }[],
      },
    },
    way: [`${FROM}question > engine${END}`, "question.a1 > straight"],
  },
  {
    title: "בוחרים רק לאן",
    note: "המנוע בוחר רק את השיחה או הפרויקט. העבודה תמיד עם המודל הראשון ברשימה שלך",
    steps: { engine: { picks: "where" } },
    way: [`${FROM}split > engine${END}`],
  },
  {
    title: "טיוטות בדרך אחרת",
    note: "על הודעה בשיחה פתוחה מחליט המנוע. על טיוטה של שיחה חדשה מחליט מודל שקורא אותה",
    steps: {},
    way: [
      `from-thread > context > split > engine${END}`,
      "from-draft > context-2 > agent > linked",
      "agent.failed > stay",
    ],
  },
  {
    title: "זהיר",
    note: "שתי דעות, ושום דבר לא יוצא בלי אישור שלך. בלי החלטה, ההודעה נשארת בתיבה",
    steps: { linked: { onDependency: "review" }, gate: { always: true } },
    way: [`${FROM}split > engine > agent${END}`, "engine.failed > agent", "agent.failed > stay"],
  },
  {
    title: "קודם מנסחים",
    note: "מודל מתקן את מה שהוכתב, ואז מחליטים כרגיל",
    steps: { rewrite: { ask: "לתקן שגיאות הכתבה ופיסוק. לא לשנות את המשמעות, ולא להוסיף כלום." } },
    way: [`start > rewrite > context > split > engine${END}`],
  },
];
/** The way of a ready-made canvas. What a person wrote and chose on the cards they have stays. */
function made({ steps, way }: Made, desk: PipeEdit): MagicComposerFlow {
  const base = desk.base ?? {},
    now = [...wayOn(desk.board.graph, base).nodes, ...savedWay(base).nodes],
    like = (type: string) => now.find((n) => n.type === type)?.params ?? {},
    wires = wiresOf(
      way.flatMap((line) =>
        line.startsWith("start ") ? STARTS.map((start) => line.replace("start", start)) : [line],
      ),
    ),
    ids = [...new Set([...STARTS, ...ENDS, ...wires.flatMap((w) => [w.from, w.to])])],
    contexts = ids.filter((id) => id.startsWith("context")),
    informing = ["memory", "guide", "projects", "models"].filter(
      (type) => type !== "memory" || now.some((n) => n.type === type),
    );
  return {
    nodes: [
      ...ids.map((id) => {
        const type = kindOfStop(id);
        return {
          id,
          type,
          params: {
            ...(type === "agent" || type === "rewrite"
              ? { model: like(type).model ?? base[at("agentModelSelection")] ?? null }
              : {}),
            ...steps[id],
          },
        };
      }),
      ...informing.map((type) => ({ id: type, type, params: like(type) })),
    ],
    wires: [
      ...wires,
      ...contexts.flatMap((to) => informing.map((from) => wire(from, "know", to, "know"))),
    ],
  };
}

function warningsOf(values: Values, graph: Graph, flow: MagicComposerFlow, see: See) {
  const out: Note[] = [],
    get = (key: string) => values[at(key)] ?? null,
    warn = (node: string, text: string) => out.push({ node, text }),
    may = allowedIn(values),
    engine = see.get("magic.engine"),
    starts = STARTS.filter((_, i) => get(i ? "newThreadEnabled" : "enabled") === true),
    here = reached(flow, STARTS),
    next = (id: string, port = "out") => flow.wires.some((w) => w.from === id && w.out === port);
  if (!starts.length && get("shadowMode") !== true)
    warn("from-thread", "הודעות נשלחות כרגיל, בלי בדיקה");
  for (const id of starts) if (!next(id)) warn(id, "הדרך לא ממשיכה מכאן, אז ההודעות נשלחות כרגיל");
  const typeOf = new Map(graph.nodes.map((n) => [n.id, n.type])),
    informed = reached(
      flow,
      [...here].filter((id) => typeOf.get(id) === "context"),
    );
  for (const n of graph.nodes) {
    if (!here.has(n.id) || TAIL.has(n.type)) continue;
    const { id, type, params: p } = n;
    if (isStage(n) && !informed.has(id))
      warn(id, "לפניו אין ״אוסף את המצב״, אז הוא מכיר רק את ההודעה ואת השיחה הזאת");
    if (type === "agent" || type === "rewrite") {
      const chosen = p.model as unknown as Chosen | null,
        provider = see.get("models")?.find((o) => o.id === chosen?.instanceId);
      if (!chosen)
        warn(
          id,
          type === "agent"
            ? "לא נבחר מודל, אז הוא לא יכול להחליט"
            : "לא נבחר מודל, אז כלום לא משתנה",
        );
      else if (see.get("models") && !provider?.ready)
        warn(id, `הספק של המודל הזה לא זמין עכשיו ${see.at}`);
    } else if (["engine", "question", "split"].includes(type) && engine?.ready === false)
      warn(id, "אין מפתח למנוע ההחלטות, אז אין מי שיענה");
    if (type === "check") {
      for (const [port, word] of [
        ["yes", "כן"],
        ["no", "לא"],
      ] as const)
        if (!next(id, port)) warn(id, `״${word}״ לא מוביל לשום מקום, אז ההודעה תישאר בתיבה`);
      if (p.what === "to" && !(p.kinds as readonly string[]).length) warn(id, "לא נבחר לאן");
      if (p.what === "project" && !p.project) warn(id, "לא נבחר פרויקט");
      if (p.what === "has" && !String(p.text ?? "").trim()) warn(id, "לא נכתבו מילים לחפש");
    } else if (isMagicComposerStepType(type) || type === OWN || type === LATER) {
      if (!next(id)) warn(id, "הדרך לא ממשיכה מכאן, אז ההודעה תישאר בתיבה");
    }
    if (
      type === "split" &&
      ![...reached(flow, [id])].some((to) => isStage({ type: typeOf.get(to) ?? "" }))
    )
      warn(id, "אחרי השלב האחרון שמחליט כבר מאוחר לחלק. צריך להזיז אותה לפניו");
    for (const effect of effectsOf(flow, id)) {
      const text = effectWarning(effect, may, see);
      if (text !== undefined) warn(id, text);
    }
  }
  if (here.has("send") && !may.length) warn("send", "אין לאן לשלוח. כל הודעה תישאר בתיבה");
  if (
    ["new", "fork", "sideChat"].some((k) => may.includes(k)) &&
    !graph.nodes.some((n) => n.type === "models" && (n.params.list as readonly Json[]).length)
  )
    warn(
      graph.nodes.find((n) => n.type === "models" || n.type === "context")?.id ?? "send",
      "אין מודלים ברשימה, אז לא ייפתחו שיחות חדשות לבד",
    );
  if (here.has("straight") && !may.includes("here"))
    warn("straight", "אסור לשלוח לשיחה הזאת, אז היא תישאר בתיבה");
  if (get("undoAction") !== "keepDraft" && may.length && !may.includes("here"))
    warn("send", "אסור לשלוח לשיחה הזאת, אז אחרי ביטול ההודעה חוזרת לתיבה");
  if (values.enableContinuityMemory === false)
    for (const n of graph.nodes)
      if (n.type === "memory") warn(n.id, "הזיכרון כבוי בהגדרות הכלליות, אז אין ממנו מידע");
  return out;
}
/** What a step can do to the ones after it, by its answers or by itself. */
function effectsOf({ nodes }: MagicComposerFlow, id: string): readonly MagicComposerAnswerEffect[] {
  const step = nodes.find((n) => n.id === id);
  if (step?.type === "set" && step.params.effect)
    return [step.params.effect as MagicComposerAnswerEffect];
  if (step?.type !== "question") return [];
  return ((step.params.answers ?? []) as readonly { effect: MagicComposerAnswerEffect }[]).map(
    (a) => a.effect,
  );
}
/** Whether a card has anything to do with the way that messages take. */
function joined(graph: Graph, { id, type }: BoardNode) {
  const here = reached(graph, STARTS);
  return ["memory", "guide", "projects", "models"].includes(type)
    ? graph.wires.some((w) => w.from === id && here.has(w.to))
    : here.has(id);
}

export const magic: Pipe = {
  id: "magic",
  title: "Magic Composer",
  note: "לאן הולכת כל הודעה, ומי מחליט",
  icon: "wand",
  about:
    "אפשר לקבוע כללים לכל המקומות, ולשנות אותם בפרויקט אחד או בשיחה אחת. כל הודעה ששולחים נכנסת מלמעלה, ולמטה היא יוצאת ליעד, נשלחת כרגיל או נשארת בתיבה. כל מה שביניהם פתוח: אפשר להוסיף, להוריד, לחבר ולשנות כל כרטיס, או להתחיל מדרך מוכנה.",
  settings: "magic-composer",
  sources: (doc) => sourcesOf(doc, RULES, SHARED),
  docs: DOCS,
  each: ["magic.scopes"],
  topics: ["projects", "projects.all", "models", "magic.engine"],
  kit: (see) =>
    kitOf({
      groups: [
        ["start", "מאיפה זה מתחיל"],
        ["know", "מה ידוע"],
        ["decide", "מי מחליט"],
        ["path", "תנאים ושינויים"],
        ["safety", "מתי לעצור"],
        ["end", "איך זה נגמר"],
        ["where", "לאן זה הולך"],
        ["after", "מה קורה אחרי"],
      ],
      nodes: [...edgeDefs(), ...stepDefs(see)],
      kinds: {
        [TRIAL]: { name: "קלט לניסיון", color: "--audio" },
        [WAY]: { name: "הודעה", color: "--audio" },
        [KNOW]: { name: "מידע", color: "--speakers" },
        [SEND]: { name: "משלוח", color: "--gate" },
        [DONE]: { name: "מה שנשלח", color: "--events" },
      },
    }),
  offers: (def) => def.type !== LATER,
  toGraph: (values) => draw(savedWay(values), values),
  fromGraph(graph, base, see) {
    const values = readFrom(BINDS, graph, base),
      flow = wayOn(graph, base),
      wrong: Note[] = flow.nodes.flatMap((step) =>
        stepProblems(step).map((text) => ({ node: step.id, text })),
      ),
      allowed = DESTINATIONS.flatMap(([kind, id]) =>
        graph.nodes.find((n) => n.id === id)?.params.on === true ? [kind as string] : [],
      ),
      engine = see.get("magic.engine");
    if (!sameCanvas(flow, wayOn(draw(savedWay(base), base), base)))
      Object.assign(values, changesFor(flow, base));
    // The order in the settings means nothing, so only another choice counts as a change.
    if (!equalJson(allowed, allowedIn(base)))
      values[at("allowedDestinations")] = allowed.length === ALL.length ? null : allowed;
    if (values[at("flow")] && engine && !engine.steps)
      wrong.push({
        text: `הדרך הזאת צריכה גרסה חדשה יותר של T3 Code ${see.at}, אז אי אפשר לשמור אותה עדיין`,
      });
    if (flow.nodes.length > 60) wrong.push({ text: "אפשר עד 60 כרטיסים" });
    return { values, problems: wrong, warnings: warningsOf(values, graph, flow, see) };
  },
  /** A new card begins with what is known already, instead of empty. */
  settle(graph, node, key, base) {
    if (key !== "" || !base) return;
    const like = graph.nodes.find((n) => n.type === node.type && n !== node);
    if (node.type === "agent" || node.type === "rewrite")
      node.params = {
        ...node.params,
        model: like?.params.model ?? base[at("agentModelSelection")] ?? null,
      };
    else if (["guide", "projects", "models"].includes(node.type) && !like) {
      const saved = savedWay(base).nodes.find((n) => n.type === node.type);
      if (saved) node.params = cardOf(saved, true).params;
    }
  },
  lacks({ type }, see) {
    const engine = see.get("magic.engine"),
      runs = isMagicComposerStepType(type)
        ? !engine?.steps || engine.steps.includes(type)
        : type !== OWN && type !== LATER;
    return !engine || runs ? undefined : "עוד לא קורה באמת. ההודעה עוברת הלאה כאילו הכרטיס לא כאן";
  },
  code: "apps/server/src/magicComposer",
  idle: (node, { board }) =>
    node.type === TRIAL || TAIL.has(node.type) || (STARTS as readonly string[]).includes(node.type)
      ? undefined
      : joined(board.graph, node)
        ? undefined
        : (ENDS as readonly string[]).includes(node.type)
          ? "שום דרך לא מגיעה לכאן"
          : "לא מחובר לדרך, אז הוא לא עושה כלום",
  says(node, see, desk) {
    const { params, type } = node;
    switch (type) {
      case TRIAL:
        return "טקסט · שיחה · פרויקט";
      case "from-thread":
        return params.on === true
          ? "עוברת את הדרך הזאת"
          : params.shadow === true
            ? "מצב צל (בדיקה ברקע)"
            : "נשלחת כרגיל";
      case "from-draft":
        return params.on === true
          ? "עוברת את הדרך הזאת"
          : desk.board.node("from-thread")?.params.shadow === true
            ? "מצב צל (בדיקה ברקע)"
            : "נשלחת כרגיל";
      case "projects":
        return (params.list as readonly string[]).length
          ? undefined
          : ["to-new", "to-thread"].some((id) => desk.board.node(id)?.params.on === true)
            ? "T3 Code נוסף לבד, במחשבים שהוא נמצא בהם"
            : "לא נבחרו פרויקטים";
      case "send":
        return params.seconds === 0 ? "בלי זמן לביטול" : `${String(params.seconds)} שניות לביטול`;
      case "straight":
        return "לאן שהיא נכתבה";
      case "stay":
        return "מחכה לך, ולא נשלחת";
      case "open":
        return params.on === true ? "עובר לשיחה שנבחרה" : "נשאר במקום";
      default:
        return stepSays(node, see) ?? DESTINATIONS.find(([, id]) => id === type)?.[4];
    }
  },
  headline: (values) => {
    const on = [values[at("enabled")], values[at("newThreadEnabled")]].filter((v) => v === true);
    if (on.length === 2) return "פועל";
    if (on.length === 1) return values[at("shadowMode")] === true ? "חלקי + צל" : "פועל חלקית";
    return values[at("shadowMode")] === true ? "מצב צל" : "כבוי";
  },
  presets(desk) {
    const { steps } = desk.see.get("magic.engine") ?? {},
      { graph, kit } = desk.board;
    return MADE.filter((m) => m.steps.rewrite === undefined || steps?.includes("rewrite")).map(
      (kitMade): Preset => ({
        title: kitMade.title,
        note: kitMade.note,
        graph() {
          const next = draw(made(kitMade, desk), desk.base ?? {});
          // The switches and what comes after the way are about every message, so they stay.
          for (const n of next.nodes) {
            const def = kit.defs.get(n.type)!,
              now = def.fixed && graph.nodes.find((o) => o.id === n.id);
            n.params = { ...defaults(def), ...(now ? now.params : n.params) };
          }
          return next;
        },
      }),
    );
  },
  above: (node, desk) => originOf(desk, rulesOn(node.type)),
  below(node, desk) {
    if (node.type === TRIAL) return trialCard(desk);
    const { server, see, reading } = desk;
    if (!server.has("app.open")) return undefined;
    if (
      ["engine", "split", "question"].includes(node.type) &&
      see.get("magic.engine")?.ready === false
    )
      return h(
        "div",
        { class: "actions" },
        button(
          "להגדרות מנוע ההחלטות",
          "link",
          () =>
            void server
              .ask("app.open", { to: "settings", page: "decision-engine" })
              .catch(complain),
          { class: "b" },
        ),
      );
    if (node.type === "memory" && reading.values.enableContinuityMemory === false)
      return h(
        "div",
        { class: "actions" },
        button(
          "להגדרות הזיכרון",
          "link",
          () => void server.ask("app.open", { to: "settings", page: "memory" }).catch(complain),
          { class: "b" },
        ),
      );
    return undefined;
  },
  tabs: [TRY, HISTORY],
  main: { draft: true, label: "לנסות", icon: "play", run: (desk) => desk.openTab(TRY.id) },
};

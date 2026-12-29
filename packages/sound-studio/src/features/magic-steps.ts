import type {
  MagicComposerFlow,
  MagicComposerSettings,
  MagicComposerStepRules,
} from "@t3tools/contracts/magicComposer";
import { equalJson } from "@t3tools/client-runtime/studio/changes";
import {
  hasGateThatAlwaysAsks,
  isAlwaysConfirmed,
  isMagicComposerStepType,
  MAGIC_COMPOSER_STEPS,
  magicComposerFlow,
  magicComposerQuestions,
  magicComposerRules,
  type MagicComposerStep,
  type MagicComposerWayRules,
} from "@t3tools/client-runtime/studio/magic-flow";
import type { Json } from "@t3tools/client-runtime/studio/protocol";
import type { BoardNode, Field, Graph, NodeDef, Params, Port, Value } from "../board.ts";
import type { Values } from "../pipe.ts";
import type { Chosen, ModelRow, See } from "../see.ts";
import {
  effectFields,
  effectProblem,
  questionDef,
  questionProblems,
  readEffect,
  readQuestion,
  shownEffect,
  shownQuestion,
  sureFields,
} from "./magic-questions.ts";
import { DESTINATIONS, ENDS, PREFIX, STARTS, TAIL, TRIAL } from "./magic-stages.ts";

export const WAY = "way",
  KNOW = "know";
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
/** What a server allows until its owner says otherwise. The rest cost a lot and are a choice. */
const USUAL_EFFORTS: readonly string[] = EFFORTS.slice(0, 6);

export const into: Port = { id: "in", kind: WAY, label: "ההודעה", many: true };
export const on = (id = "out", label = "ההודעה", more: Partial<Port> = {}): Port => ({
  id,
  kind: WAY,
  label,
  one: true,
  ...more,
});
const aside = (id: string, label: string) => on(id, label, { aside: true });

type Step = Omit<NodeDef, "inputs" | "outputs" | "main" | "step"> &
  Partial<Pick<NodeDef, "inputs" | "outputs">>;
/** A card on the way of a message. */
const step = (def: Step): NodeDef => ({
    main: true,
    step: WAY,
    inputs: [into],
    outputs: [on()],
    ...def,
  }),
  /** A card that tells the steps something. */
  info = (def: Omit<Step, "inputs" | "outputs" | "group">): NodeDef => ({
    ...def,
    group: "know",
    inputs: [],
    outputs: [{ id: "know", kind: KNOW, label: "מידע" }],
  }),
  FAILS =
    "אם הוא לא ענה, ההודעה ממשיכה מ״בלי החלטה״. כשזה לא מחובר לכלום, מופיעה שגיאה והטיוטה נשארת.";
const tell: Field = {
  id: "tell",
  type: "area",
  label: "הנחיה רק לשלב הזה",
  value: "",
  placeholder: "למשל: כשלא ברור לאן, להשאיר בשיחה הזאת",
};

const CHECKS = [
  ["short", "ההודעה קצרה"],
  ["has", "יש בה אחת מהמילים האלה"],
  ["tasks", "יש בה יותר ממשימה אחת"],
  ["to", "היא הולכת לאחד מהמקומות האלה"],
  ["project", "היא נכתבת בפרויקט מסוים"],
  ["agent", "סוכן שלח אותה"],
] as const;
const checks = (what: string) => (p: Params) => p.what === what;

/** A step in its owner's words, and one that only another version of T3 Code knows. */
export const OWN = "own",
  LATER = "later";
/** The steps that can stand on the way of a message, or tell the steps something. */
export const stepDefs = (see: See): readonly NodeDef[] => [
  step({
    type: "context",
    group: "know",
    title: "אוסף את המצב",
    hint: "מכאן והלאה השלבים מכירים את השיחות הפתוחות ואת מה שמחובר לכאן. אפשר לשים עוד כרטיס כזה בהמשך הדרך, עם מידע אחר.",
    icon: "search",
    inputs: [into, { id: "know", kind: KNOW, label: "מה שידוע", many: true }],
    fields: [
      {
        id: "threads",
        type: "range",
        label: "כמה שיחות פתוחות להכיר בכל פרויקט",
        hint: "רק לשיחה שמכירים אפשר לשלוח. אפס אומר שלא שולחים לשיחות פתוחות אחרות.",
        min: 0,
        max: 40,
        step: 1,
        value: 40,
      },
      {
        id: "previews",
        type: "toggle",
        label: "לקרוא גם את ההודעה האחרונה בכל שיחה",
        value: true,
      },
    ],
  }),
  info({
    type: "memory",
    title: "הזיכרון",
    hint: "מה שהזיכרון יודע וקשור להודעה.",
    icon: "memory",
    fields: [
      {
        id: "wait",
        type: "range",
        label: "כמה לחכות לתשובה שלו",
        hint: "אם הוא לא הספיק, ההודעה ממשיכה בלעדיו.",
        min: 0,
        max: 10,
        step: 0.1,
        unit: "שנ'",
        value: 1.2,
      },
    ],
  }),
  info({
    type: "guide",
    title: "ההנחיות שלך",
    hint: "הכללים שלך במילים. קוראים אותם כשבוחרים יעד ומודל. לשאלות שבדרך יש מילים משלהן.",
    icon: "text",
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
  info({
    type: "projects",
    title: "פרויקטים נוספים",
    hint: "אפשר לשלוח אליהם מכל שיחה. אם לא בחרת, הפרויקט של T3 Code נוסף לבד בכל מחשב שהוא נמצא בו. בלי הכרטיס הזה שולחים רק בתוך הפרויקט שבו כותבים.",
    icon: "folder",
    fields: [{ id: "list", type: "projects", label: "הפרויקטים", value: [] }],
  }),
  info({
    type: "models",
    title: "המודלים לבחירה",
    hint: "מהם בוחרים מודל לשיחה חדשה, לפיצול ולשיחת צד. בלי מודלים לא נפתחות שיחות כאלה.",
    icon: "tune",
    fields: [
      { id: "list", type: "models", label: "המודלים", value: [] },
      {
        id: "efforts",
        type: "many",
        label: "רמות מאמץ מותרות",
        hint: "הבחירה היא בין הרמות שסומנו. בלי סימון, או כשאין למודל אף אחת מהן, הוא עובד ברמה הרגילה שלו.",
        options: EFFORTS.map((e) => [e, e] as const),
        value: USUAL_EFFORTS,
      },
    ],
  }),
  step({
    type: "engine",
    group: "decide",
    title: "מנוע ההחלטות",
    hint: `בוחר לכל משימה מתוך מה שמכירים. מהיר וזול. ${FAILS}`,
    icon: "gate",
    outputs: [aside("failed", "בלי החלטה"), on("out", "החליט")],
    fields: [
      {
        id: "picks",
        type: "select",
        label: "מה הוא בוחר",
        hint: "מה שהוא לא בוחר נשאר כמו שהוחלט קודם. אם לא הוחלט: כאן, ועם המודל הראשון ברשימה.",
        value: "both",
        options: [
          ["both", "לאן, ועם איזה מודל"],
          ["where", "רק לאן"],
          ["model", "רק איזה מודל"],
        ],
      },
      tell,
    ],
  }),
  step({
    type: "agent",
    group: "decide",
    title: "מודל שקורא ומחליט",
    hint: `קורא את ההודעה ואת כל מה שידוע, ומחליט לאן היא הולכת ועם איזה מודל עובדים שם. איטי ויסודי יותר מהמנוע. ${FAILS}`,
    icon: "robot",
    outputs: [aside("failed", "בלי החלטה"), on("out", "החליט")],
    fields: [
      {
        id: "model",
        type: "model",
        label: "המודל",
        none: "לא נבחר מודל",
        answers: true,
        value: null,
      },
      {
        id: "splits",
        type: "toggle",
        label: "גם מחלק למשימות",
        hint: "כשזה כבוי, המשימות נשארות כמו שהגיעו אליו.",
        value: true,
      },
      tell,
    ],
  }),
  step({ ...questionDef(see, into, on()), group: "decide" }),
  step({
    type: "split",
    group: "decide",
    title: "חלוקה למשימות",
    hint: "מנוע ההחלטות מסמן איפה בהודעה מתחילה כל משימה, ושם היא מתחלקת. המילים שלך נשארות כמו שהן, וכל משימה ממשיכה לשלבים הבאים בנפרד.",
    icon: "cut",
    fields: [
      {
        id: "rule",
        type: "area",
        label: "כלל משלך לחלוקה",
        hint: "לא חובה. צעדים שנשענים זה על זה נשארים משימה אחת גם בלעדיו.",
        value: "",
        placeholder: "למשל: כל מה שקשור לאתר הוא תמיד משימה אחת",
      },
      ...sureFields(75, "confirm"),
    ],
  }),
  step({
    type: "check",
    group: "path",
    title: "תנאי",
    hint: "בודקים משהו שאפשר לראות בלי לשאול אף אחד, וממשיכים בדרך של כן או בדרך של לא.",
    icon: "branch",
    outputs: [on("no", "לא"), aside("yes", "כן")],
    fields: [
      { id: "what", type: "select", label: "מה בודקים", value: "short", options: CHECKS },
      {
        id: "words",
        type: "number",
        label: "עד כמה מילים",
        min: 1,
        max: 10_000,
        unit: "מילים",
        value: 5,
        when: checks("short"),
      },
      {
        id: "text",
        type: "area",
        label: "המילים, כל אחת בשורה",
        value: "",
        placeholder: "דחוף",
        when: checks("has"),
      },
      {
        id: "kinds",
        type: "many",
        label: "לאן",
        hint: "מתקיים כשכל המשימות של ההודעה הולכות לשם.",
        value: [],
        options: DESTINATIONS.map(([kind, , , title]) => [kind, title] as const),
        when: checks("to"),
      },
      {
        id: "project",
        type: "select",
        label: "הפרויקט",
        value: "",
        options: (p) => [["", "לא נבחר"], ...see.projectNames(p.project)],
        when: checks("project"),
      },
    ],
  }),
  step({
    type: "set",
    group: "path",
    title: "קובעים מראש",
    hint: "כל הודעה שעוברת כאן מקבלת את זה, בלי לשאול אף אחד. השלבים הבאים בוחרים רק מתוך מה שנשאר.",
    icon: "tune",
    fields: effectFields(see, "", "מה קובעים", { first: "tell" }),
  }),
  step({
    type: "rewrite",
    group: "path",
    title: "כותבים אותה מחדש",
    hint: "מודל כותב את ההודעה מחדש לפי מה שביקשת, והדרך ממשיכה עם הנוסח החדש.",
    icon: "edit",
    fields: [
      {
        id: "ask",
        type: "area",
        label: "מה לשנות",
        value: "",
        placeholder: "למשל: לתקן שגיאות הכתבה ולסדר בנקודות",
      },
      {
        id: "model",
        type: "model",
        label: "המודל",
        none: "לא נבחר מודל",
        answers: true,
        value: null,
      },
    ],
  }),
  step({
    type: "linked",
    group: "safety",
    title: "משימות שתלויות זו בזו",
    hint: "כשמשימה אחת צריכה לחכות לאחרת.",
    icon: "merge",
    fields: [
      {
        id: "onDependency",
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
    type: "trackQuestion",
    group: "path",
    title: "מעקב שאלות",
    hint: "מזהה שאלות ומצרף אותן לאגד השאלות כשהתשובה חוזרת. לא משנה את ההודעה או הניתוב.",
    icon: "search",
    fields: [
      {
        id: "rule",
        type: "area",
        label: "מילים שתמיד יסמנו שאלה",
        value: "",
        placeholder: "מילה או ביטוי בכל שורה (רשות)",
      },
      {
        id: "minWords",
        type: "range",
        label: "מינימום מילים (בלי סימן שאלה)",
        min: 1,
        max: 20,
        step: 1,
        unit: "מילים",
        value: 3,
      },
    ],
  }),
  step({
    type: "gate",
    group: "safety",
    title: "כמה בטוח צריך להיות",
    hint: "מתחת לזה ההודעה ממשיכה מ״לא בטוחים״, ומה שבא שם מחליט מחדש. כשזה לא מחובר לכלום, שואלים אותך לפני השליחה.",
    icon: "shield",
    outputs: [aside("unsure", "לא בטוחים"), on("out", "בטוחים")],
    fields: [
      { id: "always", type: "toggle", label: "תמיד לשאול לפני שליחה", value: false },
      {
        id: "sure",
        type: "range",
        label: "להמשיך לבד מ־",
        min: 0,
        max: 100,
        step: 1,
        unit: "%",
        value: 85,
      },
    ],
  }),
  step({
    type: OWN,
    group: "path",
    title: "צעד משלך",
    hint: "כותבים במילים מה צריך לקרות כאן, גם אם המערכת עוד לא יודעת לעשות את זה.",
    icon: "edit",
    fields: [
      {
        id: "ask",
        type: "area",
        label: "מה צריך לקרות",
        value: "",
        placeholder: "למשל: לבדוק ביומן אם אני בפגישה, ואז לחכות עם השליחה",
      },
    ],
  }),
  step({
    type: LATER,
    group: "path",
    title: "צעד מגרסה אחרת",
    hint: "הגרסה של T3 Code שפתוחה כאן לא מכירה את הצעד הזה. הוא נשמר כמו שהוא.",
    icon: "tune",
    fields: [],
  }),
];

const percent = (share: number) => Math.round(share * 1000) / 10,
  /** What the saved settings hold for one model, and the row that shows it. */
  toRow = ({ instanceId, model, ...rest }: Record<string, Json>) => ({
    model: { instanceId: instanceId!, model: model! },
    ...rest,
  }),
  fromRow = (row: Json) => {
    const { model, note, effort } = row as unknown as ModelRow & { readonly effort?: Json };
    return {
      instanceId: model?.instanceId ?? "",
      model: model?.model ?? "",
      note,
      effort: effort ?? null,
    };
  };
type Of<Type extends keyof MagicComposerStepRules> = MagicComposerStepRules[Type];

/** What the card of a step shows. */
export function shownStep({ type, params }: MagicComposerStep): BoardNode["params"] {
  if (!isMagicComposerStepType(type)) return { ...params } as BoardNode["params"];
  const p = { ...MAGIC_COMPOSER_STEPS[type], ...params } as Record<string, Value>;
  switch (type) {
    case "models": {
      const { list, efforts } = p as unknown as Of<"models">;
      return {
        list: (list as unknown as Record<string, Json>[]).map(toRow),
        efforts: efforts ?? USUAL_EFFORTS,
      };
    }
    case "question":
      return shownQuestion(p as unknown as Of<"question">);
    case "split":
    case "gate":
      return { ...p, sure: percent(p.sure as number) };
    case "set":
      return shownEffect((p as unknown as Of<"set">).effect);
    case "linked":
      return { onDependency: p.onDependency ?? "" };
    default:
      return p;
  }
}
/** What the server keeps for what a card shows. */
function readParams({ type, params: p }: BoardNode, was?: MagicComposerStep): Record<string, Json> {
  const now = p as Record<string, Json>;
  switch (type) {
    case "projects": {
      const list = now.list as readonly Json[],
        old = (was?.params.list ?? []) as readonly Json[];
      // Taking one out and putting it back is no change, whatever its place is now.
      return {
        list: list.length === old.length && list.every((id) => old.includes(id)) ? old : list,
      };
    }
    case "models":
      return { list: (now.list as readonly Json[]).map(fromRow), efforts: now.efforts! };
    case "question":
      return readQuestion(p);
    case "split":
    case "gate":
      return { ...now, sure: Number(p.sure) / 100 };
    case "set":
      return { effect: readEffect(p) };
    case "linked":
      return { onDependency: now.onDependency || null };
    default:
      return now;
  }
}
/** The card of a step, before it has a place. */
export const cardOf = (step: MagicComposerStep, known: boolean): BoardNode => ({
  id: step.id,
  type: known ? step.type : LATER,
  x: 0,
  y: 0,
  params: known ? shownStep(step) : { type: step.type, params: step.params as Value },
});
/** The step behind a card. One that nobody touched stays exactly as it was saved. */
function stepOf(node: BoardNode, was: MagicComposerStep | undefined): MagicComposerStep {
  const { id, type, params } = node;
  if (EDGES.has(type)) return { id, type, params: {} };
  if (type === LATER)
    return { id, type: String(params.type), params: params.params as Record<string, Json> };
  return was?.type === type && equalJson(params as Json, shownStep(was) as Json)
    ? was
    : { id, type, params: readParams(node, was) };
}
const EDGES: ReadonlySet<string> = new Set([...STARTS, ...ENDS]);

const RULES = [
  "instructions",
  "projectInstructions",
  "modelInstructions",
  "systemProjectIds",
  "modelRotation",
  "allowedEfforts",
  "useMemory",
  "pipeline",
  "questions",
  "agentModelSelection",
  "onNoDecision",
  "onDependency",
  "autoConfidence",
  "requireConfirmation",
  "skipShortFollowUpWords",
] as const satisfies readonly (keyof MagicComposerWayRules)[];
export const WAY_PATHS = [...RULES, "flow"].map((key) => PREFIX + key);
/** The saved rules, without those that are not set. */
export const rulesOf = (values: Values) =>
  Object.fromEntries(
    WAY_PATHS.flatMap((path) => {
      const value = values[path] ?? null;
      return value === null ? [] : [[path.slice(PREFIX.length), value]];
    }),
  ) as unknown as MagicComposerWayRules & Pick<MagicComposerSettings, "flow">;
/** The way that is saved: the drawn one, or else the one that the rules of the settings pages make. */
export function savedWay(values: Values): MagicComposerFlow {
  const rules = rulesOf(values),
    flow = magicComposerFlow(rules);
  if (!rules.flow || !isAlwaysConfirmed(rules)) return flow;
  // An app that knows no drawn ways turned this on, and every gate asks since then.
  return {
    ...flow,
    nodes: flow.nodes.map((n) =>
      n.type === "gate" ? { ...n, params: { ...n.params, always: true } } : n,
    ),
  };
}
/** The way that the cards on a canvas make. A start or an end that nothing is wired to is no part. */
export function wayOn({ nodes, wires: all }: Graph, base: Values): MagicComposerFlow {
  const saved = savedWay(base),
    sample = nodes.find((n) => n.type === TRIAL),
    wires = all.filter((w) => w.from !== sample?.id),
    parts = nodes.filter(
      ({ id, type }) =>
        type !== TRIAL &&
        !TAIL.has(type) &&
        (!EDGES.has(type) || wires.some((w) => w.from === id || w.to === id)),
    ),
    ids = new Set(parts.map((n) => n.id));
  return {
    nodes: parts.map((n) =>
      stepOf(
        n,
        saved.nodes.find((o) => o.id === n.id),
      ),
    ),
    wires: wires.filter((w) => ids.has(w.from) && ids.has(w.to)),
  };
}
/** What to change in the settings for this way. The rules that every settings page knows come first. */
export function changesFor(flow: MagicComposerFlow, base: Values): Record<string, Json> {
  const said = magicComposerRules(flow)?.rules;
  if (!said && equalJson(flow as unknown as Json, savedWay(base) as unknown as Json)) return {};
  if (!said)
    return {
      [`${PREFIX}flow`]: flow as unknown as Json,
      // The gates of a drawn way say it, and where none does, the old rule would go on asking.
      ...(base[`${PREFIX}requireConfirmation`] === true && !hasGateThatAlwaysAsks(flow)
        ? { [`${PREFIX}requireConfirmation`]: null }
        : {}),
    };
  const usual: Partial<MagicComposerWayRules> = {
      pipeline: ["engine"],
      questions: magicComposerQuestions({ pipeline: said.pipeline! }),
      useMemory: true,
      requireConfirmation: false,
    },
    left = { ...usual, ...rulesOf(base) },
    is = (a: unknown, b: unknown) => equalJson((a ?? null) as Json, (b ?? null) as Json),
    out: Record<string, Json> = left.flow === undefined ? {} : { [`${PREFIX}flow`]: null };
  for (const key of RULES) {
    // The model stays chosen for the next time that a step needs it.
    if (key === "agentModelSelection" && !said.pipeline!.includes("agent")) continue;
    if (!is(said[key], left[key]))
      out[PREFIX + key] =
        key in usual && is(said[key], usual[key]) ? null : ((said[key] ?? null) as Json);
  }
  return out;
}

/** What has to be fixed on a card before it can be saved. */
export function stepProblems({ type, params }: MagicComposerStep): readonly string[] {
  if (!isMagicComposerStepType(type)) return [];
  const p = { ...MAGIC_COMPOSER_STEPS[type], ...params } as unknown,
    long = (text: string, most: number, name = "") =>
      text.length > most
        ? [`${name && `"${name}" `}ארוך מדי. עד ${most.toLocaleString("en")} תווים`]
        : [];
  switch (type) {
    case "guide": {
      const { all, projects, models } = p as Of<"guide">;
      return [
        ...long(all, 4000, "כללי"),
        ...long(projects, 4000, "על פרויקטים"),
        ...long(models, 4000, "על מודלים"),
      ];
    }
    case "models": {
      const { list } = p as Of<"models">;
      return [
        ...(list.some((r) => !r.model) ? ["יש שורה בלי מודל"] : []),
        ...(list.some((r) => r.note.length > 600) ? ["ההסבר על מודל ארוך מדי. עד 600 תווים"] : []),
        ...(list.length > 64 ? ["אפשר עד 64 מודלים"] : []),
      ];
    }
    case "projects":
      return (p as Of<"projects">).list.length > 8
        ? ["יותר מדי פרויקטים. אפשר עד 8, וכל מחשב שיש בו את הפרויקט נספר"]
        : [];
    case "engine":
    case "agent":
      return long((p as Of<"agent">).tell, 4000);
    case "split":
      return long((p as Of<"split">).rule, 600);
    case "question":
      return questionProblems(p as Of<"question">);
    case "check":
      return long((p as Of<"check">).text, 4000);
    case "set":
      return [effectProblem((p as Of<"set">).effect)].filter((text) => text !== undefined);
    case "rewrite":
      return long((p as Of<"rewrite">).ask, 4000);
    case "trackQuestion":
      return long((p as Of<"trackQuestion">).rule, 4000);
    default:
      return [];
  }
}

/** The middle of a card, where its settings alone do not read like a sentence. */
export function stepSays({ type, params: p }: BoardNode, see: See): string | undefined {
  switch (type) {
    case "context":
      return [
        p.threads === 0 ? "בלי שיחות אחרות" : `עד ${String(p.threads)} שיחות בכל פרויקט`,
        p.previews === true || p.threads === 0 ? "" : "רק השמות שלהן",
      ]
        .filter(Boolean)
        .join(", ");
    case "memory":
      return `מחכים לו עד ${String(p.wait)} שניות`;
    case "guide":
      return [p.all, p.projects, p.models].find(Boolean)?.toString() ?? "עוד אין הנחיות";
    case "models": {
      const { length } = p.list as readonly Value[];
      return length > 1 ? `${length} מודלים` : length ? "מודל אחד" : "עוד אין מודלים";
    }
    case "engine": {
      const { engine } = see.get("magic.engine") ?? {},
        who = engine === undefined ? "" : engine === "jev" ? "Jev" : "Gemini",
        what = { both: "", where: "בוחר רק לאן", model: "בוחר רק מודל" }[String(p.picks)];
      return [who, what].filter(Boolean).join(" · ");
    }
    case "agent": {
      const chosen = p.model as unknown as Chosen | null,
        effort = chosen?.options?.find((o) => typeof o.value === "string")?.value;
      return chosen
        ? [see.model(chosen), effort, p.splits === true ? "" : "בלי לחלק"]
            .filter(Boolean)
            .join(" · ")
        : "לא נבחר מודל";
    }
    case "split":
      return String(p.rule ?? "").trim() || "כמה משימות יש, ואיפה כל אחת מתחילה";
    case "question":
      return String(p.ask ?? "").trim() || "עוד לא כתובה שאלה";
    case "check":
      switch (p.what) {
        case "short":
          return `עד ${String(p.words)} מילים?`;
        case "has": {
          const words = wordsOf(p.text);
          return words.length ? `יש בה ${words.join(" או ")}?` : "עוד לא נכתבו מילים";
        }
        case "tasks":
          return "יותר ממשימה אחת?";
        case "agent":
          return "סוכן שלח אותה?";
        case "project":
          return p.project
            ? `נכתבת ב־${see.projectNames(p.project).find(([v]) => v === p.project)?.[1] ?? "פרויקט שלא נמצא עכשיו"}?`
            : "לא נבחר פרויקט";
        default: {
          const to = DESTINATIONS.filter(([kind]) => (p.kinds as readonly string[]).includes(kind));
          return to.length ? `הולכת אל ${to.map((d) => d[3]).join(" או ")}?` : "לא נבחר לאן";
        }
      }
    case "rewrite":
      return String(p.ask ?? "").trim() || "עוד לא כתוב מה לשנות";
    case "trackQuestion": {
      const ruleWords = wordsOf(p.rule);
      return ruleWords.length
        ? `שומר שאלות (וגם: ${ruleWords.slice(0, 3).join(", ")})`
        : `שומר שאלות מ־${String(p.minWords ?? 3)} מילים או עם ?`;
    }
    case "gate":
      return p.always === true ? "תמיד שואלים אותך" : `ממשיכים לבד מ־${String(p.sure)}%`;
    case OWN:
      return String(p.ask ?? "").trim() || "עוד לא כתוב מה צריך לקרות";
    case LATER:
      return String(p.type);
    default:
      return undefined;
  }
}
/** The words that a check looks for, each on a line of its own. */
const wordsOf = (text: Value) =>
  String(text ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

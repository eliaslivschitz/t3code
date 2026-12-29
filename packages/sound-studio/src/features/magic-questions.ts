import type {
  MagicComposerAnswerEffect,
  MagicComposerAnsweredQuestion,
  MagicComposerStepRules,
} from "@t3tools/contracts/magicComposer";
import type { Json } from "@t3tools/client-runtime/studio/protocol";
import type { BoardNode, Field, NodeDef, Params, Port } from "../board.ts";
import type { Chosen, See } from "../see.ts";
import { DESTINATIONS } from "./magic-stages.ts";

type Effect = MagicComposerAnswerEffect;
type Rules = MagicComposerStepRules["question"];

const MAX_TEXT = 600,
  SLOTS = [1, 2, 3, 4, 5, 6] as const;
type Slot = (typeof SLOTS)[number];

const EFFECTS: readonly (readonly [effect: Effect["_tag"], label: string])[] = [
  ["nothing", "כלום"],
  ["destinations", "שולחים רק ליעדים מסוימים"],
  ["project", "שולחים לפרויקט אחד"],
  ["model", "עובדים עם מודל אחד"],
  ["tell", "אומרים משהו לשלבים הבאים"],
  ["confirm", "שואלים לפני שליחה"],
];
/** How many answers there are is a choice of its own: what is typed does not redraw the card. */
const has = (p: Params, slot: Slot) => slot <= Number(p.count),
  slotsOf = (p: Params) => SLOTS.filter((slot) => has(p, slot));

/** The fields that say what happens. `key` tells the ones of several answers apart. */
export function effectFields(
  see: See,
  key: string,
  label: string,
  { first = "nothing", when = () => true }: { first?: string; when?: Field["when"] } = {},
): readonly Field[] {
  const does = (effect: Effect["_tag"]) => (p: Params) => when(p) && p[`do${key}`] === effect;
  return [
    {
      id: `do${key}`,
      type: "select",
      label,
      value: first,
      options: first === "nothing" ? EFFECTS : EFFECTS.slice(1),
      when,
    },
    {
      id: `to${key}`,
      type: "many",
      label: "לאן מותר",
      value: [],
      options: DESTINATIONS.map(([kind, , , title]) => [kind, title] as const),
      when: does("destinations"),
    },
    {
      id: `project${key}`,
      type: "select",
      label: "הפרויקט",
      hint: "במחשב שאין בו את הפרויקט הזה, זה לא קורה.",
      value: "",
      options: (p) => [["", "לא נבחר"], ...see.projectNames(p[`project${key}`])],
      when: does("project"),
    },
    {
      id: `model${key}`,
      type: "model",
      label: "המודל",
      hint: "לשיחה חדשה, לפיצול ולשיחת צד.",
      none: "לא נבחר מודל",
      value: null,
      when: does("model"),
    },
    {
      id: `tell${key}`,
      type: "text",
      label: "מה אומרים להם",
      value: "",
      placeholder: "למשל: זה דחוף, לבחור מודל חזק",
      when: does("tell"),
    },
  ];
}
export const shownEffect = (effect: Effect | undefined, key = ""): BoardNode["params"] => ({
  [`do${key}`]: effect?._tag ?? "nothing",
  [`to${key}`]: effect?._tag === "destinations" ? effect.kinds : [],
  [`project${key}`]: effect?._tag === "project" ? effect.project : "",
  [`model${key}`]:
    effect?._tag === "model" ? (effect.modelSelection as unknown as Record<string, string>) : null,
  [`tell${key}`]: effect?._tag === "tell" ? effect.text : "",
});
export const readEffect = (p: Params, key = ""): Json => {
  const effect = String(p[`do${key}`] ?? "nothing");
  switch (effect) {
    case "destinations":
      return { _tag: effect, kinds: (p[`to${key}`] ?? []) as readonly string[] };
    case "project":
      return { _tag: effect, project: String(p[`project${key}`] ?? "") };
    case "model":
      return { _tag: effect, modelSelection: (p[`model${key}`] ?? null) as Json };
    case "tell":
      return { _tag: effect, text: String(p[`tell${key}`] ?? "").trim() };
    default:
      return { _tag: effect };
  }
};

/** What asking the decision engine leaves open: how sure it has to be, and what else happens. */
export const sureFields = (
  sure: number,
  unsure: "continue" | "confirm",
): readonly [Field, Field] => [
  {
    id: "sure",
    type: "range",
    label: "כמה בטוח צריך להיות",
    min: 0,
    max: 100,
    step: 1,
    unit: "%",
    value: sure,
  },
  {
    id: "unsure",
    type: "select",
    label: "ואם זה לא מספיק בטוח",
    value: unsure,
    options: [
      ["continue", "ממשיכים כאילו לא שאלו"],
      ["confirm", "לפי התשובה הסבירה, ושואלים לפני שליחה"],
    ],
  },
];
const answerPort = (slot: Slot, kind: string): Port => ({
  id: `a${slot}`,
  kind,
  label: `תשובה ${slot}`,
  one: true,
  aside: true,
  when: (p) => has(p, slot),
  named: (p) => String(p[`a${slot}`] ?? "").trim() || `תשובה ${slot}`,
});
export const questionDef = (
  see: See,
  into: Port,
  on: Port,
): Pick<NodeDef, "type" | "title" | "hint" | "icon" | "inputs" | "outputs" | "fields"> => ({
  type: "question",
  title: "שאלה",
  hint: "שואלים את מנוע ההחלטות משהו על ההודעה, במילים שלך. כל תשובה יכולה לקבוע מה קורה בהמשך, וגם להוביל לדרך משלה. תשובה שלא מחוברת לכלום ממשיכה מ״אחרת״.",
  icon: "ask",
  inputs: [into],
  outputs: [{ ...on, label: "אחרת" }, ...SLOTS.toReversed().map((s) => answerPort(s, on.kind))],
  fields: [
    {
      id: "ask",
      type: "area",
      label: "השאלה",
      value: "",
      placeholder: "למשל: האם זה באג באפליקציה?",
    },
    {
      id: "count",
      type: "select",
      label: "כמה תשובות אפשריות",
      value: "2",
      options: SLOTS.slice(1).map((slot) => [String(slot), String(slot)] as const),
    },
    ...SLOTS.flatMap((slot): readonly Field[] => {
      const when = (p: Params) => has(p, slot);
      return [
        {
          id: `a${slot}`,
          type: "text",
          label: `תשובה ${slot}`,
          value: slot === 1 ? "כן" : slot === 2 ? "לא" : "",
          placeholder: "",
          when,
        },
        ...effectFields(see, String(slot), "ואז", { when }),
      ];
    }),
    ...sureFields(80, "continue"),
  ],
});

const percent = (share: number) => Math.round(share * 1000) / 10;
/** What the card of a saved question shows. */
export const shownQuestion = ({ ask, answers, sure, unsure }: Rules): BoardNode["params"] => ({
  ask,
  count: String(Math.max(2, answers.length)),
  ...Object.assign(
    {},
    ...SLOTS.map((slot) => ({
      [`a${slot}`]: answers[slot - 1]?.text ?? "",
      ...shownEffect(answers[slot - 1]?.effect, String(slot)),
    })),
  ),
  sure: percent(sure),
  unsure,
});
export const readQuestion = (p: Params): Record<string, Json> => ({
  ask: String(p.ask ?? "").trim(),
  answers: slotsOf(p).map((slot) => ({
    text: String(p[`a${slot}`] ?? "").trim(),
    effect: readEffect(p, String(slot)),
  })),
  sure: Number(p.sure) / 100,
  unsure: String(p.unsure),
});

/** `null` until one is chosen on the card, which cannot be saved like that. */
const modelOf = (e: Effect) =>
  e._tag === "model" ? (e.modelSelection as Chosen | null) : undefined;
/** What an effect still lacks. `where` says which answer it belongs to. */
export function effectProblem(effect: Effect, where = "") {
  switch (effect._tag) {
    case "destinations":
      return effect.kinds.length ? undefined : `לא סומן לאן מותר לשלוח${where}`;
    case "project":
      return effect.project ? undefined : `לא נבחר פרויקט${where}`;
    case "model":
      return modelOf(effect) ? undefined : `לא נבחר מודל${where}`;
    case "tell":
      return effect.text.length > MAX_TEXT
        ? "ההנחיה לשלבים הבאים ארוכה מדי. עד 600 תווים"
        : effect.text
          ? undefined
          : `לא כתוב מה אומרים לשלבים הבאים${where}`;
    default:
      return undefined;
  }
}
export function questionProblems({ ask, answers }: Rules): readonly string[] {
  const texts = answers.map((a) => a.text);
  return [
    ask.length > MAX_TEXT ? "ארוך מדי. עד 600 תווים" : ask ? undefined : "עוד לא כתובה שאלה",
    texts.includes("")
      ? "יש תשובה ריקה. אפשר לכתוב אותה או לבחור פחות תשובות"
      : new Set(texts).size < texts.length
        ? "אותה תשובה כתובה פעמיים"
        : undefined,
    texts.some((t) => t.length > 200) ? "תשובה ארוכה מדי. עד 200 תווים" : undefined,
    ...answers.map((a) => effectProblem(a.effect, `, כשהתשובה היא "${a.text}"`)),
  ].filter((text) => text !== undefined);
}
/** What of an effect cannot work the way things are now. `may` are the destinations that are on. */
export function effectWarning(effect: Effect, may: readonly string[], see: See) {
  const projects = see.get("projects.all"),
    model = modelOf(effect);
  if (effect._tag === "destinations" && !effect.kinds.some((k) => may.includes(k)))
    return "היעדים האלה כבויים למטה, אז זה לא ישפיע";
  if (
    effect._tag === "project" &&
    projects &&
    !projects.some((p) => p.name === effect.project || p.ids.includes(effect.project))
  )
    return "הפרויקט לא נמצא עכשיו";
  if (model && see.get("models") && !see.providers.find((p) => p.id === model.instanceId)?.ready)
    return `הספק של המודל לא זמין עכשיו ${see.at}`;
  return undefined;
}

const share = (v: number) => `${Math.round(v * 100)}%`,
  tasks = (n: number) => (n === 1 ? "משימה אחת" : `${n} משימות`),
  reply = ({ answer, words, certainty, effect }: MagicComposerAnsweredQuestion) =>
    answer ??
    (words
      ? tasks(words.length)
      : certainty !== undefined && effect === "split"
        ? "לא ברור איפה לחלק"
        : "לא הגיעה תשובה");
/** What a question was answered, for the bottom of its card. */
export const briefly = (asked: MagicComposerAnsweredQuestion) =>
  [
    [
      reply(asked),
      asked.certainty === undefined ? "" : share(asked.certainty),
      { used: "", confirm: "שואלים אותך", skipped: "לא נספר" }[asked.outcome],
    ]
      .filter(Boolean)
      .join(" · "),
    asked.outcome === "used" ? "" : "slow",
  ] as const;
const DID: Readonly<Record<Effect["_tag"], string>> = {
  nothing: "התשובה הזאת לא משנה כלום בהמשך",
  destinations: "השלבים הבאים בחרו רק בין היעדים שסומנו לתשובה הזאת",
  project: "השלבים הבאים בחרו רק בפרויקט של התשובה הזאת",
  model: "השלבים הבאים עבדו רק עם המודל של התשובה הזאת",
  tell: "השלבים הבאים קיבלו את ההנחיה של התשובה הזאת",
  confirm: "בגלל התשובה הזאת שואלים לפני שליחה",
};
/** What the answer did, in a sentence. */
export function whatItDid({
  words = [],
  certainty,
  effect,
  outcome,
}: MagicComposerAnsweredQuestion) {
  if (outcome === "confirm")
    return certainty === undefined
      ? "בלי תשובה, אז שואלים לפני שליחה"
      : "לא מספיק בטוח, או שאי אפשר לעשות מה שהתשובה אומרת. לכן שואלים לפני שליחה";
  if (outcome === "skipped")
    return certainty === undefined
      ? "ממשיכים כאילו לא שאלו"
      : "לא מספיק בטוח, או שאי אפשר לעשות כאן מה שהתשובה אומרת. לכן ממשיכים כאילו לא שאלו";
  if (effect !== "split") return effect ? DID[effect] : "";
  return words.length > 1 ? `המשימות מתחילות במילים ${words.join(", ")}` : "ההודעה נשארה שלמה";
}

import { bind, readFrom, shownOn } from "../bind.ts";
import { kitOf, ROW, type NodeDef, type Params, type Port } from "../board.ts";
import type { Pipe, Values } from "../pipe.ts";
import { button, complain, fill, h } from "../dom.ts";
import { line, type Tab } from "../pipe-panel.ts";
import { RIGHTS } from "./tasks-cards.ts";

const CHAT = "chat",
  into: Port = { id: "in", kind: CHAT, label: "הטרד", fixed: true },
  out: Port = { id: "out", kind: CHAT, label: "הטרד" };

const step = (def: Pick<NodeDef, "type" | "title" | "hint" | "icon" | "fields">): NodeDef => ({
  ...def,
  group: "way",
  inputs: def.type === "page" ? [] : [into],
  outputs: def.type === "settles" ? [] : [out],
  fixed: true,
  single: true,
  main: true,
});
/** One card for each setting, whose name is also the key of its path. */
const NODES: readonly NodeDef[] = [
  step({
    type: "page",
    title: "כניסה לטרד",
    hint: "אפשר שהטרד ייפתח בעמוד שלו, ומשם עוברים להודעות.",
    icon: "page",
    fields: [{ id: "value", type: "toggle", label: "לפתוח קודם את עמוד הטרד", value: false }],
  }),
  step({
    type: "model",
    title: "מי עובד",
    hint: "המודל של ההודעות הבאות בטרד הזה. לספק אחר עוברים מתיבת הכתיבה של הטרד.",
    icon: "chat",
    fields: [{ id: "value", type: "model", label: "המודל", value: null, same: true }],
  }),
  step({
    type: "rights",
    title: "מה מותר לו",
    hint: "מתי הסוכן של הטרד הזה עוצר ושואל לפני שהוא עושה משהו.",
    icon: "person",
    fields: [
      {
        id: "value",
        type: "select",
        label: "הרשאות",
        value: "full-access",
        options: RIGHTS,
      },
    ],
  }),
  step({
    type: "context",
    title: "מה הוא זוכר",
    hint: "ההיסטוריה תמיד נשארת על המסך. כאן נקבע מה הסוכן מקבל בתחילת כל תור.",
    icon: "undo",
    fields: [
      {
        id: "value",
        type: "select",
        label: "זיכרון בין תורות",
        value: "standard",
        options: [
          ["standard", "רגיל · ממשיך את השיחה"],
          ["stateless", "Stateless · כל תור מתחיל נקי"],
          ["loop", "Loop · מתחיל נקי עם פתק"],
        ],
      },
    ],
  }),
  step({
    type: "note",
    title: "הפתק של Loop",
    hint: "עובר לתור הבא במצב Loop, עד 4,000 תווים. גם הסוכן מחליף אותו.",
    icon: "page",
    fields: [
      { id: "value", type: "area", label: "הפתק", value: "", placeholder: "מה חשוב שיזכור" },
    ],
  }),
  step({
    type: "map",
    title: "מפת הקוד",
    hint: "נותן לסוכן של הטרד הזה את Gortex, שמחפש בקוד לפי הקשרים שבו.",
    icon: "tidy",
    fields: [{ id: "value", type: "toggle", label: "לחבר את Gortex", value: false }],
  }),
  step({
    type: "settles",
    title: "בסוף העבודה",
    hint: "טרד שנסגר יורד מהרשימה, ואפשר לפתוח אותו שוב. מתי זה קורה נקבע בהגדרות הכלליות.",
    icon: "check",
    fields: [{ id: "value", type: "toggle", label: "להיסגר לבד", value: true }],
  }),
];
const KEYS = NODES.map((def) => def.type),
  bindsOf = (id: string) => KEYS.map((key) => bind(key, "value", `${key}:${id}`));

/** A reusable draft never carries model credentials or permission to act into a different chat. */
const behavior = ["page", "map", "settles"] as const;
type Behavior = Partial<Record<(typeof behavior)[number], boolean>>;
const choiceKey = "thread:behavior";
export function threadBehavior(values: Values, id: string): Behavior {
  const selected: Behavior = {};
  for (const key of behavior) {
    const value = values[`${key}:${id}`];
    if (typeof value === "boolean") selected[key] = value;
  }
  return selected;
}
const PREVIEW: Tab = {
  id: "effective",
  title: "הגדרות בפועל",
  open(desk) {
    const el = h("div", { class: "pipe-state" });
    let choice: Behavior | null = null;
    const remember = async (next: Behavior | null) => {
      await desk.store.set(choiceKey, next);
      choice = next;
      update();
    };
    const apply = () =>
      desk.board.change((graph) => {
        for (const key of behavior) {
          const node = graph.nodes.find((n) => n.type === key);
          const value = choice?.[key];
          if (node && typeof value === "boolean") node.params.value = value;
        }
      });
    const update = () => {
      if (!desk.base) return fill(el, h("small", {}, "ממתין להגדרות הטרד"));
      const saved = desk.toGraph(desk.base),
        current = threadBehavior(desk.reading.values, desk.doc);
      const label = (value: Params, type: string) => {
        const field = desk.board.def(type).fields[0]!;
        return field.type === "toggle"
          ? value.value === true
            ? "כן"
            : "לא"
          : desk.see.say(field, value) || "לא נבחר";
      };
      fill(
        el,
        h("h3", {}, "עכשיו ואחרי השמירה"),
        saved.nodes.map((n) => {
          const after = desk.board.node(n.id);
          if (!after) return;
          const a = label(n.params, n.id),
            b = label(after.params, n.id);
          return line(
            desk,
            { node: n.id, text: a === b ? a : `עכשיו ${a} · אחרי שמירה ${b}` },
            {
              title: desk.board.def(n.id).fields[0]!.label,
              look: n.id === "rights" && a !== b ? "warn" : "",
            },
          );
        }),
        h("h3", {}, "ברירות מחדל לשימוש חוזר במכשיר"),
        h("small", {}, "העתקה ידנית לטיוטה בלבד. המודל והרשאות הסוכן נשארים כפי שהיו."),
        choice &&
          behavior.map((key) =>
            typeof choice?.[key] === "boolean" && desk.board.node(key)
              ? h(
                  "small",
                  {},
                  desk.board.def(key).fields[0]!.label + " · " + (choice[key] ? "כן" : "לא"),
                )
              : undefined,
          ),
        h(
          "div",
          { class: "actions" },
          button("לזכור את הבחירות", "check", () => void remember(current).catch(complain), {
            class: "b",
            disabled: !desk.store.lasting || !Object.keys(current).length,
          }),
          choice && button("להחיל בטיוטה", "undo", apply, { class: "b main" }),
          choice &&
            button("לשכוח", "trash", () => void remember(null).catch(complain), { class: "b" }),
        ),
      );
    };
    void desk.store
      .get<Behavior>(choiceKey)
      .then((value) => {
        choice = value ?? null;
        update();
      })
      .catch(complain);
    return { el, update };
  },
};

export const thread: Pipe = {
  id: "thread",
  title: "הגדרות הטרד",
  note: "רק לטרד הזה",
  icon: "chat",
  about: "מה שנקבע כאן שייך רק לטרד הזה. כל שאר הטרדים וההגדרות הכלליות נשארים כמו שהם.",
  alone: true,
  sources: (id) => (id ? [{ from: "thread", paths: bindsOf(id).map((b) => b.path) }] : []),
  topics: ["models"],
  kit: () =>
    kitOf({
      groups: [["way", "הטרד"]],
      nodes: NODES,
      kinds: { [CHAT]: { name: "טרד", color: "--text" } },
    }),
  toGraph(values: Values, _see, id) {
    const binds = bindsOf(id),
      // A computer that does not have one of these says so with nothing.
      there = binds.filter((b) => (values[b.path] ?? null) !== null).map((b) => b.node);
    return {
      nodes: there.map((key, i) => ({
        id: key,
        type: key,
        x: 0,
        y: i * ROW,
        params: shownOn(binds, key, values),
      })),
      wires: there.slice(1).map((to, i) => ({ from: there[i]!, out: "out", to, in: "in" })),
    };
  },
  fromGraph: (graph, base, _see, id) => ({
    values: readFrom(bindsOf(id), graph, base),
    problems:
      graph.nodes.find((n) => n.id === "model")?.params.value === null
        ? [{ node: "model", text: "צריך לבחור מודל" }]
        : [],
    warnings: [],
  }),
  says({ type, params: { value } }) {
    switch (type) {
      case "page":
        return value === true ? "נפתח בעמוד הטרד" : "נפתח בהודעות";
      case "context":
        return value === "loop"
          ? "נקי עם פתק"
          : value === "stateless"
            ? "כל תור נקי"
            : "ממשיך את השיחה";
      case "note":
        return value === "" ? "אין פתק" : "יש פתק";
      case "map":
        return value === true ? "Gortex מחובר" : "בלי Gortex";
      case "settles":
        return value === true ? "נסגר לבד" : "נשאר פתוח עד שסוגרים אותו";
      default:
        return undefined;
    }
  },
  tabs: [PREVIEW],
};

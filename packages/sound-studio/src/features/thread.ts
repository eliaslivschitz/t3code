import { bind, readFrom, shownOn } from "../bind.ts";
import { kitOf, ROW, type NodeDef, type Port } from "../board.ts";
import type { Pipe, Values } from "../pipe.ts";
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
      case "map":
        return value === true ? "Gortex מחובר" : "בלי Gortex";
      case "settles":
        return value === true ? "נסגר לבד" : "נשאר פתוח עד שסוגרים אותו";
      default:
        return undefined;
    }
  },
  tabs: [],
};

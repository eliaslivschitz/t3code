import { kitOf, ROW, type BoardNode, type NodeDef, type Options, type Port } from "../board.ts";
import { count } from "../dom.ts";
import type { PipeEdit } from "../pipe-edit.ts";
import type { Docs, Note, Pipe, PipeDesk, Values } from "../pipe.ts";
import type { See } from "../see.ts";
import {
  ACTION,
  ALL,
  ALONE,
  arrange,
  chain,
  draw,
  isAction,
  isAll,
  isThere,
  LIST,
  MOMENTS,
  pathsOf,
  readFrom,
  savedIds,
  SETTLED,
  settle,
  SETUP,
  shownIn,
} from "./actions-saved.ts";

const ORDER = "order",
  RUNS = "runs",
  before: Port = { id: "in", kind: ORDER, label: "מה שלפני", fixed: true },
  after: Port = { id: "next", kind: ORDER, label: "הבאה ברשימה", one: true },
  alone: Port = {
    id: ALONE,
    kind: RUNS,
    label: "מתי היא רצה לבד",
    many: true,
    optional: true,
  };
const some = (n: number) => (n === 1 ? "פעולה אחת" : n ? `${count(n)} פעולות` : "אין פעולות"),
  nameOf = ({ params }: BoardNode) => String(params.name || "").trim() || "פעולה בלי שם";

const moment = (
  type: string,
  title: string,
  hint: string,
  icon: string,
  label: string,
): NodeDef => ({
  type,
  group: "moments",
  title,
  hint,
  icon,
  inputs: [],
  outputs: [{ id: RUNS, kind: RUNS, label: "מה שרץ", one: true }],
  fields: [
    {
      id: RUNS,
      type: "select",
      label,
      value: "",
      options: (p) => [["", "אף פעולה"], ...((p.all ?? []) as unknown as Options)],
    },
  ],
  fixed: true,
  single: true,
});
const NODES: readonly NodeDef[] = [
  {
    type: LIST,
    group: "list",
    title: "הפעולות",
    hint: "פקודות עם שם, שאפשר להפעיל ביד מהתפריט של כל שיחה. הסדר כאן הוא הסדר בתפריט. ברגע שרץ לבד רצה רק פעולה אחת: הראשונה ברשימה שמסומנת לו.",
    icon: "boards",
    inputs: [],
    outputs: [after],
    fields: [
      {
        id: "use",
        type: "select",
        label: "איזו רשימה",
        hint: "כל שינוי בפעולה עושה לפרויקט רשימה משלו. חזרה לרשימה הכללית מוחקת אותה.",
        value: "own",
        options: [
          ["general", "הרשימה הכללית"],
          ["own", "רשימה של הפרויקט"],
        ],
        when: (p) => p.here === true,
      },
    ],
    fixed: true,
    single: true,
    main: true,
  },
  moment(
    SETUP,
    "תיקייה חדשה לשיחה",
    "כשלשיחה נוצרת תיקייה נפרדת, פעולה אחת יכולה להכין אותה. למשל להתקין חבילות.",
    "folder",
    "מה רץ כשהתיקייה נוצרת",
  ),
  moment(
    SETTLED,
    "השיחה נסגרת",
    "פעולה אחת יכולה לרוץ בתיקייה הנפרדת של השיחה, למשל כדי לנקות אחריה. בשיחה בלי תיקייה נפרדת היא לא רצה, וכשיש שם עוד שיחה פתוחה מחכים שגם היא תיסגר.",
    "lock",
    "מה רץ כשהשיחה נסגרת",
  ),
  {
    type: ACTION,
    group: "list",
    title: "פעולה",
    hint: "פקודה שרצה בטרמינל, בתיקייה של השיחה. אפשר תמיד להפעיל אותה ביד. שמירה לא מריצה אותה.",
    icon: "play",
    inputs: [before, alone],
    outputs: [after],
    main: true,
    step: ORDER,
    fields: [
      { id: "name", type: "text", label: "שם", value: "פעולה חדשה", placeholder: "למשל: בדיקות" },
      {
        id: "command",
        type: "area",
        label: "הפקודה",
        value: "",
        placeholder: "למשל: npm test",
      },
      { id: SETUP, type: "toggle", label: "לרוץ לבד בתיקייה חדשה של שיחה", value: false },
      {
        id: "wait",
        type: "toggle",
        label: "הסוכן מחכה שהיא תסתיים",
        hint: "אם היא נכשלת, הסוכן לא מתחיל לעבוד. בלי זה היא רצה ברקע.",
        value: false,
        when: (p) => p[SETUP] === true,
      },
      { id: SETTLED, type: "toggle", label: "לרוץ לבד כשהשיחה נסגרת", value: false },
      {
        id: "stop",
        type: "toggle",
        label: "לעצור אותה כשהשיחה נסגרת",
        hint: "מתאים לפקודה שממשיכה לרוץ, כמו שרת.",
        value: false,
      },
      {
        id: "preview",
        type: "text",
        label: "כתובת לתצוגה",
        hint: "האתר שהפקודה מעלה. התצוגה נפתחת רק באפליקציה של המחשב.",
        value: "",
        placeholder: "http://localhost:5173",
      },
      {
        id: "open",
        type: "toggle",
        label: "לפתוח את התצוגה כשמפעילים אותה ביד",
        value: false,
        when: (p) => Boolean(p.preview),
      },
      {
        id: "keys",
        type: "text",
        label: "קיצור מקלדת",
        hint: "לוחצים כאן על הקיצור, או כותבים אותו. המילה mod היא Ctrl, ובמק Command. הקיצור משותף לכל פרויקט שיש בו אותה פעולה.",
        value: "",
        placeholder: "mod+shift+t",
        keys: true,
        when: (p) => p.keyboard === true,
      },
      {
        id: "icon",
        type: "select",
        label: "סמל",
        value: "play",
        options: [
          ["play", "הפעלה"],
          ["test", "בדיקה"],
          ["lint", "רשימה"],
          ["configure", "הגדרה"],
          ["build", "בנייה"],
          ["debug", "תקלה"],
        ],
      },
    ],
  },
];

/** A shortcut as the server reads one: some of the special keys, and one key. */
const SHORTCUT = /^(?:(?:mod|ctrl|control|alt|option|shift|meta|cmd)\s*\+\s*)*(?:[^\s+]+|\+)$/iu;
const LONE = /^(?:mod|ctrl|control|alt|option|shift|meta|cmd)$/iu;
function problemsOf(graph: Parameters<typeof chain>[0]): readonly Note[] {
  return chain(graph).flatMap(({ id, params }) => {
    const text = (key: string) => String(params[key] ?? "").trim(),
      keys = text("keys"),
      wrong = !text("name")
        ? "לפעולה צריך שם"
        : !text("command")
          ? "צריך לכתוב פקודה"
          : keys && (!SHORTCUT.test(keys) || LONE.test(keys.split("+").at(-1)!.trim()))
            ? "הקיצור לא ברור. למשל: mod+shift+t"
            : undefined;
    return wrong ? [{ node: id, text: wrong }] : [];
  });
}
const WHEN: Readonly<Record<string, string>> = {
  [SETUP]: "בתיקייה חדשה",
  [SETTLED]: "כשהשיחה נסגרת",
};
function warningsOf(
  graph: Parameters<typeof chain>[0],
  base: Values,
  values: Values,
  doc: string,
): readonly Note[] {
  const out: Note[] = [],
    cards = chain(graph);
  if (!isAll(doc)) {
    const was = shownIn(base),
      now = shownIn(values);
    if (now.own && !was.own)
      out.push({
        node: LIST,
        text: "לפרויקט תהיה רשימה משלו. שינויים ברשימה הכללית כבר לא יגיעו אליו",
      });
    else if (was.own && !now.own && was.actions.length)
      out.push({ node: LIST, text: `הרשימה של הפרויקט תימחק (${some(was.actions.length)})` });
  }
  for (const at of MOMENTS) {
    const [first, ...never] = cards.filter((n) => n.params[at] === true);
    for (const n of never)
      out.push({
        node: n.id,
        text: `לא תרוץ לבד ${WHEN[at]}, כי "${nameOf(first!)}" לפניה ברשימה`,
      });
  }
  return out;
}

/** The projects of all computers, and how many actions each has in a list of its own. */
function rowsOf(see: See) {
  const told = see.each("actions.projects"),
    groups = see.get("projects.all");
  if (!told || !groups) return undefined;
  return groups.flatMap(({ title, on }) => {
    const found = see.usual(
      on.flatMap((o) => {
        const known = told.find((t) => t.env === o.env)?.data.find((p) => p.id === o.id);
        return known ? [{ ...known, env: o.env }] : [];
      }),
    );
    return found ? [{ ...found, title }] : [];
  });
}
const DOCS: Docs = {
  title: "הפעולות של מי",
  list(see) {
    const rows = rowsOf(see);
    return (
      rows && [
        { id: ALL, title: "הרשימה הכללית", note: "לכל פרויקט שאין לו רשימה משלו" },
        ...rows
          .toSorted(
            (a, b) =>
              Number(b.own !== null) - Number(a.own !== null) || a.title.localeCompare(b.title),
          )
          .map(({ id, env, title, own }) => ({
            id,
            env,
            title,
            note: own === null ? "לפי הרשימה הכללית" : `רשימה משלו: ${some(own)}`,
          })),
      ]
    );
  },
  first: () => ALL,
  newId: () => ALL,
  has: isThere,
  starts: [],
};

function saysOf(node: BoardNode, see: See, desk: PipeEdit): string | undefined {
  const { params } = node,
    { graph } = desk.board;
  if (node.type === LIST) {
    const n = graph.nodes.filter(isAction).length,
      own = rowsOf(see)?.filter((r) => r.own !== null).length ?? 0;
    if (params.here === true)
      return `${params.use === "own" ? "רשימה משלו" : "לפי הרשימה הכללית"} · ${some(n)}`;
    return `${some(n)}${own ? ` · ל${own === 1 ? "פרויקט אחד" : `־${count(own)} פרויקטים`} יש רשימה אחרת` : ""}`;
  }
  const cards = chain(graph),
    first = (at: string) => cards.find((n) => n.params[at] === true);
  if (isAction(node)) {
    const alone = MOMENTS.filter((at) => first(at) === node).map((at) => WHEN[at]),
      [line = ""] = String(params.command ?? "")
        .trim()
        .split("\n");
    return [alone.length ? `לבד ${alone.join(" ו")}` : "רק ביד", line].filter(Boolean).join(" · ");
  }
  const runs = first(node.type);
  if (!runs) return "שום דבר לא רץ";
  return node.type === SETUP
    ? `${nameOf(runs)} · ${runs.params.wait === true ? "הסוכן מחכה לה" : "ברקע, הסוכן לא מחכה"}`
    : nameOf(runs);
}

export const actions: Pipe = {
  id: "actions",
  title: "פעולות של פרויקט",
  note: "פקודות שמפעילים ביד, ומה רץ לבד",
  icon: "play",
  about:
    "הפקודות של כל פרויקט: מה אפשר להפעיל ביד, מה מכין תיקייה חדשה של שיחה ומה רץ כשהיא נסגרת. פרויקט שנמצא בכמה מחשבים משתמש באותן פקודות בכולם. שמירה כאן לא מריצה כלום.",
  settings: "projects",
  code: "apps/server/src/orchestration-v2/ProjectCommands.ts",
  sources: (doc) => [{ from: "actions", paths: pathsOf(doc) }],
  // A project is on the computer that has it. The general list is on the usual one.
  on: ({ see, doc, place }) => see.computerOf(doc) ?? place,
  topics: ["projects.all"],
  each: ["actions.projects"],
  docs: DOCS,
  derived: true,
  kit: () =>
    kitOf({
      groups: [
        ["list", "הרשימה"],
        ["moments", "מה רץ לבד"],
      ],
      nodes: NODES,
      kinds: {
        [ORDER]: { name: "סדר ברשימה", color: "--text" },
        [RUNS]: { name: "מה שרץ לבד", color: "--speakers" },
      },
    }),
  toGraph: (values, _see, doc) => draw(values, doc),
  fromGraph(graph, base, _see, doc) {
    const values = readFrom(graph, base, doc);
    return { values, problems: problemsOf(graph), warnings: warningsOf(graph, base, values, doc) };
  },
  settle,
  arrange,
  savedIds,
  name: (node) =>
    isAction(node)
      ? nameOf(node)
      : node.type === LIST
        ? node.params.here === true
          ? "הפעולות של הפרויקט"
          : "הרשימה הכללית"
        : undefined,
  idle: (node, { board }) =>
    MOMENTS.some((at) => at === node.type) &&
    !board.graph.nodes.some((n) => isAction(n) && n.params[node.type] === true)
      ? "לא נבחרה פעולה"
      : undefined,
  says: saysOf,
  headline: (values) => some(shownIn(values).actions.length),
  tabs: [],
  main: {
    label: "פעולה חדשה",
    icon: "plus",
    run(desk: PipeDesk) {
      const { board } = desk,
        y = Math.max(...board.graph.nodes.map((n) => n.y)) + ROW;
      desk.goTo(board.add(board.kit.defs.get(ACTION)!, { x: 0, y }).id);
    },
  },
  // Every action is a command that this computer runs one day.
  starts: () => true,
};

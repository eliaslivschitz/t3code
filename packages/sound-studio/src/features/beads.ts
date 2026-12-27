import type { StudioTopics } from "@t3tools/client-runtime/studio/protocol";
import { bind, readFrom, shownOn } from "../bind.ts";
import {
  COLUMN,
  kitOf,
  type BoardNode,
  type Field,
  type NodeDef,
  type Params,
  type Port,
} from "../board.ts";
import { button, complain, count, fill, h } from "../dom.ts";
import type { PipeEdit } from "../pipe-edit.ts";
import { line, type Tab } from "../pipe-panel.ts";
import type { Note, Pipe, PipeDesk, Values } from "../pipe.ts";
import type { See } from "../see.ts";

const POWER = "beads.enabled",
  JUDGE = "beads.judgeEnabled",
  LABEL = "beads.ownerLabel",
  MERGED = "beads.onBranchMerged",
  OWNER = "owner-closes",
  /** Read only here: what the ends of a chat do until each of them has its own choice. */
  FOLLOW = "beads.syncWithThreads",
  /** Read only here: the canvas of Magic Composer changes it. */
  RECORDS = "magicComposer.recordTasks";
const TASK = "task",
  before: Port = { id: "in", kind: TASK, label: "המשימה", fixed: true },
  after: Port = { id: "out", kind: TASK, label: "המשימה" };

const step = (def: Omit<NodeDef, "inputs" | "outputs" | "fixed" | "single">): NodeDef => ({
    inputs: [before],
    outputs: [after],
    fixed: true,
    single: true,
    ...def,
  }),
  /** What the open tasks of a chat go through when that happens to it. */
  fate = (id: string, label: string, value: string): Field => ({
    id,
    type: "select",
    label,
    options: [
      ["close", "נסגרות"],
      ["wait", "נשארות פתוחות, ומסומנות שהן מחכות להחלטה"],
      ["nothing", "לא משתנות"],
    ],
    value,
  });
const NODES: readonly NodeDef[] = [
  {
    ...step({
      type: "write",
      main: true,
      group: "way",
      title: "נרשמת משימה",
      hint: "סוכן רושם משימה רק כשמבקשים ממנו לעקוב אחרי עבודה, ו־Magic Composer רושם את מה שהוא שולח. לכל פרויקט יש מאגר משימות משלו, והוא נשמר בתיקייה של הפרויקט.",
      icon: "edit",
      power: "on",
      fields: [
        {
          id: "on",
          type: "toggle",
          label: "מעקב אחרי משימות",
          hint: "כשזה כבוי סוכנים לא רואים את המשימות ושום דבר לא זז. מה שרשום נשאר.",
          value: false,
        },
      ],
    }),
    inputs: [],
  },
  step({
    type: "claim",
    main: true,
    group: "way",
    title: "שיחה לוקחת אותה",
    hint: "סוכן שמתחיל לעבוד על משימה מסמן אותה, והיא עוברת למצב בעבודה.",
    icon: "chat",
    fields: [
      {
        id: "tied",
        type: "toggle",
        label: "לקשור אותה גם לענף של השיחה",
        hint: "אם לשיחה יש ענף משלה. בלי זה, מיזוג של הענף לא משנה את המשימה.",
        value: true,
      },
    ],
  }),
  {
    ...step({
      type: "mine",
      group: "way",
      title: "נסגרת רק ביד",
      hint: "סוכן לא יכול לסגור משימה עם התווית הזאת, הבודק לא מסתכל עליה, וגם סגירה של השיחה או מיזוג משאירים אותה פתוחה. סוגרים אותה בתצוגת המשימות של הפרויקט.",
      icon: "person",
      fields: [
        {
          id: "label",
          type: "text",
          label: "התווית",
          hint: `מילה אחת, בלי רווחים ובלי פסיק. ${OWNER} ממשיכה לעבוד תמיד, גם ליד מילה אחרת.`,
          value: OWNER,
          placeholder: OWNER,
        },
      ],
    }),
    outputs: [],
  },
  step({
    type: "stops",
    main: true,
    group: "way",
    title: "הסוכן מסיים",
    hint: "סיום של ריצה לא סוגר משימה, גם אם הסוכן כתב שהכול מוכן.",
    icon: "check",
    fields: [
      {
        id: "closes",
        type: "toggle",
        label: "סוכן יכול לסגור משימה בעצמו",
        hint: "אז היא סגורה בלי שמישהו בודק. כשזה כבוי, משימה נסגרת רק ביד, אצל הבודק, או כשהשיחה או הענף נגמרים.",
        value: true,
      },
    ],
  }),
  step({
    type: "judge",
    main: true,
    group: "way",
    title: "הבודק מחליט",
    hint: "מנוע ההחלטות בודק את המשימות הפתוחות שהשיחה רשמה, לפי מה שקרה באמת: אילו פקודות רצו, איך הן נגמרו ואילו קבצים השתנו. מה שהסוכן כתב לא נחשב הוכחה. משימה שלא גמורה פשוט נשארת פתוחה.",
    icon: "shield",
    power: "on",
    fields: [
      {
        id: "on",
        type: "toggle",
        label: "הבודק סוגר משימות גמורות",
        value: true,
      },
      {
        id: "done",
        type: "range",
        label: "כמה בטוח שהמשימה גמורה",
        hint: "ככל שזה גבוה יותר, פחות משימות נסגרות בטעות ויותר נשארות פתוחות.",
        min: 50,
        max: 95,
        step: 1,
        unit: "%",
        value: 80,
      },
      {
        id: "sure",
        type: "range",
        label: "כמה אפשר לסמוך על התשובה",
        hint: "המנוע אומר גם עד כמה הוא בטוח בתשובה שלו. מתחת לזה לא סוגרים.",
        min: 30,
        max: 95,
        step: 1,
        unit: "%",
        value: 60,
      },
    ],
  }),
  step({
    type: "settled",
    main: true,
    group: "ends",
    title: "השיחה נסגרת",
    hint: "משימה ששיחה אחרת עדיין עובדת עליה נשארת פתוחה, ומסומנת שהיא מחכה להחלטה. כשפותחים את השיחה שוב, מה שנסגר נפתח. אם השיחה התעוררה לבד הן נשארות סגורות, ונוספת להן הערה.",
    icon: "lock",
    fields: [fate("fate", "המשימות הפתוחות שהשיחה רשמה", "close")],
  }),
  {
    ...step({
      type: "away",
      group: "ends",
      title: "מחיקה או ארכיון",
      hint: "מה קורה למשימות הפתוחות שהשיחה רשמה. החזרה מהארכיון מורידה את הסימון, ופותחת מה שנסגר בגללו.",
      icon: "trash",
      fields: [
        fate("archived", "כשהשיחה עוברת לארכיון", "wait"),
        fate("deleted", "כשהשיחה נמחקת", "wait"),
      ],
    }),
    outputs: [],
  },
  {
    ...step({
      type: "branch",
      main: true,
      group: "ends",
      title: "הענף מתמזג",
      hint: "משימה סגורה נחשבת גמורה רק אחרי שהענף שהיא נקשרה אליו מוזג, נמחק או ננטש.",
      icon: "merge",
      fields: [
        {
          id: "fate",
          type: "select",
          label: "משימה פתוחה שקשורה לענף",
          hint: "חל על משימות שמתחילים לעבוד עליהן אחרי שזה נשמר. כדי לסגור צריך שתהיה בענף עבודה שהתמזגה, ושכל הענפים של המשימה יסתיימו. בודקים כל כמה דקות.",
          options: [
            ["count", "נשארת פתוחה"],
            ["close", "נסגרת"],
          ],
          value: "count",
        },
      ],
    }),
    outputs: [],
  },
];
const ENDS = [
  ["settled", "fate", "beads.onThreadSettled", "close"],
  ["away", "archived", "beads.onThreadArchived", "wait"],
  ["away", "deleted", "beads.onThreadDeleted", "wait"],
] as const;

const share = (field: string, path: string, usual: number) =>
  bind(
    "judge",
    field,
    path,
    (saved) => Math.round(Number(saved ?? usual) * 100),
    (shown) => Number(shown) / 100,
  );
const SINGLE = [
  bind("write", "on", POWER, (saved) => saved === true),
  bind("judge", "on", JUDGE, (saved) => saved !== false),
  share("done", "beads.judgeDoneThreshold", 0.8),
  share("sure", "beads.judgeConfidence", 0.6),
  bind("claim", "tied", "beads.linkClaimsToBranch", (saved) => saved !== false),
  bind("stops", "closes", "beads.agentsMayClose", (saved) => saved !== false),
  bind(
    "mine",
    "label",
    LABEL,
    (saved) => saved ?? OWNER,
    (shown) => String(shown).trim(),
  ),
  bind("branch", "fate", MERGED, (saved) => saved ?? "count"),
];
const bindsOf = (values: Values) => [
  ...SINGLE,
  ...ENDS.map(([node, field, path, usual]) =>
    bind(node, field, path, (saved) => saved ?? (values[FOLLOW] === false ? "nothing" : usual)),
  ),
];
const SHORT: Readonly<Record<string, string>> = {
  close: "נסגרות",
  wait: "מחכות להחלטה",
  nothing: "לא משתנות",
};
const wire = (from: string, to: string) => ({ from, out: "out", to, in: "in" }),
  WIRES = [
    wire("write", "claim"),
    wire("write", "mine"),
    wire("claim", "stops"),
    wire("stops", "judge"),
    wire("judge", "settled"),
    wire("judge", "away"),
    wire("settled", "branch"),
  ];

type Book = StudioTopics["beads.state"]["data"]["projects"][number];
const STATES: Readonly<Record<Book["state"], readonly [text: string, look: string]>> = {
  running: ["פועל", ""],
  starting: ["עולה עכשיו", ""],
  stopped: ["מוכן, יתחיל כשיצטרכו אותו", ""],
  failed: ["לא הצליח לעלות", "bad"],
  embedded: ["נוצר בצורה שלא עובדת כאן", "bad"],
  off: ["כבוי", ""],
  "no-binary": ["התוכנה bd לא מותקנת", "bad"],
  "not-initialized": ["אין מאגר משימות", ""],
};
/** The projects of all computers, each named with its computer where there is more than one. */
const allBooks = (see: See) =>
  see.each("beads.state")?.flatMap(({ env, data }) => {
    const where = see.nameOf(env);
    return data.projects.map((p) => (where ? { ...p, name: `${p.name} · ${where}` } : p));
  }) ?? [];
/** Projects that have a database, whatever its state. */
const booksOf = (see: See) =>
  allBooks(see).filter((p) => !["off", "no-binary", "not-initialized"].includes(p.state));
const some = (n: number, one: string, more: string) => (n === 1 ? one : `${count(n)} ${more}`),
  numbers = ({ counts }: Book) =>
    counts
      ? [
          counts.open === undefined ? "" : some(counts.open, "אחת פתוחה", "פתוחות"),
          some(counts.ready, "אחת אפשר להתחיל", "אפשר להתחיל"),
          some(counts.inProgress, "אחת בעבודה", "בעבודה"),
          counts.closed === undefined ? "" : some(counts.closed, "אחת סגורה", "סגורות"),
        ]
          .filter(Boolean)
          .join(" · ")
      : "";

function warningsOf(values: Values, see: See): readonly Note[] {
  if (values[POWER] !== true)
    return [{ node: "write", text: "המעקב כבוי. לא נרשם כלום ולא נסגר כלום" }];
  const out: Note[] = [],
    all = see.each("beads.state") ?? [],
    broken = booksOf(see).filter((p) => STATES[p.state][1] === "bad"),
    noBd = all.find(({ data }) => !data.bd),
    noDolt = all.find(({ data }) => !data.dolt);
  if (noBd)
    out.push({
      node: "write",
      text: `התוכנה bd לא נמצאה ${see.atOf(noBd.env)}, אז אין שם איפה לרשום`,
    });
  else if (noDolt)
    out.push({
      node: "write",
      text: `התוכנה Dolt לא נמצאה ${see.atOf(noDolt.env)}, ובלעדיה המאגר לא עולה`,
    });
  else if (broken.length)
    out.push({
      node: "write",
      text: `${broken[0]!.name}: המאגר ${STATES[broken[0]!.state][0]}`,
    });
  else if (all.length && !booksOf(see).length)
    out.push({ node: "write", text: "לאף פרויקט אין עדיין מאגר משימות. יוצרים בעמוד ההגדרות" });
  if (values[JUDGE] !== false && see.get("magic.engine")?.ready === false)
    out.push({ node: "judge", text: "אין מפתח למנוע ההחלטות, אז הבודק לא רץ" });
  if (values[MERGED] === "close" && values["beads.linkClaimsToBranch"] === false)
    out.push({ node: "branch", text: "משימות לא נקשרות לענפים, אז אין לו מה לסגור" });
  return out;
}

/** The task databases. Reading them again is up to the person, and starts none. */
/** Rehearse the numeric gate without invoking a judge or modifying any issue. */
export function judgePreview(values: Values, done: number, confidence: number) {
  if (values[POWER] !== true) return "מעקב המשימות כבוי";
  if (values[JUDGE] === false) return "הבודק כבוי";
  const reasons = [];
  if (done / 100 < Number(values["beads.judgeDoneThreshold"] ?? 0.8))
    reasons.push("הערכת ההשלמה נמוכה מהסף");
  if (confidence / 100 < Number(values["beads.judgeConfidence"] ?? 0.6))
    reasons.push("רמת הביטחון נמוכה מהסף");
  return reasons.join(" · ") || "שני הספים מתקיימים";
}
const REHEARSE: Tab = {
  id: "judge-trial",
  title: "ניסוי החלטה",
  open(desk) {
    const output = h("div", { class: "story", role: "status" });
    const sample = (label: string, value: number) => {
      const field = h("input", {
        type: "range",
        min: 0,
        max: 100,
        value,
        dir: "ltr",
        "aria-label": label,
      });
      const displayed = h("strong");
      const show = () => {
        displayed.textContent = label + " · " + field.value + "%";
      };
      show();
      field.oninput = () => {
        show();
        update();
      };
      return { field, el: h("label", { class: "story" }, displayed, field) };
    };
    const done = sample("הערכת השלמה", 80),
      confidence = sample("רמת ביטחון", 60);
    function update() {
      const { base, reading, see } = desk;
      if (!base) return fill(output, h("small", {}, "ממתין להגדרות"));
      const result = (v: Values) =>
        judgePreview(v, Number(done.field.value), Number(confidence.field.value));
      const current = reading.values;
      fill(
        output,
        line(desk, { node: "judge", text: result(current) }, { title: "לפי הטיוטה" }),
        result(base) !== result(current) &&
          line(desk, { node: "judge", text: result(base) }, { title: "לפי השמור" }),
        see.get("magic.engine")?.ready === false &&
          h("small", { class: "warn" }, "מנוע ההחלטות אינו זמין"),
        current[POWER] === true && h("h3", {}, "מה יקרה למשימות פתוחות לפי כללי השיחה"),
        current[POWER] === true &&
          ENDS.map(([node, , key, usual], index) =>
            line(
              desk,
              {
                node,
                text: SHORT[
                  String(current[key] ?? (current[FOLLOW] === false ? "nothing" : usual))
                ]!,
              },
              { title: ["בסגירה", "בהעברה לארכיון", "במחיקה"][index]! },
            ),
          ),
      );
    }
    return {
      el: h(
        "div",
        { class: "pipe-state" },
        h("small", {}, "בדיקת ספים בלבד. הניסוי לא פונה למודל ולא סוגר משימות."),
        done.el,
        confidence.el,
        output,
        h(
          "small",
          { class: "dim" },
          "ביצוע בפועל תלוי גם במצב השיחה, בבעלות על המשימה ובזמינות המנוע.",
        ),
      ),
      update,
    };
  },
};

const PROJECTS: Tab = {
  id: "projects",
  title: "הפרויקטים",
  open: ({ server, see }) => {
    const list = h("div");
    let asked = false;
    return {
      el: h(
        "div",
        {},
        h("p", { class: "dim small about" }, "מאגר המשימות של כל פרויקט, ומה יש בו עכשיו."),
        list,
        h(
          "div",
          { class: "actions" },
          button(
            "לרענן",
            "retry",
            () => void server.askEach("beads.refresh", null).catch(complain),
            { class: "b" },
          ),
        ),
      ),
      update: () => {
        const all = see.each("beads.state")?.length ? allBooks(see) : undefined,
          books = booksOf(see),
          without = (all?.length ?? 0) - books.length;
        fill(
          list,
          books.map((p) =>
            h(
              "div",
              { class: "item" },
              h(
                "span",
                { class: "grow" },
                h("strong", {}, p.name),
                h("small", { class: STATES[p.state][1] }, STATES[p.state][0]),
                p.counts ? h("small", {}, numbers(p)) : undefined,
              ),
            ),
          ),
          all === undefined
            ? h("p", { class: "empty" }, see.lost ?? "טוען")
            : without
              ? h(
                  "p",
                  { class: "dim small" },
                  `${some(without, "לפרויקט אחד", "פרויקטים")} ${books.length ? "נוספים " : ""}בלי מאגר פעיל.`,
                )
              : undefined,
        );
      },
      follow: () => {
        if (!asked) void server.askEach("beads.refresh", null).catch(() => undefined);
        asked = true;
        return () => undefined;
      },
    };
  },
};

function below({ type }: BoardNode, { reading: { values } }: PipeDesk) {
  const say = (...texts: readonly string[]) =>
    h(
      "div",
      {},
      texts.map((text) => h("p", { class: "dim small" }, text)),
    );
  if (type === "write")
    return say(
      values[RECORDS] === false
        ? "Magic Composer לא רושם את מה שהוא שולח. משנים את זה בקנבס שלו."
        : "גם Magic Composer רושם משימה על מה שהוא שולח. משנים את זה בקנבס שלו.",
      "שיחה שנתקעה ואי אפשר להמשיך לדחוף אותה נרשמת לבד. ביד רושמים עם הפקודה bd בטרמינל.",
    );
  if (type === "judge")
    return say(
      "הוא נשאל רק אחרי ריצה שהסתיימה כרגיל והייתה בה עבודה, כשלא רץ בשיחה עוד משהו. משימה שנרשמה בשיחה אחרת הוא לא בודק, גם אם השיחה הזאת לקחה אותה.",
    );
  return undefined;
}

interface Way {
  readonly title: string;
  readonly note: string;
  readonly cards: Readonly<Record<string, Params>>;
}
const USUAL: Way["cards"] = {
    write: { on: true },
    claim: { tied: true },
    stops: { closes: true },
    judge: { on: true },
    settled: { fate: "close" },
    away: { archived: "wait", deleted: "wait" },
    branch: { fate: "count" },
  },
  WAYS: readonly Way[] = [
    {
      title: "הרגיל",
      note: "הבודק סוגר מה שגמור, והמשימות נסגרות עם השיחה",
      cards: USUAL,
    },
    {
      title: "הכול נסגר לבד",
      note: "כמו הרגיל, וגם מיזוג, ארכיון ומחיקה סוגרים משימה",
      cards: {
        ...USUAL,
        away: { archived: "close", deleted: "close" },
        branch: { fate: "close" },
      },
    },
    {
      title: "רק הבודק או אדם",
      note: "סוכן לא סוגר משימה, ומה שנשאר מהשיחה מחכה להחלטה",
      cards: { ...USUAL, stops: { closes: false }, settled: { fate: "wait" } },
    },
    {
      title: "שום דבר לא נסגר לבד",
      note: "המעקב פועל, ורק סוכן או סגירה ביד סוגרים משימה",
      cards: {
        ...USUAL,
        judge: { on: false },
        settled: { fate: "nothing" },
        away: { archived: "nothing", deleted: "nothing" },
      },
    },
  ];

export const beads: Pipe = {
  id: "beads",
  title: "מעקב אחרי משימות",
  note: "מי רושם משימה, ומי מחליט שהיא גמורה",
  icon: "check",
  about:
    "הדרך של משימה ב־Beads, מהרישום ועד שהיא גמורה. בכל שלב כתוב מה באמת מזיז אותה ומה לא. ההגדרות כאן נכונות לכל הפרויקטים.",
  settings: "beads",
  code: "apps/server/src/beads",
  sources: () => [
    { from: "settings", paths: [...bindsOf({}).map((b) => b.path), FOLLOW, RECORDS] },
  ],
  topics: ["magic.engine"],
  each: ["beads.state"],
  kit: () =>
    kitOf({
      groups: [
        ["way", "בזמן העבודה"],
        ["ends", "כשהשיחה נגמרת"],
      ],
      nodes: NODES,
      kinds: { [TASK]: { name: "משימה", color: "--text" } },
    }),
  toGraph: (values) => ({
    nodes: NODES.map(({ type, main }) => ({
      id: type,
      type,
      x: main ? 0 : -COLUMN,
      y: 0,
      params: shownOn(bindsOf(values), type, values),
    })),
    wires: [...WIRES],
  }),
  fromGraph(graph, base, see) {
    const values = readFrom(bindsOf(base), graph, base);
    return {
      values,
      // The server's own rule for this word.
      problems: /^[^\s,]{1,50}$/.test(String(values[LABEL] ?? OWNER))
        ? []
        : [{ node: "mine", text: "התווית היא מילה אחת, בלי רווחים ובלי פסיק" }],
      warnings: warningsOf(values, see),
    };
  },
  idle: (node, { reading }) =>
    node.type !== "write" && reading.values[POWER] !== true ? "כבוי" : undefined,
  says({ params, type }, _see, { reading }) {
    switch (type) {
      case "write":
        return `סוכן שהתבקש לעקוב${reading.values[RECORDS] === false ? "" : ", או Magic Composer"}`;
      case "claim":
        return params.tied === true ? "עוברת למצב בעבודה, ונקשרת לענף" : "עוברת למצב בעבודה";
      case "mine":
        return `עם התווית ${params.label}. נשארת פתוחה`;
      case "stops":
        return params.closes === true ? "סוכן יכול לסגור משימה" : "סוכן לא סוגר משימות";
      case "judge":
        return `סוגר רק כשהסיכוי שהיא גמורה ${params.done}% ומעלה`;
      case "settled":
        return `המשימות שלה ${SHORT[String(params.fate)]}`;
      case "away":
        return params.archived === params.deleted
          ? `המשימות שלה ${SHORT[String(params.deleted)]}`
          : `ארכיון: ${SHORT[String(params.archived)]}. מחיקה: ${SHORT[String(params.deleted)]}`;
      case "branch":
        return params.fate === "close"
          ? "סוגר את המשימות שקשורות אליו"
          : "לא סוגר משימה, רק מראה שהיא גמורה";
      default:
        return undefined;
    }
  },
  headline(values, see) {
    if (values[POWER] !== true) return "כבוי";
    const known = booksOf(see).flatMap(({ counts }) => (counts ? [counts] : [])),
      open = known.reduce((n, c) => n + (c.open ?? c.ready) + c.inProgress, 0);
    return known.length ? some(open, "משימה פתוחה אחת", "פתוחות") : "פועל";
  },
  presets: (desk: PipeEdit) =>
    WAYS.map(({ title, note, cards }) => ({
      title,
      note,
      graph: () => {
        const graph = structuredClone(desk.board.graph);
        for (const n of graph.nodes) n.params = { ...n.params, ...cards[n.type] };
        return graph;
      },
    })),
  below,
  tabs: [PROJECTS, REHEARSE],
  main: {
    label: "מצב הפרויקטים",
    icon: "folder",
    offered: ({ server }) => server.has("beads.state"),
    run: (desk) => desk.openTab(PROJECTS.id),
  },
};

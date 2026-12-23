import type { Json } from "@t3tools/client-runtime/studio/protocol";
import { changesBetween, equalJson } from "@t3tools/client-runtime/studio/changes";
import {
  kitOf,
  type BoardNode,
  type Graph,
  type NodeDef,
  type Options,
  type Port,
} from "../board.ts";
import { button, complain, count, h } from "../dom.ts";
import type { Docs, Note, Pipe, PipeDesk, Values } from "../pipe.ts";
import type { See } from "../see.ts";
import {
  ALL,
  arrange,
  draw,
  inUse,
  isAll,
  isServer,
  isThere,
  LIKE,
  MEMORY,
  modeOf,
  pathsOf,
  read,
  serverOf,
  type Mode,
} from "./context-saved.ts";

const WAY = "way",
  some = (n: number, one: string, more: string) => (n === 1 ? one : count(n) + more),
  list = (names: readonly string[]) =>
    names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} ו־${names.at(-1)}`;

/** Agents that take the switches of the skills. The others load their own skills in any case. */
const TAKES_SKILLS = ["claudeAgent", "codex", "opencode"],
  /** Agents that get the tools of T3 Code, and no other server from it. */
  ONLY_OURS = ["muse", "pi"],
  /** The memory of T3 Code keeps a copy in these two, whoever else uses them. */
  OF_MEMORY = ["honcho", "lobu"];
const forMemory = (server: string, values: Values) =>
  OF_MEMORY.includes(server) && values[MEMORY] === true;
const agentsOf = (see: See, fits: (driver: string) => boolean) => [
  ...new Set(see.providers.filter((p) => fits(p.driver)).map((p) => p.name)),
];

const NAMES: Readonly<Record<Mode, string>> = {
    always: "תמיד",
    "on-demand": "לפי דרישה",
    off: "כבוי",
  },
  CHOICES: Options = Object.entries(NAMES),
  KINDS = { program: "תוכנה במחשב", address: "כתובת ברשת" } as const;

const step = (def: Omit<NodeDef, "fixed" | "inputs" | "outputs"> & Partial<NodeDef>): NodeDef => ({
  inputs: [{ id: "in", kind: WAY, label: "מה שלפני", fixed: true, many: true } satisfies Port],
  outputs: [{ id: "out", kind: WAY, label: "מה שאחרי" }],
  fixed: true,
  ...def,
});
/** Names to choose from. One that is chosen stays in the list, also when nothing offers it now. */
const offered = (found: readonly string[] | undefined, chosen: unknown): Options =>
  [...new Set([...(found ?? []), ...((chosen ?? []) as readonly string[])])]
    .toSorted((a, b) => a.localeCompare(b))
    .map((name) => [name, !found || found.includes(name) ? name : `לא נמצא: ${name}`]);
const less = (names: readonly string[] | undefined, without: unknown) => {
  const out = ((without ?? []) as readonly string[]).map((name) => name.toLowerCase());
  return names?.filter((name) => !out.includes(name.toLowerCase()));
};

function nodes(see: See): readonly NodeDef[] {
  const skills = () => see.get("tools.skills"),
    /** Servers of the agents themselves that did not start, and can be kept out. */
    broken = () =>
      (see.get("tools.about")?.failed ?? []).flatMap((f) => (f.canTurnOff ? f.id : []));
  return [
    step({
      type: "begin",
      single: true,
      main: true,
      group: "start",
      title: "שיחה מתחילה",
      hint: "מכאן למטה רואים מה הסוכן מקבל כשהוא מתחיל, בשיחה חדשה וגם כשהוא מתחיל שוב בשיחה קיימת. זה נטען פעם אחת, ולא מחדש בכל הודעה.",
      icon: "chat",
      inputs: [],
      fields: [],
    }),
    step({
      type: "rules",
      single: true,
      main: true,
      group: "start",
      title: "ההוראות של הפרויקט",
      hint: "קבצים כמו AGENTS.md. הסוכן קורא אותם בעצמו מהתיקייה של הפרויקט. T3 Code מוסיף הוראות קצרות על הכלים שלו.",
      icon: "page",
      fields: [],
    }),
    step({
      type: "memory",
      single: true,
      main: true,
      group: "start",
      title: "הזיכרון",
      hint: "דברים ששמורים מהודעות קודמות. הם לא נטענים בהתחלה: בכל הודעה מתווסף רק מה שקשור אליה. משנים את זה בקנבס של הזיכרון.",
      icon: "memory",
      fields: [],
    }),
    step({
      type: "skills",
      single: true,
      main: true,
      group: "start",
      title: "הסקילים",
      hint: "הוראות מוכנות לעבודות מסוימות. בהתחלה נכנסים רק השם והתיאור הקצר של כל סקיל, והשאר נקרא כשמשתמשים בו.",
      icon: "wand",
      power: "on",
      fields: [
        {
          id: "on",
          type: "toggle",
          label: "לשלוח סקילים לסוכנים",
          hint: "כשזה כבוי לא נשלח אף סקיל, בשום פרויקט.",
          value: false,
        },
        {
          id: "off",
          type: "many",
          label: "סקילים שנשארים בחוץ",
          hint: "מה שמסומן לא נשלח.",
          value: [],
          options: (p) => offered(skills(), p.off),
          when: (p) => p.on === true,
        },
      ],
    }),
    step({
      type: "skillsHere",
      single: true,
      main: true,
      group: "start",
      title: "הסקילים",
      hint: "הוראות מוכנות לעבודות מסוימות. כאן בוחרים מה שונה רק בפרויקט הזה.",
      icon: "wand",
      fields: [
        {
          id: "off",
          type: "many",
          label: "נשארים בחוץ רק בפרויקט הזה",
          value: [],
          options: (p) => offered(less(skills(), p.general), p.off),
          when: (p) => p.on === true,
        },
        {
          id: "back",
          type: "many",
          label: "נכנסים בפרויקט הזה, למרות שבשאר הם בחוץ",
          value: [],
          options: (p) => offered(p.general as readonly string[], p.back),
          when: (p) =>
            p.on === true && [p.general, p.back].some((v) => Array.isArray(v) && v.length > 0),
        },
      ],
    }),
    step({
      type: "ours",
      single: true,
      main: true,
      group: "start",
      title: "הכלים של T3 Code",
      hint: "שיחות, משימות, דפדפן, מסמכים ועוד. כל סוכן מקבל אותם. דרכם הוא גם מגיע לשרתים שלפי דרישה.",
      icon: "tune",
      fields: [],
    }),
    step({
      type: "always",
      single: true,
      main: true,
      group: "start",
      title: "שרתים שתמיד נטענים",
      hint: "הכלים של שרת שעומד כאן נטענים כשהסוכן מתחיל, ונשארים אצלו עד הסוף. סוכן שלא יודע לעבוד עם שרת בכתובת ברשת מדלג עליו, ואז מופיעה על זה הודעה בשיחה.",
      icon: "bolt",
      fields: [],
    }),
    step({
      type: "files",
      single: true,
      group: "start",
      title: "השרתים של הסוכן",
      hint: "לסוכנים כמו Claude ו־Codex יש קבצים משלהם עם שרתים. הם טוענים אותם לבד, לא דרך T3 Code.",
      icon: "file",
      fields: [
        {
          id: "off",
          type: "many",
          label: "נשארים בחוץ",
          hint: "מה שמסומן לא נטען ב־Claude וב־Codex. הקבצים עצמם לא משתנים.",
          value: [],
          options: (p) =>
            offered(undefined, [...broken(), ...(p.known as string[]), ...(p.off as string[])]),
          when: (p) => p.here !== true && broken().length + (p.known as string[]).length > 0,
        },
      ],
    }),
    step({
      type: "server",
      // Two of them stand around the line, so what comes after them stays on it.
      main: true,
      group: "servers",
      title: "שרת",
      hint: "שרת נותן לסוכן עוד כלים, כמו חיפוש או גישה לשירות אחר.",
      icon: "link",
      fields: [
        {
          id: "use",
          type: "select",
          label: "מתי סוכנים מקבלים אותו",
          hint: "לפי דרישה הוא לא נטען בהתחלה, והסוכן מביא אותו רק כשצריך.",
          value: "on-demand",
          options: (p) =>
            p.general === undefined
              ? CHOICES
              : [[LIKE, `כמו בכל הפרויקטים (${NAMES[p.general as Mode]})`], ...CHOICES],
        },
      ],
    }),
    step({
      type: "go",
      single: true,
      main: true,
      group: "start",
      title: "הסוכן מתחיל לעבוד",
      hint: "כל מה שלמעלה כבר אצלו. את מה שלמטה הוא מביא רק אם צריך.",
      icon: "robot",
      fields: [],
    }),
    step({
      type: "demand",
      single: true,
      main: true,
      group: "servers",
      title: "שרתים לפי דרישה",
      hint: "שרת שעומד כאן לא נטען. הסוכן יכול לחפש אותו דרך הכלים של T3 Code, ולהפעיל אותו רק כשצריך. זה עובד אצל כל הסוכנים.",
      icon: "search",
      fields: [],
    }),
    step({
      type: "off",
      single: true,
      main: true,
      floor: true,
      group: "servers",
      title: "שרתים כבויים",
      hint: "שרת שעומד כאן לא מגיע לסוכן, גם לא לפי דרישה. ההגדרות שלו נשארות שמורות.",
      icon: "lock",
      inputs: [],
      fields: [],
    }),
    step({
      type: "gortex",
      single: true,
      main: true,
      group: "servers",
      title: "Gortex",
      hint: "שרת כמו האחרים, שנותן לסוכן מפה של הקוד. הוא מיוחד בזה שהוא תוכנה שצריך להתקין במחשב, ושמפעילים אותו לכל שיחה בנפרד. לכן הוא כבוי עד שבוחרים בו.",
      icon: "code",
      fields: [],
    }),
  ];
}

const about = (see: See, node: BoardNode, doc: string) => {
  const found = see.get("tools.about"),
    id = serverOf(node);
  return (
    found?.projects.find((p) => p.id === doc)?.servers.find((s) => s.id === id) ??
    found?.servers.find((s) => s.id === id)
  );
};
const servers = (graph: Graph, mode: Mode) =>
  graph.nodes.filter((n) => isServer(n) && modeOf(n.params) === mode);

function warningsOf(graph: Graph, base: Values, values: Values, see: See, doc: string) {
  const out: Note[] = [],
    { can, state } = see.get("envs")?.find((e) => e.id === see.env) ?? {},
    { failed = [], locked = [] } = see.get("tools.about") ?? {},
    signIn = see.get("tools.signin") ?? [],
    left = agentsOf(see, (driver) => ONLY_OURS.includes(driver)),
    lost = [...new Set(failed.flatMap((f) => (f.from === "agent" ? f.id : [])))],
    all = isAll(doc);
  if (state === "on") {
    if (all ? !can?.settings && !can?.providers : !can?.settings || locked.includes(doc))
      out.push({ node: "begin", text: "לחיבור הזה אין הרשאה לשנות את מה שכאן" });
    else if (!can?.settings)
      out.push({ node: "begin", text: "לחיבור הזה יש הרשאה לשנות רק שרתים" });
    else if (all && !can.providers)
      out.push({ node: "always", text: "לחיבור הזה אין הרשאה לשנות שרתים" });
  }
  if (changesBetween(base, values).length)
    out.push({ node: "begin", text: "שיחה פתוחה מקבלת את השינוי רק כשהסוכן שלה מתחיל שוב" });
  if (left.length && servers(graph, "always").length)
    out.push({ node: "always", text: `${list(left)} לא מקבלים שרתים מכאן, רק לפי דרישה` });
  for (const node of graph.nodes) {
    if (!isServer(node)) continue;
    const id = serverOf(node),
      mode = modeOf(node.params),
      broke = failed.filter(
        (f) => f.id === id && f.from !== "agent" && (f.projectId === null || f.projectId === doc),
      );
    if (mode === "off") {
      if (all && forMemory(id, values))
        out.push({ node: node.id, text: `גם הזיכרון לא משתמש ב־${id}, והעותקים מחכים` });
      continue;
    }
    if (signIn.includes(id) && node.params.own !== true)
      out.push({ node: node.id, text: `צריך להתחבר שוב ל־${id}` });
    else if (mode === "always" && broke.length)
      out.push({
        node: node.id,
        text: `${id} לא עלה בפעם האחרונה ב־${list([...new Set(broke.map((f) => f.agent))])}`,
      });
  }
  if (lost.length)
    out.push({
      node: "files",
      text: `בפעם האחרונה ${lost.length > 1 ? "לא עלו" : "לא עלה"}: ${list(lost)}`,
    });
  return out;
}

const DOCS: Docs = {
  title: "לאיזה פרויקט",
  list(see) {
    const projects = see.get("projects"),
      own = see.get("tools.about")?.projects;
    if (!projects || !own) return undefined;
    const choices = (id: string) => own.find((p) => p.id === id)?.choices ?? 0;
    return [
      { id: ALL, title: "כל הפרויקטים", note: "מה שנכון בכל מקום שלא נבחר בו משהו אחר" },
      ...projects
        .toSorted(
          (a, b) =>
            Number(choices(b.id) > 0) - Number(choices(a.id) > 0) || a.title.localeCompare(b.title),
        )
        .map(({ id, title }) => ({
          id,
          title,
          note: choices(id)
            ? some(choices(id), "בחירה אחת משלו", " בחירות משלו")
            : "כמו בכל הפרויקטים",
        })),
    ];
  },
  first: () => ALL,
  newId: () => ALL,
  has: isThere,
  starts: [],
};

const size = (value: unknown) => (Array.isArray(value) ? value.length : 0);
function saysOf(node: BoardNode, see: See, desk: PipeDesk): string | undefined {
  const { params } = node,
    { graph } = desk.board,
    { values } = desk.reading,
    held = (mode: Mode) => some(servers(graph, mode).length, "שרת אחד", " שרתים"),
    none = (mode: Mode) => !servers(graph, mode).length;
  switch (node.type) {
    case "begin":
      return isAll(desk.doc) ? "בכל הפרויקטים" : `בפרויקט ${see.project(desk.doc)}`;
    case "rules":
      return "הסוכן קורא אותן מהתיקייה";
    case "memory":
      return values[MEMORY] === true ? "בכל הודעה נוסף מה שקשור אליה" : "לא נוסף כלום";
    case "skills":
      return params.on !== true
        ? "לא נשלח אף סקיל"
        : size(params.off)
          ? `נשלחים. ${some(size(params.off), "אחד נשאר", " נשארים")} בחוץ`
          : "נשלחים השם והתיאור של כולם";
    case "skillsHere":
      return (
        [
          size(params.off) ? some(size(params.off), "אחד בחוץ", " בחוץ") : "",
          size(params.back) ? some(size(params.back), "אחד נכנס", " נכנסים") : "",
        ]
          .filter(Boolean)
          .map((text) => `${text} רק כאן`)
          .join(" · ") || "כמו בכל הפרויקטים"
      );
    case "ours":
      return "כל סוכן מקבל אותם";
    case "always":
      return none("always") ? "אין כאן שרתים" : held("always");
    case "files":
      return size(params.off)
        ? `${some(size(params.off), "אחד נשאר", " נשארים")} בחוץ`
        : "הסוכן טוען אותם לבד";
    case "go":
      return "עם כל מה שלמעלה";
    case "demand":
      return none("on-demand") ? "אין כאן שרתים" : held("on-demand");
    case "off":
      return none("off") ? "אין כאן שרתים" : held("off");
    case "gortex":
      return "מפעילים אותו לכל שיחה בנפרד";
    case "server": {
      const mode = modeOf(params)!,
        found = about(see, node, desk.doc),
        others = found?.others ?? 0;
      return [
        // The last line of the card says it already.
        mode === "off" ? "" : NAMES[mode],
        ...(isAll(desk.doc)
          ? [
              found ? KINDS[found.kind] : "",
              others ? `${others === 1 ? "בפרויקט אחד" : `ב־${count(others)} פרויקטים`} אחרת` : "",
            ]
          : [
              params.own === true
                ? "מוגדר בפרויקט הזה"
                : params.use === LIKE
                  ? "כמו בכל הפרויקטים"
                  : "נבחר בפרויקט הזה",
            ]),
      ]
        .filter(Boolean)
        .join(" · ");
    }
    default:
      return undefined;
  }
}

function belowOf(node: BoardNode, desk: PipeDesk) {
  const { see, server, doc } = desk,
    text = (...parts: readonly string[]) =>
      parts.filter(Boolean).map((part) => h("p", { class: "dim small" }, part)),
    page = (label: string, to: string) =>
      server.has("app.open")
        ? h(
            "div",
            { class: "actions" },
            button(
              label,
              "link",
              () => void server.ask("app.open", { to: "settings", page: to }).catch(complain),
              { class: "b" },
            ),
          )
        : undefined,
    perChat = "אפשר לבחור אחרת רק בשיחה אחת, בתפריט של השיחה";
  switch (node.type) {
    case "skills":
    case "skillsHere": {
      const others = agentsOf(see, (driver) => !TAKES_SKILLS.includes(driver));
      return h(
        "div",
        {},
        text(
          node.type === "skillsHere" && node.params.on !== true
            ? "הסקילים כבויים בכל הפרויקטים. מפעילים אותם בקנבס של כל הפרויקטים."
            : "",
          others.length
            ? `${list(others)}: הבחירה הזאת לא משנה מה נטען שם. היא עובדת ב־Claude, ב־Codex וב־OpenCode.`
            : "",
          node.params.on === true ? `${perChat}, תחת Skills.` : "",
        ),
        page("לעמוד של הסקילים", "skills"),
      );
    }
    case "server": {
      const found = about(see, node, doc);
      return h(
        "div",
        {},
        text(
          found?.kind === "program" ? "מפעילים אותו כתוכנה במחשב." : "",
          found?.kind === "address" ? "מתחברים אליו בכתובת ברשת." : "",
          OF_MEMORY.includes(serverOf(node)) ? "גם הזיכרון של T3 Code משתמש בשרת הזה." : "",
          `${perChat}, תחת MCP servers.`,
        ),
        page("לעמוד של השרתים", "mcp"),
      );
    }
    case "gortex":
      return h("div", {}, text("מפעילים אותו בתפריט של השיחה, תחת MCP servers."));
    case "files":
      return h(
        "div",
        {},
        text(node.params.here === true ? "הבחירה הזאת משותפת לכל הפרויקטים." : ""),
        page("לרשימה המלאה", "tools"),
      );
    default:
      return undefined;
  }
}

/** Ready-made changes. One that would change nothing on this canvas is left out. */
function presetsOf(desk: PipeDesk) {
  const now = desk.board.graph,
    remembers = now.nodes.some((n) => isServer(n) && forMemory(serverOf(n), desk.reading.values)),
    made = (title: string, note: string, change: (n: BoardNode) => Record<string, Json>) => ({
      title,
      note,
      graph: () => ({
        ...structuredClone(now),
        nodes: now.nodes.map((n) => ({ ...n, params: { ...n.params, ...change(n) } })),
      }),
    });
  return (
    isAll(desk.doc)
      ? [
          made("הכול לפי דרישה", "שום שרת לא נטען בהתחלה. מה שכבוי נשאר כבוי", (n) =>
            isServer(n) && n.params.use === "always" ? { use: "on-demand" } : {},
          ),
          made(
            "הכי מעט שאפשר",
            `בלי השרתים שמוגדרים כאן${remembers ? ", גם של הזיכרון," : ""} ובלי סקילים. הכלים של T3 Code נשארים`,
            (n) => (isServer(n) ? { use: "off" } : n.type === "skills" ? { on: false } : {}),
          ),
        ]
      : [
          made("כמו בכל הפרויקטים", "בלי הבחירות של הפרויקט. שרת שמוגדר רק בו נשאר", (n) =>
            isServer(n) && n.params.general !== undefined
              ? { use: LIKE }
              : n.type === "skillsHere"
                ? { off: [], back: [] }
                : {},
          ),
        ]
  ).filter(
    ({ graph }) =>
      !equalJson(
        now.nodes.map((n) => n.params) as unknown as Json,
        graph().nodes.map((n) => n.params) as unknown as Json,
      ),
  );
}

export const context: Pipe = {
  id: "context",
  title: "מה נכנס לשיחה",
  note: "הוראות, זיכרון, סקילים ושרתים",
  icon: "folder",
  about:
    "מה הסוכן מקבל כששיחה מתחילה, מה הוא מביא רק כשצריך, ומה נשאר בחוץ. מה שנטען בהתחלה נטען פעם אחת, ולא מחדש בכל הודעה. שיחה פתוחה מקבלת שינוי רק כשהסוכן שלה מתחיל שוב.",
  settings: "mcp",
  sources: (doc) => [
    { from: "settings", paths: [MEMORY] },
    { from: "tools", paths: pathsOf(doc) },
  ],
  topics: ["envs", "projects", "models", "tools.about", "tools.signin", "tools.skills"],
  docs: DOCS,
  derived: true,
  kit: (see) =>
    kitOf({
      groups: [
        ["start", "מה נכנס בהתחלה"],
        ["servers", "שרתים"],
      ],
      nodes: nodes(see),
      kinds: { [WAY]: { name: "מה שנכנס", color: "--text" } },
    }),
  toGraph: (values, _see, doc) => draw(values, doc),
  fromGraph(graph, base, see, doc) {
    const values = read(graph, base, doc);
    return { values, problems: [], warnings: warningsOf(graph, base, values, see, doc) };
  },
  arrange,
  name: (node) => (isServer(node) ? serverOf(node) : undefined),
  idle(node, desk) {
    switch (node.type) {
      case "server":
        return modeOf(node.params) !== "off"
          ? undefined
          : isAll(desk.doc) && forMemory(serverOf(node), desk.reading.values)
            ? "כבוי, גם לזיכרון"
            : "כבוי";
      case "memory":
        return desk.reading.values[MEMORY] === true ? undefined : "כבוי";
      case "skillsHere":
        return node.params.on === true ? undefined : "כבוי בכל הפרויקטים";
      case "gortex":
        return node.params.ready === true ? "כבוי עד שבוחרים בו" : "לא מותקן במחשב הזה";
      default:
        return undefined;
    }
  },
  says: saysOf,
  below: belowOf,
  headline(values) {
    const now = inUse(values),
      many = (mode: Mode) => now.filter((use) => use === mode).length,
      always = many("always"),
      demand = many("on-demand");
    return always
      ? some(always, "שרת אחד תמיד", " שרתים תמיד")
      : demand
        ? some(demand, "אחד לפי דרישה", " לפי דרישה")
        : "בלי שרתים";
  },
  presets: presetsOf,
  tabs: [],
  main: { label: "פרויקט אחר", icon: "folder", run: (desk) => desk.shell.boards() },
};

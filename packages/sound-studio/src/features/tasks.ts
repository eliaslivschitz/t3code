import { equalJson } from "@t3tools/client-runtime/studio/changes";
import type { Json } from "@t3tools/client-runtime/studio/protocol";
import { freshId, kitOf, type BoardNode, type Graph, type Params } from "../board.ts";
import { button, complain, h } from "../dom.ts";
import type { PipeEdit } from "../pipe-edit.ts";
import type { Docs, Note, Pipe, PipeDesk, Values } from "../pipe.ts";
import type { Chosen, See } from "../see.ts";
import {
  AFTER,
  FOLDERS,
  GO,
  isCheck,
  isTrigger,
  labelOf,
  MESSAGE,
  MODES,
  nodes,
  OPS,
  RIGHTS,
  TRIGGERS,
  WORK,
} from "./tasks-cards.ts";
import { lastRun, NOW, openChat, RUNS } from "./tasks-runs.ts";
import {
  arrange,
  conditionOf,
  conditions,
  draw,
  hidden,
  isBound,
  pathsOf,
  read,
  savedIds,
  savedIn,
  valuesOf,
  without,
  type Saved,
} from "./tasks-saved.ts";
import {
  every,
  onDays,
  otherClock,
  said,
  taskOf,
  tasksOf,
  wallOf,
  type Condition,
  type Task,
} from "./tasks-when.ts";

const HOUR = 3_600_000,
  SETTINGS = "scheduled-tasks",
  inAnHour = () => new Date(Date.now() + HOUR).toISOString();

const noteOf = (t: Task, computer: string | undefined) =>
  [
    computer,
    !t.on
      ? "כבויה"
      : t.request
        ? "מחכה לבקשה מבחוץ"
        : t.nextRunAt
          ? said(t.nextRunAt, null)
          : "אין לה מועד הבא",
    t.status === "failed" ? "ההפעלה האחרונה נכשלה" : t.status === "running" ? "רצה עכשיו" : "",
  ]
    .filter(Boolean)
    .join(" · ");
const DOCS: Docs = {
  title: "המשימות",
  // What runs next stands first, and what is off comes last.
  list: (see) =>
    tasksOf(see)
      ?.toSorted(
        (a, b) =>
          Number(b.on) - Number(a.on) ||
          (a.nextRunAt ?? "9").localeCompare(b.nextRunAt ?? "9") ||
          a.title.localeCompare(b.title),
      )
      .map((t) => ({
        id: t.id,
        title: t.title,
        note: noteOf(t, see.nameOf(t.env)),
        env: t.env,
      })),
  none: "כאן מופיע קנבס של משימה אחת. אפשר לבחור משימה מהרשימה או להתחיל חדשה.",
  newId: () => `scheduled-task:${freshId()}${freshId()}`,
  has: (values, id) => savedIn(values, id).title !== null,
  without,
  final:
    "אין דרך להחזיר אותה. ההיסטוריה שלה נמחקת, ואם היא מחכה לבקשות מבחוץ, הכתובת שלה מפסיקה לעבוד. אפשר גם רק לכבות אותה.",
  starts: [
    {
      title: "כל בוקר",
      note: "כל יום באותה שעה, או רק בחלק מהימים",
      graph: (_, values) => fresh(values, { schedule: { type: "fixed_time", timeOfDay: "08:00" } }),
    },
    {
      title: "שוב ושוב",
      note: "כל כמה דקות, שעות או ימים",
      graph: (_, values) => fresh(values, { schedule: { type: "interval", everyMs: HOUR } }),
    },
    {
      title: "עוד שעה",
      note: "פעם אחת, ואז היא נמחקת לבד",
      graph: (_, values) => fresh(values, { schedule: { type: "once", runAt: inAnHour() } }),
    },
    {
      title: "כשמגיעה בקשה מבחוץ",
      note: "למשל מ־GitHub או מטופס באתר. מתחילה כבויה, עד שמעתיקים את הכתובת שלה",
      graph: (_, values) =>
        fresh(values, {
          schedule: { type: "webhook", signed: false },
          enabled: false,
          prompt: "לטפל בבקשה הזאת:\n{{body}}",
        }),
    },
  ],
};
const fresh = (values: Values, start: Partial<Saved>) =>
  draw({ ...savedIn({ zone: values.zone ?? null }, ""), enabled: true, ...start });

const holds = ({ op, value = "" }: Condition, text: string) =>
  op === "equals"
    ? text === value
    : op === "notEquals"
      ? text !== value
      : op === "in"
        ? value.includes(text)
        : op !== "startsWith" || text.startsWith(value as string);
/** Whether no request can ever meet this condition together with the ones before it. */
function never(c: Condition, before: readonly Condition[]) {
  // The headers and the parameters as a whole are no text to compare.
  if (c.op !== "exists" && (c.path === "headers" || c.path === "query")) return true;
  const key = ({ path }: Condition) => (path.startsWith("headers.") ? path.toLowerCase() : path),
    // `[]` looks at every item of a list, and each condition may be met by another one.
    all = c.path.includes("[]") ? [c] : [...before.filter((o) => key(o) === key(c)), c],
    exact = all.find((o) => o.op === "equals" || o.op === "in");
  if (exact)
    return ![exact.value ?? ""].flat().some((text) => all.every((o) => holds(o, text as string)));
  const starts = all.flatMap((o) => (o.op === "startsWith" ? [o.value as string] : []));
  return starts.some((a) => starts.some((b) => !a.startsWith(b) && !b.startsWith(a)));
}

/** What can be saved like this, and is worth knowing. */
function warningsOf(graph: Graph, base: Saved, now: Saved, see: See, id: string): readonly Note[] {
  const out: Note[] = [],
    warn = (text: string, node: string) => void out.push({ text, node }),
    trigger = graph.nodes.find(isTrigger),
    task = taskOf(see, id),
    request = trigger?.type === "request",
    was = base.schedule?.type,
    same = (field: "schedule" | "enabled" | "projectId") =>
      equalJson(base[field] as Json, now[field] as Json);
  if (trigger) {
    if (task?.blocked != null) warn("ההגדרות של המחשב לא מרשות להפעיל אותה", trigger.id);
    if (was === "webhook" && !request)
      warn("אחרי השמירה הכתובת של המשימה תפסיק לעבוד, ולא תחזור", trigger.id);
    if (request && was !== "webhook")
      warn(
        `אחרי השמירה מעתיקים את הכתובת מעמוד ההגדרות${now.enabled ? "" : ", ואז מפעילים"}`,
        trigger.id,
      );
    if (request && now.gateScript)
      warn("שמורה בה גם פקודת בדיקה, אבל היא לא רצה כשמגיעה בקשה", trigger.id);
    if (now.enabled && !request && task?.on && !task.nextRunAt && same("schedule"))
      warn(
        trigger.type === "once"
          ? "המועד עבר, אז היא לא תרוץ. צריך לבחור מועד חדש"
          : "אין לה מועד הבא, אז היא לא תרוץ. לכבות ולהדליק קובע מועד חדש",
        trigger.id,
      );
    if (!request && /\{\{\s*(body|headers|query|request)\b/.test(now.prompt ?? ""))
      warn("אין כאן בקשה מבחוץ, אז מה שבתוך {{ }} יישלח כמו שהוא", "what");
  }
  const cards = conditions(graph),
    all = cards.map((n) => conditionOf(n.params));
  all.forEach((c, i) => {
    if (never(c, all.slice(0, i)))
      warn("אף בקשה לא יכולה להתאים לזה, אז המשימה לא תרוץ", cards[i]!.id);
  });
  if (now.projectId && see.get("projects")?.every((p) => p.id !== now.projectId))
    warn("הפרויקט כבר לא קיים", "chat");
  if (now.threadId && task && task.threadId === now.threadId && task.threadTitle === null)
    warn("השיחה בארכיון או נמחקה, אז ההפעלה תיכשל", "chat");
  const model = now.threadId ? null : now.modelSelection,
    provider = see.providers.find((p) => p.id === model?.instanceId);
  if (model && see.get("models")) {
    if (!provider?.models.some((m) => m.slug === model.model))
      warn(`המודל ${model.model} לא קיים ${see.at}`, "agent");
    else if (!provider.ready) warn(`${provider.name} לא זמין עכשיו, אז ההפעלה תיכשל`, "agent");
  }
  if (task?.status === "failed") warn(`ההפעלה האחרונה ${lastRun(task)}`, "done");
  return out;
}

const PLACE_SAYS: Readonly<Record<string, string>> = {
  body: "השדה ",
  headers: "הכותרת ",
  query: "הפרמטר ",
};
function saysOf(node: BoardNode, see: See, desk: PipeEdit): string | undefined {
  const { params: p } = node,
    base = savedIn(desk.base ?? {}, desk.doc),
    task = taskOf(see, desk.doc),
    // What the server plans is about the saved task, not about a draft of another time.
    next =
      task?.on && task.nextRunAt && !desk.changes.some((c) => /\.(schedule|enabled)$/.test(c.path))
        ? `הבאה ${said(task.nextRunAt, base.zone)}`
        : "";
  switch (node.type) {
    case "every":
      return [every(Number(p.count), String(p.unit)), next].filter(Boolean).join(" · ");
    case "at": {
      const clock = otherClock(base.zone);
      return [
        `${onDays(p.days as readonly string[])} ב־${p.time}`,
        clock ? `לפי המחשב: ${clock}` : next,
      ]
        .filter(Boolean)
        .join(" · ");
    }
    case "once": {
      const [date = "", time = ""] = String(p.wall).split("T"),
        [year, month, day] = date.split("-");
      return time ? `${Number(day)}.${Number(month)}.${year} ב־${time}` : "עוד לא נבחר מועד";
    }
    case "request":
      return Number(p.minute) < 60
        ? `כל בקשה לכתובת של המשימה, עד ${p.minute} בדקה`
        : "כל בקשה לכתובת של המשימה";
    case "gate":
      return String(p.script) || "עוד אין פקודה";
    case "signed":
      return [
        base.schedule?.type === "webhook" && base.schedule.signed
          ? "רק בקשה עם חתימה נכונה"
          : "בלי חתימה. הכתובת מספיקה",
        p.age === null ? "" : `עד ${p.age} דקות המתנה`,
      ]
        .filter(Boolean)
        .join(" · ");
    case "if": {
      const { path } = conditionOf(p),
        name = String(p.name).trim(),
        what = name
          ? `${PLACE_SAYS[String(p.place)] ?? ""}${name}`
          : path === "body"
            ? "כל התוכן"
            : path;
      return `${what} ${labelOf(OPS, p.op)}${p.op === "exists" ? "" : `: ${String(p.value) || "…"}`}`;
    }
    case "same":
      return (
        [
          p.replay ? "מוותרים על מה שכבר טופל" : "",
          p.merge ? `מאחדים מה שמגיע תוך ${p.window} שניות` : "",
        ]
          .filter(Boolean)
          .join(" · ") || "עוד לא נבחר לפי מה"
      );
    case "what":
      return String(p.prompt) || "עוד אין הודעה";
    case "chat": {
      const known = task && task.threadId === p.thread ? task.threadTitle : undefined,
        title = known ?? see.threads.get(String(p.thread))?.title;
      return [
        p.project ? `בפרויקט ${see.project(String(p.project))}` : "עוד לא נבחר פרויקט",
        isBound(p) && title ? title : labelOf(MODES, p.mode),
      ].join(" · ");
    }
    case "agent": {
      if (p.bound === true) return "לפי ההגדרות של השיחה";
      const model = p.model as unknown as Chosen | null;
      return [
        model ? `עם ${see.model(model)}` : "עם המודל הרגיל",
        p.plan === true ? "רק מתכנן" : labelOf(RIGHTS, p.rights),
        labelOf(FOLDERS, p.folder),
      ].join(" · ");
    }
    case "done":
      // Why it failed is a warning at the foot of this card.
      return task?.lastRunAt && (task.status === "failed" || task.status === "succeeded")
        ? `${task.status === "failed" ? "רצה" : "הצליחה"} לאחרונה ${said(task.lastRunAt, base.zone)}`
        : task && task.status !== "never"
          ? `ההפעלה האחרונה ${lastRun(task)}`
          : ["הסוכן עונה בשיחה", p.good === "nothing" ? "" : `ואז היא ${labelOf(AFTER, p.good)}`]
              .filter(Boolean)
              .join(", ");
    default:
      return undefined;
  }
}

/** Puts another trigger in the place of this one, and opens it. */
const swap = (desk: PipeDesk, node: BoardNode, type: string) =>
  desk.shell.show(desk.board.add(desk.board.kit.defs.get(type)!, node).id);
function belowOf(node: BoardNode, desk: PipeDesk) {
  const { server, board, base, doc } = desk,
    saved = savedIn(base ?? {}, doc),
    settings = () =>
      server.has("app.open")
        ? h(
            "div",
            { class: "actions" },
            button(
              "לכתובת ולחתימה בהגדרות",
              "tune",
              () => void server.ask("app.open", { to: "settings", page: SETTINGS }).catch(complain),
              { class: "b" },
            ),
          )
        : undefined;
  if (isTrigger(node))
    return h(
      "div",
      {},
      node.type === "request" ? settings() : undefined,
      h(
        "div",
        { class: "field", role: "group", "aria-label": "להחליף ל" },
        h("span", { class: "label" }, "להחליף ל"),
        h(
          "div",
          { class: "picks" },
          TRIGGERS.filter((type) => type !== node.type).map((type) => {
            const def = board.kit.defs.get(type)!;
            return h(
              "button",
              { type: "button", class: "chip", onclick: () => swap(desk, node, type) },
              def.title,
            );
          }),
        ),
      ),
    );
  if (node.type === "signed") return settings();
  if (node.type === "agent") {
    const more = hidden(saved);
    return node.params.bound === true
      ? h("p", { class: "said" }, "המשימה ממשיכה שיחה קיימת, אז המודל, ההרשאות והתיקייה הם שלה.")
      : more.length && node.params.folder === saved.workspaceStrategy?.type
        ? h("p", { class: "said" }, `שמור כאן גם: ${more.join(", ")}. זה נשאר כמו שהוא.`)
        : undefined;
  }
  const task = taskOf(desk.see, doc);
  if (node.type === "done" && task?.threadId && task.threadTitle !== null && server.has("app.open"))
    return h("div", { class: "actions" }, openChat(desk, task.threadId));
  return undefined;
}

/** A new chat stays out of the folder that everyone works in, like in the settings page. */
function moveOut(agent: BoardNode, chat: BoardNode) {
  if (agent.params.bound === true && !isBound(chat.params) && agent.params.folder === "root")
    agent.params = { ...agent.params, folder: "worktree", fresh: true };
}
/** What each way of working says on the cards. The time, the message and the model stay. */
const WAYS = [
  [
    "הרגיל",
    "שיחה חדשה בכל הפעלה, והיא נשארת פתוחה",
    {
      chat: { mode: "new_thread" },
      agent: { plan: false },
      done: { good: "nothing", bad: "nothing" },
    },
  ],
  [
    "מסתדר לבד",
    "שיחה חדשה בכל הפעלה, שנסגרת כשההפעלה הצליחה",
    {
      chat: { mode: "new_thread" },
      agent: { plan: false },
      done: { good: "settle", bad: "nothing" },
    },
  ],
  [
    "שיחה אחת שחוזרת",
    "תמיד אותה שיחה, והיא נרדמת בין הפעלה להפעלה",
    {
      chat: { mode: "continue" },
      agent: { plan: false },
      done: { good: "snooze", bad: "nothing" },
    },
  ],
  [
    "זהיר",
    "שיחה חדשה, הסוכן רק מתכנן, והמשימה נכבית אחרי כישלון",
    {
      chat: { mode: "new_thread" },
      agent: { plan: true },
      done: { good: "nothing", bad: "pause" },
    },
  ],
] as const satisfies readonly (readonly [string, string, Readonly<Record<string, Params>>])[];

export const tasks: Pipe = {
  id: "tasks",
  title: "משימות מתוזמנות",
  note: "מה רץ לבד, מתי, ומה נשלח",
  icon: "calendar",
  about:
    "משימה שולחת הודעה לסוכן בלי שמישהו כותב אותה: בשעה קבועה, כל כמה זמן, פעם אחת, או כשמגיעה בקשה מבחוץ. לכל משימה קנבס משלה.",
  settings: SETTINGS,
  code: "apps/server/src/scheduledTasks",
  sources: (doc) => (doc ? [{ from: "tasks", paths: pathsOf(doc) }] : []),
  // A task runs on one computer: the one that has it, and for a new one the one of its project.
  on: ({ see, doc, place, board }) =>
    taskOf(see, doc)?.env ??
    see.computerOf(String(board.node("chat")?.params.project ?? "")) ??
    place,
  topics: ["projects", "projects.all", "models"],
  each: ["tasks.list"],
  docs: DOCS,
  kit: (see) =>
    kitOf({
      groups: [
        ["check", "מה לבדוק לפני"],
        ["when", "מתי"],
        ["then", "מה קורה אז"],
      ],
      nodes: nodes(see),
      kinds: {
        [GO]: { name: "הפעלה", color: "--gate" },
        [MESSAGE]: { name: "הודעה", color: "--text" },
        [WORK]: { name: "עבודה", color: "--audio" },
      },
    }),
  trades: TRIGGERS,
  offers: (def, { board }) =>
    !isCheck(def) || (def.type === "gate") !== board.graph.nodes.some((n) => n.type === "request"),
  toGraph: (values, _see, doc) => draw(savedIn(values, doc)),
  fromGraph(graph, values, see, doc) {
    const base = savedIn(values, doc),
      { now, problems } = read(graph, base);
    return {
      values: valuesOf(now, doc),
      problems,
      warnings: warningsOf(graph, base, now, see, doc),
    };
  },
  settle(graph, node, key, base) {
    if (isTrigger(node) && key === "") {
      const old = graph.nodes.find((n) => isTrigger(n) && n !== node);
      graph.nodes = graph.nodes.filter((n) => !isTrigger(n) || n === node);
      node.params = {
        ...node.params,
        on: old ? old.params.on : node.type !== "request",
        ...(node.type === "once"
          ? { wall: wallOf(inAnHour(), (base?.zone ?? null) as string | null) }
          : {}),
      };
      return;
    }
    if (node.type !== "chat") return;
    const agent = graph.nodes.find((n) => n.type === "agent")!;
    if (key === "project") {
      node.params = { ...node.params, thread: "" };
      agent.params = { ...agent.params, path: "" };
    }
    moveOut(agent, node);
  },
  arrange,
  savedIds,
  presets: ({ board }) =>
    board.node("chat")
      ? WAYS.map(([title, note, cards]) => ({
          title,
          note,
          graph: () => {
            const graph = structuredClone(board.graph),
              one = (type: string) => graph.nodes.find((n) => n.type === type)!;
            for (const [type, params] of Object.entries(cards)) {
              const n = one(type);
              n.params = { ...n.params, ...params };
            }
            moveOut(one("agent"), one("chat"));
            arrange(graph);
            return graph;
          },
        }))
      : [],
  name: (node) => (node.type === "what" && String(node.params.title).trim()) || undefined,
  says: saysOf,
  headline: (values) => {
    const id = Object.keys(values)
      .find((path) => path.endsWith(".enabled"))!
      .slice("task.".length, -".enabled".length);
    return savedIn(values, id).enabled ? "פועלת" : "כבויה";
  },
  below: belowOf,
  tabs: [RUNS],
  main: NOW,
};

import { equalJson } from "@t3tools/client-runtime/studio/changes";
import type { Json } from "@t3tools/client-runtime/studio/protocol";
import {
  COLUMN,
  freshId,
  type BoardNode,
  type Field,
  type Graph,
  type NodeDef,
  type Options,
  type Params,
  type Port,
  type Value,
  type Wire,
} from "../board.ts";
import type { Note, PipeDesk, Values } from "../pipe.ts";
import type { Chosen, See } from "../see.ts";

export const RULES = "lifecycleHooks.rules";
/** The card of the moment that every rule hangs on. */
export const DONE = "done";
export const RULE = "rule",
  ACT = "act",
  ANSWER = "answer";

const ACTIONS = ["agents", "script", "workflow"] as const;
type Action = (typeof ACTIONS)[number];
type Block = { readonly [key: string]: Json };
/** One rule the way the settings keep it. A block stays saved while another action is chosen. */
interface Rule {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly scope:
    | { readonly type: "global" }
    | { readonly type: "project"; readonly projectId: string }
    | { readonly type: "thread"; readonly threadId: string };
  readonly on: "run_settled";
  readonly outcomes: readonly string[];
  readonly includeChildThreads?: boolean;
  readonly action: Action | "off";
  readonly agents?: {
    readonly prompt: string;
    readonly reviewers: readonly { readonly modelSelection?: Chosen }[];
    readonly interactionMode?: string;
    readonly runtimeMode?: string;
  };
  readonly script?: { readonly scriptId: string; readonly timeoutSeconds?: number };
  readonly workflow?: { readonly workflow: string };
  readonly delivery?: "notice" | "wake";
}
export const rulesIn = (values: Values) => (values[RULES] ?? []) as unknown as readonly Rule[];
const isAction = (type: string): type is Action => ACTIONS.includes(type as Action);

export const ENDS: Options = [
  ["completed", "סיים כרגיל"],
  ["interrupted", "נעצר באמצע"],
  ["failed", "נכשל"],
  ["cancelled", "בוטל"],
];
const NEW_NAME = "כלל חדש",
  SEATS = Array.from({ length: 8 }, (_, i) => `m${i}`),
  WHERE = { global: "all", project: "project", thread: "thread" } as const;
const json = (value: Value) => (value ?? null) as Json,
  port = (id: string, kind: string, label: string, more: Partial<Port> = {}): Port => ({
    id,
    kind,
    label,
    ...more,
  }),
  wire = (from: string, out: string, to: string, into: string): Wire => ({
    from,
    out,
    to,
    in: into,
  });

/** A rule before anyone changed it: what a new card shows. */
const blank = (id: string): Rule => ({
  id,
  name: NEW_NAME,
  enabled: true,
  scope: { type: "global" },
  on: "run_settled",
  outcomes: ["completed"],
  action: "off",
});
/** What the card of a rule shows for it. */
const ruleFace = (rule: Rule): Record<string, Value> => ({
  id: rule.id,
  name: rule.name,
  on: rule.enabled,
  where: WHERE[rule.scope.type],
  project: rule.scope.type === "project" ? rule.scope.projectId : "",
  thread: rule.scope.type === "thread" ? rule.scope.threadId : "",
  ends: ENDS.map(([end]) => end).filter((end) => rule.outcomes.includes(end)),
  children: rule.includeChildThreads === true,
});
const scopeOf = (p: Params): Json =>
  p.where === "project"
    ? { type: "project", projectId: String(p.project ?? "") }
    : p.where === "thread"
      ? { type: "thread", threadId: String(p.thread ?? "") }
      : { type: "global" };
/** Which chats a rule is for, short enough to ride on the card of its script. */
const reach = (p: Params) =>
  p.where === "project" ? `p:${p.project}` : p.where === "thread" ? `t:${p.thread}` : "";

interface ActionKind {
  /** The block of a card that was just added. */
  readonly blank: Block;
  face(block: Block): Record<string, Value>;
  /** The block as the card says it. What nobody touched stays exactly as it was saved. */
  read(params: Params, block: Block): Block;
  wrong(block: Block): string | undefined;
}
const touched = (params: Params, face: Params) => (keys: readonly string[]) =>
    keys.some((key) => !equalJson(json(params[key]), json(face[key]))),
  put = (block: Record<string, Json>, key: string, value: Json) => {
    if (value === null) delete block[key];
    else block[key] = value;
  };
const KINDS: Readonly<Record<Action, ActionKind>> = {
  agents: {
    blank: { prompt: "", reviewers: [{}] },
    face(block) {
      const { prompt, reviewers, interactionMode, runtimeMode } = block as unknown as NonNullable<
        Rule["agents"]
      >;
      return {
        prompt,
        count: reviewers.length,
        ...Object.fromEntries(
          SEATS.map((seat, i) => [seat, (reviewers[i]?.modelSelection ?? null) as Value]),
        ),
        // Without a mode the reviewers work as usual, exactly as with "default".
        mode: interactionMode === "plan" ? "plan" : "",
        may: runtimeMode ?? "",
      };
    },
    read(p, block) {
      const next = { ...block },
        changed = touched(p, this.face(block)),
        seats = SEATS.slice(0, Number(p.count));
      if (changed(["prompt"])) next.prompt = String(p.prompt).trim();
      if (changed(["count", ...seats]))
        next.reviewers = seats.map((seat) => (p[seat] ? { modelSelection: json(p[seat]) } : {}));
      if (changed(["mode"])) put(next, "interactionMode", p.mode === "plan" ? "plan" : null);
      if (changed(["may"])) put(next, "runtimeMode", json(p.may) || null);
      return next;
    },
    wrong: ({ prompt }) =>
      !prompt
        ? "צריך לכתוב מה הבודקים בודקים"
        : String(prompt).length > 8000
          ? "ההנחיה לבודקים ארוכה מדי. עד 8,000 תווים"
          : undefined,
  },
  script: {
    blank: { scriptId: "" },
    face: ({ scriptId, timeoutSeconds }) => ({
      script: scriptId as string,
      timeout: (timeoutSeconds ?? null) as number | null,
    }),
    read(p, block) {
      const next = { ...block },
        changed = touched(p, this.face(block));
      if (changed(["script"])) next.scriptId = String(p.script);
      if (changed(["timeout"])) put(next, "timeoutSeconds", json(p.timeout));
      return next;
    },
    wrong: ({ scriptId }) => (scriptId ? undefined : "צריך לבחור סקריפט"),
  },
  workflow: {
    blank: { workflow: "" },
    face: ({ workflow }) => ({ name: workflow as string }),
    read: (p, block) => ({ ...block, workflow: String(p.name) }),
    wrong: ({ workflow }) => (workflow ? undefined : "צריך לבחור תהליך"),
  },
};
const blockOf = (rule: Rule | undefined, action: Action) =>
  (rule?.[action] ?? KINDS[action].blank) as Block;

const after = (graph: Graph, id: string) => {
  const way = graph.wires.findLast((w) => w.from === id && w.out === "out");
  return way && graph.nodes.find((n) => n.id === way.to);
};
/** A rule on the canvas: its card, the action wired to it, and the way back to the agent. */
export function linksOf(graph: Graph, card: BoardNode) {
  const next = after(graph, card.id),
    action = next && isAction(next.type) ? next : undefined;
  return { card, action, wake: action && after(graph, action.id) };
}
export const ruleCards = (graph: Graph) => graph.nodes.filter((n) => n.type === "rule");

/** The cards of saved rules, each rule in a column of its own. */
export function drawRules(rules: readonly Rule[]): Graph {
  const graph: Graph = { nodes: [], wires: [] };
  rules.forEach((rule, i) => {
    const id = `rule:${rule.id}`,
      face = ruleFace(rule),
      add = (node: string, type: string, params: Record<string, Value>, from?: string) => {
        graph.nodes.push({ id: node, type, x: (i + 1) * COLUMN, y: 0, params });
        graph.wires.push(from ? wire(from, "out", node, "in") : wire(DONE, "rules", node, "in"));
      };
    add(id, "rule", face);
    const { action } = rule;
    if (action === "off") return;
    add(
      `${id}:${action}`,
      action,
      {
        ...KINDS[action].face(blockOf(rule, action)),
        of: id,
        ...(action === "script" ? { for: reach(face) } : {}),
      },
      id,
    );
    // The server never waits for a workflow, so nothing of it can go back.
    if (rule.delivery === "wake" && action !== "workflow")
      add(`${id}:wake`, "wake", { of: `${id}:${action}` }, `${id}:${action}`);
  });
  return graph;
}

/** The rules that the canvas says, and what has to be fixed in them before saving. */
export function readRules(graph: Graph, base: Values) {
  const saved = rulesIn(base),
    problems: Note[] = [],
    order = (card: BoardNode) => {
      const at = saved.findIndex((rule) => rule.id === card.params.id);
      return at < 0 ? saved.length : at;
    },
    // Rules keep their order, and new ones come last.
    rules = ruleCards(graph)
      .toSorted((a, b) => order(a) - order(b))
      .map((card) => {
        const p = card.params,
          { action, wake } = linksOf(graph, card),
          was = saved.find((rule) => rule.id === p.id),
          start = was ?? blank(String(p.id)),
          next: Record<string, Json> = { ...(start as unknown as Block) },
          changed = touched(p, ruleFace(start)),
          bad = (text: string, node = card.id) => problems.push({ text, node });
        if (changed(["name"])) next.name = String(p.name).trim();
        if (changed(["on"])) next.enabled = p.on === true;
        if (!equalJson(scopeOf(p), scopeOf(ruleFace(start)))) next.scope = scopeOf(p);
        if (changed(["ends"]))
          next.outcomes = ENDS.map(([end]) => end).filter((end) =>
            (p.ends as readonly string[]).includes(end),
          );
        if (changed(["children"])) next.includeChildThreads = p.children === true;
        next.action = action?.type ?? "off";
        if (action && isAction(action.type)) {
          const kind = KINDS[action.type],
            block = kind.read(action.params, blockOf(start, action.type));
          // A saved rule may name an action that it has no settings for. That stays until someone fills it.
          if (
            !equalJson(block, blockOf(start, action.type)) ||
            (!start[action.type] && start.action !== action.type)
          )
            next[action.type] = block;
          if (action.type !== "workflow" && (wake !== undefined) !== (start.delivery === "wake"))
            next.delivery = wake ? "wake" : "notice";
        }
        // A rule that nobody touched is written back as it was, whatever it holds.
        if (was && equalJson(next, was as unknown as Block)) return was as unknown as Json;
        const { name, scope } = next as unknown as Rule;
        if (!name) bad("לכלל צריך שם");
        else if (name.length > 120) bad("שם הכלל ארוך מדי. עד 120 תווים");
        if (scope.type === "project" && !scope.projectId) bad("צריך לבחור פרויקט לכלל");
        if (scope.type === "thread" && !scope.threadId) bad("צריך לבחור שיחה לכלל");
        const block =
            action && isAction(action.type) ? (next[action.type] as Block | undefined) : undefined,
          wrong = block && KINDS[action!.type as Action].wrong(block);
        if (wrong) bad(wrong, action!.id);
        return next;
      });
  if (rules.length > 50) problems.push({ text: "אפשר עד 50 כללים", node: DONE });
  for (const n of graph.nodes) {
    if (!isAction(n.type) && n.type !== "wake") continue;
    if (graph.wires.some((w) => w.to === n.id)) continue;
    problems.push({
      node: n.id,
      text:
        n.type === "wake"
          ? "הכרטיס הזה לא מחובר לפעולה. מחברים אותו או מוחקים אותו"
          : "הפעולה הזאת לא מחוברת לכלל. מחברים אותה או מוחקים אותה",
    });
  }
  return { rules, problems };
}

const NONE: ReadonlyMap<string, Options> = new Map(),
  /** The scripts of every project, by the list of projects that they were asked for. */
  asked = new WeakMap<object, Map<string, Options>>();
/** Which scripts each project has. Given the desk, asks the computer the first time. */
function scriptsOf(see: See, desk?: PipeDesk): ReadonlyMap<string, Options> {
  const projects = see.get("projects");
  if (!projects) return NONE;
  let known = asked.get(projects);
  if (!known && desk?.server.has("scripts.list")) {
    const found = new Map<string, Options>();
    known = found;
    asked.set(projects, found);
    void Promise.all(
      projects.map(async ({ id }) => {
        const list = await desk.server.ask("scripts.list", { projectId: id }).catch(() => []);
        return [id, list.map((s) => [s.id, s.name] as const)] as const;
      }),
    ).then((all) => {
      for (const [id, list] of all) found.set(id, list);
      desk.check();
    });
  }
  return known ?? NONE;
}
/** A script of the chats a rule is for, and in how many of their projects it is there. */
function scriptIn(see: See, where: string, script: string) {
  const known = scriptsOf(see),
    chat = where.startsWith("t:") ? see.threads.get(where.slice(2)) : undefined,
    one = where.startsWith("p:") ? where.slice(2) : chat?.projectId,
    projects = one === undefined ? [...known.keys()] : [one],
    has = projects.filter((id) => known.get(id)?.some(([s]) => s === script)),
    name = known.get(has[0] ?? "")?.find(([s]) => s === script)?.[1] ?? script;
  // The project of a chat that was not found yet is not known, so nothing can be said about it.
  return { known: known.size > 0 && (one !== undefined || where === ""), projects, has, name };
}
function scriptChoices(see: See, where: string): Options {
  const { projects } = scriptIn(see, where, ""),
    known = scriptsOf(see),
    all = new Map<string, { readonly name: string; n: number }>();
  for (const id of projects)
    for (const [script, name] of known.get(id) ?? []) {
      const entry = all.get(script) ?? { name, n: 0 };
      entry.n++;
      all.set(script, entry);
    }
  return [...all].map(([script, { name, n }]) => [
    script,
    n === projects.length ? name : `${name} · ב־${n} מתוך ${projects.length} פרויקטים`,
  ]);
}

const looking = new Set<string>();
/** The name of a chat. Given the desk, asks the computer for one that is not known yet. */
function chatName(see: See, id: string, desk?: PipeDesk) {
  if (id && desk && !see.threads.has(id) && !looking.has(id)) {
    looking.add(id);
    void desk.server
      .ask("threads.find", { ids: [id] })
      .then(([thread]) => {
        see.threads.set(id, thread ?? null);
        desk.check();
      })
      .catch(() => undefined)
      .finally(() => looking.delete(id));
  }
  return see.threads.get(id)?.title;
}

const MAY: Options = [
  ["approval-required", "שואלים לפני כל פקודה ושינוי"],
  ["auto-accept-edits", "משנים קבצים לבד, ושואלים על השאר"],
  ["auto", "הספק מאשר לבד מה שרגיל"],
];
export const ruleNodes = (see: See): readonly NodeDef[] => [
  {
    type: "rule",
    group: "rule",
    title: "כלל",
    hint: "מה לעשות כשסוכן מסיים. מחברים אליו פעולה אחת: סוכנים בודקים, סקריפט או תהליך.",
    icon: "hook",
    inputs: [port("in", RULE, "הרגע", { fixed: true })],
    outputs: [port("out", ACT, "הפעולה", { one: true })],
    power: "on",
    fields: [
      { id: "on", type: "toggle", label: "הכלל פועל", value: true },
      { id: "name", type: "text", label: "שם", value: NEW_NAME, placeholder: "למשל: בודק שני" },
      {
        id: "where",
        type: "select",
        label: "באילו שיחות",
        value: "all",
        options: [
          ["all", "כל השיחות"],
          ["project", "פרויקט אחד"],
          ["thread", "שיחה אחת"],
        ],
      },
      {
        id: "project",
        type: "select",
        label: "הפרויקט",
        value: "",
        options: see.projects,
        when: (p) => p.where === "project",
      },
      {
        id: "thread",
        type: "thread",
        label: "השיחה",
        value: "",
        none: "לא נבחרה שיחה",
        when: (p) => p.where === "thread",
      },
      { id: "ends", type: "many", label: "אחרי איזה סיום", options: ENDS, value: ["completed"] },
      {
        id: "children",
        type: "toggle",
        label: "גם בשיחות של סוכני משנה ובשיחות צד",
        value: false,
      },
    ],
  },
  {
    type: "agents",
    group: "do",
    title: "סוכנים בודקים",
    hint: "כל בודק הוא שיחה חדשה באותה תיקייה. הוא מקבל את ההנחיה, את מה שהתבקש ואת התשובה של הסוכן.",
    icon: "people",
    inputs: [port("in", ACT, "הכלל")],
    outputs: [port("out", ANSWER, "התשובה", { one: true })],
    fields: [
      {
        id: "prompt",
        type: "area",
        label: "מה לבדוק",
        value: "",
        placeholder: "למשל: לבדוק שהתשובה עושה את מה שהתבקש, ולכתוב מה חסר",
      },
      { id: "count", type: "range", label: "כמה בודקים", min: 1, max: 8, step: 1, value: 1 },
      ...SEATS.map((seat, i): Field => ({
        id: seat,
        type: "model",
        label: `בודק ${i + 1}`,
        none: "המודל הרגיל של הפרויקט",
        value: null,
        when: (p) => Number(p.count) > i,
      })),
      {
        id: "mode",
        type: "select",
        label: "איך הם עובדים",
        value: "",
        hint: "שיחה שנמצאת במצב תכנון נבדקת תמיד במצב תכנון.",
        options: [
          ["", "עובדים כרגיל"],
          ["plan", "רק מתכננים"],
        ],
      },
      {
        id: "may",
        type: "select",
        label: "מה מותר להם",
        value: "",
        hint: "אפשר רק לצמצם את מה שמותר בשיחה, לא להרחיב.",
        // Full access never narrows anything, so it is offered only where it is saved.
        options: (p) => [
          ["", "כמו בשיחה"],
          ...MAY,
          ...(p.may === "full-access" ? [["full-access", "גישה מלאה, כמו בשיחה"] as const] : []),
        ],
      },
    ],
  },
  {
    type: "script",
    group: "do",
    title: "סקריפט של הפרויקט",
    hint: "אחת הפעולות שמוגדרות בפרויקט, למשל בדיקות. היא רצה בתיקייה של השיחה ומקבלת את התשובה של הסוכן.",
    icon: "code",
    inputs: [port("in", ACT, "הכלל")],
    outputs: [port("out", ANSWER, "התשובה", { one: true })],
    fields: [
      {
        id: "script",
        type: "select",
        label: "איזה סקריפט",
        value: "",
        hint: "בפרויקט שאין בו סקריפט כזה הכלל מדולג.",
        options: (p) => scriptChoices(see, String(p.for ?? "")),
      },
      {
        id: "timeout",
        type: "number",
        label: "לעצור אותו אחרי",
        min: 1,
        max: 3600,
        unit: "שניות",
        value: 300,
        unset: "5 דקות",
      },
    ],
  },
  {
    type: "workflow",
    group: "do",
    title: "תהליך",
    hint: "מתחיל תהליך שמוגדר במחשב ולא מחכה לו, אז אין תשובה שחוזרת לשיחה.",
    icon: "branch",
    inputs: [port("in", ACT, "הכלל")],
    outputs: [],
    fields: [
      {
        id: "name",
        type: "select",
        label: "איזה תהליך",
        value: "",
        options: () => (see.get("workflows") ?? []).map(({ name }) => [name, name] as const),
      },
    ],
  },
  {
    type: "wake",
    group: "do",
    title: "בחזרה לסוכן",
    hint: "התשובה נשלחת לסוכן כהודעה, והוא ממשיך לפיה. בלי הכרטיס הזה קוראים אותה בלשונית של ההרצות.",
    icon: "send",
    inputs: [port("in", ANSWER, "התשובה")],
    outputs: [],
    fields: [],
  },
];

/** Runs after every edit: keeps the wires and the cards of a rule together. */
export function arrangeRules(graph: Graph) {
  const node = (id: string) => graph.nodes.find((n) => n.id === id);
  for (const n of ruleCards(graph)) {
    if (!n.params.id) n.params = { ...n.params, id: `rule-${freshId()}${freshId()}` };
    if (!graph.wires.some((w) => w.to === n.id)) graph.wires.push(wire(DONE, "rules", n.id, "in"));
  }
  // A rule does one thing and an answer goes one way, so a later wire takes the place of the first.
  graph.wires = graph.wires.filter(
    (w, i) =>
      !["rule", ...ACTIONS].includes(node(w.from)?.type ?? "") ||
      !graph.wires.some((o, j) => j > i && o.from === w.from && o.out === w.out),
  );
  for (const w of graph.wires) {
    const from = node(w.from),
      to = node(w.to);
    if (!from || !to || w.out !== "out") continue;
    const more =
      to.type === "script" && from.type === "rule" ? { for: reach(from.params) } : undefined;
    if (to.params.of !== from.id || (more && to.params.for !== more.for))
      to.params = { ...to.params, of: from.id, ...more };
  }
  // Deleting a rule takes its action along, and so does wiring another action in its place. The
  // same goes for an action and its way back.
  const left = (n: BoardNode) => {
    const owner = n.params.of;
    if (typeof owner !== "string") return false;
    if (!node(owner)) return true;
    return (
      !graph.wires.some((w) => w.to === n.id) &&
      graph.wires.some((w) => w.from === owner && w.out === "out")
    );
  };
  for (let before = -1; before !== graph.nodes.length;) {
    before = graph.nodes.length;
    graph.nodes = graph.nodes.filter((n) => !left(n));
    graph.wires = graph.wires.filter((w) => node(w.from) && node(w.to));
  }
}
/** A card of an action that the rule has saved comes back with what was saved. */
export function settleRules(graph: Graph, added: BoardNode, key: string, base: Values) {
  if (key !== "" || !isAction(added.type)) return;
  const from = graph.wires.find((w) => w.to === added.id)?.from,
    rule = graph.nodes.find((n) => n.id === from && n.type === "rule"),
    saved = rulesIn(base).find((r) => r.id === rule?.params.id);
  added.params = { ...added.params, ...KINDS[added.type].face(blockOf(saved, added.type)) };
}

const ALL_ENDS = ENDS.length,
  modelsOf = (p: Params) => SEATS.slice(0, Number(p.count)).map((seat) => p[seat] as Chosen | null);
/** What is worth knowing about the rules as they are drawn: what will not run, and why. */
export function ruleWarnings(graph: Graph, values: Values, see: See): readonly Note[] {
  const out: Note[] = [],
    saved = rulesIn(values),
    projects = see.get("projects"),
    workflows = see.get("workflows"),
    ready = see.get("models") && new Set(see.providers.filter((p) => p.ready).map((p) => p.id));
  for (const card of ruleCards(graph)) {
    const p = card.params,
      { action } = linksOf(graph, card),
      warn = (text: string, node = card.id) => out.push({ text, node });
    if (p.on !== true) continue;
    if (!action) warn("לכלל אין פעולה, אז הוא לא עושה כלום");
    if (!(p.ends as readonly string[]).length) warn("לא סומן אף סיום, אז הכלל לא ירוץ אף פעם");
    if (p.where === "project" && p.project && projects?.every((o) => o.id !== p.project))
      warn("הפרויקט כבר לא קיים, אז הכלל לא ירוץ");
    if (p.where === "thread" && see.threads.get(String(p.thread)) === null)
      warn("השיחה כבר לא קיימת, אז הכלל לא ירוץ");
    // A saved rule can name an action and hold no settings for it. The server skips such a rule.
    if (action && saved.find((rule) => rule.id === p.id)?.[action.type as Action] === undefined)
      warn("לפעולה הזאת אין הגדרות שמורות, אז הכלל מדולג", action.id);
    else if (action?.type === "agents") {
      if (ready && modelsOf(action.params).some((m) => m && !ready.has(m.instanceId)))
        warn("הספק של אחד הבודקים לא זמין עכשיו, אז הבודק הזה ייכשל", action.id);
    } else if (action?.type === "script" && action.params.script) {
      const { known, projects: all, has } = scriptIn(see, reach(p), String(action.params.script));
      if (known && !has.length)
        warn(
          all.length === 1
            ? "לפרויקט הזה אין סקריפט כזה, אז הכלל ידולג"
            : "לאף פרויקט אין סקריפט כזה, אז הכלל ידולג תמיד",
          action.id,
        );
    } else if (action?.type === "workflow" && action.params.name) {
      if (values.workflowsEnabled === false)
        warn("תהליכים כבויים במחשב הזה, אז הכלל ייכשל", action.id);
      else if (workflows?.every((w) => w.name !== action.params.name))
        warn("אין במחשב תהליך בשם הזה, אז הכלל ייכשל", action.id);
    }
  }
  return out;
}

/** The middle of a card of a rule. */
export function ruleSays(node: BoardNode, see: See, desk: PipeDesk): string | undefined {
  const p = node.params,
    wired = desk.board.graph.wires.some((w) => w.from === node.id),
    lands = (otherwise: string) => (wired ? "חוזר לסוכן" : otherwise);
  switch (node.type) {
    case "rule": {
      const ends = p.ends as readonly string[],
        chat = chatName(see, p.where === "thread" ? String(p.thread) : "", desk),
        where =
          p.where === "project"
            ? p.project
              ? `בפרויקט ${see.project(String(p.project))}`
              : "לא נבחר פרויקט"
            : p.where === "thread"
              ? p.thread
                ? `בשיחה ${chat ?? "אחת"}`
                : "לא נבחרה שיחה"
              : "בכל השיחות",
        when =
          ends.length === ALL_ENDS
            ? "אחרי כל סיום"
            : ends.length
              ? `כשהסוכן ${ENDS.filter(([end]) => ends.includes(end))
                  .map(([, label]) => label)
                  .join(" או ")}`
              : "לא סומן סיום";
      return `${where} · ${when}${p.children === true ? " · גם סוכני משנה" : ""}`;
    }
    case "agents": {
      const models = modelsOf(p),
        names = [...new Set(models.map((m) => (m ? see.model(m) : "המודל של הפרויקט")))];
      return models.length === 1
        ? `בודק אחד: ${names[0]}. מה שהוא כותב ${lands("נשאר בשיחה שלו")}`
        : `${models.length} בודקים: ${names.join(", ")}. מה שהם כותבים ${lands("נשאר בשיחות שלהם")}`;
    }
    case "script": {
      scriptsOf(see, desk);
      if (!p.script) return "לא נבחר סקריפט";
      const { known, projects, has, name } = scriptIn(see, String(p.for ?? ""), String(p.script)),
        partly = known && has.length > 0 && has.length < projects.length;
      return `${name}${partly ? `, ב־${has.length} מתוך ${projects.length} פרויקטים` : ""}. מה שהוא מדפיס ${lands("נשמר בהרצות")}`;
    }
    case "workflow":
      return p.name ? `${p.name}. לא מחכים שיסתיים` : "לא נבחר תהליך";
    case "wake":
      return "הסוכן מקבל את התשובה וממשיך";
    default:
      return undefined;
  }
}

const CHECK =
    "למטה יש מה שהתבקש ומה שהסוכן ענה. לבדוק אם התשובה עושה את מה שהתבקש, ולכתוב בקצרה מה חסר או שגוי. אם הכול בסדר, לכתוב רק: בסדר. לא לשנות קבצים.",
  FIX =
    "למטה יש מה שהתבקש ומה שהסוכן ענה. לבדוק את העבודה עצמה בתיקייה, ולכתוב רשימה קצרה של מה שצריך לתקן, מהחשוב לפחות חשוב. אם אין מה לתקן, לכתוב רק: בסדר. לא לשנות קבצים.",
  WHY =
    "הריצה הזאת נכשלה או נעצרה באמצע. לפי מה שהתבקש ומה שהסוכן הספיק לכתוב, להסביר בשתיים או שלוש שורות מה קרה ומה כדאי לעשות עכשיו. לא לשנות קבצים.";
interface Ready {
  readonly title: string;
  readonly note: string;
  rule(see: See): Omit<Rule, "id" | "on" | "enabled">;
}
const one = (prompt: string): NonNullable<Rule["agents"]> => ({ prompt, reviewers: [{}] }),
  /** A rule for one project starts with the only project there is, or else waits for a choice. */
  inOne = (see: See): Rule["scope"] => {
    const all = see.get("projects") ?? [];
    return { type: "project", projectId: all.length === 1 ? all[0]!.id : "" };
  };
/** Rules that are ready to add. Each of them is only a start, and nothing of it is saved yet. */
export const READY: readonly Ready[] = [
  {
    title: "בודק שני לכל תשובה",
    note: "בודק אחד קורא כל תשובה שהסתיימה, בכל הפרויקטים. בשיחה מופיע קישור למה שכתב",
    rule: () => ({
      name: "בודק שני",
      scope: { type: "global" },
      outcomes: ["completed"],
      action: "agents",
      agents: one(CHECK),
    }),
  },
  {
    title: "שלושה בודקים והסוכן מתקן",
    note: "בפרויקט אחד: שלושה מודלים בודקים את העבודה, והסוכן מקבל את מה שמצאו וממשיך",
    rule: (see) => {
      const models = see.providers
        .filter((p) => p.ready && p.models.length)
        .slice(0, 3)
        .map((p) => ({ modelSelection: { instanceId: p.id, model: p.models[0]!.slug } }));
      return {
        name: "שלושה בודקים",
        scope: inOne(see),
        outcomes: ["completed"],
        action: "agents",
        agents: { prompt: FIX, reviewers: [...models, {}, {}, {}].slice(0, 3) },
        delivery: "wake",
      };
    },
  },
  {
    title: "בדיקות אחרי כל תשובה",
    note: "בפרויקט אחד: סקריפט של הפרויקט רץ אחרי כל תשובה, ומה שהוא מדפיס חוזר לסוכן גם כשהכול עבר",
    rule: (see) => ({
      name: "בדיקות",
      scope: inOne(see),
      outcomes: ["completed"],
      action: "script",
      script: { scriptId: "" },
      delivery: "wake",
    }),
  },
  {
    title: "מה השתבש",
    note: "כשסוכן נכשל או נעצר באמצע, בודק אחד מסביר מה קרה. בשיחה מופיע קישור להסבר",
    rule: () => ({
      name: "מה השתבש",
      scope: { type: "global" },
      outcomes: ["interrupted", "failed"],
      action: "agents",
      agents: one(WHY),
    }),
  },
  {
    title: "כלל לשיחה אחת",
    note: "בודק שני רק לשיחה שבוחרים",
    rule: () => ({
      name: "בודק לשיחה אחת",
      scope: { type: "thread", threadId: "" },
      outcomes: ["completed"],
      action: "agents",
      agents: one(CHECK),
    }),
  },
  {
    title: "כלל ריק",
    note: "מתחילים מכרטיס של כלל, ומחברים אליו פעולה",
    rule: () => ({
      name: NEW_NAME,
      scope: { type: "global" },
      outcomes: ["completed"],
      action: "off",
    }),
  },
];
/** The canvas with one more rule, and the card of that rule. */
export function withRule(graph: Graph, ready: Ready, see: See) {
  const id = `rule-${freshId()}${freshId()}`,
    added = drawRules([{ ...ready.rule(see), id, on: "run_settled", enabled: true }]),
    right = Math.max(0, ...graph.nodes.map((n) => n.x)) + COLUMN;
  for (const n of added.nodes) n.x = right;
  return {
    graph: { nodes: [...graph.nodes, ...added.nodes], wires: [...graph.wires, ...added.wires] },
    card: `rule:${id}`,
  };
}

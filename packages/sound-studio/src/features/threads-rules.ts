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
import type { PipeEdit } from "../pipe-edit.ts";
import type { Note, Values } from "../pipe.ts";
import type { Chosen, See } from "../see.ts";

export const RULES = "lifecycleHooks.rules",
  /** Rules with anything that an older version cannot read, so that it never runs half of one. */
  FLOWS = "lifecycleHooks.flows",
  /** Rules that the decision engine answers, apart for the same reason. */
  DECISIONS = "lifecycleHooks.decisions",
  /** Rules that shape a turn or write a text, apart for the same reason. */
  TURNS = "lifecycleHooks.turns";
export const DONE = "done";
/** The moments that a rule can hang on, and the card of each. */
export const MOMENTS = [
  ["thread_opened", "sent", "כשנפתחת שיחה"],
  ["turn_starting", "starts", "לפני שהסוכן מתחיל"],
  ["run_waiting", "asks", "כשהסוכן מחכה לך"],
  ["limit_reached", "limit", "כשנגמרת המכסה"],
  ["run_settled", DONE, "כשהסוכן מסיים"],
  ["pull_request_merged", "merged", "כשה־PR מוזג"],
  ["thread_settled", "closed", "כשהשיחה נסגרת"],
] as const;
export type Moment = (typeof MOMENTS)[number][0];
export const cardOf = (moment: unknown) => MOMENTS.find(([m]) => m === moment)?.[1] ?? DONE;
export const RULE = "rule",
  ACT = "act",
  ANSWER = "answer";

const ACTIONS = ["agents", "script", "workflow", "decision", "session", "text"] as const;
type Action = (typeof ACTIONS)[number];
type Block = { readonly [key: string]: Json };
interface Blocks {
  readonly action: Action | "off";
  readonly agents?: {
    readonly prompt: string;
    readonly reviewers: readonly { readonly modelSelection?: Chosen }[];
    readonly interactionMode?: string;
    readonly runtimeMode?: string;
  };
  readonly script?: { readonly scriptId: string; readonly timeoutSeconds?: number };
  readonly workflow?: { readonly workflow: string };
  readonly decision?: { readonly confidence: number; readonly guidance?: string };
  readonly session?: { readonly start: "fresh"; readonly busy?: "wait" };
  readonly text?: {
    readonly template: string;
    readonly to: { readonly type: "context" } | { readonly type: "memory"; readonly name: string };
    readonly writer?: { readonly modelSelection?: Chosen };
  };
}
type Ending = "any" | "completed" | "failed";
interface Step extends Blocks {
  readonly after: Ending;
}
/** One rule the way the settings keep it. A block stays saved while another action is chosen. */
export interface Rule extends Blocks {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly scope:
    | { readonly type: "global" }
    | { readonly type: "project"; readonly projectId: string }
    | { readonly type: "thread"; readonly threadId: string };
  readonly on: Moment;
  readonly outcomes: readonly string[];
  readonly includeChildThreads?: boolean;
  readonly when?: {
    readonly changedFiles?: boolean;
    readonly minMinutes?: number;
    readonly from?: readonly string[];
    readonly idle?: boolean;
    readonly quietMinutes?: number;
    readonly contextTokens?: number;
  };
  readonly judge?: { readonly question: string; readonly confidence: number };
  readonly next?: readonly Step[];
  readonly delivery?: "notice" | "wake";
  readonly wakeMessage?: string;
  readonly wakeOn?: Ending;
}
const LISTS = [RULES, DECISIONS, FLOWS, TURNS] as const;
const listIn = (values: Values, path: string) => (values[path] ?? []) as unknown as readonly Rule[];
export const rulesIn = (values: Values): readonly Rule[] => {
  const all = LISTS.flatMap((path) => listIn(values, path));
  return all.filter((rule, i) => all.findIndex((r) => r.id === rule.id) === i);
};
/** Whether the computer knows rules that shape a turn. One that does always answers with a list. */
export const hasTurns = (values: Values | undefined) => Array.isArray(values?.[TURNS]);
/**
 * Every list of rules, with what a canvas says about some of them. The others, and the places of
 * those that stay, are as they were saved.
 */
export function rulesWith(
  base: Values,
  { rules, decisions, flows, turns }: ReturnType<typeof readRules>,
  shown: (rule: Rule) => boolean,
) {
  const now = [rules, decisions, flows, turns] as unknown as readonly (readonly Rule[])[],
    out: Record<string, Json> = {};
  LISTS.forEach((path, i) => {
    const was = listIn(base, path),
      next = was.flatMap((rule) =>
        shown(rule) ? now[i]!.filter(({ id }) => id === rule.id) : [rule],
      ),
      all = [...next, ...now[i]!.filter(({ id }) => was.every((rule) => rule.id !== id))];
    if (!equalJson(all as unknown as Json, was as unknown as Json))
      out[path] = all as unknown as Json;
  });
  return out;
}
/** Saving rules that hold an action asks for more than the permission to change settings. */
export const rulesStart = (values: Values, changes: readonly { readonly path: string }[]) =>
  changes.some((c) => (LISTS as readonly string[]).includes(c.path)) &&
  rulesIn(values).some(
    (rule) =>
      rule.action === "decision" ||
      rule.decision !== undefined ||
      [rule, ...(rule.next ?? [])].some(
        (step) => step.agents ?? step.script ?? step.workflow ?? step.session ?? step.text,
      ),
  );
const MORE = ["when", "judge", "next", "wakeMessage", "wakeOn"] as const,
  /** What only the list of turns can hold. */
  isTurn = (json: Json) => {
    const { on, when = {}, next = [], action } = json as unknown as Rule;
    return (
      on === "turn_starting" ||
      [action, ...next.map((step) => step.action)].some((a) => a === "session" || a === "text") ||
      ["from", "idle", "quietMinutes", "contextTokens"].some((key) => key in when)
    );
  },
  isPlain = (rule: Json) => {
    const { on, ...rest } = rule as Block;
    return on === "run_settled" && !isTurn(rule) && MORE.every((key) => !(key in rest));
  },
  isDecision = (rule: Json) => (rule as Block).action === "decision";
const isAction = (type: string): type is Action => ACTIONS.includes(type as Action);

export const ENDS: Options = [
  ["completed", "סיים כרגיל"],
  ["interrupted", "נעצר באמצע"],
  ["failed", "נכשל"],
  ["cancelled", "בוטל"],
];
const SOURCES: Options = [
    ["owner", "אתה"],
    ["guest", "אורח"],
    ["agent", "סוכן אחר"],
    ["schedule", "משימה מתוזמנת"],
  ],
  EVERYONE = SOURCES.map(([source]) => source);
/** The slot that a new text goes to, and the longest text that a slot can hold. */
export const SLOT = "פתק",
  SLOT_CHARS = 4000,
  SLOTS = 6,
  isSlotName = (name: string) => /^[^\s{}<>"](?:[^{}<>"\r\n]{0,38}[^\s{}<>"])?$/.test(name);
const NEW_NAME = "כלל חדש",
  SEATS = Array.from({ length: 8 }, (_, i) => `m${i}`),
  JUDGE = "judge",
  ENDINGS: Options = [
    ["any", "בכל מקרה"],
    ["completed", "רק אם הצליחה"],
    ["failed", "רק אם נכשלה"],
  ],
  /** An agent counts as a success when one of them answered, and a script when it reports no error. */
  ENDING_HINT = "סוכנים הצליחו אם לפחות אחד ענה. סקריפט הצליח אם הסתיים בלי שגיאה.",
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
  moment: rule.on,
  name: rule.name,
  on: rule.enabled,
  where: WHERE[rule.scope.type],
  project: rule.scope.type === "project" ? rule.scope.projectId : "",
  thread: rule.scope.type === "thread" ? rule.scope.threadId : "",
  ends: ENDS.map(([end]) => end).filter((end) => rule.outcomes.includes(end)),
  children: rule.includeChildThreads === true,
  changed: rule.when?.changedFiles === true,
  long: rule.when?.minMinutes !== undefined,
  minutes: rule.when?.minMinutes ?? 5,
  from: EVERYONE.filter((source) => rule.when?.from?.includes(source) ?? true),
  idle: rule.when?.idle === true,
  quiet: rule.when?.quietMinutes !== undefined,
  quietFor: rule.when?.quietMinutes ?? 60,
  heavy: rule.when?.contextTokens !== undefined,
  tokens: (rule.when?.contextTokens ?? 200_000) / 1000,
});
/** Nothing ran yet when a chat opens, and changed files are known only once a run ends. */
const isStart = (p: Params) => p.moment === "turn_starting",
  hasSource = (p: Params) => isStart(p) || p.moment === "run_settled",
  hasRun = (p: Params) => p.moment !== "thread_opened" && !isStart(p),
  hasChanges = (p: Params) => hasRun(p) && p.moment !== "run_waiting",
  conditionsOf = (p: Params): Json => ({
    ...(p.changed === true && hasChanges(p) ? { changedFiles: true } : {}),
    ...(p.long === true && hasRun(p) ? { minMinutes: Number(p.minutes) } : {}),
    ...(hasSource(p) && (p.from as readonly string[]).length < EVERYONE.length
      ? { from: EVERYONE.filter((source) => (p.from as readonly string[]).includes(source)) }
      : {}),
    ...(isStart(p) && p.idle === true ? { idle: true } : {}),
    ...(isStart(p) && p.quiet === true ? { quietMinutes: Number(p.quietFor) } : {}),
    ...(isStart(p) && p.heavy === true
      ? { contextTokens: Math.round(Number(p.tokens) * 1000) }
      : {}),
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
  decision: {
    blank: { confidence: 0.8 },
    face: ({ confidence, guidance }) => ({
      sure: percent(Number(confidence)),
      guidance: (guidance ?? "") as string,
    }),
    read(p, block) {
      const next = { ...block },
        changed = touched(p, this.face(block));
      if (changed(["sure"])) next.confidence = Number(p.sure) / 100;
      if (changed(["guidance"])) put(next, "guidance", String(p.guidance).trim() || null);
      return next;
    },
    wrong: ({ guidance }) =>
      String(guidance ?? "").length > 1000 ? "ההסבר למנוע ארוך מדי. עד 1,000 תווים" : undefined,
  },
  session: {
    blank: { start: "fresh" },
    face: ({ busy }) => ({ apart: busy === "wait" }),
    read(p, block) {
      const next = { ...block };
      if (touched(p, this.face(block))(["apart"]))
        put(next, "busy", p.apart === true ? "wait" : null);
      return next;
    },
    wrong: () => undefined,
  },
  text: {
    blank: { template: "", to: { type: "context" } },
    face(block) {
      const { template, to, writer } = block as unknown as NonNullable<Rule["text"]>;
      return {
        template,
        to: to.type,
        slot: to.type === "memory" ? to.name : SLOT,
        written: writer !== undefined,
        model: (writer?.modelSelection ?? null) as Value,
      };
    },
    read(p, block) {
      const next = { ...block },
        changed = touched(p, this.face(block));
      if (changed(["template"])) next.template = String(p.template).trim();
      if (changed(["to", "slot"]))
        next.to =
          p.to === "memory" ? { type: "memory", name: String(p.slot).trim() } : { type: "context" };
      // A turn waits for the text in front of it, so no model is asked for one.
      if (changed(["written", "model", "to"]))
        put(
          next,
          "writer",
          p.written === true && p.to === "memory"
            ? p.model
              ? { modelSelection: json(p.model) }
              : {}
            : null,
        );
      return next;
    },
    wrong({ template, to }) {
      const { type, name = "" } = to as { type: string; name?: string };
      return !template
        ? "צריך לכתוב את הטקסט"
        : String(template).length > 8000
          ? "הטקסט ארוך מדי. עד 8,000 תווים"
          : type === "memory" && !isSlotName(name)
            ? "לזיכרון צריך שם קצר, עד 40 תווים, בלי סוגריים ומירכאות"
            : undefined;
    },
  },
};
const blockOf = (rule: Blocks | undefined, action: Action) =>
    (rule?.[action] ?? KINDS[action].blank) as Block,
  /** The steps after the first one. The server stops at one that is off, so nothing after it runs. */
  stepsOf = ({ next = [] }: Rule) => {
    const off = next.findIndex((step) => step.action === "off");
    return off < 0 ? next : next.slice(0, off);
  };
const percent = (share: number) => Math.round(share * 100);

/** The output that leads to the next thing a rule does. */
const onOut = (type: string) => (isAction(type) ? "then" : "out");
const after = (graph: Graph, { id }: BoardNode, out: string) => {
  const way = graph.wires.findLast((w) => w.from === id && w.out === out);
  return way && graph.nodes.find((n) => n.id === way.to);
};
/** A rule on the canvas: its card, the question before it starts, what it does and the way back. */
export function linksOf(graph: Graph, card: BoardNode) {
  const way: BoardNode[] = [];
  for (let at: BoardNode | undefined = card; (at = after(graph, at, onOut(at.type)));) way.push(at);
  const actions = way.filter((n) => isAction(n.type)),
    judges = way.filter((n) => n.type === JUDGE),
    answers = actions.findLast((n) => n.type === "agents" || n.type === "script"),
    wake = answers && after(graph, answers, "out");
  return { card, way, judges, actions, action: actions[0], answers, wake };
}
export const ruleCards = (graph: Graph) => graph.nodes.filter((n) => n.type === "rule");
/** The ids that `drawRules` gives to these cards once they are saved. A new card has another one. */
export const savedRuleIds = (graph: Graph): ReadonlyMap<string, string> =>
  new Map(
    ruleCards(graph).flatMap((card) => {
      const id = `rule:${String(card.params.id)}`,
        { judges, actions, wake } = linksOf(graph, card);
      return [
        [card.id, id],
        ...judges.map((n) => [n.id, `${id}:judge`] as const),
        ...actions.map((n, i) => [n.id, i ? `${id}:next:${i}` : `${id}:${n.type}`] as const),
        ...(wake ? ([[wake.id, `${id}:wake`]] as const) : []),
      ] as const;
    }),
  );

/** The cards of saved rules, each rule in a column of its own. */
export function drawRules(rules: readonly Rule[]): Graph {
  const graph: Graph = { nodes: [], wires: [] };
  rules.forEach((rule, i) => {
    const id = `rule:${rule.id}`,
      x = (i + 1) * COLUMN,
      face = ruleFace(rule);
    let last = { id, type: "rule" };
    graph.nodes.push({ id, type: "rule", x, y: 0, params: face });
    graph.wires.push(wire(cardOf(rule.on), "rules", id, "in"));
    const add = (node: string, type: string, params: Record<string, Value>, out: string) => {
      graph.nodes.push({ id: node, type, x, y: 0, params: { ...params, of: last.id } });
      graph.wires.push(wire(last.id, out, node, "in"));
      last = { id: node, type };
    };
    if (rule.judge)
      add(
        `${id}:judge`,
        JUDGE,
        { question: rule.judge.question, sure: percent(rule.judge.confidence) },
        "out",
      );
    if (rule.action === "off") return;
    const steps: readonly (Blocks & { readonly after?: Ending })[] = [rule, ...stepsOf(rule)];
    steps.forEach((step, n) => {
      const action = step.action as Action;
      add(
        n ? `${id}:next:${n}` : `${id}:${action}`,
        action,
        {
          ...KINDS[action].face(blockOf(step, action)),
          after: step.after ?? "any",
          step: n,
          ...(action === "script" ? { for: reach(face) } : {}),
        },
        onOut(last.type),
      );
    });
    // The server never waits for a workflow, so nothing of it can go back.
    const answers = graph.nodes.findLast(
      (n) => n.x === x && (n.type === "agents" || n.type === "script"),
    );
    if (rule.delivery === "wake" && answers && steps.some((step) => step.action !== "workflow")) {
      last = answers;
      add(
        `${id}:wake`,
        "wake",
        { message: rule.wakeMessage ?? "", on: rule.wakeOn ?? "any", rule: id },
        "out",
      );
    }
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
    all = ruleCards(graph)
      .toSorted((a, b) => order(a) - order(b))
      .map((card) => readRule(graph, card, saved, problems)),
    plain = all.filter(isPlain),
    rules = plain.filter((rule) => !isDecision(rule)),
    decisions = plain.filter(isDecision),
    turns = all.filter(isTurn),
    flows = all.filter((rule) => !isPlain(rule) && !isTurn(rule));
  if (Math.max(rules.length, flows.length, decisions.length, turns.length) > 50)
    problems.push({
      text: "יש יותר מדי כללים. אפשר עד 50 כללים פשוטים ועוד 50 עם תנאים",
      node: DONE,
    });
  for (const n of graph.nodes) {
    if (![...ACTIONS, "wake", "rule", JUDGE].includes(n.type)) continue;
    if (graph.wires.some((w) => w.to === n.id)) continue;
    problems.push({
      node: n.id,
      text:
        n.type === "rule"
          ? "הכלל לא מחובר לשום רגע. מחברים אותו או מוחקים אותו"
          : n.type === "wake"
            ? "הכרטיס הזה לא מחובר לפעולה. מחברים אותו או מוחקים אותו"
            : n.type === JUDGE
              ? "השאלה לא מחוברת לכלל. מחברים אותה או מוחקים אותה"
              : "הפעולה הזאת לא מחוברת לכלל. מחברים אותה או מוחקים אותה",
    });
  }
  return { rules, flows, decisions, turns, problems };
}
function readRule(graph: Graph, card: BoardNode, saved: readonly Rule[], problems: Note[]): Json {
  const p = card.params,
    { way, judges, actions, wake } = linksOf(graph, card),
    [judge, second] = judges,
    was = saved.find((rule) => rule.id === p.id),
    start = was ?? blank(String(p.id)),
    face = ruleFace(start),
    next: Record<string, Json> = { ...(start as unknown as Block) },
    changed = touched(p, face),
    bad = (text: string, node = card.id) => problems.push({ text, node }),
    /** Sets what the cards say, and leaves out what they do not. What says the same stays. */
    say = (key: string, value: Json | undefined, before: Json | undefined) => {
      if (equalJson(value ?? null, before ?? null)) return;
      if (value === undefined) delete next[key];
      else next[key] = value;
    };
  if (changed(["name"])) next.name = String(p.name).trim();
  if (changed(["on"])) next.enabled = p.on === true;
  if (changed(["moment"])) next.on = json(p.moment);
  if (!equalJson(scopeOf(p), scopeOf(face))) next.scope = scopeOf(p);
  if (changed(["ends"]))
    next.outcomes = ENDS.map(([end]) => end).filter((end) =>
      (p.ends as readonly string[]).includes(end),
    );
  if (changed(["children"])) next.includeChildThreads = p.children === true;
  const when = conditionsOf(p);
  if (!equalJson(when, conditionsOf(face)))
    if (equalJson(when, {})) delete next.when;
    else next.when = when;
  const question = String(judge?.params.question ?? "").trim(),
    sure = Number(judge?.params.sure),
    saidBefore = start.judge;
  say(
    JUDGE,
    judge && {
      question,
      // A share that the card shows rounded stays as it is until someone moves it.
      confidence:
        saidBefore && percent(saidBefore.confidence) === sure ? saidBefore.confidence : sure / 100,
    },
    saidBefore && { ...saidBefore },
  );
  const [first, ...more] = actions,
    /** The block of an action, or nothing where it says what is saved. */
    blockAt = ({ id, type, params }: BoardNode, before: Blocks | undefined) => {
      const action = type as Action,
        kind = KINDS[action],
        block = kind.read(params, blockOf(before, action)),
        wrong = kind.wrong(block),
        // A saved rule may name an action that it has no settings for. That stays until someone fills it.
        same =
          before !== undefined &&
          equalJson(block, blockOf(before, action)) &&
          (before[action] !== undefined || before.action === action);
      return { action, id, block: same ? before[action] : block, wrong: same ? undefined : wrong };
    };
  next.action = first?.type ?? "off";
  if (first) {
    const { action, block, wrong } = blockAt(first, was);
    if (block) next[action] = block as unknown as Json;
    if (wrong) bad(wrong, first.id);
  }
  const before = stepsOf(start),
    steps = more.map((node, i): Json => {
      const old = before[i]?.action === node.type ? before[i] : undefined,
        { action, block, wrong } = blockAt(node, old);
      if (wrong) bad(wrong, node.id);
      return {
        ...(old as unknown as Block | undefined),
        action,
        after: String(node.params.after ?? "any"),
        ...(block ? { [action]: block as unknown as Json } : {}),
      };
    });
  // A rule that is saved as off shows none of its steps, so there is nothing to say about them.
  if (first || start.action !== "off")
    say(
      "next",
      steps.length ? steps : undefined,
      before.length ? (before as unknown as Json) : undefined,
    );
  const wakes = wake !== undefined;
  if (actions.some((n) => n.type !== "workflow") && wakes !== (start.delivery === "wake"))
    next.delivery = wakes ? "wake" : "notice";
  if (wake || start.delivery === "wake") {
    const message = String(wake?.params.message ?? "").trim(),
      on = String(wake?.params.on ?? "any");
    say("wakeMessage", message || undefined, start.wakeMessage);
    say("wakeOn", on === "any" ? undefined : on, start.wakeOn === "any" ? undefined : start.wakeOn);
    if (message.length > 2000) bad("ההודעה לסוכן ארוכה מדי. עד 2,000 תווים", wake!.id);
  }
  // A rule that nobody touched is written back as it was, whatever it holds.
  if (was && equalJson(next, was as unknown as Block)) return was as unknown as Json;
  const { name, scope } = next as unknown as Rule;
  if (!name) bad("לכלל צריך שם");
  else if (name.length > 120) bad("שם הכלל ארוך מדי. עד 120 תווים");
  if (scope.type === "project" && !scope.projectId) bad("צריך לבחור פרויקט לכלל");
  if (scope.type === "thread" && !scope.threadId) bad("צריך לבחור שיחה לכלל");
  if (judge && !question) bad("צריך לכתוב מה שואלים", judge.id);
  if (question.length > 1000) bad("השאלה ארוכה מדי. עד 1,000 תווים", judge!.id);
  if (second) bad("לכל כלל יש שאלה אחת. אפשר לאחד את שתי השאלות", second.id);
  else if (judge && way[0] !== judge)
    bad("השאלה באה לפני הפעולה הראשונה, כי היא קובעת אם להתחיל", judge.id);
  const decides = actions.find((n) => n.type === "decision");
  if (decides) {
    if (actions.length > 1) bad("מנוע ההחלטות עובד לבד, בלי פעולה לפניו או אחריו", decides.id);
    if (judge || !equalJson(when, {}))
      bad("כלל של מנוע ההחלטות עובד בלי שאלה ובלי תנאים נוספים", decides.id);
    const { on, outcomes } = next as unknown as Rule;
    if (on !== "run_settled" || !equalJson(outcomes as unknown as Json, ["completed"]))
      bad("מנוע ההחלטות עובד רק כשהסוכן סיים כרגיל", decides.id);
  }
  const { on: moment } = next as unknown as Rule;
  for (const { id, type, params } of actions) {
    const shapes = type === "session" || (type === "text" && params.to === "context");
    if (moment === "turn_starting" && !shapes)
      bad(
        "לפני תור אפשר רק לנקות את הסשן או להוסיף טקסט להודעה, כי ההודעה מחכה. השאר באים כשהסוכן מסיים",
        id,
      );
    if (moment !== "turn_starting" && shapes)
      bad(
        type === "session"
          ? "סשן נקי מתחיל רק לפני תור. מחברים את הכלל ל״לפני שהסוכן מתחיל״"
          : "ברגע הזה כבר אין תור שהטקסט יכול לבוא לפניו. אפשר לשמור אותו בזיכרון",
        id,
      );
  }
  if (moment === "turn_starting" && judge)
    bad("לפני תור לא שואלים את מנוע ההחלטות, כי ההודעה מחכה", judge.id);
  if (moment === "turn_starting" && wake) bad("לפני תור אין סוכן להחזיר אליו תשובה", wake.id);
  if (hasSource(p) && !(p.from as readonly string[]).length)
    bad("צריך לבחור לפחות שולח אחד שההודעות שלו מפעילות את הכלל");
  if (more.length > 5) bad("אפשר עד שש פעולות בכלל אחד", more[5]!.id);
  return next;
}

interface Scripts {
  /** Whether every computer that has the project answered. */
  readonly sure: boolean;
  readonly list: Options;
}
const NONE: ReadonlyMap<string, Scripts> = new Map(),
  /** The scripts of every project, by the list of projects that they were asked for. */
  asked = new WeakMap<object, Map<string, Scripts>>();
/** Which scripts each project has, on all computers. Given the desk, asks them the first time. */
function scriptsOf(see: See, desk?: PipeEdit): ReadonlyMap<string, Scripts> {
  const projects = see.get("projects.all");
  if (!projects) return NONE;
  let known = asked.get(projects);
  if (!known && desk?.server.has("scripts.list")) {
    const found = new Map<string, Scripts>();
    known = found;
    asked.set(projects, found);
    void Promise.all(
      projects.map(async ({ name, on }) => {
        const lists = await Promise.all(
          on.map(({ env, id }) =>
            desk.server.ask("scripts.list", { projectId: id }, { env }).catch(() => undefined),
          ),
        );
        found.set(name, {
          sure: lists.every((list) => list !== undefined),
          list: [...new Map(lists.flatMap((list) => list ?? []).map((s) => [s.id, s.name]))],
        });
      }),
    ).then(() => desk.check());
  }
  return known ?? NONE;
}
/** A script of the chats a rule is for, and in how many of their projects it is there. */
function scriptIn(see: See, where: string, script: string) {
  const known = scriptsOf(see),
    groups = see.get("projects.all") ?? [],
    chat = where.startsWith("t:") ? see.threads.get(where.slice(2)) : undefined,
    one = where.startsWith("p:") ? where.slice(2) : chat?.projectId,
    projects = groups
      .filter((g) => one === undefined || g.name === one || g.ids.includes(one))
      .map((g) => g.name),
    has = projects.filter((name) => known.get(name)?.list.some(([s]) => s === script)),
    name = known.get(has[0] ?? "")?.list.find(([s]) => s === script)?.[1] ?? script;
  return {
    // The project of a chat that was not found yet is not known, so nothing can be said about it.
    known:
      projects.length > 0 &&
      (one !== undefined || where === "") &&
      projects.every((name) => known.get(name)?.sure),
    projects,
    has,
    name,
  };
}
function scriptChoices(see: See, where: string): Options {
  const { projects } = scriptIn(see, where, ""),
    known = scriptsOf(see),
    all = new Map<string, { readonly name: string; n: number }>();
  for (const project of projects)
    for (const [script, name] of known.get(project)?.list ?? []) {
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
/** The name of a chat. Given the desk, looks for one that is not known yet. */
function chatName(see: See, id: string, desk?: PipeEdit) {
  if (id && desk && !see.threads.has(id) && !looking.has(id)) {
    looking.add(id);
    void see
      .findChat(id)
      .then((known) => known && desk.check())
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
/** Shown on an action that comes after another one. */
const AFTER: Field = {
    id: "after",
    type: "select",
    label: "מתי, לפי הפעולה שלפניה",
    hint: ENDING_HINT,
    value: "any",
    options: ENDINGS,
    when: (p) => Number(p.step) > 0,
  },
  THEN = port("then", ACT, "ומה אחר כך", { one: true, optional: true });
/** What does not matter on the canvas of one chat, where every rule is for that chat. */
const ELSEWHERE = ["where", "project", "thread", "children"];
export const ruleNodes = (see: See, moments?: readonly Moment[]): readonly NodeDef[] => {
  const all = nodesOf(see, moments);
  return moments
    ? all.map((def) =>
        def.type === RULE
          ? {
              ...def,
              fields: def.fields.map((f) =>
                ELSEWHERE.includes(f.id) ? { ...f, when: () => false } : f,
              ),
            }
          : def,
      )
    : all;
};
const nodesOf = (see: See, moments?: readonly Moment[]): readonly NodeDef[] => [
  {
    type: "rule",
    group: "rule",
    title: "כלל",
    hint: "מה לעשות כשמגיע רגע מסוים בשיחה. מחברים אותו לרגע, ומחברים אליו פעולה אחת או כמה בזו אחר זו.",
    icon: "hook",
    inputs: [port("in", RULE, "הרגע")],
    outputs: [port("out", ACT, "הפעולה", { one: true })],
    power: "on",
    fields: [
      { id: "on", type: "toggle", label: "הכלל פועל", value: true },
      { id: "name", type: "text", label: "שם", value: NEW_NAME, placeholder: "למשל: בודק שני" },
      {
        id: "moment",
        type: "select",
        label: "מתי",
        hint: "אפשר גם לחבר את הכלל לכרטיס של רגע אחר.",
        value: "run_settled",
        options: MOMENTS.filter(([moment]) => moments?.includes(moment) ?? true).map(
          ([moment, , label]) => [moment, label],
        ),
      },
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
        options: (p) => see.projectNames(p.project),
        when: (p) => p.where === "project",
      },
      {
        id: "thread",
        type: "thread",
        label: "השיחה",
        value: "",
        none: "לא נבחרה שיחה",
        anywhere: true,
        when: (p) => p.where === "thread",
      },
      {
        id: "ends",
        type: "many",
        label: "אחרי איזה סיום",
        options: ENDS,
        value: ["completed"],
        when: (p) => p.moment === "run_settled",
      },
      {
        id: "from",
        type: "many",
        label: "ההודעה הגיעה מ־",
        options: SOURCES,
        value: EVERYONE,
        when: hasSource,
      },
      {
        id: "idle",
        type: "toggle",
        label: "רק כשאין משימות שרצות אצל סוכני משנה",
        value: false,
        when: isStart,
      },
      {
        id: "quiet",
        type: "toggle",
        label: "רק אחרי הפסקה בשיחה",
        value: false,
        when: isStart,
      },
      {
        id: "quietFor",
        type: "number",
        label: "כמה זמן בלי תור",
        min: 1,
        max: 43200,
        unit: "דקות",
        value: 60,
        when: (p) => isStart(p) && p.quiet === true,
      },
      {
        id: "heavy",
        type: "toggle",
        label: "רק כשהסשן כבר כבד",
        value: false,
        when: isStart,
      },
      {
        id: "tokens",
        type: "number",
        label: "מאיזה גודל",
        min: 1,
        max: 10000,
        unit: "אלפי טוקנים",
        value: 200,
        when: (p) => isStart(p) && p.heavy === true,
      },
      {
        id: "changed",
        type: "toggle",
        label: "רק אם השתנו קבצים",
        value: false,
        when: hasChanges,
      },
      {
        id: "long",
        type: "toggle",
        label: "רק אחרי ריצה ארוכה",
        value: false,
        when: hasRun,
      },
      {
        id: "minutes",
        type: "number",
        label: "כמה זמן לפחות",
        min: 1,
        max: 720,
        unit: "דקות",
        value: 5,
        when: (p) => p.long === true && hasRun(p),
      },
      {
        id: "children",
        type: "toggle",
        label: "גם בשיחות של סוכני משנה ובשיחות צד",
        value: false,
      },
    ],
  },
  {
    type: JUDGE,
    group: "rule",
    title: "שאלה לפני שמתחילים",
    hint: "מנוע ההחלטות קורא מה היה בשיחה ועונה כן או לא. רק אם התשובה כן הכלל ממשיך.",
    icon: "ear",
    inputs: [port("in", ACT, "הכלל")],
    outputs: [port("out", ACT, "אם כן", { one: true })],
    fields: [
      {
        id: "question",
        type: "area",
        label: "מה לשאול",
        value: "",
        placeholder: "למשל: האם השתנה משהו שקשור לתשלומים?",
      },
      {
        id: "sure",
        type: "range",
        label: "כמה בטוח צריך להיות שכן",
        min: 50,
        max: 95,
        step: 1,
        unit: "%",
        value: 70,
      },
    ],
  },
  {
    type: "agents",
    group: "do",
    title: "סוכנים בודקים",
    hint: "כל בודק הוא שיחה חדשה באותה תיקייה. הוא מקבל את ההנחיה, את מה שהתבקש, את התשובה של הסוכן ואת מה שיצא מהפעולה הקודמת של הכלל.",
    icon: "people",
    step: ACT,
    inputs: [port("in", ACT, "הכלל")],
    outputs: [THEN, port("out", ANSWER, "התשובה", { one: true, optional: true })],
    fields: [
      AFTER,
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
    step: ACT,
    inputs: [port("in", ACT, "הכלל")],
    outputs: [THEN, port("out", ANSWER, "התשובה", { one: true, optional: true })],
    fields: [
      AFTER,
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
    hint: "מתחיל תהליך שמוגדר במחשב ולא מחכה לו, אז אין תשובה שחוזרת לשיחה, ומה שאחריו מתחיל מיד.",
    icon: "branch",
    step: ACT,
    inputs: [port("in", ACT, "הכלל")],
    outputs: [THEN],
    fields: [
      AFTER,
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
    type: "decision",
    group: "do",
    title: "מנוע ההחלטות",
    hint: "קורא מה היה בשיחה ובוחר דבר אחד: להמשיך את העבודה, לבקש מהסוכן לבדוק ולשלב אותה, להתריע לך בטלפון וב־T3 Code, או לא לעשות כלום. כשהוא לא בטוח הוא רק מתריע.",
    icon: "ear",
    step: ACT,
    inputs: [port("in", ACT, "הכלל")],
    outputs: [],
    fields: [
      {
        id: "sure",
        type: "range",
        label: "כמה בטוח הוא צריך להיות",
        min: 50,
        max: 95,
        step: 1,
        unit: "%",
        value: 80,
      },
      {
        id: "guidance",
        type: "area",
        label: "במה להתחשב",
        value: "",
        placeholder: "למשל: לשלב רק תיקונים קטנים, ולהתריע לי על כל שינוי בעיצוב",
      },
    ],
  },
  {
    type: "session",
    group: "do",
    title: "סשן נקי",
    hint: "הסוכן מתחיל את התור בלי לזכור את ההודעות שלפניו. ההיסטוריה נשארת על המסך, והוא יכול לקרוא בה. כשרצה עבודה ברקע, או כשיש שאלה פתוחה, התור ממשיך באותו סשן.",
    icon: "undo",
    step: ACT,
    inputs: [port("in", ACT, "הכלל")],
    outputs: [THEN],
    fields: [
      {
        id: "apart",
        type: "toggle",
        label: "הודעה באמצע תור מחכה לתור משלה",
        hint: "בלי זה היא מצטרפת לתור שרץ, כמו תיקון שכותבים תוך כדי עבודה.",
        value: false,
      },
    ],
  },
  {
    type: "text",
    group: "do",
    title: "טקסט",
    hint: "טקסט קבוע, או טקסט שממלאים בו את ההודעה, את התשובה ואת מה ששמור בזיכרון. הוא בא לפני ההודעה של התור, או נשמר בזיכרון של השיחה.",
    icon: "quote",
    step: ACT,
    inputs: [port("in", ACT, "הכלל")],
    outputs: [THEN],
    fields: [
      AFTER,
      {
        id: "template",
        type: "area",
        label: "הטקסט",
        value: "",
        placeholder: "למשל: לענות בקצרה ובעברית",
        hint: `אפשר לשלב {{message}} (ההודעה), {{answer}} (התשובה האחרונה) ו־{{memory.${SLOT}}} (זיכרון בשם הזה).`,
      },
      {
        id: "to",
        type: "select",
        label: "לאן הוא הולך",
        value: "context",
        options: [
          ["context", "לפני ההודעה של התור"],
          ["memory", "לזיכרון של השיחה"],
        ],
      },
      {
        id: "slot",
        type: "text",
        label: "שם הזיכרון",
        value: SLOT,
        placeholder: SLOT,
        when: (p) => p.to === "memory",
      },
      {
        id: "written",
        type: "toggle",
        label: "מודל כותב אותו לפי ההנחיה",
        hint: "בלי זה נשמר הטקסט עצמו.",
        value: false,
        when: (p) => p.to === "memory",
      },
      {
        id: "model",
        type: "model",
        label: "המודל שכותב",
        none: "המודל הרגיל לטקסטים קצרים",
        answers: true,
        value: null,
        when: (p) => p.to === "memory" && p.written === true,
      },
    ],
  },
  {
    type: "wake",
    group: "do",
    title: "בחזרה לסוכן",
    hint: "התשובה של הפעולה האחרונה נשלחת לסוכן כהודעה, והוא ממשיך לפיה. בלי הכרטיס הזה קוראים אותה בלשונית של ההרצות.",
    icon: "send",
    inputs: [port("in", ANSWER, "התשובה")],
    outputs: [],
    fields: [
      {
        id: "on",
        type: "select",
        label: "מתי להעיר אותו",
        hint: ENDING_HINT,
        value: "any",
        options: ENDINGS,
      },
      {
        id: "message",
        type: "area",
        label: "מה לכתוב לו לפני התשובה",
        value: "",
        placeholder: "למשל: לתקן רק מה שחשוב, ולא לשנות את העיצוב",
      },
    ],
  },
];

/** Runs after every edit: keeps the wires and the cards of a rule together. */
export function arrangeRules(graph: Graph) {
  const node = (id: string) => graph.nodes.find((n) => n.id === id),
    ids = new Set<Value>();
  for (const n of ruleCards(graph)) {
    // A copy of a rule is a rule of its own.
    if (!n.params.id || ids.has(n.params.id))
      n.params = { ...n.params, id: `rule-${freshId()}${freshId()}` };
    ids.add(n.params.id);
    const from = graph.wires.find((w) => w.to === n.id)?.from,
      moment = MOMENTS.find(([, card]) => card === from)?.[0];
    if (moment && n.params.moment !== moment) n.params = { ...n.params, moment };
  }
  // An action has one next and an answer goes one way, so a later wire takes the place of the first.
  graph.wires = graph.wires.filter(
    (w, i) =>
      !["rule", JUDGE, ...ACTIONS].includes(node(w.from)?.type ?? "") ||
      !graph.wires.some((o, j) => j > i && o.from === w.from && o.out === w.out),
  );
  for (const card of ruleCards(graph)) {
    const { way, actions, answers } = linksOf(graph, card),
      wake = graph.nodes.find(
        (n) =>
          n.type === "wake" &&
          (n.params.rule === card.id ||
            graph.wires.some((w) => w.to === n.id && way.some((o) => o.id === w.from))),
      ),
      from = wake && graph.wires.find((w) => w.to === wake.id)?.from;
    // The last answer goes back, whichever action comes to be last. Without any wire it was cut.
    if (wake && answers && from !== answers.id && (from || !node(String(wake.params.of)))) {
      graph.wires = graph.wires.filter((w) => w.to !== wake.id);
      graph.wires.push(wire(answers.id, "out", wake.id, "in"));
    }
    if (wake && wake.params.rule !== card.id) wake.params = { ...wake.params, rule: card.id };
    way.forEach((n, i) => {
      const more = {
        of: (way[i - 1] ?? card).id,
        ...(isAction(n.type) ? { step: actions.indexOf(n) } : {}),
        ...(n.type === "script" ? { for: reach(card.params) } : {}),
      };
      if (Object.entries(more).some(([key, value]) => n.params[key] !== value))
        n.params = { ...n.params, ...more };
    });
  }
  for (const w of graph.wires) {
    const to = node(w.to);
    if (to?.type === "wake" && to.params.of !== w.from) to.params = { ...to.params, of: w.from };
  }
  // Deleting a rule takes its actions along, and so does wiring another action in their place. The
  // same goes for an action and its way back.
  const left = (n: BoardNode) => {
    const owner = typeof n.params.of === "string" ? node(n.params.of) : undefined;
    if (typeof n.params.of !== "string") return false;
    if (!owner) return true;
    const out = n.type === "wake" ? "out" : onOut(owner.type);
    return (
      !graph.wires.some((w) => w.to === n.id) &&
      graph.wires.some((w) => w.from === owner.id && w.out === out)
    );
  };
  for (let before = -1; before !== graph.nodes.length;) {
    before = graph.nodes.length;
    graph.nodes = graph.nodes.filter((n) => !left(n));
    graph.wires = graph.wires.filter((w) => node(w.from) && node(w.to));
  }
}
/** Follows one change: a new card gets its wire or what was saved, and a moment its card. */
export function settleRules(graph: Graph, card: BoardNode, key: string, base: Values) {
  if (card.type === "rule" && (key === "moment" || key === "")) {
    if (key === "" && graph.wires.some((w) => w.to === card.id)) return;
    graph.wires = graph.wires.filter((w) => w.to !== card.id);
    graph.wires.push(wire(cardOf(card.params.moment), "rules", card.id, "in"));
  }
  if (key !== "" || !isAction(card.type)) return;
  const from = graph.wires.find((w) => w.to === card.id)?.from,
    rule = graph.nodes.find((n) => n.id === from && n.type === "rule"),
    saved = rulesIn(base).find((r) => r.id === rule?.params.id);
  card.params = { ...card.params, ...KINDS[card.type].face(blockOf(saved, card.type)) };
}

const ALL_ENDS = ENDS.length,
  modelsOf = (p: Params) => SEATS.slice(0, Number(p.count)).map((seat) => p[seat] as Chosen | null);
/** What is worth knowing about the rules as they are drawn: what will not run, and why. */
export function ruleWarnings(graph: Graph, values: Values, see: See): readonly Note[] {
  const out: Note[] = [],
    saved = rulesIn(values),
    projects = see.get("projects.all"),
    workflows = see.get("workflows"),
    ready = see.get("models") && new Set(see.providers.filter((p) => p.ready).map((p) => p.id));
  for (const card of ruleCards(graph)) {
    const p = card.params,
      { judges, actions, wake } = linksOf(graph, card),
      rule = saved.find((r) => r.id === p.id),
      warn = (text: string, node = card.id) => out.push({ text, node });
    if (p.on !== true) continue;
    if (!actions.length) warn("לכלל אין פעולה, אז הוא לא עושה כלום");
    if (p.moment === "run_settled" && !(p.ends as readonly string[]).length)
      warn("לא סומן אף סיום, אז הכלל לא ירוץ אף פעם");
    if (
      p.where === "project" &&
      p.project &&
      projects?.every((o) => o.name !== p.project && !o.ids.includes(String(p.project)))
    )
      warn("הפרויקט כבר לא קיים, אז הכלל לא ירוץ");
    // The assistant's own rule is there before anyone opened the assistant.
    if (
      p.where === "thread" &&
      see.threads.get(String(p.thread)) === null &&
      !String(p.id).startsWith("assistant:")
    )
      warn("השיחה כבר לא קיימת, אז הכלל לא ירוץ");
    if (judges[0] && see.get("magic.engine")?.ready === false)
      warn("אין מפתח למנוע ההחלטות, אז הכלל לא יתחיל אף פעם", judges[0].id);
    if (wake && p.moment === "thread_settled") warn("התשובה תפתח את השיחה מחדש", wake.id);
    if (wake && p.moment === "limit_reached")
      warn("עד שהמכסה מתחדשת הסוכן לא יכול להמשיך לפי התשובה", wake.id);
    actions.forEach((action, i) => {
      const step = i ? rule && stepsOf(rule)[i - 1] : rule;
      // A saved rule can name an action and hold no settings for it. The server skips such a rule.
      if (action.type === "decision") {
        if (see.get("magic.engine")?.ready === false)
          warn("אין מפתח למנוע ההחלטות, אז הכלל תמיד רק יתריע לך", action.id);
      } else if (step?.[action.type as Action] === undefined)
        warn("לפעולה הזאת אין הגדרות שמורות, אז היא מדולגת", action.id);
      else if (action.type === "agents") {
        if (ready && modelsOf(action.params).some((m) => m && !ready.has(m.instanceId)))
          warn("הספק של אחד הבודקים לא זמין עכשיו, אז הבודק הזה ייכשל", action.id);
      } else if (action.type === "script" && action.params.script) {
        const { known, projects: all, has } = scriptIn(see, reach(p), String(action.params.script));
        if (known && !has.length)
          warn(
            all.length === 1
              ? "לפרויקט הזה אין סקריפט כזה, אז הפעולה תדולג"
              : "לאף פרויקט אין סקריפט כזה, אז הפעולה תדולג תמיד",
            action.id,
          );
      } else if (action.type === "workflow" && action.params.name) {
        if (values.workflowsEnabled === false)
          warn(`תהליכים כבויים ${see.at}, אז הפעולה תיכשל`, action.id);
        else if (workflows?.every((w) => w.name !== action.params.name))
          warn(`אין ${see.at} תהליך בשם הזה, אז הפעולה תיכשל`, action.id);
      }
    });
  }
  return out;
}

/** The middle of a card of a rule. */
export function ruleSays(
  node: BoardNode,
  see: See,
  desk: PipeEdit,
  /** Every rule on this canvas is for the chat that it is about. */
  here = false,
): string | undefined {
  const p = node.params,
    goes = (out: string) => desk.board.graph.wires.some((w) => w.from === node.id && w.out === out),
    lands = (otherwise: string) =>
      goes("out") ? "חוזר לסוכן" : goes("then") ? "עובר לפעולה הבאה" : otherwise,
    first =
      Number(p.step) > 0 && p.after === "completed"
        ? "רק אם הפעולה הקודמת הצליחה · "
        : Number(p.step) > 0 && p.after === "failed"
          ? "רק אם הפעולה הקודמת נכשלה · "
          : "";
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
          p.moment !== "run_settled"
            ? MOMENTS.find(([moment]) => moment === p.moment)?.[2]
            : ends.length === ALL_ENDS
              ? "אחרי כל סיום"
              : ends.length
                ? `כשהסוכן ${ENDS.filter(([end]) => ends.includes(end))
                    .map(([, label]) => label)
                    .join(" או ")}`
                : "לא סומן סיום";
      return [
        !here && where,
        when,
        p.changed === true && hasChanges(p) && "רק אם השתנו קבצים",
        p.long === true && hasRun(p) && `רק אחרי ${String(p.minutes)} דקות עבודה`,
        hasSource(p) &&
          (p.from as readonly string[]).length < EVERYONE.length &&
          `רק הודעות מ־${SOURCES.filter(([s]) => (p.from as readonly string[]).includes(s))
            .map(([, label]) => label)
            .join(" או ")}`,
        isStart(p) && p.idle === true && "רק כשאין משימות פתוחות",
        isStart(p) && p.quiet === true && `רק אחרי ${String(p.quietFor)} דקות בלי תור`,
        isStart(p) && p.heavy === true && `רק מ־${String(p.tokens)} אלף טוקנים`,
        p.children === true && "גם סוכני משנה",
      ]
        .filter(Boolean)
        .join(" · ");
    }
    case JUDGE:
      return p.question ? `${String(p.question)} (${String(p.sure)}% ומעלה)` : "לא נכתבה שאלה";
    case "agents": {
      const models = modelsOf(p),
        names = [...new Set(models.map((m) => (m ? see.model(m) : "המודל של הפרויקט")))];
      return models.length === 1
        ? `${first}בודק אחד: ${names[0]}. מה שהוא כותב ${lands("נשאר בשיחה שלו")}`
        : `${first}${models.length} בודקים: ${names.join(", ")}. מה שהם כותבים ${lands("נשאר בשיחות שלהם")}`;
    }
    case "script": {
      scriptsOf(see, desk);
      if (!p.script) return "לא נבחר סקריפט";
      const { known, projects, has, name } = scriptIn(see, String(p.for ?? ""), String(p.script)),
        partly = known && has.length > 0 && has.length < projects.length;
      return `${first}${name}${partly ? `, ב־${has.length} מתוך ${projects.length} פרויקטים` : ""}. מה שהוא מדפיס ${lands("נשמר בהרצות")}`;
    }
    case "workflow":
      return p.name ? `${first}${p.name}. לא מחכים שיסתיים` : "לא נבחר תהליך";
    case "decision":
      return `ממשיך, מבקש לשלב, או מתריע לך בטלפון וב־T3 Code. פחות מ־${String(p.sure)}% בטוח: רק מתריע`;
    case "session":
      return `בלי ההודעות הקודמות${p.apart === true ? " · כל הודעה בתור משלה" : ""}`;
    case "text":
      return !p.template
        ? "לא נכתב טקסט"
        : p.to === "memory"
          ? `${first}${p.written === true ? `${p.model ? see.model(p.model as unknown as Chosen) : "מודל"} כותב ` : "נשמר "}ב״${String(p.slot)}״`
          : `${first}לפני ההודעה: ${String(p.template).split("\n")[0]!.slice(0, 80)}`;
    case "wake":
      return `${p.on === "completed" ? "כשהפעולה הצליחה " : p.on === "failed" ? "כשהפעולה נכשלה " : ""}הסוכן מקבל ${p.message ? "את ההודעה שלך ואת התשובה" : "את התשובה"} וממשיך`;
    default:
      return undefined;
  }
}

const CHECK =
    "למטה יש מה שהתבקש ומה שהסוכן ענה. לבדוק אם התשובה עושה את מה שהתבקש, ולכתוב בקצרה מה חסר או שגוי. אם הכול בסדר, לכתוב רק: בסדר. לא לשנות קבצים.",
  FIX =
    "למטה יש מה שהתבקש ומה שהסוכן ענה. לבדוק את העבודה עצמה בתיקייה, ולכתוב רשימה קצרה של מה שצריך לתקן, מהחשוב לפחות חשוב. אם אין מה לתקן, לכתוב רק: בסדר. לא לשנות קבצים.",
  WHY =
    "הריצה הזאת נכשלה או נעצרה באמצע. לפי מה שהתבקש ומה שהסוכן הספיק לכתוב, להסביר בשתיים או שלוש שורות מה קרה ומה כדאי לעשות עכשיו. לא לשנות קבצים.",
  BROKE =
    "הבדיקות של הפרויקט נכשלו אחרי העבודה של הסוכן. למטה יש מה שהן הדפיסו. למצוא את הסיבה ולכתוב בקצרה מה צריך לתקן ואיפה. לא לשנות קבצים.",
  GO_ON =
    "הסוכן נעצר באמצע כי נגמרה לו מכסת השימוש. למטה יש מה שהתבקש ומה שהספיק לענות. לבדוק בתיקייה מה כבר נעשה, ולסיים את מה שנשאר.";
interface Ready {
  readonly title: string;
  readonly note: string;
  /** Two, where what one needs comes from the other. */
  rule(see: See): New | readonly New[];
}
type New = Omit<Rule, "id" | "on" | "enabled"> & { readonly on?: Moment };
const one = (prompt: string): NonNullable<Rule["agents"]> => ({ prompt, reviewers: [{}] }),
  /** A rule for one project starts with the only project there is, or else waits for a choice. */
  inOne = (see: See): Rule["scope"] => {
    const all = see.projectNames("");
    return { type: "project", projectId: all.length === 1 ? all[0]![0] : "" };
  },
  EVERY = { type: "global" } as const,
  ENDED = ["completed"];
const WITH_NOTE = `הסשן הזה מתחיל נקי, ולא רואה את ההודעות הקודמות של השיחה. זה מה ששמור מהן:

{{memory.${SLOT}}}

אם ההודעה נשענת על משהו שלא כתוב כאן, קודם קוראים את ההודעות האחרונות עם t3_thread_read.`,
  KEEP_NOTE = `לכתוב מחדש את הפתק של השיחה, כדי שסוכן שלא ראה אותה ימשיך ממנה בלי לטעות.

הפתק עד עכשיו:
{{memory.${SLOT}}}

מה שהתבקש בתור האחרון:
{{message}}

מה שהסוכן ענה:
{{answer}}

מה נשאר בפתק: המטרה, מה הוחלט, מה פתוח ואצל מי, הצעות שמחכות לתשובה עם המספרים שלהן, מזהים וקישורים שעוד צריך, והצעד הבא. מה שנגמר יורד. לא להוסיף מה שלא כתוב למעלה. עד 3,000 תווים, בלי הקדמה.`,
  FRESH = { action: "session", session: { start: "fresh" } } as const;
/** A clean session with a note that a model keeps, for the turns that `when` chooses. */
const withNote = (when?: Rule["when"]): readonly New[] => [
  {
    name: "סשן נקי עם פתק",
    on: "turn_starting",
    scope: EVERY,
    outcomes: ENDED,
    ...(when && { when }),
    ...FRESH,
    next: [
      {
        action: "text",
        after: "completed",
        text: { template: WITH_NOTE, to: { type: "context" } },
      },
    ],
  },
  {
    name: "עדכון הפתק",
    scope: EVERY,
    outcomes: ["completed", "interrupted", "failed"],
    action: "text",
    text: { template: KEEP_NOTE, to: { type: "memory", name: SLOT }, writer: {} },
  },
];
/** Rules that are ready to add. Each of them is only a start, and nothing of it is saved yet. */
export const READY: readonly Ready[] = [
  {
    title: "כל תור מתחיל נקי, עם פתק",
    note: "מה שנקרא Loop: הסוכן לא סוחב את כל השיחה, ומודל קטן מעדכן פתק אחרי כל תור",
    rule: () => withNote(),
  },
  {
    title: "נקי עם פתק, רק כשהשיחה כבדה",
    note: "השיחה ממשיכה כרגיל, ורק כשהסשן מגיע ל־200 אלף טוקנים התור הבא מתחיל נקי עם הפתק",
    rule: () => withNote({ contextTokens: 200_000 }),
  },
  {
    title: "כל תור מתחיל נקי",
    note: "מה שנקרא Stateless: לבקשות שלא תלויות זו בזו. כשסוכן משנה עוד עובד, התור ממשיך באותו סשן",
    rule: () => ({
      name: "סשן נקי",
      on: "turn_starting",
      scope: EVERY,
      outcomes: ENDED,
      when: { idle: true },
      ...FRESH,
    }),
  },
  {
    title: "הנחיה קבועה לפני כל תור",
    note: "טקסט שלך מצורף לכל הודעה, בלי שכותבים אותו כל פעם",
    rule: () => ({
      name: "הנחיה קבועה",
      on: "turn_starting",
      scope: EVERY,
      outcomes: ENDED,
      action: "text",
      text: { template: "", to: { type: "context" } },
    }),
  },
  {
    title: "בודק שני לכל תשובה",
    note: "בודק אחד קורא כל תשובה שהסתיימה, בכל הפרויקטים. בשיחה מופיע קישור למה שכתב",
    rule: () => ({
      name: "בודק שני",
      scope: EVERY,
      outcomes: ENDED,
      action: "agents",
      agents: one(CHECK),
    }),
  },
  {
    title: "בודק שני רק לעבודה רגישה",
    note: "קודם נשאלת שאלה: האם השתנה משהו שקשור לכסף, להרשאות או למחיקה. רק אם כן, בודק אחד קורא את העבודה והסוכן מתקן",
    rule: () => ({
      name: "בודק לעבודה רגישה",
      scope: EVERY,
      outcomes: ENDED,
      when: { changedFiles: true },
      judge: {
        question:
          "האם בעבודה הזאת השתנה משהו שקשור לתשלומים, להרשאות, לסיסמאות או למחיקה של נתונים?",
        confidence: 0.7,
      },
      action: "agents",
      agents: one(FIX),
      delivery: "wake",
      wakeMessage: "בודק נוסף קרא את העבודה. לתקן את מה שחשוב, ולכתוב מה לא תוקן ולמה.",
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
        outcomes: ENDED,
        action: "agents",
        agents: { prompt: FIX, reviewers: [...models, {}, {}, {}].slice(0, 3) },
        delivery: "wake",
      };
    },
  },
  {
    title: "בדיקות אחרי כל תשובה",
    note: "בפרויקט אחד: סקריפט של הפרויקט רץ כשהשתנו קבצים. הסוכן ממשיך לעבוד רק אם הסקריפט נכשל",
    rule: (see) => ({
      name: "בדיקות",
      scope: inOne(see),
      outcomes: ENDED,
      when: { changedFiles: true },
      action: "script",
      script: { scriptId: "" },
      delivery: "wake",
      wakeOn: "failed",
      wakeMessage: "הבדיקות נכשלו. למטה יש מה שהן הדפיסו. לתקן ולבדוק שוב.",
    }),
  },
  {
    title: "בדיקות, ואז מישהו שמוצא למה נכשלו",
    note: "בפרויקט אחד: קודם רץ סקריפט. רק אם הוא נכשל, בודק אחד מחפש את הסיבה והסוכן מקבל אותה",
    rule: (see) => ({
      name: "בדיקות וסיבה",
      scope: inOne(see),
      outcomes: ENDED,
      when: { changedFiles: true },
      action: "script",
      script: { scriptId: "" },
      next: [{ action: "agents", agents: one(BROKE), after: "failed" }],
      delivery: "wake",
    }),
  },
  {
    title: "מנוע ההחלטות אחרי כל תשובה",
    note: "כשסוכן מסיים, המנוע בוחר אם להמשיך, לבקש לשלב או להתריע לך בטלפון וב־T3 Code",
    rule: (see) => ({
      name: "מנוע ההחלטות",
      scope: inOne(see),
      outcomes: ENDED,
      action: "decision",
      decision: { confidence: 0.8 },
    }),
  },
  {
    title: "מה השתבש",
    note: "כשסוכן נכשל או נעצר באמצע, בודק אחד מסביר מה קרה. בשיחה מופיע קישור להסבר",
    rule: () => ({
      name: "מה השתבש",
      scope: EVERY,
      outcomes: ["interrupted", "failed"],
      action: "agents",
      agents: one(WHY),
    }),
  },
  {
    title: "סוכן אחר ממשיך כשנגמרת המכסה",
    note: "שיחה חדשה באותה תיקייה מסיימת את העבודה. צריך לבחור לה מודל של ספק אחר",
    rule: () => ({
      name: "ממשיך אחרי המכסה",
      on: "limit_reached",
      scope: EVERY,
      outcomes: ENDED,
      action: "agents",
      agents: one(GO_ON),
    }),
  },
  {
    title: "סקריפט אחרי מיזוג",
    note: "בפרויקט אחד: כשה־PR של השיחה מוזג, רץ סקריפט של הפרויקט, למשל פרסום",
    rule: (see) => ({
      name: "אחרי מיזוג",
      on: "pull_request_merged",
      scope: inOne(see),
      outcomes: ENDED,
      action: "script",
      script: { scriptId: "" },
    }),
  },
  {
    title: "כלל לשיחה אחת",
    note: "בודק שני רק לשיחה שבוחרים",
    rule: () => ({
      name: "בודק לשיחה אחת",
      scope: { type: "thread", threadId: "" },
      outcomes: ENDED,
      action: "agents",
      agents: one(CHECK),
    }),
  },
  {
    title: "כלל ריק",
    note: "מתחילים מכרטיס של כלל, ומחברים אליו פעולה",
    rule: () => EMPTY,
  },
];
const EMPTY = { name: NEW_NAME, scope: EVERY, outcomes: ENDED, action: "off" } as const;
/** A rule with nothing in it yet, on one moment. */
export const emptyOn = (on: Moment): Ready => ({
  title: NEW_NAME,
  note: "",
  rule: () => ({ ...EMPTY, on }),
});
/** The canvas with one more rule, and the card of that rule. */
export function withRule(graph: Graph, ready: Ready, see: See, scope?: Rule["scope"]) {
  const rules = [ready.rule(see)].flat().map((rule): Rule => ({
      on: "run_settled",
      ...rule,
      ...(scope && { scope }),
      id: `rule-${freshId()}${freshId()}`,
      enabled: true,
    })),
    added = drawRules(rules),
    right = Math.max(0, ...graph.nodes.map((n) => n.x)) + COLUMN;
  for (const n of added.nodes) n.x += right - COLUMN;
  return {
    graph: { nodes: [...graph.nodes, ...added.nodes], wires: [...graph.wires, ...added.wires] },
    card: `rule:${rules[0]!.id}`,
  };
}

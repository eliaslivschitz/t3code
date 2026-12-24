import { equalJson } from "@t3tools/client-runtime/studio/changes";
import type { Json } from "@t3tools/client-runtime/studio/protocol";
import { tidy, type BoardNode, type Graph, type Params, type Value, type Wire } from "../board.ts";
import type { Note, Values } from "../pipe.ts";
import type { Chosen } from "../see.ts";
import { CHECKS, GO, isCheck, isTrigger, MESSAGE, WORK } from "./tasks-cards.ts";
import {
  ALL_DAYS,
  DAYS,
  momentOf,
  unitOf,
  wallOf,
  type Condition,
  type Schedule,
} from "./tasks-when.ts";

type Folder =
  | { readonly type: "root"; readonly branch?: string }
  | { readonly type: "existing_worktree"; readonly worktreePath: string; readonly branch?: string }
  | {
      readonly type: "worktree";
      readonly baseRef: string;
      readonly branch?: string;
      readonly startFromOrigin?: boolean;
      readonly repositories?: readonly { readonly path: string }[];
    };
interface AfterRun {
  readonly succeeded: string;
  readonly snoozeHours: number;
  readonly failed: string;
}
/** One task, field by field. All of them are empty in one that nobody saved yet. */
export interface Saved {
  readonly title: string | null;
  readonly prompt: string | null;
  readonly enabled: boolean | null;
  readonly schedule: Schedule | null;
  readonly gateScript: string | null;
  readonly gateTimeoutSeconds: number | null;
  readonly afterRun: AfterRun | null;
  readonly projectId: string | null;
  readonly threadId: string | null;
  readonly threadMode: string | null;
  readonly sendMode: string | null;
  readonly modelSelection: Chosen | null;
  readonly runtimeMode: string | null;
  readonly interactionMode: string | null;
  readonly workspaceStrategy: Folder | null;
  /** Read only: the zone in which that computer reads hours. */
  readonly zone: string | null;
}
const FIELDS = [
  "title",
  "prompt",
  "enabled",
  "schedule",
  "gateScript",
  "gateTimeoutSeconds",
  "afterRun",
  "projectId",
  "threadId",
  "threadMode",
  "sendMode",
  "modelSelection",
  "runtimeMode",
  "interactionMode",
  "workspaceStrategy",
] as const satisfies readonly Exclude<keyof Saved, "zone">[];
const at = (id: string, field: (typeof FIELDS)[number]) => `task.${id}.${field}`;
export const pathsOf = (id: string) => [...FIELDS.map((f) => at(id, f)), "zone"],
  savedIn = (values: Values, id: string) =>
    ({
      ...Object.fromEntries(FIELDS.map((f) => [f, values[at(id, f)] ?? null])),
      zone: values.zone ?? null,
    }) as unknown as Saved,
  valuesOf = (saved: Saved, id: string): Values => ({
    ...Object.fromEntries(FIELDS.map((f) => [at(id, f), saved[f] as Json])),
    zone: saved.zone,
  });
const EMPTY = savedIn({}, "");
export const without = (values: Values, id: string) =>
  valuesOf({ ...EMPTY, zone: savedIn(values, id).zone }, id);

const same = (a: unknown, b: unknown) => equalJson(a as Json, b as Json),
  words = (value: Value) => String(value ?? "").trim();

type Webhook = Extract<Schedule, { readonly type: "webhook" }>;
const limitsCard = ({ maxPerMinute = 60, maxWaiting = 20 }: Partial<Webhook>) => ({
  minute: maxPerMinute,
  waiting: maxWaiting,
});
type Card = readonly [type: string, params: Record<string, Value>];
function triggerCard({ schedule, enabled, zone }: Saved): Card | undefined {
  const on = enabled === true;
  switch (schedule?.type) {
    case "interval": {
      const unit = unitOf(schedule.everyMs);
      return ["every", { on, count: schedule.everyMs / Number(unit), unit }];
    }
    case "fixed_time": {
      const chosen = new Set(schedule.weekdays?.map(String));
      return [
        "at",
        {
          on,
          time: schedule.timeOfDay.padStart(5, "0"),
          days: chosen.size ? ALL_DAYS.filter((d) => chosen.has(d)) : ALL_DAYS,
          late: schedule.graceMinutes ?? 10,
        },
      ];
    }
    case "once":
      return ["once", { on, wall: wallOf(schedule.runAt, zone) }];
    case "webhook":
      return ["request", { on, ...limitsCard(schedule) }];
    default:
      return undefined;
  }
}
/** What the card of a condition shows. */
const conditionCard = ({ path, op, value = "" }: Condition) => {
    const dot = path.indexOf(".");
    return {
      place: dot < 0 ? path : path.slice(0, dot),
      name: dot < 0 ? "" : path.slice(dot + 1),
      op,
      value: typeof value === "string" ? value : value.join(", "),
    };
  },
  sameCard = (dedupe: Webhook["dedupe"]) => ({
    replay: dedupe?.replayKey ?? "",
    days: dedupe?.replayDays ?? 7,
    merge: dedupe?.coalesceKey ?? "",
    window: dedupe?.coalesceWindowSeconds ?? 120,
  });
function checkCards({ schedule, gateScript, gateTimeoutSeconds }: Saved): readonly Card[] {
  if (schedule?.type !== "webhook")
    return gateScript ? [["gate", { script: gateScript, seconds: gateTimeoutSeconds ?? 60 }]] : [];
  const { maxDeliveryAgeMinutes = null, filters = [], dedupe } = schedule;
  return [
    ["signed", { age: maxDeliveryAgeMinutes }],
    // The condition itself goes along, so that one nobody touches is saved as it was.
    ...filters.map((f): Card => ["if", { ...conditionCard(f), saved: f as unknown as Value }]),
    ...(dedupe?.replayKey || dedupe?.coalesceKey ? [["same", sameCard(dedupe)] as Card] : []),
  ];
}
const chatCard = (s: Saved) => ({
    project: s.projectId ?? "",
    mode: s.threadMode ?? "new_thread",
    thread: s.threadId ?? "",
    busy: s.sendMode ?? "queue",
  }),
  folderCard = (f: Folder | null) => ({
    folder: f?.type ?? "worktree",
    path: f?.type === "existing_worktree" ? f.worktreePath : "",
    branch: f?.type === "worktree" ? f.baseRef : "main",
    fresh: f?.type === "worktree" ? f.startFromOrigin === true : true,
  }),
  doneCard = ({ afterRun }: Saved) => ({
    good: afterRun?.succeeded ?? "nothing",
    hours: afterRun?.snoozeHours ?? 12,
    bad: afterRun?.failed ?? "nothing",
  }),
  agentCard = (s: Saved) => ({
    model: s.modelSelection as unknown as Value,
    named: s.modelSelection !== null,
    rights: s.runtimeMode ?? "full-access",
    plan: s.interactionMode === "plan",
    ...folderCard(s.workspaceStrategy),
  });
/** Whether the cards still say what they would say about the saved task. */
const says = (params: Params, card: Readonly<Record<string, Value>>) =>
  Object.entries(card).every(([key, value]) => same(params[key] ?? null, value ?? null));

/** What the saved folder settings hold beyond the fields of the card. It stays as it is. */
export function hidden({ workspaceStrategy: f }: Saved) {
  const more = f?.type === "worktree" ? (f.repositories?.length ?? 0) : 0;
  return [
    ...(f?.branch ? [`הענף ${f.branch}`] : []),
    ...(more ? [more === 1 ? "עוד מאגר קוד אחד" : `עוד ${more} מאגרי קוד`] : []),
  ];
}
/** A chat that is already there works with its own model, permissions and folder. */
export const isBound = ({ mode, thread }: Params) => mode !== "new_thread" && Boolean(thread);

const wire = (from: BoardNode, to: BoardNode, kind: string): Wire => ({
  from: from.id,
  out: kind,
  to: to.id,
  in: kind,
});
/** The checks in the order of their wires, and any loose one after them. */
function chainOf({ nodes, wires }: Graph) {
  const checks = new Map(nodes.filter(isCheck).map((n) => [n.id, n])),
    next = new Map<string, string>(),
    led = new Set<string>(),
    leads = (from: string, to: string) => {
      for (let id: string | undefined = from; id !== undefined; id = next.get(id))
        if (id === to) return true;
      return false;
    };
  // A draft that comes back also gets the wires of what is saved. Its own come first, and win.
  for (const { from, to } of wires)
    if (checks.has(from) && checks.has(to) && !next.has(from) && !led.has(to) && !leads(to, from)) {
      next.set(from, to);
      led.add(to);
    }
  return [...checks.keys()]
    .filter((id) => !led.has(id))
    .flatMap((first) => {
      const found: BoardNode[] = [];
      for (let id: string | undefined = first; id !== undefined; id = next.get(id))
        found.push(checks.get(id)!);
      return found;
    });
}
export const conditions = (graph: Graph) => chainOf(graph).filter((n) => n.type === "if");
const rank = (n: BoardNode) => (CHECKS as readonly string[]).indexOf(n.type);
/** A few letters that stand for a longer text. */
const short = (text: string) =>
  [...text].reduce((sum, c) => (Math.imul(sum, 31) + c.codePointAt(0)!) >>> 0, 7).toString(36);
/**
 * The ids of saved checks. A condition goes by what it says, because another one takes its place
 * when it is deleted, and would get the cards that hang on it.
 */
function idsOf(checks: readonly { readonly type: string; readonly params: Params }[]) {
  const seen = new Map<string, number>();
  return checks.map(({ type, params }) => {
    if (type !== "if") return type;
    const { path, op, value = "" } = conditionOf(params),
      id = `if-${short(JSON.stringify([path, op, value]))}`,
      again = seen.get(id) ?? 0;
    seen.set(id, again + 1);
    return again ? `${id}-${again}` : id;
  });
}
/** The ids that `draw` gives to the checks once they are saved. A new one has another id. */
export function savedIds(graph: Graph): ReadonlyMap<string, string> {
  const checks = chainOf(graph).toSorted((a, b) => rank(a) - rank(b)),
    ids = idsOf(checks);
  return new Map(checks.map((n, i) => [n.id, ids[i]!]));
}

/**
 * The canvas is one line, so its wires follow from its cards: what starts the task, the checks in
 * the order in which the server makes them, and what happens then.
 */
export function arrange(graph: Graph) {
  const trigger = graph.nodes.find(isTrigger),
    request = trigger?.type === "request",
    one = (type: string) => graph.nodes.find((n) => n.type === type);
  if (trigger) {
    graph.nodes = graph.nodes.filter(
      (n) => (!isTrigger(n) || n === trigger) && (!isCheck(n) || (n.type === "gate") !== request),
    );
    if (request && !one("signed"))
      graph.nodes.push({ id: "signed", type: "signed", x: trigger.x, y: 0, params: { age: null } });
  }
  const [what, chat, agent, done] = [one("what")!, one("chat")!, one("agent")!, one("done")!],
    way = [
      ...(trigger ? [trigger] : []),
      ...chainOf(graph).toSorted((a, b) => rank(a) - rank(b)),
      what,
    ],
    wires = [
      ...way.slice(1).map((n, i) => wire(way[i]!, n, GO)),
      wire(what, chat, MESSAGE),
      wire(chat, agent, WORK),
      wire(agent, done, WORK),
    ],
    text = (list: readonly Wire[]) =>
      list
        .map((w) => `${w.from}>${w.to}`)
        .toSorted()
        .join();
  if (agent.params.bound !== isBound(chat.params))
    agent.params = { ...agent.params, bound: isBound(chat.params) };
  if (text(wires) === text(graph.wires)) return;
  graph.wires = wires;
  tidy(
    graph,
    () => 118,
    () => true,
  );
}
export function draw(saved: Saved): Graph {
  const card = ([type, params]: Card, id = type): BoardNode => ({ id, type, x: 0, y: 0, params }),
    trigger = triggerCard(saved),
    checks = checkCards(saved),
    ids = idsOf(checks.map(([type, params]) => ({ type, params }))),
    way = [...(trigger ? [card(trigger)] : []), ...checks.map((c, i) => card(c, ids[i]))],
    graph: Graph = {
      nodes: [
        ...way,
        card(["what", { title: saved.title ?? "", prompt: saved.prompt ?? "" }]),
        card(["chat", chatCard(saved)]),
        card(["agent", agentCard(saved)]),
        card(["done", doneCard(saved)]),
      ],
      wires: way.slice(1).map((n, i) => wire(way[i]!, n, GO)),
    };
  arrange(graph);
  return graph;
}

/** The condition of a card: the saved one for as long as the card says the same. */
export function conditionOf({ saved, place, name, op, value }: Params): Condition {
  const was = saved as unknown as Condition | undefined;
  if (was && says({ place, name, op, value }, conditionCard(was))) return was;
  const path = words(name) ? `${String(place)}.${words(name)}` : String(place);
  if (op === "exists") return { path, op };
  if (op !== "in") return { path, op: String(op), value: String(value ?? "") };
  return {
    path,
    op,
    value: words(value)
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean),
  };
}
/** The server's own rules for the path of a condition, and for what tells requests apart. */
const PATH = /^(body|headers|query)(\.\s*[^.\s][^.]*)*$/,
  isKey = (text: string) => {
    const names = [...text.matchAll(/\{\{([^{}]*)\}\}/g)].map(([, name]) => name!.trim());
    return (
      names.length > 0 &&
      names.every((name) => name === "request" || PATH.test(name)) &&
      !/\{\{|\}\}/.test(text.replaceAll(/\{\{[^{}]*\}\}/g, ""))
    );
  };

/** A number that says nothing for as long as it is the usual one, which any server already does. */
const unusual = (
  key: string,
  now: Value | undefined,
  usual: number,
  was: object | null | undefined,
) => (Number(now) === usual && !(was && key in was) ? {} : { [key]: Number(now) });

/** When it runs, as the cards say now, with what still has to be fixed there. */
function readSchedule(graph: Graph, trigger: BoardNode, base: Saved, wrong: Note[]) {
  const { id, type, params: p } = trigger,
    fix = (text: string, node = id) => void wrong.push({ text, node }),
    was = triggerCard(base),
    // The switch is a setting of its own.
    kept = was?.[0] === type && says({ ...p, on: was[1].on }, was[1]) ? base.schedule : undefined;
  switch (type) {
    case "every": {
      const everyMs = Math.round(Number(p.count) * Number(p.unit));
      return kept ?? { type: "interval" as const, everyMs };
    }
    case "at": {
      const days = p.days as readonly string[];
      if (kept) return kept;
      if (!days.length) fix("צריך לבחור לפחות יום אחד");
      if (!words(p.time)) fix("צריך לבחור שעה");
      return {
        type: "fixed_time" as const,
        timeOfDay: words(p.time),
        ...(days.length === DAYS.length ? {} : { weekdays: days.map(Number) }),
        ...unusual("graceMinutes", p.late, 10, base.schedule),
      };
    }
    case "once": {
      const runAt = momentOf(words(p.wall), base.zone),
        now = kept ?? { type: "once" as const, runAt: runAt ?? "" };
      if (runAt === undefined) fix("צריך לבחור מתי");
      // The server refuses a time that passed, unless nothing here changed.
      else if (p.on === true && !(kept && base.enabled) && Date.parse(runAt) <= Date.now())
        fix("המועד כבר עבר. צריך לבחור מועד חדש");
      return now;
    }
    default:
      return readRequest(graph, p, base, wrong);
  }
}
function readRequest(graph: Graph, limits: Params, base: Saved, wrong: Note[]): Schedule {
  const was = base.schedule?.type === "webhook" ? base.schedule : undefined,
    card = (type: string) => graph.nodes.find((n) => n.type === type)?.params,
    cards = conditions(graph),
    filters = cards.map((n) => conditionOf(n.params)),
    age = (card("signed")?.age ?? null) as number | null,
    once = card("same"),
    [replayKey, coalesceKey] = [words(once?.replay), words(once?.merge)],
    fix = (text: string, node: string) => void wrong.push({ text, node }),
    old = same(filters, was?.filters ?? []);
  if (!old)
    cards.forEach((n, i) => {
      const { path, op, value } = filters[i]!;
      if (path !== "body" && !path.includes(".") && op !== "exists")
        fix("צריך לכתוב את שם השדה", n.id);
      else if (!PATH.test(path)) fix("בשם של שדה יש נקודה אחת בין חלק לחלק", n.id);
      else if (op !== "exists" && !value?.length && filters[i] !== n.params.saved)
        fix("צריך לכתוב ערך", n.id);
      else if (i === 16) fix("אפשר עד 16 תנאים", n.id);
    });
  let dedupe = was?.dedupe;
  if (once && !says(once, sameCard(dedupe))) {
    if (!replayKey && !coalesceKey)
      fix("צריך לכתוב לפי מה מזהים כפילות, או למחוק את הכרטיס", "same");
    for (const key of [replayKey, coalesceKey])
      if (key && !isKey(key)) fix("שדה מהבקשה כותבים כך: {{body.id}}", "same");
    dedupe = {
      ...(replayKey ? { replayKey, ...unusual("replayDays", once.days, 7, was?.dedupe) } : {}),
      ...(coalesceKey ? { coalesceKey, coalesceWindowSeconds: Number(once.window) } : {}),
    };
  } else if (!once && (dedupe?.replayKey || dedupe?.coalesceKey)) dedupe = undefined;
  return {
    type: "webhook",
    signed: was?.signed ?? false,
    ...(age === null && was?.maxDeliveryAgeMinutes === undefined
      ? {}
      : { maxDeliveryAgeMinutes: age }),
    ...unusual("maxPerMinute", limits.minute, 60, was),
    ...unusual("maxWaiting", limits.waiting, 20, was),
    ...(dedupe ? { dedupe } : {}),
    ...(old && !was?.filters ? {} : { filters }),
  };
}

/** The task as the cards say it now. What nobody touched stays exactly as it was saved. */
export function read(graph: Graph, base: Saved): { now: Saved; problems: readonly Note[] } {
  const problems: Note[] = [],
    fix = (text: string, node: string) => void problems.push({ text, node }),
    card = (type: string) => graph.nodes.find((n) => n.type === type)!.params,
    trigger = graph.nodes.find(isTrigger),
    fresh = base.title === null,
    text = (value: Value, was: string | null) => (value === was ? was : words(value)),
    [what, chat, agent, done] = [card("what"), card("chat"), card("agent"), card("done")],
    gate = graph.nodes.find((n) => n.type === "gate"),
    bound = isBound(chat),
    schedule = trigger ? readSchedule(graph, trigger, base, problems) : base.schedule,
    title = text(what.title, base.title),
    prompt = text(what.prompt, base.prompt);
  if (!trigger) fix("חסר מתי המשימה רצה", "what");
  if (gate && !words(gate.params.script)) fix("צריך לכתוב פקודה, או למחוק את הכרטיס", "gate");
  if (!title) fix("צריך לתת שם למשימה", "what");
  if (!prompt) fix("צריך לכתוב מה לשלוח", "what");
  if (!chat.project) fix("צריך לבחור פרויקט", "chat");
  if (!bound && agent.folder === "worktree" && !words(agent.branch))
    fix("צריך לכתוב מאיזה ענף מתחילים, כמו main", "agent");
  if (!bound && agent.folder === "existing_worktree" && !words(agent.path))
    fix("צריך לכתוב באיזו תיקייה לעבוד", "agent");
  const to = says(chat, chatCard(base)) && !fresh,
    now: Saved = {
      ...base,
      title,
      prompt,
      enabled: trigger ? trigger.params.on === true : base.enabled,
      schedule,
      // A request never runs the command, so it waits for the day that a clock starts the task.
      gateScript:
        !trigger || trigger.type === "request"
          ? base.gateScript
          : gate
            ? text(gate.params.script, base.gateScript)
            : null,
      ...(gate && gate.params.seconds !== (base.gateTimeoutSeconds ?? 60)
        ? { gateTimeoutSeconds: Number(gate.params.seconds) }
        : {}),
      ...(says(done, doneCard(base))
        ? {}
        : {
            afterRun: {
              succeeded: String(done.good),
              snoozeHours: Number(done.hours),
              failed: String(done.bad),
            },
          }),
      ...(to
        ? {}
        : {
            projectId: String(chat.project),
            threadId: bound ? String(chat.thread) : null,
            threadMode: String(chat.mode),
            sendMode: String(chat.busy),
          }),
      // What the chat decides is not on the card then, and stays as it was.
      ...(bound && !fresh ? {} : readAgent(agent, base, chat.project === base.projectId)),
    };
  // A task from before this rule still runs. The server refuses it as soon as it is saved again.
  if (
    now.schedule?.type === "interval" &&
    now.schedule.everyMs < 60_000 &&
    !same({ ...now, enabled: base.enabled }, base)
  )
    fix("הזמן הקצר ביותר הוא דקה אחת", trigger!.id);
  return { now, problems };
}
function readAgent(p: Params, base: Saved, stays: boolean) {
  // The branch and the other folders of the saved task are those of its project.
  const was = stays ? base.workspaceStrategy : null,
    kind = <T extends Folder["type"]>(type: T) =>
      (was?.type === type ? was : { type }) as { readonly type: T };
  return {
    modelSelection: p.model as unknown as Chosen | null,
    runtimeMode: String(p.rights),
    interactionMode: p.plan === true ? "plan" : "default",
    workspaceStrategy:
      was && says(p, folderCard(was))
        ? was
        : p.folder === "root"
          ? kind("root")
          : p.folder === "existing_worktree"
            ? // A branch belongs to the folder it was saved with.
              { type: "existing_worktree" as const, worktreePath: words(p.path) }
            : {
                ...kind("worktree"),
                baseRef: words(p.branch),
                startFromOrigin: p.fresh === true,
              },
  };
}

import type { See } from "../see.ts";
import { count } from "../dom.ts";
import { equalJson } from "@t3tools/client-runtime/studio/changes";
import type { Json } from "@t3tools/client-runtime/studio/protocol";
import { COLUMN, freshId, type BoardNode, type Graph, type Value, type Wire } from "../board.ts";
import type { Values } from "../pipe.ts";

/** The canvas of the list that every project without its own follows. */
export const ALL = "all";
export const isAll = (doc: string) => doc === ALL || doc === "";
const GENERAL = "general",
  SHORTCUTS = "shortcuts",
  ownPath = (doc: string) => `project.${doc}.actions`,
  titlePath = (doc: string) => `project.${doc}.title`;
export const pathsOf = (doc: string) => [
  GENERAL,
  SHORTCUTS,
  ...(isAll(doc) ? [] : [ownPath(doc), titlePath(doc)]),
];
/** False for a project that is gone from that computer. */
export const isThere = (values: Values, doc: string) =>
  doc !== "" && (isAll(doc) || values[titlePath(doc)] !== null);

/** One action the way the settings keep it. */
interface Action {
  readonly id: string;
  readonly name: string;
  readonly command: string;
  readonly icon: string;
  readonly runOnWorktreeCreate: boolean;
  readonly runOnSettle?: boolean;
  readonly stopOnSettle?: boolean;
  /** `false` makes the agent wait until it is done. */
  readonly async?: boolean;
  readonly previewUrl?: string;
  readonly autoOpenPreview?: boolean;
}
type Shortcuts = readonly { readonly id: string; readonly keys: string }[];
const actionsAt = (values: Values, path: string) =>
  (values[path] ?? null) as unknown as readonly Action[] | null;
/** The actions that a canvas shows, and whether they are the project's own. */
export function shownIn(values: Values) {
  const path = Object.keys(values).find((p) => p.startsWith("project.") && p.endsWith(".actions")),
    own = path === undefined ? null : actionsAt(values, path);
  return { own: own !== null, actions: own ?? actionsAt(values, GENERAL) ?? [] };
}

export const LIST = "list",
  ACTION = "action",
  /** Where the wire of a moment goes into the action that it starts. */
  ALONE = "alone",
  /** The two moments that start an action by themselves. Its switches have the same names. */
  SETUP = "setup",
  SETTLED = "settled",
  MOMENTS = [SETUP, SETTLED] as const;
export const isAction = (node: BoardNode) => node.type === ACTION;

const BLANK: Action = {
  id: "",
  name: "",
  command: "",
  icon: "play",
  runOnWorktreeCreate: false,
};
/** What the card of an action shows for it. */
const faceOf = (action: Action, shortcuts: Shortcuts | null): Record<string, Value> => ({
  id: action.id,
  name: action.name,
  command: action.command,
  icon: action.icon,
  [SETUP]: action.runOnWorktreeCreate,
  wait: action.async === false,
  [SETTLED]: action.runOnSettle === true,
  stop: action.stopOnSettle === true,
  preview: action.previewUrl ?? "",
  open: action.autoOpenPreview === true,
  keys: shortcuts?.find((s) => s.id === action.id)?.keys ?? "",
});

const next = (from: string, to: string): Wire => ({ from, out: "next", to, in: "in" }),
  inLine = (ids: readonly string[]) => ids.map((id, i) => next(i ? ids[i - 1]! : LIST, id));
/** The actions in the order of the list. One that is not connected yet comes last. */
export function chain({ nodes, wires }: Graph) {
  const out: BoardNode[] = [],
    follow = (from: string) => {
      const to = wires.find((w) => w.from === from && w.out === "next")?.to,
        node = nodes.find((n) => n.id === to && isAction(n));
      if (!node || out.includes(node)) return;
      out.push(node);
      follow(node.id);
    };
  follow(LIST);
  for (;;) {
    const left = nodes.filter((n) => isAction(n) && !out.includes(n)),
      head = left.find(
        (n) => !wires.some((w) => w.to === n.id && left.some((o) => o.id === w.from)),
      );
    if (!head) return out;
    out.push(head);
    follow(head.id);
  }
}

/** The list as the cards say it. What nobody touched stays exactly as it was saved. */
function read(cards: readonly BoardNode[], saved: readonly Action[]): Json {
  return cards.map(({ params: p }) => {
    const was = saved.find((action) => action.id === p.id),
      face = faceOf(was ?? BLANK, null),
      row: Record<string, Json> = { ...(was ?? BLANK), id: String(p.id) },
      changed = (key: string) => !equalJson((p[key] ?? null) as Json, face[key] as Json),
      put = (key: string, value: Json | undefined) => {
        if (value === undefined) delete row[key];
        else row[key] = value;
      },
      text = (key: string) => String(p[key] ?? "").trim();
    for (const key of ["name", "command", "icon"]) if (changed(key)) row[key] = text(key);
    if (changed(SETUP)) row.runOnWorktreeCreate = p[SETUP] === true;
    if (changed("wait")) put("async", p.wait === true ? false : undefined);
    if (changed(SETTLED)) put("runOnSettle", p[SETTLED] === true || undefined);
    if (changed("stop")) put("stopOnSettle", p.stop === true || undefined);
    if (changed("preview")) put("previewUrl", text("preview") || undefined);
    if (changed("open") || (changed("preview") && !row.previewUrl))
      put("autoOpenPreview", (row.previewUrl !== undefined && p.open === true) || undefined);
    return row;
  });
}
function readShortcuts(cards: readonly BoardNode[], saved: Shortcuts): Json {
  let all = saved;
  for (const { params } of cards) {
    const id = String(params.id),
      keys = String(params.keys ?? "")
        .trim()
        .toLowerCase(),
      was = all.find((s) => s.id === id)?.keys ?? "";
    if (keys === was) continue;
    if (!keys) all = all.filter((s) => s.id !== id);
    else if (was) all = all.map((s) => (s.id === id ? { id, keys } : s));
    else all = [...all, { id, keys }];
  }
  return all as unknown as Json;
}
export function readFrom(graph: Graph, base: Values, doc: string): Values {
  const cards = chain(graph),
    general = actionsAt(base, GENERAL) ?? [],
    shortcuts = (base[SHORTCUTS] ?? null) as Shortcuts | null,
    values: Record<string, Json> = { ...base };
  if (shortcuts) values[SHORTCUTS] = readShortcuts(cards, shortcuts);
  if (isAll(doc)) {
    const rows = read(cards, general);
    if (!equalJson(rows, general as unknown as Json)) values[GENERAL] = rows;
  } else if (isThere(base, doc))
    values[ownPath(doc)] =
      graph.nodes.find((n) => n.id === LIST)?.params.use === "own"
        ? read(cards, [...(actionsAt(base, ownPath(doc)) ?? []), ...general])
        : null;
  return values;
}

/**
 * Cards for a list. They come in the opposite order, so that only the wires say the real one and the
 * page can tell that it changed.
 */
function cardsOf(actions: readonly Action[], shortcuts: Shortcuts | null): Graph {
  const nodes = actions.map((action, i): BoardNode => {
    const again = actions.findIndex((o) => o.id === action.id) < i;
    return {
      id: `${ACTION}:${action.id}${again ? `:${i}` : ""}`,
      type: ACTION,
      x: 0,
      y: 0,
      params: faceOf(action, shortcuts),
    };
  });
  return {
    nodes: nodes.toReversed(),
    wires: inLine(nodes.map((n) => n.id)),
  };
}
/** The ids that `cardsOf` gives to these cards once they are saved. A new card has another one. */
export const savedIds = ({ nodes }: Graph): ReadonlyMap<string, string> =>
  new Map(nodes.filter(isAction).map((n) => [n.id, `${ACTION}:${String(n.params.id)}`]));
export function draw(values: Values, doc: string): Graph {
  const general = actionsAt(values, GENERAL) ?? [],
    own = isAll(doc) ? null : actionsAt(values, ownPath(doc)),
    shortcuts = (values[SHORTCUTS] ?? null) as Shortcuts | null,
    fixed = (id: string, column: number, params: Record<string, Value> = {}): BoardNode => ({
      id,
      type: id,
      x: column * COLUMN,
      y: 0,
      params,
    }),
    { nodes, wires } = cardsOf(own ?? general, shortcuts),
    graph: Graph = {
      nodes: [
        fixed(LIST, 0, {
          here: !isAll(doc),
          use: own || isAll(doc) ? "own" : "general",
          general: general as unknown as Value,
          keyboard: shortcuts !== null,
        }),
        // One on each side, so the list stays in the middle of a phone when nothing runs by itself.
        fixed(SETUP, 1),
        fixed(SETTLED, -1),
        ...nodes,
      ],
      wires,
    };
  arrange(graph);
  return graph;
}

const change = (node: BoardNode | undefined, params: Record<string, Value>) => {
  if (node) node.params = { ...node.params, ...params };
};
/** A moment starts one action, so choosing one takes it from the others, like the settings page. */
const give = (graph: Graph, moment: string, to: Value) => {
  for (const n of graph.nodes) if (isAction(n)) change(n, { [moment]: n.params.id === to });
};
/** Runs after every edit: numbers new cards, and draws which action each moment starts. */
export function arrange(graph: Graph) {
  const list = graph.nodes.find((n) => n.id === LIST);
  if (!list) return;
  const cards = chain(graph),
    { general, here, keyboard, use } = list.params;
  for (const n of cards)
    change(n, { id: n.params.id || `${ACTION}-${freshId()}`, keyboard: keyboard === true });
  // The switches did not change, so a wire that did is what somebody drew or cut.
  for (const moment of MOMENTS) {
    const was = graph.nodes.find((n) => n.id === moment)?.params.runs,
      wired = graph.wires.find((w) => w.from === moment)?.to,
      to = cards.find((n) => n.id === wired)?.params.id ?? "";
    if (was === (cards.find((n) => n.params[moment] === true)?.params.id ?? "") && was !== to)
      give(graph, moment, to || null);
  }
  // A change to a list that is followed makes it a list of its own.
  if (
    here === true &&
    use === "general" &&
    !equalJson(read(cards, general as unknown as readonly Action[]), general as Json)
  )
    change(list, { use: "own" });
  graph.wires = [
    ...inLine(cards.map((n) => n.id)),
    ...MOMENTS.flatMap((moment) => {
      const runs = cards.find((n) => n.params[moment] === true);
      change(
        graph.nodes.find((n) => n.id === moment),
        {
          runs: runs?.params.id ?? "",
          all: cards.map(({ params }) => [params.id, params.name]),
        },
      );
      return runs ? [{ from: moment, out: "runs", to: runs.id, in: ALONE }] : [];
    }),
  ];
}
export function settle(graph: Graph, node: BoardNode, key: string, base: Values = {}) {
  if (node.id === LIST && key === "use" && node.params.use === "general") {
    const { nodes, wires } = cardsOf(
      actionsAt(base, GENERAL) ?? [],
      (base[SHORTCUTS] ?? null) as Shortcuts | null,
    );
    graph.nodes = [...graph.nodes.filter((n) => !isAction(n)), ...nodes];
    graph.wires = wires;
  } else if (key === "runs") give(graph, node.id, node.params.runs || null);
  else if (isAction(node) && MOMENTS.some((m) => m === key) && node.params[key] === true)
    give(graph, key, node.params.id);
}

export const some = (n: number) =>
    n === 1 ? "פעולה אחת" : n ? `${count(n)} פעולות` : "אין פעולות",
  nameOf = ({ params }: BoardNode) => String(params.name || "").trim() || "פעולה בלי שם";

/** The projects of all computers, and how many actions each has in a list of its own. */
export function rowsOf(see: See) {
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

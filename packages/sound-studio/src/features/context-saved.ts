import type { See } from "../see.ts";
import type { Json, StudioToolUse } from "@t3tools/client-runtime/studio/protocol";
import { bind, readFrom, shownOn } from "../bind.ts";
import { COLUMN, type BoardNode, type Graph, type Params, type Wire } from "../board.ts";
import type { Values } from "../pipe.ts";

/** The canvas of what every project gets. Every other one is about the project with that id. */
export const ALL = "all";
export const MEMORY = "enableContinuityMemory",
  OWN = "agentInstructions.own",
  LINK = "agentInstructions.linkPullRequests";
const GENERAL = ["servers", "skills.on", "skills.off", "agents.off", "gortex"] as const,
  OF_PROJECT = ["servers", "skills.on", "skills.off"] as const,
  at = (doc: string, part: (typeof OF_PROJECT)[number]) => `project.${doc}.${part}`;
export const isAll = (doc: string) => doc === ALL || doc === "";
/** What a project follows is there too, so its canvas can say what the choice of its own changes. */
export const pathsOf = (doc: string) => [
  ...GENERAL,
  ...(isAll(doc) ? [] : OF_PROJECT.map((part) => at(doc, part))),
];
/** False for a project that is gone from that computer. */
export const isThere = (values: Values, doc: string) =>
  doc !== "" && (isAll(doc) || values[at(doc, "servers")] !== null);

export type Mode = StudioToolUse["use"];
const MODES: readonly Mode[] = ["always", "on-demand", "off"];
const isMode = (value: unknown): value is Mode => MODES.some((mode) => mode === value);
/** Stands for no choice of its own, so the general one applies. */
export const LIKE = "like";
/** How agents get the server of a card, whoever chose it. */
export const modeOf = ({ use, general }: Params) =>
  (use === LIKE ? general : use) as Mode | undefined;

const SERVER = "server:";
const nodeOf = (server: string) => SERVER + server;
export const serverOf = (node: BoardNode) => node.id.slice(SERVER.length);
export const isServer = (node: BoardNode) => node.type === "server";
const usesAt = (values: Values, path: string) =>
  (values[path] ?? []) as unknown as readonly StudioToolUse[];
/** The choices of one project, by server. */
export const choicesOf = (values: Values, doc: string) => usesAt(values, at(doc, "servers"));

const sorted = (names: Json) =>
    ((names ?? []) as readonly string[]).toSorted((a, b) => a.localeCompare(b)),
  names = (node: string, field: string, path: string) => bind(node, field, path, sorted),
  bindsOf = (doc: string) => [
    bind(
      "rules",
      "own",
      OWN,
      (saved) => saved ?? "",
      (shown) => String(shown).trim(),
    ),
    bind("memory", "on", MEMORY, (saved) => saved === true),
    bind("ours", "link", LINK, (saved) => saved !== false),
    names("files", "off", "agents.off"),
    ...(isAll(doc)
      ? [
          bind("skills", "on", "skills.on", (saved) => saved === true),
          names("skills", "off", "skills.off"),
        ]
      : [
          bind("skillsHere", "on", "skills.on", (saved) => saved === true),
          names("skillsHere", "off", at(doc, "skills.off")),
          names("skillsHere", "back", at(doc, "skills.on")),
        ]),
  ];

/** The three places where a server can stand, by the card that leads to them. */
const PLACES: Readonly<Record<Mode, string>> = {
  always: "always",
  "on-demand": "demand",
  off: "off",
};
/** The place that a card stands for. */
export const placeOf = (type: string) => MODES.find((mode) => PLACES[mode] === type);
/** Where servers go that are taken out of a place: one step further from the agent, or back. */
const ELSEWHERE: Readonly<Record<Mode, Mode>> = {
  always: "on-demand",
  "on-demand": "off",
  off: "on-demand",
};
const wire = (from: string, to: string): Wire => ({ from, out: "out", to, in: "in" }),
  /** The servers that stand in one place, in the order of the cards. */
  placed = ({ nodes }: Graph, mode: Mode) =>
    nodes.filter((n) => isServer(n) && modeOf(n.params) === mode),
  /** Moves a server. Where the general choice says the same, there is no need for one of its own. */
  move = (server: BoardNode, mode: Mode) => {
    if (modeOf(server.params) !== mode)
      server.params = { ...server.params, use: server.params.general === mode ? LIKE : mode };
  };
/** Follows a change of the list on one of the places. */
export function settle(graph: Graph, card: BoardNode, key: string) {
  const mode = key === "here" ? placeOf(card.type) : undefined;
  if (!mode) return;
  const here = card.params.here as readonly string[];
  for (const n of graph.nodes) {
    if (!isServer(n)) continue;
    if (here.includes(serverOf(n))) move(n, mode);
    else if (modeOf(n.params) === mode) move(n, ELSEWHERE[mode]);
  }
}
/**
 * Every server hangs in the line of its place, so a wire from another line moves it there, and one
 * that is cut turns it off. `stands` is where the wires had it: a server whose own choice changed
 * since then is not moved by the wire that it still has.
 */
export function arrange(graph: Graph) {
  const stood = new Map(graph.nodes.map((n) => [n.id, n.params.stands as Mode | undefined])),
    servers = graph.nodes.filter(isServer);
  for (const n of servers) {
    if (stood.get(n.id) !== modeOf(n.params)) continue;
    const from = graph.wires.find((w) => w.to === n.id)?.from,
      mode = from === undefined ? "off" : (stood.get(from) ?? placeOf(from));
    if (mode) move(n, mode);
  }
  for (const n of servers)
    if (n.params.stands !== modeOf(n.params)) n.params = { ...n.params, stands: modeOf(n.params) };
  const lines = MODES.flatMap((mode) => {
      const all = placed(graph, mode);
      return all.map((n, i) => wire(all[i - 1]?.id ?? PLACES[mode], n.id));
    }),
    known = servers.map(serverOf);
  for (const card of graph.nodes) {
    const mode = placeOf(card.type);
    if (mode) card.params = { ...card.params, known, here: placed(graph, mode).map(serverOf) };
  }
  graph.wires = [...line(graph), ...lines];
}
const line = ({ nodes }: Graph) => {
  const skills = nodes.some((n) => n.type === "skills") ? "skills" : "skillsHere";
  return [
    wire("rules", "memory"),
    wire("memory", skills),
    wire(skills, "ours"),
    wire("ours", "always"),
    wire("ours", "demand"),
    wire("ours", "files"),
  ];
};

/** Which cards there are, and their columns: reading begins on the right. */
const STEPS = {
  rules: 0,
  memory: 0,
  ours: 0,
  always: 1,
  demand: 0,
  files: -1,
  off: 0,
};
export function draw(values: Values, doc: string): Graph {
  const all = isAll(doc),
    binds = bindsOf(doc),
    general = usesAt(values, "servers"),
    choices = all ? [] : choicesOf(values, doc),
    node = (type: string, more: BoardNode["params"] = {}, id = type, column = 0): BoardNode => ({
      id,
      type,
      x: column * COLUMN,
      y: 0,
      params: { ...more, ...shownOn(binds, type, values) },
    }),
    servers = [
      ...general.map(({ id, use }) => {
        const own = choices.find((c) => c.id === id);
        // One that the project defines by itself has nothing general to follow.
        return own?.own ? own : all ? { id, use } : { id, use: own?.use ?? LIKE, general: use };
      }),
      ...choices.filter((c) => c.own && !general.some(({ id }) => id === c.id)),
    ].toSorted((a, b) => a.id.localeCompare(b.id)),
    graph: Graph = {
      nodes: [
        ...Object.entries(STEPS).map(([type, column]) =>
          node(
            type,
            type === "files" ? { known: sorted(values["agents.off"] ?? null) } : {},
            type,
            column,
          ),
        ),
        all
          ? node("skills")
          : node("skillsHere", { general: sorted(values["skills.off"] ?? null) }),
        ...servers.map(({ id, ...choice }) =>
          node("server", choice, nodeOf(id), STEPS[PLACES[modeOf(choice)!] as keyof typeof STEPS]),
        ),
      ],
      wires: [],
    };
  arrange(graph);
  return graph;
}

/** How agents get each server of a canvas, going by its settings alone. */
export function inUse(values: Values) {
  const end = ".servers",
    path = Object.keys(values).find((p) => p.startsWith("project.") && p.endsWith(end)),
    doc = path === undefined ? ALL : path.slice("project.".length, -end.length);
  return draw(values, doc)
    .nodes.filter(isServer)
    .map((n) => modeOf(n.params));
}

/** The choices that the cards show. Only a choice is read from them, never which servers there are. */
export function read(graph: Graph, base: Values, doc: string): Values {
  const next = readFrom(bindsOf(doc), graph, base),
    shown = (id: string) => graph.nodes.find((n) => n.id === nodeOf(id))?.params.use,
    change = (item: StudioToolUse): StudioToolUse => {
      const use = shown(item.id);
      return isMode(use) ? { ...item, use } : item;
    },
    general = usesAt(base, "servers");
  if (isAll(doc)) next.servers = general.map(change) as unknown as Json;
  else if (isThere(base, doc)) {
    const choices = choicesOf(base, doc),
      fresh = general.filter(({ id }) => !choices.some((c) => c.id === id) && isMode(shown(id)));
    next[at(doc, "servers")] = [
      ...choices.filter((c) => c.own || shown(c.id) !== LIKE),
      ...fresh,
    ].map(change) as unknown as Json;
  }
  return next;
}

export const RULES_LIMIT = 8000;
/** Agents that take the switches of the skills. The others load their own skills in any case. */
export const TAKES_SKILLS = ["claudeAgent", "codex", "opencode"],
  /** Agents that get the tools of T3 Code, and no other server from it. */
  ONLY_OURS = ["muse", "pi"],
  /** The memory of T3 Code keeps a copy in these two, whoever else uses them. */
  OF_MEMORY = ["honcho", "lobu"];
export const agentsOf = (see: See, fits: (driver: string) => boolean) => [
  ...new Set(see.providers.filter((p) => fits(p.driver)).map((p) => p.name)),
];

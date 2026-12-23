import type { Json, StudioToolUse } from "@t3tools/client-runtime/studio/protocol";
import { bind, readFrom, shownOn } from "../bind.ts";
import { COLUMN, type BoardNode, type Graph, type Params, type Wire } from "../board.ts";
import type { Values } from "../pipe.ts";

/** The canvas of what every project gets. Every other one is about the project with that id. */
export const ALL = "all";
export const MEMORY = "enableContinuityMemory";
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
  doc === ALL || (doc !== "" && values[at(doc, "servers")] !== null);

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
  bindsOf = (doc: string) =>
    isAll(doc)
      ? [
          bind("skills", "on", "skills.on", (saved) => saved === true),
          names("skills", "off", "skills.off"),
          names("files", "off", "agents.off"),
        ]
      : [
          names("skillsHere", "off", at(doc, "skills.off")),
          names("skillsHere", "back", at(doc, "skills.on")),
        ];

/** The three places where a server can stand, by the card that leads to them. */
const PLACES: Readonly<Record<Mode, string>> = {
  always: "always",
  "on-demand": "demand",
  off: "off",
};
/** So many servers next to each other are still readable on a phone. */
const ACROSS = 2;
const wire = (from: string, to: string): Wire => ({ from, out: "out", to, in: "in" });
/** The servers that stand in one place, in the order of the cards. */
const placed = ({ nodes }: Graph, mode: Mode) =>
  nodes.filter((n) => (isServer(n) || n.type === "gortex") && modeOf(n.params) === mode);
/** All wires follow from the choices. One between two servers says that they stand in one place. */
export function arrange(graph: Graph) {
  const lines = (mode: Mode) =>
      placed(graph, mode).map((n, i, all) =>
        wire(i < ACROSS ? PLACES[mode] : all[i - ACROSS]!.id, n.id),
      ),
    loaded = placed(graph, "always").slice(-ACROSS),
    skills = graph.nodes.some((n) => n.type === "skills") ? "skills" : "skillsHere";
  graph.wires = [
    wire("begin", "rules"),
    wire("rules", "memory"),
    wire("memory", skills),
    wire(skills, "ours"),
    wire("ours", "always"),
    wire("ours", "files"),
    ...lines("always"),
    ...(loaded.length ? loaded.map((n) => wire(n.id, "go")) : [wire("always", "go")]),
    wire("files", "go"),
    wire("go", "demand"),
    ...lines("on-demand"),
    ...lines("off"),
  ];
}

const STEPS = ["begin", "rules", "memory", "ours", "always", "files", "go", "demand", "off"];
export function draw(values: Values, doc: string): Graph {
  const all = isAll(doc),
    binds = bindsOf(doc),
    general = usesAt(values, "servers"),
    choices = all ? [] : choicesOf(values, doc),
    skillsOn = values["skills.on"] === true,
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
        ...STEPS.map((type) =>
          type === "files"
            ? node(type, { known: sorted(values["agents.off"] ?? null), here: !all }, type, -1)
            : node(type),
        ),
        all
          ? node("skills")
          : node("skillsHere", { on: skillsOn, general: sorted(values["skills.off"] ?? null) }),
        ...servers.map(({ id, ...choice }, i) => node("server", choice, nodeOf(id), -(i % ACROSS))),
        // A server of that name in the settings takes its place.
        ...(values.gortex && !servers.some(({ id }) => id === "gortex")
          ? [node("gortex", { use: "off", ready: values.gortex === "ready" })]
          : []),
      ],
      wires: [],
    };
  // The first one stands on the right, where reading begins.
  for (const mode of MODES)
    placed(graph, mode).forEach((n, i) => {
      n.x = -(i % ACROSS) * COLUMN;
    });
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

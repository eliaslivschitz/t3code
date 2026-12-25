import type { Json } from "@t3tools/client-runtime/studio/protocol";
import { clean, fits } from "../board.ts";
import type { Pipe, Values } from "../pipe.ts";
import { build, PRESETS } from "../presets.ts";
import { KIT } from "../registry.ts";
import type { SavedCanvas } from "../shell.ts";

const path = "named.sound";
const entries = (values: Values) =>
  (Array.isArray(values[path]) ? values[path] : []) as unknown as readonly SavedCanvas[];
const all = (values: Values) =>
  entries(values).filter(
    (c) =>
      typeof c?.id === "string" &&
      typeof c.name === "string" &&
      Array.isArray(c.graph?.nodes) &&
      Array.isArray(c.graph?.wires),
  );
const presets = PRESETS.map((p) => ({
  title: p.title,
  note: p.note,
  graph: () => {
    const graph = build(p, () => "cpu");
    // The receiving device selects acceleration for new cards.
    return { ...graph, nodes: graph.nodes.map(({ device: _, ...node }) => node) };
  },
}));

/** Agents edit only synchronized graphs. Recordings, hardware and microphone control stay local. */
export const savedSound: Pipe = {
  id: "sound",
  title: "אולפן קול",
  icon: "mic",
  note: "קנבסים שמורים של אולפן הקול",
  about: "עריכה של קנבס שמור. ההקלטה וההשמעה מתחילות רק במכשיר.",
  kit: () => KIT,
  lacks: () => undefined,
  sources: (_, server) => (server.has("canvases") ? [{ from: "canvases", paths: [path] }] : []),
  docs: {
    title: "קנבסים שמורים",
    list: (_, base) =>
      base &&
      all(base).map((c) => ({ id: c.id, title: c.name, note: `${c.graph.nodes.length} צמתים` })),
    first: () => undefined,
    has: (values, id) => all(values).some((c) => c.id === id),
    newId: () => Date.now().toString(36),
    starts: presets,
  },
  toGraph(values, _, doc) {
    const graph = all(values).find((c) => c.id === doc)?.graph;
    return graph ? clean(KIT, structuredClone(graph)) : { nodes: [], wires: [] };
  },
  fromGraph(graph, base, _, doc) {
    const saved = all(base),
      original = saved.find((c) => c.id === doc);
    if (!doc) return { values: base, problems: [], warnings: [] };
    const problems = [];
    if (original && !fits(KIT, original.graph))
      problems.push({ text: "יש בקנבס צמתים או חיבורים מגרסה אחרת" });
    if (!graph.nodes.some((n) => KIT.defs.get(n.type)?.role === "source"))
      problems.push({ text: "חסר מקור שמע או טקסט" });
    const next = {
      ...(original ?? { id: doc, name: `אולפן קול · ${doc}` }),
      graph,
    };
    const raw = entries(base);
    const items = original ? raw.map((c) => (c?.id === doc ? next : c)) : [...raw, next];
    return { values: { ...base, [path]: items as unknown as Json }, problems, warnings: [] };
  },
  presets: () => presets,
  tabs: [],
};

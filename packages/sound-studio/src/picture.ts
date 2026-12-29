import { tidy, type BoardNode, type Graph, type Kit } from "./board.ts";

/** What a card takes on a canvas that nobody measured. */
const WIDTH = 208,
  HEIGHT = 110;

/** A copy of a canvas with a place for every card, so drawing it changes nothing anywhere. */
export function placed(graph: Graph): Graph {
  const copy = JSON.parse(JSON.stringify(graph)) as Graph,
    { nodes } = copy,
    lost = nodes.some((n) => !Number.isFinite(n.x) || !Number.isFinite(n.y)),
    crowded = nodes.some((a, i) =>
      nodes.some((b, j) => j < i && Math.abs(a.x - b.x) < WIDTH && Math.abs(a.y - b.y) < HEIGHT),
    );
  if (!lost && !crowded) return copy;
  if (lost) for (const n of nodes) n.x = n.y = 0;
  tidy(copy, () => HEIGHT);
  return copy;
}

/** The cards from top to bottom. Those that stand side by side are one row. */
export function rowsOf(graph: Graph) {
  const rows: BoardNode[][] = [];
  for (const n of placed(graph).nodes.toSorted((a, b) => a.y - b.y)) {
    const row = rows.at(-1);
    if (row && n.y - row[0]!.y < HEIGHT) row.push(n);
    else rows.push([n]);
  }
  return rows.map((row) => row.toSorted((a, b) => a.x - b.x));
}

/** How large a canvas is: its cards, and the ways that it ends in. */
export function sizeOf({ nodes, wires }: Graph) {
  const ends = nodes.filter((n) => !wires.some((w) => w.from === n.id)).length;
  return { nodes: nodes.length, branches: ends > 1 ? ends : 0 };
}

const NS = "http://www.w3.org/2000/svg";
function shape(tag: string, attributes: Record<string, string | number>) {
  const el = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, String(value));
  return el;
}

/** A still drawing of a canvas. With `nameOf` its cards are large enough to say their names. */
export function picture(kit: Kit, graph: Graph, nameOf?: (node: BoardNode) => string) {
  const { nodes, wires } = placed(graph),
    known = nodes.filter((n) => kit.defs.has(n.type)),
    svg = shape("svg", { class: "picture", "aria-hidden": "true", focusable: "false" });
  if (!known.length) return svg;
  const pad = nameOf ? 24 : 40,
    left = Math.min(...known.map((n) => n.x)) - pad,
    top = Math.min(...known.map((n) => n.y)) - pad,
    width = Math.max(...known.map((n) => n.x)) + WIDTH + pad - left,
    height = Math.max(...known.map((n) => n.y)) + HEIGHT + pad - top,
    colorOf = (n: BoardNode) => {
      const def = kit.defs.get(n.type)!,
        port = def.outputs[0] ?? def.inputs[0];
      return `var(${(port && kit.kinds[port.kind]?.color) ?? "--text"})`;
    };
  svg.setAttribute("viewBox", `${left} ${top} ${width} ${height}`);
  for (const w of wires) {
    const from = known.find((n) => n.id === w.from),
      to = known.find((n) => n.id === w.to);
    if (!from || !to) continue;
    const x = from.x + WIDTH / 2,
      y = from.y + HEIGHT,
      bend = Math.max(24, Math.abs(to.y - y) / 2);
    svg.append(
      shape("path", {
        d: `M${x} ${y}C${x} ${y + bend} ${to.x + WIDTH / 2} ${to.y - bend} ${to.x + WIDTH / 2} ${to.y}`,
        fill: "none",
        stroke: colorOf(from),
        "stroke-width": nameOf ? 2 : 1.5,
        "vector-effect": "non-scaling-stroke",
      }),
    );
  }
  for (const n of known) {
    svg.append(
      shape("rect", {
        class: "picture-card",
        x: n.x,
        y: n.y,
        width: WIDTH,
        height: HEIGHT,
        rx: 22,
        stroke: colorOf(n),
        "stroke-width": nameOf ? 1.5 : 1.25,
        "vector-effect": "non-scaling-stroke",
      }),
    );
    if (!nameOf) continue;
    // Words inside the drawing wrap and cut like those of a card, which text of SVG cannot.
    const box = shape("foreignObject", { x: n.x, y: n.y, width: WIDTH, height: HEIGHT }),
      name = document.createElement("div");
    name.className = "picture-name";
    name.dir = "auto";
    name.textContent = nameOf(n);
    box.append(name);
    svg.append(box);
  }
  return svg;
}

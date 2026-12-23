import { sameWire, type BoardNode, type Graph, type Kit, type Wire } from "./board.ts";
import { button, complain, fill, h, icon } from "./dom.ts";
import type { Note, PipeDesk, Values } from "./pipe.ts";
import type { Panel } from "./shell.ts";

export interface TabView {
  /** Kept while other tabs are open, so what was typed or found there stays. */
  readonly el: HTMLElement;
  /** The canvas changed, or what the app told about it. */
  update?(): void;
  /** Runs while the tab is on screen. Answers how to stop. */
  follow?(): () => void;
}
/** One tab next to the canvas of a pipeline, such as trying it out or its last runs. */
export interface Tab {
  readonly id: string;
  readonly title: string;
  open(desk: PipeDesk): TabView;
}

/** A line of a list that can lead to a card. */
export const line = (
  desk: PipeDesk,
  { text, node }: Note,
  { title, look = "" }: { title?: string; look?: string } = {},
) => {
  const body = h(
      "span",
      { class: "grow" },
      title ? h("strong", {}, title) : undefined,
      h("small", { class: look }, text),
    ),
    to = node !== undefined && desk.board.node(node) ? node : undefined;
  return to === undefined
    ? h("div", { class: "item" }, body)
    : h(
        "button",
        { type: "button", class: "item", onclick: () => desk.goTo(to) },
        body,
        icon("next"),
      );
};

/** Which card of the first canvas is which of the second. A step can move, so its place says nothing. */
function pairs(kit: Kit, a: Graph, b: Graph) {
  const found = new Map<BoardNode, BoardNode>(),
    left = new Set(b.nodes),
    pair = (n: BoardNode, like: (o: BoardNode) => boolean) => {
      const other = [...left].find((o) => o.type === n.type && like(o));
      if (!other) return;
      left.delete(other);
      found.set(n, other);
    };
  for (const n of a.nodes) pair(n, (o) => o.id === n.id);
  for (const n of a.nodes) if (!found.has(n) && kit.defs.get(n.type)?.step) pair(n, () => true);
  return { found, added: [...left] };
}
interface Difference extends Note {
  readonly title: string;
}
/** What is different between two sets of settings, in the words that the cards use. */
export function differences(desk: PipeDesk, saved: Values, next: Values): readonly Difference[] {
  const { pipe, see, doc } = desk,
    { kit } = desk.board,
    a = pipe.toGraph(saved, see, doc),
    b = pipe.toGraph(next, see, doc),
    { found, added } = pairs(kit, a, b),
    out: Difference[] = [],
    title = (n: BoardNode) => pipe.name?.(n, see) ?? kit.defs.get(n.type)!.title,
    fixed = (n: BoardNode) => (kit.defs.get(n.type)!.fixed ? { node: n.id } : {}),
    removed = a.nodes.filter((n) => !found.has(n)),
    /** A card that the canvas puts there by itself follows from another one, which tells the change. */
    follows = (graph: Graph, n: BoardNode) => {
      const rest = structuredClone({ ...graph, nodes: graph.nodes.filter((o) => o !== n) });
      pipe.arrange?.(rest);
      return rest.nodes.some(
        (o) => o.type === n.type && JSON.stringify(o.params) === JSON.stringify(n.params),
      );
    };
  for (const n of removed) if (!follows(a, n)) out.push({ title: title(n), text: "יוסר" });
  for (const n of added) if (!follows(b, n)) out.push({ title: title(n), text: "יתווסף" });
  for (const [was, now] of found)
    for (const f of kit.defs.get(now.type)!.fields) {
      const before = was.params[f.id] ?? null,
        after = now.params[f.id] ?? null;
      if (JSON.stringify(before) === JSON.stringify(after)) continue;
      const long = f.type === "area",
        [from, to] = [see.say(f, was.params), see.say(f, now.params)];
      out.push({
        ...fixed(now),
        title: title(now),
        text:
          f.type === "toggle"
            ? `${f.label}: ${after === true ? "כן" : "לא"}`
            : long || from === to
              ? `${f.label}: השתנה`
              : `${f.label}: ${from || "ריק"} ← ${to || "ריק"}`,
      });
    }
  const nameOf = new Map([...found].map(([was, now]) => [was.id, now.id])),
    moved = (w: Wire): Wire | undefined => {
      const from = nameOf.get(w.from),
        to = nameOf.get(w.to);
      return from !== undefined && to !== undefined ? { ...w, from, to } : undefined;
    },
    /** Wires that follow from the cards say nothing that the cards did not say. */
    drawn = ({ nodes }: Graph) => {
      const bare: Graph = { nodes: structuredClone(nodes), wires: [] };
      pipe.arrange?.(bare);
      return (w: Wire) => !bare.wires.some((o) => sameWire(o, w));
    },
    old = a.wires.filter(drawn(a)).flatMap((w) => moved(w) ?? []),
    kept = new Set(nameOf.values()),
    now = b.wires.filter(drawn(b)).filter((w) => kept.has(w.from) && kept.has(w.to)),
    node = (id: string) => b.nodes.find((n) => n.id === id)!,
    chain = (w: Wire) =>
      kit.nodes.some(
        (d) =>
          d.step !== undefined &&
          kit.defs.get(node(w.from).type)!.outputs.some((p) => p.id === w.out && p.kind === d.step),
      ),
    cut = old.filter((w) => !now.some((o) => sameWire(o, w))),
    made = now.filter((w) => !old.some((o) => sameWire(o, w)));
  if (!added.length && !removed.length && made.some(chain))
    out.push({ title: "הסדר", text: "השתנה" });
  for (const [wires, text] of [
    [cut, "ינותק מ"],
    [made, "יחובר אל"],
  ] as const)
    for (const w of wires)
      if (!chain(w))
        out.push({
          ...fixed(node(w.to)),
          title: title(node(w.to)),
          text: `${text}: ${title(node(w.from))}`,
        });
  return out;
}

/** How the pipeline stands: what is wrong, what is worth knowing, and what saving would change. */
const STATE: Tab = {
  id: "state",
  title: "מצב",
  open: (desk) => {
    const el = h("div"),
      list = (title: string, notes: readonly Note[], look: string) =>
        notes.length
          ? [
              h("h3", {}, title),
              notes.map((n) => {
                const name = n.node !== undefined && desk.board.node(n.node) ? n.node : undefined;
                return line(desk, n, {
                  look,
                  ...(name === undefined ? {} : { title: desk.face.title(name) }),
                });
              }),
            ]
          : undefined;
    return {
      el,
      update: () => {
        const { base, changes, reading, pipe, server } = desk,
          changed =
            base && changes.length && !reading.problems.length
              ? differences(desk, base, reading.values)
              : [];
        fill(
          el,
          h("p", { class: "dim small about" }, pipe.about),
          list("לתקן לפני השמירה", reading.problems, "bad"),
          changed.length
            ? [
                h("h3", {}, "מה ישתנה אחרי השמירה"),
                changed.map((d) => line(desk, d, { title: d.title })),
              ]
            : undefined,
          list("כדאי לדעת", reading.warnings, "warn"),
          pipe.settings !== undefined && server.has("app.open")
            ? h(
                "div",
                { class: "actions" },
                button(
                  "לעמוד ההגדרות",
                  "tune",
                  () =>
                    void server
                      .ask("app.open", { to: "settings", page: pipe.settings! })
                      .catch(complain),
                  { class: "b" },
                ),
              )
            : undefined,
        );
      },
    };
  },
};

export class PipePanel implements Panel {
  readonly title = "פרטים";
  private readonly desk: PipeDesk;
  private readonly tabs: readonly Tab[];
  private readonly views = new Map<string, TabView>();
  private open = STATE.id;
  private head: HTMLElement | undefined;
  private pane: HTMLElement | undefined;
  private stop: (() => void) | undefined;

  constructor(desk: PipeDesk) {
    this.desk = desk;
    this.tabs = [STATE, ...desk.pipe.tabs];
  }
  get titles() {
    return this.tabs.map((t) => t.title).join(" · ");
  }
  mount(head: HTMLElement, pane: HTMLElement) {
    this.head = head;
    this.pane = pane;
    fill(
      head,
      this.tabs.map((t) =>
        h(
          "button",
          { type: "button", role: "tab", "data-tab": t.id, onclick: () => this.show(t.id) },
          t.title,
        ),
      ),
    );
    this.show(this.open);
  }
  show(id: string) {
    this.open = id;
    const { head, pane } = this;
    if (!head || !pane) return;
    for (const b of head.querySelectorAll<HTMLElement>("[data-tab]"))
      b.setAttribute("aria-selected", String(b.dataset.tab === id));
    let view = this.views.get(id);
    if (!view) {
      view = this.tabs.find((t) => t.id === id)!.open(this.desk);
      this.views.set(id, view);
    }
    pane.replaceChildren(view.el);
    pane.scrollTop = 0;
    view.update?.();
    this.redraw();
  }
  render() {
    this.views.get(this.open)?.update?.();
  }
  tick() {}
  /** Follows live things only while someone can see them. */
  redraw() {
    this.hidden();
    if (this.pane?.offsetParent) this.stop = this.views.get(this.open)?.follow?.();
  }
  hidden() {
    this.stop?.();
    this.stop = undefined;
  }
}

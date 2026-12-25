import type { StudioPlace } from "@t3tools/client-runtime/studio/protocol";
import {
  isFixed,
  meets,
  onwardPort,
  type Board,
  type Field,
  type Graph,
  type Near,
  type NodeDef,
} from "./board.ts";
import { CanvasView, type CanvasActions, type Face } from "./canvas.ts";
import { $, button, complain, fill, h, icon, iconButton, toast } from "./dom.ts";
import { fieldOr, fieldView, type FieldEdit } from "./fields.ts";
import type { Server } from "./server.ts";

type Child = Parameters<typeof h>[2];

export interface Preset {
  readonly title: string;
  readonly note: string;
  graph(): Graph;
}
export interface SavedCanvas {
  readonly id: string;
  readonly name: string;
  readonly graph: Graph;
}
/** The bottom bar: one main button, what is going on, and at most one more button. */
export interface Bar {
  readonly go: {
    readonly label: string;
    readonly icon: string;
    readonly look?: "stop" | "off";
  };
  /** Left out when what stands there stays true. */
  readonly time?: string;
  readonly text: string;
  readonly inspect?: (() => void) | undefined;
  readonly tone?: "" | "warn" | "bad";
  /** Empty when there is no second button. */
  readonly second: string;
}
export interface Panel {
  /** What its sheet is called on a narrow screen. */
  readonly title?: string;
  /** The panel lives in the side column on a wide screen and in a sheet on a narrow one. */
  mount(tabs: HTMLElement, pane: HTMLElement): void;
  render(): void;
  tick(): void;
  /** Called when a covered panel is back in view. */
  redraw(): void;
  /** Called when it is covered, or replaced by the panel of another feature. */
  hidden?(): void;
}
/** One feature on the page: its canvas, and everything around it that is its own. */
export interface Desk {
  readonly board: Board;
  readonly face: Face;
  readonly panel: Panel;
  readonly presets: readonly Preset[];
  readonly saved: readonly SavedCanvas[];
  /** Answers what a person has to know about it, if anything. */
  saveAs(name: string): Promise<string | undefined>;
  drop(id: string): Promise<void>;
  /** Puts a ready-made or saved canvas in place of the current one. */
  load(graph: Graph, savedId?: string): void;
  /** What else stands in the list of canvases, before the ready-made ones. */
  more?(): Child;
  /** Whether a node can be added here and now. */
  offers(def: NodeDef): boolean;
  /** Said next to a node's hint in the list, such as the size of its download. */
  extra?(def: NodeDef): Child;
  /** Buttons at the end of the top bar. */
  readonly top?: readonly HTMLElement[];
  /** What the settings of a card are called, when it is not the name of its kind. */
  title?(id: string): string;
  /** What a card explains about itself, when that of its kind does not fit. */
  hint?(id: string): string | undefined;
  /** A control for a field that only this feature knows. */
  field?(id: string, f: Field, edit: FieldEdit): HTMLElement | undefined;
  /** What stands above and below the fields of a node. */
  above?(id: string): Child;
  below?(id: string): Child;
  /** More buttons for a node, before delete. */
  actions?(id: string): Child;
  bar(): Bar;
  /** `free` resolves when an open sheet let go of what it held, such as the microphone. */
  go(free: Promise<void>): void;
  second(): void;
  /** True while a tap on the main button has to wait. */
  readonly busy?: boolean;
  /** The results shortcut when the side column is closed. */
  peek(): { readonly text: string; readonly rest: string; readonly live?: boolean };
  /** True while something moves, so the page refreshes a few times a second. */
  readonly moving: boolean;
  /** The page came back into view. */
  visible?(): void;
  /** This feature is on screen now. */
  shown?(): void;
  /** Another feature takes its place on the screen. */
  left?(): void;
  /** A canvas that may be too long to show whole starts at its beginning. */
  readonly begins?: boolean;
  /** Brings one place into view, such as a card that a link names. */
  goTo?(at: string): void;
}
export interface Listed {
  readonly id: string;
  readonly title: string;
  readonly note: string;
  readonly icon: string;
}
export interface Feature extends Listed {
  /** Called once, the first time it is chosen. */
  open(shell: Shell): Promise<Desk>;
  /** Something of this feature goes on while another one is on screen. */
  running?(): string | undefined;
}
/** A feature with a window of its own on this device: choosing it goes there. */
export interface Elsewhere extends Listed {
  go(): void;
}
const isHere = (f: Feature | Elsewhere): f is Feature => "open" in f;

/** The page around the canvas. It knows how things look, and asks the open feature what they say. */
export class Shell {
  private readonly compact = matchMedia("(max-width: 759px)");
  get narrow() {
    return document.documentElement.classList.contains("thread") ? { matches: true } : this.compact;
  }
  readonly wide = matchMedia("(min-width: 1100px)");
  canvas!: CanvasView;
  desk!: Desk;
  feature!: Feature;
  private readonly features: readonly (Feature | Elsewhere)[];
  private readonly server: Server | undefined;
  private readonly opening = new Map<string, Promise<Desk>>();
  private readonly desks = new Set<Desk>();
  private readonly chosen: (id: string) => void;
  /** The last feature that was asked for. One that takes long to open may come after it. */
  private wanted = "";
  private closing: (() => void | Promise<void>) | undefined;
  private from: Element | null = null;
  /** The open sheet is the results, which stay open while a recording starts or stops. */
  private reading = false;
  /** The node whose settings the open sheet shows. */
  private editing: string | undefined;
  private readonly go = h("button", { type: "button", id: "go" });
  private readonly time = h("div", { class: "time num", "aria-live": "off" });
  private readonly state = h("button", { type: "button", class: "state" });
  private readonly second = h("button", { type: "button", class: "b second" });
  private readonly peekText = h("span", { class: "words" });
  private readonly undo = iconButton("ביטול הפעולה", "undo", () => this.desk.board.undo());
  private readonly redo = iconButton("חזרה על הפעולה", "redo", () => this.desk.board.redo());
  private readonly runs = button("", "record", () => undefined, { class: "b quiet runs" });
  private goLook = "";
  private revision = 0;
  /** What the list of steps was drawn for, so that it follows the canvas. */
  private listed = "";

  constructor(
    features: readonly (Feature | Elsewhere)[],
    chosen: (id: string) => void,
    server?: Server,
  ) {
    this.features = features;
    this.chosen = chosen;
    this.server = server;
  }

  private async prepare(feature: Feature) {
    const desk = await feature.open(this),
      { board } = desk;
    this.desks.add(desk);
    board.onChange((part) => {
      if (this.desk?.board !== board) this.runningElsewhere();
      else {
        if (part === "graph" || part === "takes" || part === "voices") {
          this.canvas.render();
          this.steps();
          if (this.listed !== this.addable()) this.drawShelf();
        }
        if (part !== "status" && part !== "panel") {
          this.canvas.select();
          // Rebuilding a field that is being typed in would close the keyboard. A field tells its
          // change while the focus is on its way to the next one, so this waits until it is there.
          if (part === "select") this.inspect();
          else
            setTimeout(() => {
              if (!$("inspect").contains(document.activeElement)) this.inspect();
            });
        }
        if (part === "panel" || part === "takes") desk.panel.render();
        this.tick();
      }
    });
    return desk;
  }
  /** Goes where the app wants the page to go, also when that has a window of its own. */
  async visit({ feature, at }: StudioPlace) {
    const there = this.features.find((f) => f.id === feature);
    if (there && !isHere(there)) {
      there.go();
      if (this.feature) return;
    }
    await this.open(feature, at);
  }
  /** Puts a feature on screen, at one place in it when `at` is given. */
  async open(id: string, at?: string) {
    const all = this.features.filter(isHere),
      feature = all.find((f) => f.id === id) ?? all[0]!;
    this.wanted = feature.id;
    if (feature === this.feature) {
      if (at !== undefined) this.desk.goTo?.(at);
      return;
    }
    let opening = this.opening.get(feature.id);
    if (!opening) {
      opening = this.prepare(feature);
      this.opening.set(feature.id, opening);
      opening.catch(() => this.opening.delete(feature.id));
    }
    const desk = await opening;
    if (this.wanted !== feature.id) return;
    void this.close();
    if (this.feature) {
      this.desk.panel.hidden?.();
      this.desk.left?.();
    }
    this.feature = feature;
    this.desk = desk;
    this.chosen(feature.id);
    document.title = feature.title;
    let placed = false;
    if (this.canvas) placed = this.canvas.show(desk.board, desk.face);
    else {
      this.canvas = new CanvasView(desk.board, desk.face, {
        pick: this.pick,
        offers: (near) => this.suiting(near).length > 0,
        inspect: (node) => this.openInspect(node),
      });
      this.canvas.render();
    }
    this.goLook = "";
    this.head();
    this.steps();
    this.drawShelf();
    const tabs = h("div", { id: "tabs", role: "tablist" }),
      pane = h("div", { id: "pane" });
    $("results").replaceChildren(tabs, pane);
    desk.panel.mount(tabs, pane);
    this.inspect();
    if (this.server?.active !== false) desk.shown?.();
    this.tick();
    if (!placed && !desk.begins) requestAnimationFrame(() => this.canvas.fit());
    if (at !== undefined) desk.goTo?.(at);
  }
  /** A canvas of fixed steps has nothing to add, and neither has one that nobody chose yet. */
  private get closed() {
    const { desk } = this;
    return desk.board.kit.nodes.every((d) => d.fixed || !desk.offers(d));
  }
  /** What decides which steps can be added: those that can stand there once, and do. */
  private addable() {
    const { board } = this.desk,
      single = board.graph.nodes.filter((n) => board.kit.defs.get(n.type)?.single);
    return [this.closed, ...single.map((n) => n.type).toSorted()].join();
  }
  /** Fills the parts of the page that every feature shares, once. */
  start() {
    fill($("bar"), this.go, this.second);
    fill($("facts"), this.time, this.state);
    fill($("peek"), icon("page"), this.peekText, icon("up"));
    fill(
      $("tools"),
      iconButton("הוספת צומת", "plus", () => this.pick({}), { class: "ib add" }),
      iconButton("התאמה למסך", "fit", () => this.canvas.fit()),
    );
    $("scrim").addEventListener("click", () => void this.close());
    let tapped = -Infinity,
      lastDesk: Desk | undefined;
    this.go.addEventListener("click", () => {
      // The button changes its meaning with every tap, so the second half of a double tap is ignored.
      if ((lastDesk === this.desk && performance.now() - tapped < 700) || this.desk.busy) return;
      lastDesk = this.desk;
      tapped = performance.now();
      this.desk.go(Promise.resolve(this.reading ? undefined : this.close()));
    });
    this.second.addEventListener("click", () => {
      if (!this.reading) void this.close();
      this.desk.second();
    });
    $("peek").addEventListener("click", () => this.read());
    setInterval(() => {
      if (document.hidden) return;
      if (this.desk.moving) this.tick();
      else this.runningElsewhere();
    }, 125);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) return;
      for (const d of this.desks) d.visible?.();
      this.tick();
    });
    window.addEventListener("keydown", (e) => this.key(e));
    const resize = () => {
      void this.close();
      this.drawShelf();
      this.inspect();
      this.desk.panel.redraw();
      this.canvas.resize();
    };
    for (const m of [this.compact, this.wide]) m.addEventListener("change", resize);
    new MutationObserver(resize).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    if (!this.server) return;
    this.server.onPlace = (place) => void this.visit(place).catch(complain);
    this.server.onBack = () => this.back();
    this.server.onToolbar = ({ action }) => {
      if (!document.documentElement.classList.contains("thread")) return;
      if (action === "choose") this.choose();
      else this.activate();
    };
    this.server.onActive = (active) => {
      if (active) this.desk.shown?.();
      else this.desk.left?.();
    };
  }
  /** The card, the page and the thread use the same guarded start/stop action. */
  activate() {
    this.go.click();
  }
  /** The back button of the device. Answers false when nothing was open, so back means leaving. */
  back() {
    if ($("sheet").hidden) return false;
    void this.close();
    return true;
  }
  private key(e: KeyboardEvent) {
    const { board } = this.desk;
    if (e.key === "Escape") {
      void this.close();
      return;
    }
    if ((e.target as Element).closest("input, textarea, select")) return;
    if ((e.ctrlKey || e.metaKey) && e.code === "KeyZ") {
      e.preventDefault();
      if (e.shiftKey) board.redo();
      else board.undo();
    } else if ((e.key === "Delete" || e.key === "Backspace") && $("sheet").hidden) {
      if (board.wire) board.disconnect(board.wire);
      else if (board.selected) board.remove(board.selected);
    }
  }

  close(): void | Promise<void> {
    if ($("sheet").hidden) return;
    $("sheet").hidden = true;
    $("scrim").hidden = true;
    this.reading = false;
    this.editing = undefined;
    this.server?.covered(false);
    const f = this.closing;
    this.closing = undefined;
    const done = f?.();
    if (this.from instanceof HTMLElement && this.from.isConnected)
      this.from.focus({ preventScroll: true });
    return done;
  }
  sheet(title: string, body: Child, tall = false, onClose?: () => void | Promise<void>) {
    void this.close();
    this.from = document.activeElement;
    this.closing = onClose;
    const el = $("sheet"),
      x = iconButton("סגירה", "close", () => void this.close());
    el.classList.toggle("tall", tall);
    el.setAttribute("aria-label", title);
    fill(el, h("header", {}, h("h2", {}, title), x), h("div", { class: "body" }, body));
    el.hidden = false;
    $("scrim").hidden = false;
    x.focus({ preventScroll: true });
    this.server?.covered(true);
  }

  /** The top line: which feature this is, and what can be done with it. */
  private head() {
    const { feature, desk, server } = this;
    fill(
      $("top"),
      server?.has("app.leave")
        ? iconButton("יציאה מהאולפן", "back", () => void server.ask("app.leave", null), {
            class: "ib leave",
          })
        : undefined,
      this.features.length > 1
        ? h(
            "h1",
            {},
            h(
              "button",
              {
                type: "button",
                class: "which",
                "aria-label": `פייפליינים · ${feature.title}`,
                "aria-haspopup": "dialog",
                onclick: () => this.choose(),
              },
              h("strong", {}, icon("tidy"), "פייפליינים"),
              // A Latin name that is too long loses its end this way, and not its beginning.
              h("span", { dir: "auto" }, feature.title),
              icon("down"),
            ),
          )
        : h("h1", {}, feature.title),
      this.runs,
      iconButton("פעולות בקנבס", "more", () => {
        this.sheet("פעולות בקנבס", [
          h(
            "div",
            { class: "actions" },
            this.undo,
            this.redo,
            button(
              "סידור הכרטיסים",
              "tidy",
              () => {
                void this.close();
                this.desk.board.tidy(this.canvas.height);
                this.canvas.fit();
              },
              { class: "b quiet" },
            ),
          ),
          desk.top,
          button("תבניות ושמירות", "boards", () => this.boards(), { class: "b quiet" }),
        ]);
      }),
    );
    $("peek").setAttribute("aria-label", `פתיחת ${this.panelTitle}`);
    this.runningElsewhere();
  }
  private steps() {
    (this.undo as HTMLButtonElement).disabled = !this.desk.board.canUndo;
    (this.redo as HTMLButtonElement).disabled = !this.desk.board.canRedo;
  }
  /** A recording goes on when another feature is on screen, and stays one tap away. */
  private runningElsewhere() {
    const other = this.features.filter(isHere).find((f) => f !== this.feature && f.running?.()),
      text = other?.running?.() ?? "";
    this.runs.hidden = !other;
    if (!other) return;
    const label = this.runs.querySelector("span");
    if (label) label.textContent = text;
    else this.runs.append(h("span", { class: "num" }, text));
    this.runs.setAttribute("aria-label", `${other.title}: ${text}`);
    this.runs.onclick = () => void this.open(other.id);
  }
  /** The list of features. */
  choose() {
    this.sheet(
      "על מה עובדים?",
      this.features.map((f) => {
        const status = isHere(f) ? f.running?.() : undefined;
        return h(
          "button",
          {
            type: "button",
            class: `item${f === this.feature ? " on" : ""}`,
            "aria-current": f === this.feature ? "true" : undefined,
            onclick: () => {
              void this.close();
              if (isHere(f)) void this.open(f.id).catch(complain);
              else f.go();
            },
          },
          icon(f.icon),
          h(
            "span",
            { class: "grow" },
            h("strong", {}, f.title),
            h("small", {}, f.note),
            status ? h("small", { class: "now" }, status) : undefined,
          ),
          f === this.feature ? icon("check") : undefined,
        );
      }),
      true,
    );
  }

  /** The nodes that can go in this place. */
  private suiting(near: Near): readonly NodeDef[] {
    const { board } = this.desk,
      { wire } = near,
      from = wire ? { id: wire.from, port: wire.out } : near.from,
      to = wire ? { id: wire.to, port: wire.in } : near.to,
      out = from && board.def(from.id).outputs.find((p) => p.id === from.port),
      into = to && board.def(to.id).inputs.find((p) => p.id === to.port),
      fixed = wire ? isFixed(board.kit, board.graph, wire) : from && into?.fixed;
    return board.kit.nodes.filter(
      (d) =>
        !d.fixed &&
        !(d.single && board.graph.nodes.some((n) => n.type === d.type)) &&
        (!out || d.inputs.some((p) => meets(out, p))) &&
        (!into || d.outputs.some((p) => meets(p, into))) &&
        this.desk.offers(d) &&
        // On a way that is always the same, only at its own place, or when the settings do not know it.
        (!fixed || d.extra || (wire !== undefined && board.stays(d, wire))),
    );
  }
  private shelf(near: Parameters<CanvasActions["pick"]>[0], chosen: () => void) {
    const { board } = this.desk,
      list = h("div"),
      search = h("input", { type: "search", placeholder: "חיפוש", "aria-label": "חיפוש צומת" }),
      draw = () => {
        const q = search.value.trim(),
          all = this.suiting(near).filter((d) => !q || `${d.title} ${d.hint}`.includes(q));
        fill(
          list,
          board.kit.groups.map(([group, label]) => {
            const found = all.filter((d) => d.group === group);
            return found.length
              ? [
                  h("h3", {}, label),
                  found.map((d) =>
                    h(
                      "button",
                      {
                        type: "button",
                        class: "item",
                        onclick: () => {
                          const spot =
                            near.at && !near.wire
                              ? { x: near.at.x - 104, y: near.from ? near.at.y : near.at.y - 110 }
                              : this.canvas.spot({
                                  ...(near.from ? { from: near.from.id } : {}),
                                  ...(near.to ? { to: near.to.id } : {}),
                                  ...(near.wire ? { wire: near.wire } : {}),
                                });
                          const free = Object.keys(near).length ? near : this.followSelected(d),
                            made = board.add(d, spot, free);
                          board.lead(made.id, true);
                          const { wires } = board.graph,
                            between =
                              wires.some((w) => w.to === made.id) &&
                              wires.some((w) => w.from === made.id);
                          chosen();
                          if (between) {
                            board.tidy(this.canvas.height, false);
                            if (!this.desk.begins) this.canvas.fit();
                          }
                          if (!between || this.desk.begins) this.canvas.reveal(made.id);
                        },
                      },
                      icon(d.icon),
                      h(
                        "span",
                        { class: "grow" },
                        h("strong", {}, d.title),
                        h("small", {}, d.hint, this.desk.extra?.(d)),
                      ),
                    ),
                  ),
                ]
              : undefined;
          }),
        );
        if (!all.length)
          fill(list, h("p", { class: "empty" }, q ? "אין צומת כזה" : "אין עכשיו מה להוסיף"));
      };
    search.addEventListener("input", draw);
    draw();
    return [search, list];
  }
  /**
   * With a node selected, a new one continues it whenever the kinds match. One that only shows
   * something, and is not told of what, shows the last thing on the way.
   */
  private followSelected(def: NodeDef): Near {
    const { board } = this.desk,
      last =
        def.extra && !def.outputs.length
          ? board.graph.nodes.toSorted((a, b) => b.y - a.y).map((n) => n.id)
          : [];
    for (const id of [board.selected, ...last]) {
      if (id === undefined) continue;
      const out = def.inputs
        .map((into) => onwardPort(board.ports(id, "outputs"), into))
        .find((p) => p !== undefined);
      if (out) return { from: { id, port: out.id } };
    }
    return {};
  }
  private readonly pick: CanvasActions["pick"] = (near) => {
    if (!this.suiting(near).length) return toast("אין צומת שמתאים לכאן");
    this.sheet(
      near.wire || (near.from && near.to)
        ? "מה להוסיף באמצע?"
        : near.from
          ? "מה יקרה עם זה?"
          : near.to
            ? "מאיפה זה יגיע?"
            : "הוספת צומת",
      this.shelf(near, () => void this.close()),
      true,
    );
  };
  private drawShelf() {
    this.listed = this.addable();
    $("app").classList.toggle("closed", this.closed);
    if (this.wide.matches && !this.narrow.matches)
      fill(
        $("shelf"),
        h("h2", { style: "margin-bottom:8px" }, "הוספת צומת"),
        this.shelf({}, () => this.drawShelf()),
      );
  }

  private settings(id: string): Child {
    const { desk } = this,
      { board } = desk,
      def = board.def(id),
      n = board.node(id)!;
    return [
      h("p", { class: "dim small" }, desk.hint?.(id) ?? def.hint),
      desk.above?.(id),
      def.fields.map((f) => {
        if (f.when && !f.when(n.params)) return undefined;
        const initial = f.unset === undefined ? f.value : null;
        const reset = iconButton(`איפוס ${f.label} לברירת מחדל`, "undo", () => {
          board.setParam(id, f.id, structuredClone(initial));
          this.again();
        });
        const changed = (value: FieldEdit["value"]) => {
          reset.disabled = JSON.stringify(value ?? null) === JSON.stringify(initial);
        };
        const edit: FieldEdit = {
          value: f.unset === undefined ? (n.params[f.id] ?? f.value) : n.params[f.id],
          params: n.params,
          set: (v, redraw) => {
            board.setParam(id, f.id, v);
            changed(v);
            if (redraw) this.again();
          },
        };
        changed(edit.value);
        return h(
          "div",
          { class: "setting-row" },
          fieldOr(f, edit, () => desk.field?.(id, f, edit) ?? fieldView(f, edit)),
          reset,
        );
      }),
      desk.below?.(id),
      h(
        "div",
        { class: "actions" },
        desk.actions?.(id),
        def.fixed
          ? undefined
          : button(
              "מחיקה",
              "trash",
              () => {
                void this.close();
                board.remove(id);
                toast("הצומת נמחק", { label: "ביטול", run: () => board.undo() });
              },
              { class: "b bad" },
            ),
      ),
    ];
  }
  /** The settings of the selected node, in the side column. */
  inspect() {
    const { board } = this.desk,
      id = board.selected,
      box = $("inspect");
    if (!id || !board.node(id) || this.narrow.matches) {
      if (!box.childElementCount) return;
      fill(box);
      // The results may have been covered, and a covered timeline has no size to draw at.
      this.desk.panel.redraw();
      return;
    }
    const def = board.def(id);
    fill(
      box,
      h(
        "div",
        { class: "row" },
        icon(def.icon),
        h("h2", { class: "grow" }, this.titleOf(id)),
        iconButton("סגירה", "close", () => {
          board.selected = undefined;
          this.canvas.select();
          this.inspect();
        }),
      ),
      this.settings(id),
    );
    if (!$("results").offsetParent) this.desk.panel.hidden?.();
  }
  private openInspect(id: string) {
    if (!this.narrow.matches) return;
    const { board } = this.desk;
    this.sheet(this.titleOf(id), this.settings(id), false, () => {
      board.selected = undefined;
      this.canvas.select();
    });
    this.editing = id;
  }
  private titleOf(id: string) {
    const { desk } = this;
    return desk.title?.(id) ?? desk.board.def(id).title;
  }
  /** Brings a card into view and opens its settings. */
  show(id: string) {
    void this.close();
    const { board } = this.desk;
    board.selected = id;
    board.wire = undefined;
    board.tell("select");
    this.canvas.reveal(id);
    this.openInspect(id);
  }
  /** Something behind the open settings changed. Someone who is typing there is left alone. */
  redraw() {
    const box = this.editing === undefined ? $("inspect") : $("sheet"),
      at = document.activeElement;
    if (!box.contains(at) || !at?.matches("input, textarea, select")) this.again();
  }
  /** Draws the open settings again, in place, after one of them changed what the others offer. */
  again() {
    const inSheet = this.editing !== undefined,
      id = this.editing ?? this.desk.board.selected,
      box = inSheet ? $("sheet").querySelector<HTMLElement>(".body")! : $("inspect");
    if (id === undefined || !this.desk.board.node(id)) return;
    const focus = document.activeElement?.id,
      top = box.scrollTop;
    if (inSheet) fill(box, this.settings(id));
    else this.inspect();
    box.scrollTop = top;
    if (focus) document.getElementById(focus)?.focus({ preventScroll: true });
  }

  load(graph: Graph, savedId?: string) {
    this.desk.load(graph, savedId);
    void this.close();
    this.desk.board.tidy(this.canvas.height);
    if (this.desk.begins) this.canvas.begin();
    else this.canvas.fit();
  }
  /** The list of canvases: ready-made ones, saved ones, and those of a feature with many. */
  boards() {
    const { desk } = this,
      more = desk.more?.(),
      name = h("input", { type: "text", placeholder: "שם", "aria-label": "שם הקנבס" });
    this.sheet(
      "תבניות ושמירות",
      [
        more,
        more && desk.presets.length ? h("h3", {}, "מוכנים") : undefined,
        desk.presets.map((p) =>
          h(
            "button",
            { type: "button", class: "item", onclick: () => this.load(p.graph()) },
            h("span", {}, h("strong", {}, p.title), h("small", {}, p.note)),
          ),
        ),
        h("h3", {}, "השמורים שלי"),
        desk.saved.map((c) =>
          h(
            "div",
            { class: "row" },
            h(
              "button",
              {
                type: "button",
                class: "item grow",
                onclick: () => this.load(structuredClone(c.graph), c.id),
              },
              h(
                "span",
                {},
                h("strong", {}, c.name),
                h("small", {}, `${c.graph.nodes.length} צמתים`),
              ),
            ),
            iconButton("מחיקה", "trash", () => void desk.drop(c.id).then(() => this.boards())),
          ),
        ),
        h(
          "div",
          { class: "row", style: "margin-top:8px" },
          name,
          button(
            "לשמור את הנוכחי",
            undefined,
            () => {
              const n = name.value.trim() || `קנבס ${desk.saved.length + 1}`;
              void desk.saveAs(n).then((note) => {
                void this.close();
                toast(`"${n}" נשמר${note ? `. ${note}` : ""}`);
              });
            },
            { class: "b" },
          ),
        ),
      ],
      true,
    );
  }

  private get panelTitle() {
    return this.desk.panel.title ?? "תוצאות";
  }
  /** The panel in a sheet, for a screen without a side column. */
  read() {
    const tabs = h("div", { id: "tabs", role: "tablist" }),
      pane = h("div", { id: "pane" }),
      { desk } = this;
    // The column's own copies step aside while the sheet shows the panel.
    $("results").replaceChildren();
    this.sheet(this.panelTitle, [], true, () => {
      const t = h("div", { id: "tabs", role: "tablist" }),
        p = h("div", { id: "pane" });
      $("results").replaceChildren(t, p);
      desk.panel.mount(t, p);
    });
    const body = $("sheet").querySelector<HTMLElement>(".body")!;
    body.replaceWith(h("div", { class: "hold" }, tabs, pane));
    this.reading = true;
    desk.panel.mount(tabs, pane);
  }
  private drawBar() {
    const { go, time, text, tone, second, inspect } = this.desk.bar(),
      look = `${go.label}|${go.icon}|${go.look ?? ""}`;
    if (this.goLook !== look) {
      this.goLook = look;
      fill(this.go, icon(go.icon), h("span", {}, go.label));
      this.go.classList.toggle("stop", go.look === "stop");
      this.go.disabled = go.look === "off";
      this.go.dataset.icon = go.icon;
      this.go.title = go.label;
      this.go.setAttribute("aria-label", go.label);
      this.server?.publish({
        t: "toolbar",
        revision: ++this.revision,
        picker: "פייפליינים",
        title: this.feature.title,
        label: go.label,
        icon: go.icon,
        disabled: this.go.disabled,
        stopping: go.look === "stop",
      });
    }
    if (time !== undefined) this.time.textContent = time;
    this.time.hidden = !this.desk.moving;
    $("facts").hidden = !tone && !this.desk.moving && !second && !inspect;
    $("facts").title = text;
    this.state.onclick = inspect ?? null;
    this.state.disabled = !inspect;
    this.state.textContent = text;
    this.state.className = `state ${tone ?? ""}`;
    this.second.hidden = !second;
    if (this.second.textContent !== second) this.second.textContent = second;
  }
  tick() {
    this.canvas.tick();
    this.desk.panel.tick();
    this.drawBar();
    const { text, rest, live } = this.desk.peek();
    $("peek").classList.toggle("live", live ?? false);
    this.peekText.textContent = text || this.panelTitle;
    $("peek").title = text || rest;
    this.peekText.classList.toggle("dim", !text);
  }
}

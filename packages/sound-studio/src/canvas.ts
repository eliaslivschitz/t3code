import {
  ANY,
  drawn,
  isFixed,
  portName,
  wireKey,
  type Board,
  type Field,
  type Graph,
  type Near,
  type Port,
  type Wire,
} from "./board.ts";
import { $, button, fill, h, icon, iconButton } from "./dom.ts";
import { Camera, clearOf, openAt, type Box } from "./expand.ts";

interface Held {
  readonly id: string;
  readonly port: Port;
  readonly side: "in" | "out";
}
export interface CardFace {
  /** A button in the card's head. */
  readonly button?: HTMLElement;
  /** Runs a few times a second while something moves, so it only touches text and transforms. */
  update(): void;
}
/** What the cards of one feature say. */
export interface Face {
  title(id: string): string;
  /** Fills the middle of a card. */
  card(id: string, live: HTMLElement): CardFace;
  foot(id: string): readonly [text: string, look: "" | "failed" | "slow" | "off"];
  /** Current work, independent of the path of a completed run. */
  active?(part: string | Wire): boolean;
  tone?(part: string | Wire): string | undefined;
  /** Instead of `tone` for wires, when one wire's answer depends on others. Asked once per drawing. */
  wireTones?(): (wire: Wire) => string | undefined;
  /** Feedback updates an existing output, without adding a cycle to the editable graph. */
  feedback?(): { from: string; to: string; label: string; applied: boolean } | undefined;
  /** The cards on the way a shown run took. Without it nothing is lit or faded. */
  readonly path?: { has(id: string): boolean } | undefined;
  /** Whether that run took a wire between two of its cards. Without it, all of them. */
  took?(wire: Wire): boolean;
  /** Which cards carry the words of this person, and which only those of others. */
  speakers?(graph: Graph): ReadonlyMap<string, "mine" | "other">;
  /** Switched off, so its wires carry nothing. */
  idle?(id: string): boolean;
  /** Said above the canvas until it is closed, such as which run is shown. */
  readonly banner?: { readonly text: string; details?(): void; close(): void } | undefined;
  /** Said in the middle of a canvas that has no cards yet. */
  readonly none?: string | undefined;
}
interface CardParts {
  readonly el: HTMLElement;
  readonly titleEl: HTMLElement;
  readonly foot: HTMLElement;
  readonly expandBtn: HTMLButtonElement;
  readonly settingsEl: HTMLElement;
  readonly face: CardFace;
  readonly sig: string;
  /** Shows a value that changed elsewhere, such as by an undo. */
  readonly sync?: (() => void) | undefined;
}
interface WireParts {
  readonly wire: Wire;
  readonly under: SVGPathElement;
  readonly line: SVGPathElement;
  readonly sign: SVGPathElement;
  readonly grab: SVGPathElement;
}
export interface CanvasActions {
  /** Opens the list of nodes that can go in this place. */
  pick(near: Near & { readonly at?: { x: number; y: number } }): void;
  /** Whether that list has anything in it. */
  offers(near: Near): boolean;
  /** Renders inline node settings inside the expanded card body. */
  renderSettings(id: string, host: HTMLElement): void;
  /** Called when the expanded node changes, so host toolbars/back state stay in sync. */
  onExpand?(id: string | undefined): void;
}
/** Where the space under the hint begins. */
const BELOW_HINT = 74,
  /** How near a port a wire has to end to mean it: one that takes it, or one that something else could lead to. */
  REACH = 46,
  ON = 22,
  DISC = "M-8 0a8 8 0 1 0 16 0a8 8 0 1 0-16 0",
  /** Said on a wire by its shape, because its color says what goes through it. */
  SIGNS: Readonly<Record<string, string>> = {
    run: `${DISC}M-2-4L2.500 0L-2 4`,
    done: `${DISC}M-3.500.5L-1 3L3.500-2.500`,
    failed: `${DISC}M-3-3L3 3M3-3L-3 3`,
  };

/** Remembers what is focused inside, to focus its twin after a part of the page is drawn again. */
function keepFocus(root: HTMLElement) {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || !root.contains(el)) return () => undefined;
  const { side, port } = el.dataset,
    twin = port
      ? `[data-side="${side}"][data-port="${CSS.escape(port)}"]`
      : el.id
        ? `#${CSS.escape(el.id)}`
        : el.matches(".card-expand")
          ? ".card-expand"
          : "",
    range =
      (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) &&
      el.selectionStart !== null
        ? ([el.selectionStart, el.selectionEnd] as const)
        : undefined;
  return (next: HTMLElement) => {
    if (el.isConnected && document.activeElement === el) return;
    const to = (twin && next.querySelector<HTMLElement>(twin)) || next;
    to.focus({ preventScroll: true });
    if (range && (to instanceof HTMLInputElement || to instanceof HTMLTextAreaElement))
      to.setSelectionRange(...range);
  };
}

export class CanvasView {
  private board: Board;
  private face: Face;
  private readonly act: CanvasActions;
  private readonly view = $("view");
  private readonly world = $("world");
  private readonly wires = document.getElementById("wires") as unknown as SVGSVGElement;
  private readonly cards = $("cards");
  private readonly parts = new Map<string, CardParts>();
  private lines = new Map<string, WireParts>();
  private feedbackLine?: SVGPathElement;
  private readonly camera = new Camera();
  private held: Held | undefined;
  private loose: { x: number; y: number } | undefined;
  /** Pure view state for the currently expanded card; never persisted to graph or undo stack. */
  private _expandedId: string | undefined;
  /** Temporary visual offsets pushing colliding cards clear of the expanded card. */
  private shifts: ReturnType<typeof clearOf> = new Map();
  /** Holds the settings of the open card where the zoom leaves no room to read them on it. */
  private readonly inspector = h("section", {
    id: "inspector",
    role: "group",
    "data-act": "",
    hidden: true,
  });
  private size = { w: 0, h: 0 };
  /** Cards that were off screen when they last changed. */
  private stale = false;
  private catchingUp = false;
  private highlightedAddedNodes = new Set<string>();
  private highlightedChangedNodes = new Set<string>();
  private highlightedAddedWires = new Set<string>();
  private highlightTimer: ReturnType<typeof setTimeout> | undefined;
  private layoutFrame: number | undefined;
  private readonly cardObserver: ResizeObserver;
  private observedEl: HTMLElement | undefined;
  /** Where each canvas was left, so coming back to it shows the same part. */
  private readonly places = new WeakMap<Board, Pick<Camera, "x" | "y" | "zoom">>();

  get expandedId() {
    return this._expandedId;
  }

  constructor(board: Board, face: Face, act: CanvasActions) {
    this.act = act;
    this.board = board;
    this.face = face;
    this.cardObserver = new ResizeObserver(() => this.scheduleLayout());
    this.view.append(this.inspector);
    this.pointers();
    this.size = { w: this.view.clientWidth, h: this.view.clientHeight };
    // A thread can change width without crossing a media breakpoint, even while Studio is hidden.
    new ResizeObserver(() => {
      const w = this.view.clientWidth;
      if (w && w !== this.size.w) this.resize();
      else if (w) this.size.h = this.view.clientHeight;
      this.updateSettingsHeight();
      this.scheduleLayout();
    }).observe(this.view);
  }

  /** Shows another canvas. Answers false when it was never on screen, so it has no place yet. */
  show(board: Board, face: Face) {
    this.clearExpansion(false);
    this.places.set(this.board, { x: this.camera.x, y: this.camera.y, zoom: this.camera.zoom });
    this.camera.moved();
    clearTimeout(this.highlightTimer);
    this.highlightedAddedNodes.clear();
    this.highlightedChangedNodes.clear();
    this.highlightedAddedWires.clear();
    this.board = board;
    this.face = face;
    this.held = undefined;
    this.loose = undefined;
    this.parts.clear();
    this.cards.replaceChildren();
    const place = this.places.get(board);
    if (place) Object.assign(this.camera, place);
    this.render();
    return place !== undefined;
  }

  /** Highlights nodes and wires modified remotely (e.g. by a background Studio agent) with a finite timeout. */
  highlightChanges(diff: {
    readonly addedNodes: readonly string[];
    readonly changedNodes: readonly string[];
    readonly addedWires: readonly string[];
  }) {
    if (!diff.addedNodes.length && !diff.changedNodes.length && !diff.addedWires.length) return;
    clearTimeout(this.highlightTimer);
    this.highlightedAddedNodes = new Set(diff.addedNodes);
    this.highlightedChangedNodes = new Set(diff.changedNodes);
    this.highlightedAddedWires = new Set(diff.addedWires);
    this.applyHighlights();
    this.drawWires();
    const first = diff.addedNodes[0] ?? diff.changedNodes[0];
    if (first && this.parts.has(first)) this.reveal(first);
    this.highlightTimer = setTimeout(() => {
      this.highlightedAddedNodes.clear();
      this.highlightedChangedNodes.clear();
      this.highlightedAddedWires.clear();
      this.applyHighlights();
      this.drawWires();
    }, 3600);
  }

  private applyHighlights() {
    for (const [id, part] of this.parts) {
      const added = this.highlightedAddedNodes.has(id);
      const changed = !added && this.highlightedChangedNodes.has(id);
      part.el.classList.toggle("agent-added", added);
      part.el.classList.toggle("agent-changed", changed);
      const header = part.el.querySelector("header");
      if (!header) continue;
      let tag = header.querySelector<HTMLElement>(".agent-tag");
      if (added || changed) {
        if (!tag) {
          tag = h("span", { class: "agent-tag" });
          header.insertBefore(tag, part.expandBtn);
        }
        tag.textContent = added ? "נוסף" : "עודכן";
      } else {
        tag?.remove();
      }
    }
  }

  private updateSettingsHeight() {
    const h = this.view.clientHeight || window.innerHeight || 640;
    const max = this.inspector.hidden
      ? Math.max(180, Math.min(440, Math.floor(h - 190))) / Math.max(1, this.camera.zoom)
      : Math.max(140, Math.min(440, Math.floor(h * 0.56)));
    this.view.style.setProperty("--settings-height", `${max}px`);
  }

  private scheduleLayout() {
    if (this.layoutFrame !== undefined) return;
    this.layoutFrame = requestAnimationFrame(() => {
      this.layoutFrame = undefined;
      this.layoutShifts();
      this.drawWires();
    });
  }

  /** Makes room around the open card. The graph keeps the places that were saved. */
  private layoutShifts() {
    const open = this.parts.get(this._expandedId ?? ""),
      node = this.board.node(this._expandedId),
      cards = this.board.graph.nodes.flatMap((n) => {
        const el = this.parts.get(n.id)?.el;
        if (!el) return [];
        // A wide card stands a little to the left of where it is saved.
        const lead = el.offsetLeft - Number.parseFloat(el.style.left);
        return [{ n, el, id: n.id, x: n.x + lead, y: n.y, w: el.offsetWidth, h: el.offsetHeight }];
      });
    let left: number | undefined;
    this.shifts = new Map();
    if (open?.el.classList.contains("expanded") && node) {
      const w = open.el.offsetWidth,
        box: Box = {
          id: node.id,
          x: Math.round(node.x + 104 - w / 2),
          y: node.y,
          w,
          h: open.el.offsetHeight,
        };
      left = box.x;
      this.shifts = clearOf(
        box,
        cards.filter((c) => c.id !== node.id),
      );
    }
    for (const { n, el, id } of cards) {
      const shift = this.shifts.get(id),
        x = el === open?.el && left !== undefined ? left : n.x + (shift?.dx ?? 0);
      el.style.left = `${x}px`;
      el.style.top = `${n.y + (shift?.dy ?? 0)}px`;
    }
  }

  /** Puts the settings on the open card, or next to the graph where the card cannot hold them. */
  private seat(id: string, part: CardParts) {
    const { width } = openAt(this.camera.zoom, this.view.clientWidth || window.innerWidth),
      { el, settingsEl, foot } = part,
      beside = width === undefined;
    el.classList.toggle("expanded", !beside);
    this.inspector.hidden = !beside;
    if (width) this.view.style.setProperty("--open-width", `${width}px`);
    if (settingsEl.parentElement !== (beside ? this.inspector : el)) {
      const focus = keepFocus(settingsEl),
        top = settingsEl.scrollTop;
      if (beside) {
        const title = this.face.title(id);
        this.inspector.setAttribute("aria-label", title);
        fill(
          this.inspector,
          h(
            "header",
            {},
            h("h2", { dir: "auto" }, title),
            iconButton("סגירת הגדרות", "close", () => this.collapse()),
          ),
          settingsEl,
        );
      } else foot.after(settingsEl);
      settingsEl.scrollTop = top;
      focus(settingsEl);
    }
    this.updateSettingsHeight();
  }

  private clearExpansion(notify = true, restore = true) {
    const prev = this._expandedId;
    if (!prev) return;
    this._expandedId = undefined;
    if (this.observedEl) {
      this.cardObserver.unobserve(this.observedEl);
      this.observedEl = undefined;
    }
    const part = this.parts.get(prev);
    if (part) {
      part.el.classList.remove("expanded");
      part.expandBtn.setAttribute("aria-expanded", "false");
      part.expandBtn.setAttribute("aria-label", "פתיחת הגדרות");
      part.settingsEl.hidden = true;
      part.settingsEl.replaceChildren();
      part.foot.after(part.settingsEl);
    }
    this.inspector.hidden = true;
    if (restore && this.camera.restore()) this.apply();
    this.layoutShifts();
    this.drawWires();
    if (notify) this.act.onExpand?.(undefined);
  }

  /** Expands a single node card inline on the canvas without altering the saved graph. */
  expand(id: string) {
    if (!this.board.node(id)) return;
    const already = this._expandedId === id;
    if (already) return;
    // The next card opens at the same zoom, and closing that one brings the first view back.
    this.clearExpansion(false, false);
    const part = this.parts.get(id);
    if (!part) return;

    this.board.wire = undefined;
    this.held = undefined;
    this.board.selected = id;
    this._expandedId = id;
    const head = () => ({
      x: part.el.offsetLeft + part.el.offsetWidth / 2,
      y: part.el.offsetTop,
    });
    const before = head();
    const { zoom } = openAt(this.camera.zoom, this.view.clientWidth || window.innerWidth);
    const raised = zoom !== this.camera.zoom;
    if (raised) this.camera.raise(zoom, before, before);
    this.seat(id, part);
    part.expandBtn.setAttribute("aria-expanded", "true");
    part.expandBtn.setAttribute("aria-label", "סגירת הגדרות");
    part.settingsEl.hidden = false;
    this.act.renderSettings(id, part.settingsEl);

    if (this.observedEl) this.cardObserver.unobserve(this.observedEl);
    this.observedEl = part.el;
    this.cardObserver.observe(part.el);

    this.layoutShifts();
    if (raised) this.camera.raise(zoom, before, head());
    this.apply();

    this.select();
    this.reveal(id);
    this.act.onExpand?.(id);
  }

  collapse() {
    const id = this._expandedId;
    if (!id) return;
    const part = this.parts.get(id),
      at = document.activeElement,
      inside = part?.settingsEl.contains(at) || this.inspector.contains(at);
    this.clearExpansion(true);
    this.select();
    if (inside) part?.el.focus({ preventScroll: true });
  }

  /** Leaves the innermost thing that is open. Answers false when nothing was. */
  escape() {
    if (this.held) this.drop();
    else if (this.board.wire) {
      this.board.wire = undefined;
      this.select();
    } else if (this._expandedId) this.collapse();
    else return false;
    return true;
  }

  /** Refreshes the open card's inline settings while preserving active input focus & scroll. */
  refreshExpanded(force = false) {
    const id = this._expandedId;
    if (!id) return;
    if (!this.board.node(id)) {
      this.clearExpansion(true);
      return;
    }
    const part = this.parts.get(id);
    if (!part) return;
    const active = document.activeElement;
    if (!force && part.settingsEl.contains(active) && active?.matches("input, textarea, select")) {
      return;
    }
    const focus = keepFocus(part.settingsEl);
    const top = part.settingsEl.scrollTop;
    this.act.renderSettings(id, part.settingsEl);
    part.settingsEl.scrollTop = top;
    focus(part.settingsEl);
    this.scheduleLayout();
  }

  private slider(id: string, field: Extract<Field, { type: "range" }>) {
    let dragging = false;
    const output = h("span", { class: "num" }),
      input = h("input", {
        type: "range",
        dir: "ltr",
        min: field.min,
        max: field.max,
        step: field.step,
        "aria-label": field.label,
        oninput: () => {
          dragging = true;
          show();
        },
        onchange: () => {
          dragging = false;
          this.board.setParam(id, field.id, Number(input.value));
        },
      }),
      show = () => {
        output.textContent =
          field.id === "volume"
            ? Math.round(Number(input.value) * 100) + "%"
            : input.value + (field.unit ? ` ${field.unit}` : "");
      },
      sync = () => {
        if (dragging) return;
        input.value = String(this.board.node(id)!.params[field.id] ?? field.value);
        show();
      };
    sync();
    return { el: h("div", { class: "dial", "data-act": "" }, output, input), sync };
  }

  render() {
    const { graph } = this.board;
    const full = new Set(
      graph.wires.flatMap((w) => [`${w.from}:out:${w.out}`, `${w.to}:in:${w.in}`]),
    );
    const speakerRoles = this.face.speakers?.(graph);

    if (this._expandedId && !graph.nodes.some((n) => n.id === this._expandedId)) {
      this.clearExpansion(true);
    }

    const wanted = new Set(graph.nodes.map((n) => n.id));
    for (const [id, part] of this.parts) {
      if (!wanted.has(id)) {
        if (this.observedEl === part.el) {
          this.cardObserver.unobserve(part.el);
          this.observedEl = undefined;
        }
        part.el.remove();
        this.parts.delete(id);
      }
    }

    const ordered: HTMLElement[] = [];
    for (const n of graph.nodes) {
      const def = this.board.def(n.id),
        role = speakerRoles?.get(n.id),
        solo =
          !role &&
          !graph.nodes.some(
            (other) =>
              other !== n && Math.abs(other.y - n.y) < 100 && Math.abs(other.x - n.x) < 282,
          ),
        inPorts = this.portsOf(n.id, "in"),
        outPorts = this.portsOf(n.id, "out"),
        range = def.fields.find(
          (f): f is Extract<Field, { type: "range" }> =>
            f.type === "range" &&
            (typeof f.compact === "function" ? f.compact(n.params) : f.compact === true) &&
            (!f.when || f.when(n.params)),
        ),
        sig = JSON.stringify([
          n.type,
          solo,
          role ?? "",
          range?.id ?? "",
          inPorts.map((p) => `${p.id}:${portName(p, n.params)}:${full.has(`${n.id}:in:${p.id}`)}`),
          outPorts.map(
            (p) => `${p.id}:${portName(p, n.params)}:${full.has(`${n.id}:out:${p.id}`)}`,
          ),
        ]);

      const existing = this.parts.get(n.id);
      if (existing && existing.sig === sig) {
        const nextTitle = this.face.title(n.id);
        if (existing.titleEl.textContent !== nextTitle) existing.titleEl.textContent = nextTitle;
        existing.sync?.();
        if (this._expandedId !== n.id) {
          const shift = this.shifts.get(n.id);
          existing.el.style.left = `${n.x + (shift?.dx ?? 0)}px`;
          existing.el.style.top = `${n.y + (shift?.dy ?? 0)}px`;
        }
        ordered.push(existing.el);
        continue;
      }

      const port = def.outputs[0] ?? def.inputs[0],
        tone =
          role === "other"
            ? "--speakers"
            : role === "mine"
              ? "--primary-ink"
              : port
                ? this.board.kit.kinds[port.kind]!.color
                : "--text",
        live = h("div", { class: "live" }),
        foot = h("footer"),
        settingsEl = h("section", { class: "node-settings", "data-act": "", hidden: true }),
        dial = range && this.slider(n.id, range),
        face = this.face.card(n.id, live),
        titleEl = h("h2", {}, this.face.title(n.id)),
        isExpanded = this._expandedId === n.id,
        expandBtn = h(
          "button",
          {
            type: "button",
            class: "ib card-expand",
            "data-act": "",
            "aria-expanded": String(isExpanded),
            "aria-label": isExpanded ? "סגירת הגדרות" : "פתיחת הגדרות",
            onclick: (e: Event) => {
              e.stopPropagation();
              if (this._expandedId === n.id) this.collapse();
              else this.expand(n.id);
            },
          },
          icon("down"),
        ) as HTMLButtonElement,
        ports = (side: "in" | "out", list = this.portsOf(n.id, side)) =>
          h(
            "div",
            { class: `ports ${side}`, style: `--n:${list.length}` },
            list.map((p) => {
              const name = portName(p, n.params),
                color = this.board.kit.kinds[p.kind]!.color;
              return h(
                "button",
                {
                  type: "button",
                  class: `port${full.has(`${n.id}:${side}:${p.id}`) ? " full" : ""}`,
                  style: `--c:var(${color})`,
                  "data-shape": color.slice(2),
                  "data-node": n.id,
                  "data-port": p.id,
                  "data-side": side,
                  onkeydown: (e: Event) => {
                    const { key } = e as KeyboardEvent;
                    if (key !== "Enter" && key !== " ") return;
                    e.preventDefault();
                    this.press(e.currentTarget as HTMLElement);
                  },
                  "aria-label": `${side === "in" ? "כניסה" : "יציאה"}: ${name}`,
                },
                h("b"),
                list.length > 1 ? h("small", { dir: "auto" }, name) : undefined,
              );
            }),
          ),
        cls = [
          "card",
          solo ? "solo" : "",
          role ? `speaker-pair speaker-${role}` : "",
          isExpanded ? "expanded" : "",
        ]
          .filter(Boolean)
          .join(" "),
        el = h(
          "article",
          {
            class: cls,
            "data-id": n.id,
            tabindex: "0",
            style: `left:${n.x}px;top:${n.y}px;--tone:var(${tone})`,
            onkeydown: (e: Event) => {
              const key = (e as KeyboardEvent).key;
              if (key === "Enter" && e.target === e.currentTarget) {
                if (this._expandedId === n.id) this.collapse();
                else this.expand(n.id);
              }
            },
          },
          ports("in", inPorts),
          h(
            "header",
            {},
            icon(def.icon),
            titleEl,
            role
              ? h("span", { class: "speaker-tag" }, role === "mine" ? "אני · לטיוטה" : "תצוגה בלבד")
              : undefined,
            face.button,
            expandBtn,
          ),
          live,
          dial?.el,
          foot,
          settingsEl,
          ports("out", outPorts),
        );

      if (isExpanded) {
        settingsEl.hidden = false;
        this.act.renderSettings(n.id, settingsEl);
        if (this.observedEl) this.cardObserver.unobserve(this.observedEl);
        this.observedEl = el;
        this.cardObserver.observe(el);
      }
      const focus = existing && keepFocus(existing.el),
        top = existing?.settingsEl.scrollTop ?? 0,
        part = { el, titleEl, foot, expandBtn, settingsEl, face, sig, sync: dial?.sync };
      if (existing) {
        existing.el.replaceWith(el);
        existing.settingsEl.remove();
      }
      this.parts.set(n.id, part);
      if (isExpanded) {
        this.seat(n.id, part);
        settingsEl.scrollTop = top;
      }
      focus?.(el);
      ordered.push(el);
    }

    // Only touch DOM order when nodes were added or reordered.
    if (
      this.cards.children.length !== ordered.length ||
      ordered.some((el, i) => this.cards.children[i] !== el)
    ) {
      for (const el of ordered) {
        if (!el.isConnected) this.cards.append(el);
      }
    }

    this.apply();
    this.tick();
    this.layoutShifts();
    this.applyHighlights();
    this.select();
  }

  /** Measure once, after mounting. Saved coordinates can predate taller cards or new steps. */
  overlaps() {
    const boxes = Array.from(this.parts.values(), ({ el }) => ({
      x: el.offsetLeft,
      y: el.offsetTop,
      w: el.offsetWidth,
      h: el.offsetHeight,
    }));
    return boxes.some((a, i) =>
      boxes.some(
        (b, j) => j < i && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h,
      ),
    );
  }
  height = (id: string) => this.parts.get(id)?.el.offsetHeight ?? 110;
  select() {
    for (const [id, p] of this.parts) {
      p.el.classList.toggle("sel", id === this.board.selected || id === this._expandedId);
    }
    this.drawWires();
    this.drawHint();
  }

  tick() {
    const { path } = this.face,
      { x, y, zoom } = this.camera,
      w = this.view.clientWidth,
      h = this.view.clientHeight,
      // Everything is measured before anything is written, so the page is laid out once.
      shown = Array.from(this.parts, ([id, { el }]) => {
        if (!w || id === this._expandedId) return true;
        const left = el.offsetLeft * zoom + x,
          top = el.offsetTop * zoom + y;
        return (
          left < w + 80 &&
          top < h + 80 &&
          left + el.offsetWidth * zoom > -80 &&
          top + el.offsetHeight * zoom > -80
        );
      });
    this.stale = shown.includes(false);
    let i = 0;
    for (const [id, p] of this.parts) {
      const tone = this.face.tone?.(id) ?? "";
      if (p.el.dataset.tone !== tone) p.el.dataset.tone = tone;
      p.el.classList.toggle("flowing", this.face.active?.(id) ?? false);
      p.el.classList.toggle("lit", path?.has(id) ?? false);
      p.el.classList.toggle("faded", path !== undefined && !path.has(id));
      const [text, look] = this.face.foot(id);
      if (p.foot.textContent !== text) p.foot.textContent = text;
      p.el.classList.toggle("failed", look === "failed");
      p.el.classList.toggle("slow", look === "slow");
      p.el.classList.toggle("off", look === "off");
      if (shown[i++]) p.face.update();
    }
    const toneOf = this.wireTones();
    for (const parts of this.lines.values()) this.sign(parts, toneOf);
  }

  private portsOf = (id: string, side: "in" | "out") =>
    this.board.ports(id, side === "in" ? "inputs" : "outputs");
  private portAt(id: string, side: "in" | "out", port: string) {
    const el = this.parts.get(id)?.el;
    if (!el) return undefined;
    const list = this.portsOf(id, side),
      i = list.findIndex((p) => p.id === port);
    if (i < 0) return undefined;
    // Use rendered offsets so wires track expanded cards and temporary shifts.
    const x = el.offsetLeft + (el.offsetWidth * (2 * i + 1)) / (2 * list.length);
    return { x, y: side === "in" ? el.offsetTop : el.offsetTop + el.offsetHeight };
  }
  private bend(a: { x: number; y: number }, b: { x: number; y: number }) {
    return Math.max(36, Math.min(140, Math.abs(b.y - a.y) / 2 + Math.abs(b.x - a.x) / 8));
  }
  private curve(a: { x: number; y: number }, b: { x: number; y: number }) {
    const bend = this.bend(a, b);
    return `M${a.x} ${a.y}C${a.x} ${a.y + bend} ${b.x} ${b.y - bend} ${b.x} ${b.y}`;
  }
  /** A wire that would vanish behind a card on its way goes around it. */
  private route(w: Wire, a: { x: number; y: number }, b: { x: number; y: number }) {
    const stops = [a];
    const sorted = this.board.graph.nodes
      .map((n) => ({ id: n.id, el: this.parts.get(n.id)?.el }))
      .filter((x): x is { id: string; el: HTMLElement } => x.el !== undefined)
      .toSorted((p, q) => p.el.offsetTop - q.el.offsetTop);
    for (const { id, el } of sorted) {
      const from = stops.at(-1)!;
      if (id === w.from || id === w.to) continue;
      const top = el.offsetTop,
        left = el.offsetLeft,
        right = left + el.offsetWidth,
        bottom = top + el.offsetHeight;
      if (top < from.y || bottom > b.y || b.y <= from.y) continue;
      const xAt = (y: number) => {
          const at = (y - from.y) / (b.y - from.y);
          return from.x + (b.x - from.x) * at * at * (3 - 2 * at);
        },
        x = xAt((top + bottom) / 2);
      if ([xAt(top), x, xAt(bottom)].every((at) => at < left - 6 || at > right + 6)) continue;
      const side = x < (left + right) / 2 ? left - 16 : right + 16;
      stops.push({ x: side, y: top }, { x: side, y: bottom });
    }
    const all = [...stops, b],
      from = all[Math.floor(all.length / 2) - 1]!,
      to = all[Math.floor(all.length / 2)]!;
    return {
      d: all
        .slice(1)
        .map((stop, i) => this.curve(all[i]!, stop))
        .join(""),
      x: (from.x + to.x) / 2,
      y: (from.y + to.y) / 2,
      turn: Math.atan2(to.y - from.y - this.bend(from, to), to.x - from.x),
    };
  }
  private wireTones() {
    const { face } = this;
    return face.wireTones?.() ?? ((wire: Wire) => face.tone?.(wire));
  }
  /** Says on a wire what goes on there. */
  private sign({ wire, line, sign }: WireParts, toneOf: (wire: Wire) => string | undefined) {
    const { face } = this,
      tone = toneOf(wire) ?? "",
      active = face.active?.(wire) ?? false,
      look =
        tone === "failed"
          ? "failed"
          : active
            ? "run"
            : tone === "passed" || (!tone && line.classList.contains("lit"))
              ? "done"
              : "";
    if (line.dataset.tone !== tone) line.dataset.tone = tone;
    line.classList.toggle("flowing", active);
    if (sign.dataset.look === look) return;
    sign.dataset.look = look;
    sign.setAttribute("d", SIGNS[look] ?? "");
  }
  private drawWires() {
    const path = (cls: string) => {
        const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
        p.setAttribute("class", cls);
        return p;
      },
      { face } = this,
      { kit, graph } = this.board,
      seen = face.path ? graph.wires : drawn(kit, graph),
      lines = new Map<string, WireParts>(),
      toneOf = this.wireTones(),
      shown: SVGElement[] = [];
    graph.wires.forEach((w, i) => {
      const a = this.portAt(w.from, "out", w.out),
        b = this.portAt(w.to, "in", w.in);
      if (!a || !b || !seen.includes(w)) return;
      const out = this.board.def(w.from).outputs.find((p) => p.id === w.out)!,
        into = this.board.def(w.to).inputs.find((p) => p.id === w.in)!,
        kind = out.kind === ANY ? into.kind : out.kind,
        key = wireKey(w),
        on = this.board.wire !== undefined && wireKey(this.board.wire) === key,
        { d, x, y, turn } = this.route(w, a, b),
        faded = face.path
          ? !(face.path.has(w.from) && face.path.has(w.to) && (face.took?.(w) ?? true))
          : (face.idle?.(w.from) ?? false) || (face.idle?.(w.to) ?? false),
        parts: WireParts = {
          ...(this.lines.get(key) ?? {
            under: path("under"),
            line: path("line"),
            sign: path("sign"),
            grab: path("grab"),
          }),
          wire: w,
        },
        { under, line, sign, grab } = parts;
      if (line.getAttribute("d") !== d) {
        for (const p of [under, line, grab]) p.setAttribute("d", d);
        sign.style.setProperty("--x", `${x}px`);
        sign.style.setProperty("--y", `${y}px`);
        sign.style.setProperty("--turn", `${turn}rad`);
      }
      const color = `var(${kit.kinds[kind]!.color})`;
      if (line.getAttribute("stroke") !== color)
        for (const p of [line, sign]) p.setAttribute("stroke", color);
      under.classList.toggle("on", on);
      line.classList.toggle("on", on);
      line.classList.toggle("faded", faded);
      line.classList.toggle("lit", face.path !== undefined && !faded);
      line.classList.toggle("wire-added", this.highlightedAddedWires.has(key));
      grab.dataset.wire = String(i);
      this.sign(parts, toneOf);
      lines.set(key, parts);
      shown.push(under, line, sign, grab);
    });
    this.lines = lines;
    const feedback = face.feedback?.();
    if (feedback) {
      const from = this.parts.get(feedback.from)?.el,
        to = this.parts.get(feedback.to)?.el;
      if (from && to) {
        const arrow = (this.feedbackLine ??= path("line feedback")),
          right = (el: HTMLElement) => el.offsetLeft + el.offsetWidth,
          middle = (el: HTMLElement) => el.offsetTop + el.offsetHeight / 2,
          y = middle(from),
          end = middle(to),
          x = right(to) + 3,
          edge = Math.max(right(from), right(to)) + 28;
        // The usual layout is vertical. When dragged side by side, return along the bottom edge.
        if (Math.abs(y - end) > 24) {
          const bend = Math.sign(end - y) * 10;
          arrow.setAttribute(
            "d",
            `M${right(from)} ${y} H${edge - 10} q10 0 10 ${bend} V${end - bend} q0 ${bend} -10 ${bend} H${x} m8 -6 l-8 6 8 6`,
          );
        } else {
          const start = from.offsetLeft + from.offsetWidth / 2,
            finish = to.offsetLeft + to.offsetWidth / 2,
            bottom = to.offsetTop + to.offsetHeight + 3;
          arrow.setAttribute(
            "d",
            `M${start} ${from.offsetTop + from.offsetHeight} V${Math.max(bottom, from.offsetTop + from.offsetHeight) + 24} H${finish} V${bottom} m-6 8 l6 -8 6 8`,
          );
        }
        arrow.setAttribute("aria-label", feedback.label);
        arrow.classList.toggle("lit", feedback.applied);
        arrow.classList.toggle(
          "faded",
          !feedback.applied && (face.path !== undefined || !!face.idle?.(feedback.from)),
        );
        shown.push(arrow);
      }
    }
    if (this.held && this.loose) {
      const at = this.portAt(this.held.id, this.held.side, this.held.port.id)!,
        loose = path("new");
      loose.setAttribute(
        "d",
        this.held.side === "out" ? this.curve(at, this.loose) : this.curve(this.loose, at),
      );
      shown.push(loose);
    }
    const { children } = this.wires;
    if (children.length !== shown.length || shown.some((el, i) => children[i] !== el))
      this.wires.replaceChildren(...shown);
  }
  private drawHint() {
    const el = $("hint"),
      { held } = this,
      { wire } = this.board;
    for (const p of this.cards.querySelectorAll<HTMLElement>(".port")) {
      const ok = held && this.fits(held, p),
        itself =
          held?.id === p.dataset.node &&
          held?.side === p.dataset.side &&
          held?.port.id === p.dataset.port;
      p.classList.toggle("yes", ok === true);
      p.classList.toggle("held", itself);
      const no = held !== undefined && !ok && !itself && !this.bridge(held, p);
      p.classList.toggle("no", no);
      p.setAttribute("aria-disabled", String(no));
      p.setAttribute("aria-pressed", String(itself));
      p.tabIndex = no ? -1 : 0;
    }
    this.world.classList.toggle("holding", held !== undefined);
    const { banner, none = "" } = this.face;
    $("none").textContent = none;
    el.hidden = !held && !wire && !banner;
    if (held) {
      fill(
        el,
        h("span", {}, held.side === "out" ? "לאן זה ממשיך מכאן?" : "מאיפה זה מגיע לכאן?"),
        this.act.offers(this.placeAt(held))
          ? button("צומת חדש", "plus", () => this.pickFromHeld(), { class: "b" })
          : undefined,
        iconButton("ביטול", "close", () => this.drop()),
      );
    } else if (wire && isFixed(this.board.kit, this.board.graph, wire))
      fill(
        el,
        h("span", {}, "החיבור הזה קבוע"),
        this.between(wire),
        iconButton("סגירה", "close", () => {
          this.board.wire = undefined;
          this.select();
        }),
      );
    else if (wire)
      fill(
        el,
        button("ניתוק", "cut", () => this.board.disconnect(wire), { class: "b" }),
        this.between(wire),
        iconButton("סגירה", "close", () => {
          this.board.wire = undefined;
          this.select();
        }),
      );
    else if (banner)
      fill(
        el,
        banner.details
          ? button(banner.text, "page", banner.details, { class: "b quiet" })
          : h("span", {}, banner.text),
        iconButton("סגירה", "close", () => banner.close()),
      );
  }
  private between(wire: Wire) {
    return this.act.offers({ wire })
      ? button("צומת באמצע", "plus", () => this.act.pick({ wire }), { class: "b" })
      : undefined;
  }
  private placeAt({ id, side, port }: Held): Near {
    const end = { id, port: port.id };
    return side === "out" ? { from: end } : { to: end };
  }
  private pickFromHeld(at?: { x: number; y: number }) {
    const { held } = this;
    if (!held) return;
    this.drop();
    this.act.pick({ ...this.placeAt(held), ...(at ? { at } : {}) });
  }
  private bridge(held: Held, el: HTMLElement): Near | undefined {
    if (el.dataset.side === held.side || el.dataset.node === held.id) return undefined;
    const { from, out, to, in: into } = this.wireTo(held, el),
      near = { from: { id: from, port: out }, to: { id: to, port: into } };
    return this.board.follows(from, to) || !this.act.offers(near) ? undefined : near;
  }
  private fits(held: Held, el: HTMLElement) {
    return el.dataset.side !== held.side && !this.board.problem(this.wireTo(held, el));
  }
  private wireTo(held: Held, el: HTMLElement): Wire {
    const id = el.dataset.node!,
      port = el.dataset.port!;
    return held.side === "out"
      ? { from: held.id, out: held.port.id, to: id, in: port }
      : { from: id, out: port, to: held.id, in: held.port.id };
  }
  private hold(el: HTMLElement) {
    const id = el.dataset.node!,
      side = el.dataset.side as "in" | "out",
      def = this.board.def(id);
    this.held = {
      id,
      side,
      port: (side === "in" ? def.inputs : def.outputs).find((p) => p.id === el.dataset.port)!,
    };
    this.board.wire = undefined;
  }
  /** Starts a connection from the keyboard, or ends the one that waits for its other side. */
  private press(port: HTMLElement) {
    const { held } = this;
    if (held && port.classList.contains("held")) return this.drop();
    if (held && this.fits(held, port)) return this.connect(port);
    const between = held && this.bridge(held, port);
    if (between) {
      this.drop();
      this.act.pick(between);
      return;
    }
    this.hold(port);
    this.select();
  }
  private drop() {
    this.held = undefined;
    this.loose = undefined;
    this.select();
  }
  private connect(el: HTMLElement) {
    const wire = this.wireTo(this.held!, el);
    this.drop();
    if (!this.board.connect(wire)) return;
    this.board.tidy(this.height, false);
    this.fit();
  }

  private apply() {
    this.world.style.transform = `translate(${this.camera.x}px, ${this.camera.y}px) scale(${this.camera.zoom})`;
    this.world.classList.toggle("far", this.camera.zoom < 0.5 && !this._expandedId);
    const dot = 20 * this.camera.zoom * (this.camera.zoom < 0.5 ? 2 : 1);
    this.view.style.backgroundSize = `${dot}px ${dot}px`;
    this.view.style.backgroundPosition = `${this.camera.x}px ${this.camera.y}px`;
    this.wires.style.setProperty("--zoom", String(this.camera.zoom));
    // Steps, so a pinch does not measure every card again in every frame.
    const reach = String(Math.min(1.5, Math.ceil(4 / Math.min(1, this.camera.zoom)) / 4));
    if (this.world.dataset.reach !== reach) {
      this.world.dataset.reach = reach;
      this.world.style.setProperty("--reach", reach);
    }
    if (this.stale && !this.catchingUp) {
      this.catchingUp = true;
      setTimeout(() => {
        this.catchingUp = false;
        this.tick();
      }, 125);
    }
  }
  private toWorld(clientX: number, clientY: number) {
    const r = this.view.getBoundingClientRect();
    return {
      x: (clientX - r.left - this.camera.x) / this.camera.zoom,
      y: (clientY - r.top - this.camera.y) / this.camera.zoom,
    };
  }
  zoomBy(f: number, clientX?: number, clientY?: number) {
    const r = this.view.getBoundingClientRect(),
      px = (clientX ?? r.left + r.width / 2) - r.left,
      py = (clientY ?? r.top + r.height / 2) - r.top,
      next = Math.min(2, Math.max(0.22, this.camera.zoom * f));
    this.camera.x = px - ((px - this.camera.x) * next) / this.camera.zoom;
    this.camera.y = py - ((py - this.camera.y) * next) / this.camera.zoom;
    this.camera.moved();
    this.camera.zoom = next;
    this.apply();
  }
  private clear = (id: string) =>
    this.face.banner || this.board.def(id).inputs.length ? BELOW_HINT : 28;
  uncover() {
    const top =
      Math.min(...this.board.graph.nodes.map((n) => n.y)) * this.camera.zoom + this.camera.y;
    if (top < 0 || top >= BELOW_HINT) return;
    this.camera.y += BELOW_HINT - top;
    this.apply();
  }
  resize() {
    const was = this.size,
      w = this.view.clientWidth,
      h = this.view.clientHeight,
      { camera } = this,
      { shows } = camera;
    if (!w) return;
    this.size = { w, h };
    const part = this.parts.get(this._expandedId ?? "");
    if (this._expandedId && part) {
      camera.shift((w - was.w) / 2, 0);
      this.seat(this._expandedId, part);
      this.layoutShifts();
      this.reveal(this._expandedId);
      return;
    }
    if (shows === "all") return this.fit();
    if (!was.w || shows === "begin") return this.begin();
    if (shows) {
      const targets = this.board.graph.nodes.filter((n) => shows.includes(n.id));
      if (targets.length) return this.fit(targets);
    }
    camera.shift((w - was.w) / 2, (h - was.h) / 2);
    this.apply();
  }
  fit(nodes = this.board.graph.nodes) {
    this.camera.moved();
    this.camera.shows = nodes === this.board.graph.nodes ? "all" : nodes.map((n) => n.id);
    if (!nodes.length) return;
    const r = this.view.getBoundingClientRect(),
      cards = nodes.map((n) => this.parts.get(n.id)!.el),
      left = Math.min(...cards.map((el) => el.offsetLeft)),
      right = Math.max(...cards.map((el) => el.offsetLeft + el.offsetWidth)),
      top = Math.min(...cards.map((el) => el.offsetTop)),
      bottom = Math.max(...cards.map((el) => el.offsetTop + el.offsetHeight)),
      zoom = Math.min((r.width - 24) / (right - left), (r.height - 56) / (bottom - top), 1.1),
      above = Math.max(...nodes.map((n) => this.clear(n.id) - (n.y - top) * zoom));
    this.camera.zoom = Math.max(0.22, Math.min(zoom, (r.height - above - 28) / (bottom - top)));
    this.camera.x = (r.width - (left + right) * this.camera.zoom) / 2;
    this.camera.y = Math.max(
      above - top * this.camera.zoom,
      (r.height - (top + bottom) * this.camera.zoom) / 2,
    );
    this.apply();
  }
  begin() {
    this.fit();
    const { nodes } = this.board.graph,
      { width, height } = this.view.getBoundingClientRect(),
      top = Math.min(...nodes.map((n) => n.y)),
      visible = nodes.filter((n) => n.y < top + Math.max(160, height - 96)),
      cards = visible.map((n) => this.parts.get(n.id)!.el),
      left = Math.min(...cards.map((el) => el.offsetLeft)),
      across = Math.max(...cards.map((el) => el.offsetLeft + el.offsetWidth)) - left,
      readable = width >= 760 ? 0.86 : Math.min(1, Math.max(0.73, (width - 24) / across));
    if (this.camera.zoom >= readable || !nodes.length) return;
    const first = nodes.filter((n) => n.y < top + 40),
      middle =
        across * readable <= width - 23
          ? left + across / 2
          : first.reduce((a, n) => a + n.x + 104, 0) / first.length;
    const extent = Math.max(...visible.map((n) => n.y + this.height(n.id))) - top;
    this.camera.shows = "begin";
    this.camera.zoom = Math.min(readable, Math.max(0.8, (height - 38) / extent));
    this.camera.x = width / 2 - middle * this.camera.zoom;
    this.camera.y = 18 - top * this.camera.zoom;
    this.apply();
  }
  spot(near?: { from?: string; to?: string; wire?: Wire }) {
    const a = near?.from ?? near?.wire?.from ?? (near?.to ? undefined : this.board.selected),
      b = near?.to ?? near?.wire?.to,
      free = (x: number, y: number) => {
        while (
          this.board.graph.nodes.some((n) => Math.abs(n.x - x) < 200 && Math.abs(n.y - y) < 100)
        )
          x += 236;
        return { x, y };
      };
    const from = this.board.node(a),
      to = this.board.node(b);
    if (from && to) return { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
    if (from) return free(from.x, from.y + this.height(from.id) + 72);
    if (to) return free(to.x, to.y - 180);
    const r = this.view.getBoundingClientRect(),
      c = this.toWorld(r.left + r.width / 2, r.top + r.height / 2);
    return free(c.x - 104, c.y - 50);
  }
  reveal(id: string) {
    const n = this.board.node(id),
      card = this.parts.get(id)?.el;
    if (!n || !card) return;
    const r = this.view.getBoundingClientRect(),
      x = card.offsetLeft * this.camera.zoom + this.camera.x,
      y = card.offsetTop * this.camera.zoom + this.camera.y,
      w = card.offsetWidth * this.camera.zoom,
      t = card.offsetHeight * this.camera.zoom,
      above = this.clear(id),
      floor = r.height - (this.inspector.hidden ? 56 : this.inspector.offsetHeight + 72);
    if (w > r.width - 16) this.camera.x = (r.width - w) / 2 - card.offsetLeft * this.camera.zoom;
    else if (x < 12) this.camera.x += 12 - x;
    else if (x + w > r.width - 12) this.camera.x -= x + w - r.width + 12;
    if (y < above) this.camera.y += above - y;
    else if (y + t > floor) this.camera.y -= Math.min(y - above, y + t - floor);
    this.apply();
  }

  private pointers() {
    const down = new Map<number, { x: number; y: number }>();
    let mode: "none" | "pan" | "node" | "wire" | "pinch" = "none",
      moved = false,
      id = "",
      from = { x: 0, y: 0 },
      origin = { x: 0, y: 0 },
      before = "",
      target: Element | undefined,
      wasHeld = false,
      bridge: Near | undefined,
      span = 0;
    const portUnder = (x: number, y: number, fits = this.fits.bind(this), reach = REACH) => {
      let best: HTMLElement | undefined,
        near = reach;
      for (const p of this.cards.querySelectorAll<HTMLElement>(".port")) {
        if (!this.held || !fits(this.held, p)) continue;
        const r = p.firstElementChild!.getBoundingClientRect(),
          d = Math.hypot(r.left + r.width / 2 - x, r.top + r.height / 2 - y);
        if (d < near) {
          near = d;
          best = p;
        }
      }
      return best;
    };
    const under = <T extends Element>(x: number, y: number, what: string) =>
        document.elementsFromPoint(x, y).filter((el): el is T => el.matches(what)),
      nearest = <T>(all: readonly T[], far: (one: T) => number) =>
        all.map((one) => [far(one), one] as const).toSorted((a, b) => a[0] - b[0])[0]?.[1],
      // The areas to touch are larger than what they are for, so they can lie on each other.
      portAt = (x: number, y: number) =>
        nearest(under<HTMLElement>(x, y, ".port"), (el) => {
          const r = el.firstElementChild!.getBoundingClientRect();
          return Math.hypot(r.left + r.width / 2 - x, r.top + r.height / 2 - y);
        }),
      wireAt = (x: number, y: number) =>
        nearest(under<SVGPathElement>(x, y, ".grab"), (el) => {
          const at = this.toWorld(x, y),
            length = el.getTotalLength();
          let far = Infinity;
          for (let i = 0; i <= 40; i++) {
            const p = el.getPointAtLength((length * i) / 40);
            far = Math.min(far, Math.hypot(p.x - at.x, p.y - at.y));
          }
          return far;
        });
    this.view.addEventListener("pointerdown", (e) => {
      const el = e.target as Element;
      if (el.closest("[data-act], .node-settings, #tools, #hint, #undo-fab")) return;
      if (e.button > 1) return;
      this.view.setPointerCapture(e.pointerId);
      down.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (down.size === 2) {
        if (mode === "node" && moved) this.settle(before);
        if (mode === "wire") this.drop();
        const [a, b] = [...down.values()] as [{ x: number; y: number }, { x: number; y: number }];
        span = Math.hypot(a.x - b.x, a.y - b.y);
        from = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        mode = "pinch";
        moved = true;
        return;
      }
      if (down.size > 2) return;
      moved = false;
      from = { x: e.clientX, y: e.clientY };
      const port = el.closest(".port") ? portAt(e.clientX, e.clientY) : undefined,
        card = el.closest<HTMLElement>(".card");
      target = port ?? el;
      if (port) {
        mode = "wire";
        wasHeld = this.held !== undefined && this.fits(this.held, port);
        bridge = this.held && !wasHeld ? this.bridge(this.held, port) : undefined;
        if (!wasHeld && !bridge) this.hold(port);
      } else if (card) {
        // Expanded cards only drag from their header, keeping body scroll/selection natural.
        if (card.classList.contains("expanded") && !el.closest("header")) return;
        mode = "node";
        id = card.dataset.id!;
        const n = this.board.node(id)!;
        origin = { x: n.x, y: n.y };
        before = JSON.stringify(this.board.graph);
      } else {
        mode = "pan";
        origin = { x: this.camera.x, y: this.camera.y };
      }
    });
    this.view.addEventListener("pointermove", (e) => {
      if (!down.has(e.pointerId)) return;
      down.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (mode === "pinch") {
        const [a, b] = [...down.values()];
        if (!a || !b) return;
        const now = Math.hypot(a.x - b.x, a.y - b.y),
          mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        this.camera.x += mid.x - from.x;
        this.camera.y += mid.y - from.y;
        this.zoomBy(now / (span || 1), mid.x, mid.y);
        span = now;
        from = mid;
        return;
      }
      const dx = e.clientX - from.x,
        dy = e.clientY - from.y;
      if (!moved && Math.hypot(dx, dy) < 8) return;
      moved = true;
      if (mode === "pan") {
        this.camera.moved();
        this.camera.x = origin.x + dx;
        this.camera.y = origin.y + dy;
        this.apply();
      } else if (mode === "node") {
        const n = this.board.node(id);
        if (!n) return;
        n.x = Math.round(origin.x + dx / this.camera.zoom);
        n.y = Math.round(origin.y + dy / this.camera.zoom);
        this.scheduleLayout();
      } else if (mode === "wire" && this.held && !wasHeld && !bridge) {
        const first = !this.loose;
        this.loose = this.toWorld(e.clientX, e.clientY);
        const near = portUnder(e.clientX, e.clientY);
        if (near) {
          const r = near.firstElementChild!.getBoundingClientRect();
          this.loose = this.toWorld(r.left + r.width / 2, r.top + r.height / 2);
        }
        this.scheduleLayout();
        if (first) this.drawHint();
      }
    });
    let after: (() => void) | undefined;
    const settleTap = () => {
      const f = after;
      after = undefined;
      f?.();
    };
    const tap = (f: () => void) => {
      after = f;
      setTimeout(settleTap, 60);
    };
    this.view.addEventListener("click", settleTap);
    const up = (e: PointerEvent) => {
      if (!down.delete(e.pointerId)) return;
      if (mode === "pinch") {
        if (!down.size) mode = "none";
        else {
          const [rest] = down.values();
          mode = "pan";
          from = rest!;
          origin = { x: this.camera.x, y: this.camera.y };
        }
        return;
      }
      const was = mode;
      mode = "none";
      if (e.type === "pointercancel") {
        if (was === "node" && moved) this.settle(before);
        if (was === "wire") this.drop();
        return;
      }
      if (was === "node") {
        if (moved) this.settle(before);
        else {
          this.board.wire = undefined;
          this.held = undefined;
          const nodeId = id;
          tap(() => {
            if (this._expandedId === nodeId) {
              this.collapse();
              this.board.selected = nodeId;
              this.board.tell("select");
            } else {
              this.expand(nodeId);
              this.board.tell("select");
            }
          });
        }
      } else if (was === "wire") {
        const port = target!.closest<HTMLElement>(".port")!;
        const lead = (near: Near) =>
          tap(() => {
            this.drop();
            this.act.pick(near);
          });
        if (wasHeld && !moved) {
          this.connect(port);
        } else if (bridge && !moved) lead(bridge);
        else if (moved && this.held) {
          const to = portUnder(e.clientX, e.clientY),
            other = to
              ? undefined
              : portUnder(
                  e.clientX,
                  e.clientY,
                  (held, p) => this.bridge(held, p) !== undefined,
                  ON,
                );
          if (to) this.connect(to);
          else if (other) lead(this.bridge(this.held, other)!);
          else {
            const at = this.toWorld(e.clientX, e.clientY);
            tap(() => this.pickFromHeld(at));
          }
        } else this.select();
      } else if (was === "pan" && !moved) {
        const path = target!.closest(".grab") ? wireAt(e.clientX, e.clientY) : undefined;
        if (this._expandedId) this.collapse();
        if (path) {
          this.held = undefined;
          this.board.selected = undefined;
          this.board.wire = this.board.graph.wires[Number(path.dataset.wire)];
        } else {
          this.held = undefined;
          this.board.selected = undefined;
          this.board.wire = undefined;
        }
        this.board.tell("select");
      }
    };
    this.view.addEventListener("pointerup", up);
    this.view.addEventListener("pointercancel", up);
    this.view.addEventListener(
      "wheel",
      (e) => {
        if ((e.target as Element).closest(".node-settings")) return;
        e.preventDefault();
        if (e.ctrlKey || !e.shiftKey)
          this.zoomBy(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0014)), e.clientX, e.clientY);
        else {
          this.camera.moved();
          this.camera.x -= e.deltaY + e.deltaX;
          this.apply();
        }
      },
      { passive: false },
    );
  }
  /** Turns a finished drag into one undo step. */
  private settle(before: string) {
    const now = JSON.stringify(this.board.graph.nodes.map((n) => [n.id, n.x, n.y]));
    const was = JSON.parse(before) as Graph;
    for (const n of this.board.graph.nodes) {
      const old = was.nodes.find((v) => v.id === n.id);
      if (old) {
        n.x = old.x;
        n.y = old.y;
      }
    }
    this.board.change((g) => {
      for (const [id, x, y] of JSON.parse(now) as [string, number, number][]) {
        const n = g.nodes.find((v) => v.id === id);
        if (n) {
          n.x = x;
          n.y = y;
        }
      }
    });
  }
}

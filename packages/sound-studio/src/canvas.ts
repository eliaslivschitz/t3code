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
  /** The cards on the way a shown run took. Without it nothing is lit or faded. */
  readonly path?: { has(id: string): boolean } | undefined;
  /** Whether that run took a wire between two of its cards. Without it, all of them. */
  took?(wire: Wire): boolean;
  /** Switched off, so its wires carry nothing. */
  idle?(id: string): boolean;
  /** Said above the canvas until it is closed, such as which run is shown. */
  readonly banner?: { readonly text: string; close(): void } | undefined;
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
interface Place {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}
/** Where the space under the hint begins. */
const BELOW_HINT = 74,
  /** How near a port a wire has to end to mean it: one that takes it, or one that something else could lead to. */
  REACH = 46,
  ON = 22,
  CLEARANCE = 48;

export class CanvasView {
  private board: Board;
  private face: Face;
  private readonly act: CanvasActions;
  private readonly view = $("view");
  private readonly world = $("world");
  private readonly wires = document.getElementById("wires") as unknown as SVGSVGElement;
  private readonly cards = $("cards");
  private readonly parts = new Map<string, CardParts>();
  private readonly lines = new Map<Wire, SVGPathElement>();
  private x = 0;
  private y = 0;
  private zoom = 1;
  private fitted: readonly string[] | "all" | undefined;
  private held: Held | undefined;
  private loose: { x: number; y: number } | undefined;
  /** Pure view state for the currently expanded card; never persisted to graph or undo stack. */
  private _expandedId: string | undefined;
  /** Temporary visual offsets pushing colliding cards clear of the expanded card. */
  private readonly shifts = new Map<string, { dx: number; dy: number }>();
  private highlightedAddedNodes = new Set<string>();
  private highlightedChangedNodes = new Set<string>();
  private highlightedAddedWires = new Set<string>();
  private highlightTimer: ReturnType<typeof setTimeout> | undefined;
  private layoutFrame: number | undefined;
  private readonly cardObserver: ResizeObserver;
  private observedEl: HTMLElement | undefined;
  /** Where each canvas was left, so coming back to it shows the same part. */
  private readonly places = new WeakMap<Board, Place>();

  get expandedId() {
    return this._expandedId;
  }

  constructor(board: Board, face: Face, act: CanvasActions) {
    this.act = act;
    this.board = board;
    this.face = face;
    this.cardObserver = new ResizeObserver(() => this.scheduleLayout());
    this.pointers();
    // A thread can change width without crossing a media breakpoint, even while Studio is hidden.
    let width = this.view.clientWidth;
    new ResizeObserver(() => {
      const next = this.view.clientWidth;
      if (next && next !== width) {
        width = next;
        this.resize();
      }
      this.updateSettingsHeight();
      this.scheduleLayout();
    }).observe(this.view);
  }

  /** Shows another canvas. Answers false when it was never on screen, so it has no place yet. */
  show(board: Board, face: Face) {
    this.places.set(this.board, { x: this.x, y: this.y, zoom: this.zoom });
    this.clearExpansion(false);
    clearTimeout(this.highlightTimer);
    this.highlightedAddedNodes.clear();
    this.highlightedChangedNodes.clear();
    this.highlightedAddedWires.clear();
    this.board = board;
    this.fitted = undefined;
    this.face = face;
    this.held = undefined;
    this.loose = undefined;
    this.parts.clear();
    this.cards.replaceChildren();
    const place = this.places.get(board);
    if (place) ({ x: this.x, y: this.y, zoom: this.zoom } = place);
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
    const max = Math.max(180, Math.min(440, Math.floor(h - 190)));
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

  /** Computes non-persistent visual shifts so neighbors clear the expanded card by at least 48px. */
  private layoutShifts() {
    const expId = this._expandedId;
    const expPart = expId ? this.parts.get(expId) : undefined;
    const expNode = expId ? this.board.node(expId) : undefined;
    if (!expId || !expPart || !expNode) {
      this.shifts.clear();
      for (const n of this.board.graph.nodes) {
        const p = this.parts.get(n.id);
        if (p) {
          p.el.style.left = `${n.x}px`;
          p.el.style.top = `${n.y}px`;
        }
      }
      return;
    }

    // Center the wider expanded card on the base 208px node spine (n.x + 104) without changing saved n.x.
    // Note: collapsed .solo cards also align to n.x + 104 via margin-left: -32px.
    const expW = expPart.el.offsetWidth;
    const expH = expPart.el.offsetHeight;
    const expLeft = Math.round(expNode.x + 104 - expW / 2);
    const expTop = expNode.y;
    expPart.el.style.left = `${expLeft}px`;
    expPart.el.style.top = `${expTop}px`;

    const expRect = {
      left: expLeft - 12,
      right: expLeft + expW + 12,
      top: expTop - 12,
      bottom: expTop + expH + CLEARANCE,
    };

    // Determine vertical push needed for cards colliding with the expanded body.
    this.shifts.clear();
    let maxDy = 0;
    for (const n of this.board.graph.nodes) {
      if (n.id === expId) continue;
      const p = this.parts.get(n.id);
      if (!p) continue;
      const w = p.el.offsetWidth;
      const h = p.el.offsetHeight;
      const left = n.x;
      const right = n.x + w;
      const top = n.y;
      const bottom = n.y + h;
      const overlapsX = left < expRect.right && right > expRect.left;
      const overlapsY = top < expRect.bottom && bottom > expRect.top;
      if (!overlapsX || !overlapsY) continue;
      // Same-row neighbors shift sideways; downstream rows shift downward.
      if (Math.abs(n.y - expTop) < 90) {
        const pushRight = left + w / 2 >= expLeft + expW / 2;
        const dx = pushRight
          ? Math.ceil(expRect.right + 16 - left)
          : Math.floor(expRect.left - 16 - right);
        this.shifts.set(n.id, { dx, dy: 0 });
      } else if (n.y > expTop) {
        maxDy = Math.max(maxDy, Math.ceil(expRect.bottom - top));
      }
    }
    if (maxDy > 0) {
      for (const n of this.board.graph.nodes) {
        if (n.id === expId || n.y <= expTop) continue;
        const cur = this.shifts.get(n.id);
        this.shifts.set(n.id, { dx: cur?.dx ?? 0, dy: maxDy });
      }
    }

    for (const n of this.board.graph.nodes) {
      if (n.id === expId) continue;
      const p = this.parts.get(n.id);
      if (!p) continue;
      const shift = this.shifts.get(n.id);
      p.el.style.left = `${n.x + (shift?.dx ?? 0)}px`;
      p.el.style.top = `${n.y + (shift?.dy ?? 0)}px`;
    }
  }

  private clearExpansion(notify = true) {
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
    }
    this.layoutShifts();
    this.drawWires();
    if (notify) this.act.onExpand?.(undefined);
  }

  /** Expands a single node card inline on the canvas without altering the saved graph. */
  expand(id: string) {
    if (!this.board.node(id)) return;
    const already = this._expandedId === id;
    if (already) return;
    this.clearExpansion(false);
    const part = this.parts.get(id);
    if (!part) return;

    this.board.wire = undefined;
    this.held = undefined;
    this.board.selected = id;
    this._expandedId = id;
    this.updateSettingsHeight();

    // Remember visual center before zooming to readable 1x scale.
    const r = this.view.getBoundingClientRect();
    const beforeW = part.el.offsetWidth;
    const beforeH = part.el.offsetHeight;
    const cx = (part.el.offsetLeft + beforeW / 2) * this.zoom + this.x;
    const cy = (part.el.offsetTop + beforeH / 2) * this.zoom + this.y;

    part.el.classList.add("expanded");
    part.expandBtn.setAttribute("aria-expanded", "true");
    part.expandBtn.setAttribute("aria-label", "סגירת הגדרות");
    part.settingsEl.hidden = false;
    this.act.renderSettings(id, part.settingsEl);

    if (this.observedEl) this.cardObserver.unobserve(this.observedEl);
    this.observedEl = part.el;
    this.cardObserver.observe(part.el);

    this.layoutShifts();
    if (this.zoom !== 1) {
      this.zoom = 1;
      const afterX = part.el.offsetLeft + part.el.offsetWidth / 2;
      const afterY = part.el.offsetTop + Math.min(part.el.offsetHeight / 2, 160);
      this.x = Math.min(r.width - 16, Math.max(16, cx)) - afterX;
      this.y = Math.min(r.height - 60, Math.max(40, cy)) - afterY;
      this.fitted = undefined;
      this.apply();
    }

    this.select();
    this.reveal(id);
    this.act.onExpand?.(id);
  }

  collapse() {
    if (!this._expandedId) return;
    this.clearExpansion(true);
    this.select();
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
    const focusId =
      active instanceof HTMLElement && part.settingsEl.contains(active) ? active.id : "";
    const top = part.settingsEl.scrollTop;
    this.act.renderSettings(id, part.settingsEl);
    part.settingsEl.scrollTop = top;
    if (focusId) {
      const el = document.getElementById(focusId);
      if (el instanceof HTMLElement) el.focus({ preventScroll: true });
    }
    this.scheduleLayout();
  }

  private slider(id: string, field: Extract<Field, { type: "range" }>) {
    const value = this.board.node(id)!.params[field.id],
      output = h("span", { class: "num" }),
      input = h("input", {
        type: "range",
        dir: "ltr",
        min: field.min,
        max: field.max,
        step: field.step,
        "aria-label": field.label,
        oninput: () => show(),
        onchange: () => this.board.setParam(id, field.id, Number(input.value)),
      }),
      show = () => {
        output.textContent =
          field.id === "volume"
            ? Math.round(Number(input.value) * 100) + "%"
            : input.value + (field.unit ? ` ${field.unit}` : "");
      };
    input.value = String(value ?? field.value);
    show();
    return h("div", { class: "dial", "data-act": "" }, output, input);
  }

  /** Identifies dual-speaker ("אני + קולות אחרים") sibling pairs for side-by-side layout. */
  private dualSpeakerRoles(graph: Graph): ReadonlyMap<string, "mine" | "other"> {
    const other = graph.nodes.find((n) => n.type === "other-voices");
    if (!other) return new Map();
    const roles = new Map<string, "mine" | "other">([[other.id, "other"]]);
    const mine =
      graph.nodes.find((n) => n.type === "draft") ??
      graph.nodes.find(
        (n) =>
          n.id !== other.id &&
          (n.type === "zipformer" || n.type === "gate-text" || n.type === "whisper") &&
          !graph.wires.some((w) => w.from === n.id && w.to === other.id) &&
          !graph.wires.some((w) => w.from === n.id),
      );
    if (mine) roles.set(mine.id, "mine");
    return roles;
  }

  render() {
    const { graph } = this.board;
    const full = new Set(
      graph.wires.flatMap((w) => [`${w.from}:out:${w.out}`, `${w.to}:in:${w.in}`]),
    );
    const speakerRoles = this.dualSpeakerRoles(graph);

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
        role = speakerRoles.get(n.id),
        solo =
          !role &&
          !graph.nodes.some(
            (other) =>
              other !== n && Math.abs(other.y - n.y) < 100 && Math.abs(other.x - n.x) < 282,
          ),
        inPorts = this.portsOf(n.id, "in"),
        outPorts = this.portsOf(n.id, "out"),
        sig = JSON.stringify([
          n.type,
          solo,
          role ?? "",
          inPorts.map((p) => `${p.id}:${portName(p, n.params)}:${full.has(`${n.id}:in:${p.id}`)}`),
          outPorts.map(
            (p) => `${p.id}:${portName(p, n.params)}:${full.has(`${n.id}:out:${p.id}`)}`,
          ),
        ]);

      const existing = this.parts.get(n.id);
      if (existing && existing.sig === sig) {
        const nextTitle = this.face.title(n.id);
        if (existing.titleEl.textContent !== nextTitle) existing.titleEl.textContent = nextTitle;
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
              ? "--primary"
              : port
                ? this.board.kit.kinds[port.kind]!.color
                : "--text",
        live = h("div", { class: "live" }),
        foot = h("footer"),
        settingsEl = h("section", { class: "node-settings", "data-act": "", hidden: true }),
        range = def.fields.find(
          (f) =>
            f.type === "range" &&
            (!f.when || f.when(n.params)) &&
            (n.type === "shader_effect" ||
              n.type === "vision_model" ||
              n.type === "highpass" ||
              n.type === "listen" ||
              (n.type === "gain" && !n.params.auto)),
        ),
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
              const name = portName(p, n.params);
              return h(
                "div",
                {
                  class: `port${full.has(`${n.id}:${side}:${p.id}`) ? " full" : ""}`,
                  style: `--c:var(${this.board.kit.kinds[p.kind]!.color})`,
                  "data-node": n.id,
                  "data-port": p.id,
                  "data-side": side,
                  role: "button",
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
          range?.type === "range" ? this.slider(n.id, range) : undefined,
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
      if (existing) existing.el.replaceWith(el);
      this.parts.set(n.id, { el, titleEl, foot, expandBtn, settingsEl, face, sig });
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
    const { path } = this.face;
    const viewRect = this.view.getBoundingClientRect();
    for (const [id, p] of this.parts) {
      // A run can finish offscreen. Panning back after the last tick only moves the canvas.
      const tone = this.face.tone?.(id) ?? "";
      if (p.el.dataset.tone !== tone) p.el.dataset.tone = tone;
      p.el.classList.toggle("flowing", this.face.active?.(id) ?? false);
      p.el.classList.toggle("lit", path?.has(id) ?? false);
      p.el.classList.toggle("faded", path !== undefined && !path.has(id));
      // Skip live redraws on cards completely outside the viewport when zoomed/panned away.
      if (viewRect.width > 0 && id !== this._expandedId) {
        const left = p.el.offsetLeft * this.zoom + this.x;
        const top = p.el.offsetTop * this.zoom + this.y;
        const right = left + p.el.offsetWidth * this.zoom;
        const bottom = top + p.el.offsetHeight * this.zoom;
        if (
          right < -80 ||
          left > viewRect.width + 80 ||
          bottom < -80 ||
          top > viewRect.height + 80
        ) {
          continue;
        }
      }
      p.face.update();
      const [text, look] = this.face.foot(id);
      if (p.foot.textContent !== text) p.foot.textContent = text;
      p.el.classList.toggle("failed", look === "failed");
      p.el.classList.toggle("slow", look === "slow");
      p.el.classList.toggle("off", look === "off");
    }
    for (const [wire, line] of this.lines) {
      const tone = this.face.tone?.(wire) ?? "";
      if (line.dataset.tone !== tone) line.dataset.tone = tone;
      line.classList.toggle("flowing", this.face.active?.(wire) ?? false);
    }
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
  private curve(a: { x: number; y: number }, b: { x: number; y: number }) {
    const bend = Math.max(36, Math.min(140, Math.abs(b.y - a.y) / 2 + Math.abs(b.x - a.x) / 8));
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
    return [...stops, b]
      .slice(1)
      .map((to, i) => this.curve(stops[i]!, to))
      .join("");
  }
  private drawWires() {
    const NS = "http://www.w3.org/2000/svg",
      parts: SVGElement[] = [],
      add = (d: string, cls: string, color?: string) => {
        const p = document.createElementNS(NS, "path");
        p.setAttribute("d", d);
        p.setAttribute("class", cls);
        if (color) p.setAttribute("stroke", color);
        parts.push(p);
        return p;
      };
    const { face } = this,
      { kit, graph } = this.board,
      seen = face.path ? graph.wires : drawn(kit, graph);
    this.lines.clear();
    graph.wires.forEach((w, i) => {
      const a = this.portAt(w.from, "out", w.out),
        b = this.portAt(w.to, "in", w.in);
      if (!a || !b || !seen.includes(w)) return;
      const out = this.board.def(w.from).outputs.find((p) => p.id === w.out)!,
        into = this.board.def(w.to).inputs.find((p) => p.id === w.in)!,
        kind = out.kind === ANY ? into.kind : out.kind,
        on = this.board.wire === w,
        d = this.route(w, a, b),
        faded = face.path
          ? !(face.path.has(w.from) && face.path.has(w.to) && (face.took?.(w) ?? true))
          : (face.idle?.(w.from) ?? false) || (face.idle?.(w.to) ?? false),
        wireAdded = this.highlightedAddedWires.has(wireKey(w));
      const line = add(d, "line", `var(${kit.kinds[kind]!.color})`);
      if (on) line.classList.add("on");
      if (faded) line.classList.add("faded");
      else if (face.path) line.classList.add("lit");
      if (wireAdded) line.classList.add("wire-added");
      line.dataset.tone = face.tone?.(w) ?? "";
      if (face.active?.(w)) line.classList.add("flowing");
      this.lines.set(w, line);
      add(d, "grab").dataset.wire = String(i);
    });
    if (this.held && this.loose) {
      const at = this.portAt(this.held.id, this.held.side, this.held.port.id)!;
      add(
        this.held.side === "out" ? this.curve(at, this.loose) : this.curve(this.loose, at),
        "new",
      );
    }
    this.wires.replaceChildren(...parts);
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
      p.classList.toggle("no", held !== undefined && !ok && !itself && !this.bridge(held, p));
    }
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
        h("span", {}, banner.text),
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
    this.world.style.transform = `translate(${this.x}px, ${this.y}px) scale(${this.zoom})`;
    this.world.classList.toggle("far", this.zoom < 0.5 && !this._expandedId);
    const dot = 20 * this.zoom * (this.zoom < 0.5 ? 2 : 1);
    this.view.style.backgroundSize = `${dot}px ${dot}px`;
    this.view.style.backgroundPosition = `${this.x}px ${this.y}px`;
  }
  private toWorld(clientX: number, clientY: number) {
    const r = this.view.getBoundingClientRect();
    return {
      x: (clientX - r.left - this.x) / this.zoom,
      y: (clientY - r.top - this.y) / this.zoom,
    };
  }
  zoomBy(f: number, clientX?: number, clientY?: number) {
    const r = this.view.getBoundingClientRect(),
      px = (clientX ?? r.left + r.width / 2) - r.left,
      py = (clientY ?? r.top + r.height / 2) - r.top,
      next = Math.min(2, Math.max(0.22, this.zoom * f));
    this.x = px - ((px - this.x) * next) / this.zoom;
    this.y = py - ((py - this.y) * next) / this.zoom;
    this.fitted = undefined;
    this.zoom = next;
    this.apply();
  }
  private clear = (id: string) =>
    this.face.banner || this.board.def(id).inputs.length ? BELOW_HINT : 28;
  uncover() {
    const top = Math.min(...this.board.graph.nodes.map((n) => n.y)) * this.zoom + this.y;
    if (top < 0 || top >= BELOW_HINT) return;
    this.y += BELOW_HINT - top;
    this.apply();
  }
  resize() {
    if (this._expandedId) {
      this.layoutShifts();
      this.reveal(this._expandedId);
      return;
    }
    const fitted = this.fitted;
    if (fitted === "all") return this.fit();
    if (fitted) {
      const targets = this.board.graph.nodes.filter((n) => fitted.includes(n.id));
      if (targets.length) return this.fit(targets);
    }
    this.begin();
  }
  fit(nodes = this.board.graph.nodes) {
    this.fitted = nodes === this.board.graph.nodes ? "all" : nodes.map((n) => n.id);
    if (!nodes.length) return;
    const r = this.view.getBoundingClientRect(),
      cards = nodes.map((n) => this.parts.get(n.id)!.el),
      left = Math.min(...cards.map((el) => el.offsetLeft)),
      right = Math.max(...cards.map((el) => el.offsetLeft + el.offsetWidth)),
      top = Math.min(...cards.map((el) => el.offsetTop)),
      bottom = Math.max(...cards.map((el) => el.offsetTop + el.offsetHeight)),
      zoom = Math.min((r.width - 24) / (right - left), (r.height - 56) / (bottom - top), 1.1),
      above = Math.max(...nodes.map((n) => this.clear(n.id) - (n.y - top) * zoom));
    this.zoom = Math.max(0.22, Math.min(zoom, (r.height - above - 28) / (bottom - top)));
    this.x = (r.width - (left + right) * this.zoom) / 2;
    this.y = Math.max(above - top * this.zoom, (r.height - (top + bottom) * this.zoom) / 2);
    this.apply();
  }
  begin() {
    this.fit();
    const { nodes } = this.board.graph,
      { width, height } = this.view.getBoundingClientRect(),
      top = Math.min(...nodes.map((n) => n.y)),
      visible = nodes.filter((n) => n.y < top + Math.max(160, height - 96)),
      left = Math.min(...visible.map((n) => n.x)),
      across = Math.max(...visible.map((n) => n.x)) - left + 208,
      readable = width >= 760 ? 0.86 : Math.min(1, Math.max(0.73, (width - 24) / across));
    if (this.zoom >= readable || !nodes.length) return;
    const first = nodes.filter((n) => n.y < top + 40),
      middle =
        across * readable <= width - 23
          ? left + across / 2
          : first.reduce((a, n) => a + n.x + 104, 0) / first.length;
    const extent = Math.max(...visible.map((n) => n.y + this.height(n.id))) - top;
    this.fitted = undefined;
    this.zoom = Math.min(readable, Math.max(0.8, (height - 38) / extent));
    this.x = width / 2 - middle * this.zoom;
    this.y = 18 - top * this.zoom;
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
      x = card.offsetLeft * this.zoom + this.x,
      y = card.offsetTop * this.zoom + this.y,
      w = card.offsetWidth * this.zoom,
      t = card.offsetHeight * this.zoom,
      above = this.clear(id);
    if (w > r.width - 16) this.x = (r.width - w) / 2 - card.offsetLeft * this.zoom;
    else if (x < 12) this.x += 12 - x;
    else if (x + w > r.width - 12) this.x -= x + w - r.width + 12;
    if (y < above) this.y += above - y;
    else if (y + t > r.height - 56) this.y -= Math.min(y - above, y + t - (r.height - 56));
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
      target = el;
      moved = false;
      from = { x: e.clientX, y: e.clientY };
      const port = el.closest<HTMLElement>(".port"),
        card = el.closest<HTMLElement>(".card");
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
        origin = { x: this.x, y: this.y };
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
        this.x += mid.x - from.x;
        this.y += mid.y - from.y;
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
        this.fitted = undefined;
        this.x = origin.x + dx;
        this.y = origin.y + dy;
        this.apply();
      } else if (mode === "node") {
        const n = this.board.node(id),
          el = this.parts.get(id)?.el;
        if (!n || !el) return;
        n.x = Math.round(origin.x + dx / this.zoom);
        n.y = Math.round(origin.y + dy / this.zoom);
        if (this._expandedId === id) this.layoutShifts();
        else {
          el.style.left = `${n.x}px`;
          el.style.top = `${n.y}px`;
        }
        this.drawWires();
      } else if (mode === "wire" && this.held && !wasHeld && !bridge) {
        const first = !this.loose;
        this.loose = this.toWorld(e.clientX, e.clientY);
        const near = portUnder(e.clientX, e.clientY);
        if (near) {
          const r = near.firstElementChild!.getBoundingClientRect();
          this.loose = this.toWorld(r.left + r.width / 2, r.top + r.height / 2);
        }
        this.drawWires();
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
          origin = { x: this.x, y: this.y };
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
        const path = target!.closest<SVGElement>(".grab");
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
          this.x -= e.deltaY + e.deltaX;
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

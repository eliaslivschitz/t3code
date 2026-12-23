import type { App } from "./app.ts";
import { $, button, clock, fill, h, icon, iconButton, megabytes } from "./dom.ts";
import { lagOf, placesOf, rateOf, type NodeState } from "./engine.ts";
import { MODELS } from "./models.ts";
import {
  DEFS,
  KIND_NAMES,
  modelsOf,
  wireProblem,
  type NodeDef,
  type Port,
  type Wire,
} from "./registry.ts";
import type { Lane } from "./results.ts";
import { SR, type Kind, type SpeakerItem, type TextItem } from "./types.ts";

export const speakerColor = (n: number) => `hsl(${(205 + n * 137) % 360} 62% 55%)`;
export const DEVICE_NAMES = { cpu: "CPU", gpu: "GPU", npu: "NPU" } as const;
export const loadText = (rate: number) =>
  rate <= 1
    ? `עומס ${Math.max(1, Math.round(rate * 100))}%`
    : `איטי פי ${(Math.round(rate * 10) / 10).toLocaleString("he")} מהדיבור`;

interface Held {
  readonly id: string;
  readonly port: Port;
  readonly side: "in" | "out";
}
interface CardParts {
  readonly el: HTMLElement;
  readonly live: HTMLElement;
  readonly foot: HTMLElement;
  readonly play: HTMLElement | undefined;
  readonly update: (at: number, moving: boolean) => void;
}
export interface CanvasActions {
  /** Opens the list of nodes that can go in this place. */
  pick(near: {
    from?: { id: string; port: string; kind: Kind };
    to?: { id: string; port: string; kind: Kind };
    wire?: Wire;
    at?: { x: number; y: number };
  }): void;
  inspect(id: string): void;
}

export class CanvasView {
  private readonly app: App;
  private readonly act: CanvasActions;
  private readonly view = $("view");
  private readonly world = $("world");
  private readonly wires = document.getElementById("wires") as unknown as SVGSVGElement;
  private readonly cards = $("cards");
  private readonly parts = new Map<string, CardParts>();
  private x = 0;
  private y = 0;
  private zoom = 1;
  private held: Held | undefined;
  private loose: { x: number; y: number } | undefined;

  constructor(app: App, act: CanvasActions) {
    this.app = app;
    this.act = act;
    this.pointers();
    new ResizeObserver(() => this.drawWires()).observe(this.view);
  }

  render() {
    const { graph } = this.app;
    const full = new Set(
      graph.wires.flatMap((w) => [`${w.from}:out:${w.out}`, `${w.to}:in:${w.in}`]),
    );
    this.parts.clear();
    fill(
      this.cards,
      graph.nodes.map((n) => {
        const def = DEFS.get(n.type)!,
          audio = def.outputs.find((p) => p.kind === "audio"),
          live = h("div", { class: "live" }),
          foot = h("footer"),
          play = audio
            ? iconButton(
                "האזנה לנקודה הזאת",
                "play",
                () => void this.app.hear(`${n.id}.${audio.id}`),
                {
                  "data-act": "",
                },
              )
            : undefined,
          ports = (side: "in" | "out", list: readonly Port[]) =>
            h(
              "div",
              { class: `ports ${side}` },
              list.map((p) =>
                h(
                  "div",
                  {
                    class: `port k-${p.kind}${full.has(`${n.id}:${side}:${p.id}`) ? " full" : ""}`,
                    "data-node": n.id,
                    "data-port": p.id,
                    "data-side": side,
                    "data-kind": p.kind,
                    role: "button",
                    "aria-label": `${side === "in" ? "כניסה" : "יציאה"}: ${p.label}`,
                  },
                  h("b"),
                  list.length > 1 ? h("small", {}, p.label) : undefined,
                ),
              ),
            ),
          el = h(
            "div",
            {
              class: "card",
              "data-id": n.id,
              tabindex: "0",
              style: `left:${n.x}px;top:${n.y}px`,
              onkeydown: (e: Event) => {
                if ((e as KeyboardEvent).key === "Enter" && e.target === e.currentTarget)
                  this.act.inspect(n.id);
              },
            },
            ports("in", def.inputs),
            h("header", {}, icon(def.icon), h("h2", {}, this.title(n.id)), play),
            live,
            foot,
            ports("out", def.outputs),
          );
        this.parts.set(n.id, { el, live, foot, play, update: this.content(n.id, def, live) });
        return el;
      }),
    );
    this.apply();
    this.select();
    this.tick();
  }
  private title(id: string) {
    const n = this.app.node(id)!,
      def = DEFS.get(n.type)!;
    if (n.type === "clip") {
      const take = this.app.takes.find((t) => t.id === n.params.clip);
      return take?.name ?? "דוגמה בעברית";
    }
    if (def.voice && this.app.voicesOf(def.voice).length > 1 && n.type !== "diarize")
      return `${def.title.replace("?", "")}: ${this.app.voice(String(n.params.who), def.voice)?.name ?? ""}`;
    return def.title;
  }
  height = (id: string) => this.parts.get(id)?.el.offsetHeight ?? 110;
  select() {
    for (const [id, p] of this.parts) p.el.classList.toggle("sel", id === this.app.selected);
    this.drawWires();
    this.drawHint();
  }

  /** What a card shows while it works: the sound's level, the answer, the last words. */
  private content(id: string, def: NodeDef, live: HTMLElement): CardParts["update"] {
    const out = def.outputs[0] ?? def.inputs[0],
      lane = (): Lane | undefined =>
        this.app.results?.lanes.get(
          def.outputs.length
            ? `${id}.${out!.id}`
            : (this.app.graph.wires
                .filter((w) => w.to === id)
                .map((w) => `${w.from}.${w.out}`)[0] ?? ""),
        );
    if (!out) return () => undefined;
    if (out.kind === "audio") {
      const bar = h("i");
      live.append(h("div", { class: "meter" }, bar));
      return (at, moving) => {
        const l = lane(),
          v = moving && l?.kind === "audio" ? l.peaks.top((at - 0.15) * SR, (at + 0.05) * SR) : 0;
        bar.style.transform = `scaleX(${Math.min(1, Math.sqrt(v) * 1.15).toFixed(2)})`;
      };
    }
    if (out.kind === "gate") {
      const lamp = h("div", { class: "lamp" }),
        bar = h("i", { style: "background:var(--gate)" }),
        words = h("span", { class: "dim" });
      live.append(lamp, h("div", { class: "meter" }, bar), words);
      return (at) => {
        const l = lane(),
          ready = l?.kind === "gate",
          t = Math.min(at, ready ? (l.value.length * l.value.step) / SR - 0.01 : 0) * SR,
          v = ready ? l.value.at(t) : 0,
          on = ready && l.on.at(t) > 0;
        lamp.classList.toggle("on", on);
        bar.style.transform = `scaleX(${v.toFixed(2)})`;
        words.textContent = ready ? (on ? "כן" : "לא") : "";
      };
    }
    if (out.kind === "text") {
      const words = h("div", { class: "words" });
      live.append(words);
      return (at, moving) => {
        const l = lane();
        let last: TextItem | undefined;
        if (l?.kind === "text")
          for (const i of l.items.values())
            if ((!moving || i.t0 <= at + 0.3) && (!last || i.t0 >= last.t0)) last = i;
        const text = last?.text ?? "";
        words.textContent = text.length > 64 ? `…${text.slice(-62)}` : text;
      };
    }
    if (out.kind === "speakers") {
      let shown = "";
      return (at, moving) => {
        const l = lane(),
          now = new Map<number, SpeakerItem>();
        if (l?.kind === "speakers")
          for (const s of l.items.values())
            if (!moving || (s.t0 <= at && s.t1 >= at - 1.6)) now.set(s.speaker, s);
        const list = [...now.values()].toSorted((a, b) => a.speaker - b.speaker).slice(0, 3),
          key = list.map((s) => this.app.speakerName(s.speaker, s.me)).join();
        if (key === shown) return;
        shown = key;
        fill(
          live,
          list.map((s) =>
            h(
              "span",
              { class: "who", style: `--c:${speakerColor(s.speaker)}` },
              this.app.speakerName(s.speaker, s.me),
            ),
          ),
        );
      };
    }
    const words = h("div", { class: "words" });
    live.append(words);
    return (at, moving) => {
      const l = lane(),
        heard = l?.kind === "events" ? l.items.filter((e) => !moving || e.t0 <= at) : [],
        end = heard.reduce((t, e) => Math.max(t, e.t1), 0),
        last = heard.filter((e) => e.t1 > end - 0.1).toSorted((a, b) => b.p - a.p);
      words.textContent = last.length
        ? `${last
            .slice(0, 3)
            .map((e) => e.label)
            .join(", ")} · ${clock(last[0]!.t0)}`
        : "";
    };
  }
  /** Runs a few times a second while something moves, so it only touches text and transforms. */
  tick() {
    const { app } = this,
      { engine } = app,
      moving = engine.running || app.player.playing;
    for (const [id, p] of this.parts) {
      const s = app.state(id);
      // While working, every card shows the moment it has reached, not the moment being recorded.
      p.update(
        engine.running && !app.player.playing ? engine.head / SR - (s ? lagOf(s) : 0) : app.now,
        moving,
      );
      const [text, look] = this.footer(id, s);
      if (p.foot.textContent !== text) p.foot.textContent = text;
      p.el.classList.toggle("failed", look === "failed");
      p.el.classList.toggle("slow", look === "slow");
      p.el.classList.toggle("off", look === "off");
      if (p.play) {
        const on = app.hearing?.startsWith(`${id}.`) ?? false;
        if (p.play.classList.contains("on") !== on) {
          p.play.classList.toggle("on", on);
          fill(p.play, icon(on ? "pause" : "play"));
        }
      }
    }
  }
  private footer(id: string, s: NodeState | undefined): [string, string] {
    const n = this.app.node(id)!,
      def = DEFS.get(n.type)!,
      open = def.inputs.filter(
        (p) => !this.app.graph.wires.some((w) => w.to === id && w.in === p.id),
      );
    if (open.length)
      return [
        `חסר חיבור: ${open.map((p) => p.label).join(", ")}`,
        this.app.engine.running ? "off" : "",
      ];
    if (
      s &&
      s.status !== "failed" &&
      this.app.graph.wires.some((w) => w.to === id && this.app.state(w.from)?.status === "failed")
    )
      return ["נעצר: הצומת שלפניו נכשל", "off"];
    if (n.type === "mic") return [this.app.engine.phase === "live" ? "פתוח" : "בלי הגבלת זמן", ""];
    if (!modelsOf(n).length && !def.tool)
      return [s?.status === "failed" ? s.message : "", s?.status ?? ""];
    const cost = this.app.engine.running ? undefined : this.app.results?.costs[id],
      where = (cost?.devices ?? s?.ran ?? placesOf(n, this.app.here.native))
        .map((d) => DEVICE_NAMES[d])
        .join(" + ");
    if (!s || !this.app.engine.running) {
      if (s?.status === "failed") return [s.message, "failed"];
      return [cost ? `${where} · ${loadText(cost.rate)}` : where, ""];
    }
    if (s.status === "failed") return [s.message, "failed"];
    const tool = def.tool && this.app.engine.loads.has(`DesertAnt ${def.tool}`);
    if (tool) return ["מוריד את הכלי", ""];
    if (s.status === "run" && this.app.engine.held(s)) return ["מחכה לתשובה בסוף ההקלטה", ""];
    if (s.status === "load") {
      for (const m of modelsOf(n)) {
        const l = this.app.engine.loads.get(MODELS[m]!.label);
        if (l) return [`מוריד ${megabytes(l.got)} מתוך ${megabytes(l.total)}`, ""];
      }
      return ["טוען מודל", ""];
    }
    const lag = lagOf(s),
      rate = rateOf(s);
    if (s.status === "done") return [`${where} · ${loadText(rate)}`, ""];
    if (this.app.engine.phase === "live" && lag > 4)
      return [`${where} · מפגר ${clock(lag)}`, "slow"];
    return [rate ? `${where} · ${loadText(rate)}` : where, rate > 1 ? "slow" : ""];
  }

  private portAt(id: string, side: "in" | "out", port: string) {
    const n = this.app.node(id),
      el = this.parts.get(id)?.el;
    if (!n || !el) return undefined;
    const list = DEFS.get(n.type)![side === "in" ? "inputs" : "outputs"],
      i = list.findIndex((p) => p.id === port),
      // Matches `justify-content: space-around` of the port row, without asking for a layout.
      x = n.x + (el.offsetWidth * (2 * i + 1)) / (2 * list.length);
    return { x, y: side === "in" ? n.y : n.y + el.offsetHeight };
  }
  private curve(a: { x: number; y: number }, b: { x: number; y: number }) {
    const bend = Math.max(36, Math.min(140, Math.abs(b.y - a.y) / 2 + Math.abs(b.x - a.x) / 8));
    return `M${a.x} ${a.y}C${a.x} ${a.y + bend} ${b.x} ${b.y - bend} ${b.x} ${b.y}`;
  }
  /** A wire that would vanish behind a card on its way goes around it. */
  private route(w: Wire, a: { x: number; y: number }, b: { x: number; y: number }) {
    const stops = [a];
    for (const n of this.app.graph.nodes.toSorted((p, q) => p.y - q.y)) {
      const el = this.parts.get(n.id)?.el,
        from = stops.at(-1)!;
      if (!el || n.id === w.from || n.id === w.to) continue;
      const right = n.x + el.offsetWidth,
        bottom = n.y + el.offsetHeight;
      if (n.y < from.y || bottom > b.y) continue;
      // Close enough to the curve that `curve` draws between these two ends.
      const at = ((n.y + bottom) / 2 - from.y) / (b.y - from.y),
        x = from.x + (b.x - from.x) * at * at * (3 - 2 * at);
      if (x < n.x - 6 || x > right + 6) continue;
      const side = x < (n.x + right) / 2 ? n.x - 16 : right + 16;
      stops.push({ x: side, y: n.y }, { x: side, y: bottom });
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
    this.app.graph.wires.forEach((w, i) => {
      const a = this.portAt(w.from, "out", w.out),
        b = this.portAt(w.to, "in", w.in);
      if (!a || !b) return;
      const kind = DEFS.get(this.app.node(w.from)!.type)!.outputs.find((p) => p.id === w.out)!.kind,
        on = this.app.wire === w,
        d = this.route(w, a, b);
      add(d, `line${on ? " on" : ""}`, `var(--${kind})`);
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
      { wire } = this.app;
    for (const p of this.cards.querySelectorAll<HTMLElement>(".port")) {
      const ok = held && this.fits(held, p);
      p.classList.toggle("yes", ok === true);
      p.classList.toggle(
        "held",
        held?.id === p.dataset.node &&
          held?.side === p.dataset.side &&
          held?.port.id === p.dataset.port,
      );
      p.classList.toggle("no", held !== undefined && !ok && !p.classList.contains("held"));
    }
    el.hidden = !held && !wire;
    if (held)
      fill(
        el,
        h(
          "span",
          {},
          held.side === "out"
            ? `לאן להעביר ${KIND_NAMES[held.port.kind]}?`
            : `מאיפה להביא ${KIND_NAMES[held.port.kind]}?`,
        ),
        button("צומת חדש", "plus", () => this.pickFromHeld(), { class: "b" }),
        iconButton("ביטול", "close", () => this.drop()),
      );
    else if (wire)
      fill(
        el,
        button("ניתוק", "cut", () => this.app.disconnect(wire), { class: "b" }),
        button("צומת באמצע", "plus", () => this.act.pick({ wire }), { class: "b" }),
        iconButton("סגירה", "close", () => {
          this.app.wire = undefined;
          this.select();
        }),
      );
  }
  private pickFromHeld(at?: { x: number; y: number }) {
    const { held } = this;
    if (!held) return;
    this.drop();
    const end = { id: held.id, port: held.port.id, kind: held.port.kind };
    this.act.pick({
      ...(held.side === "out" ? { from: end } : { to: end }),
      ...(at ? { at } : {}),
    });
  }
  private fits(held: Held, el: HTMLElement) {
    if (el.dataset.kind !== held.port.kind || el.dataset.side === held.side) return false;
    return !wireProblem(this.app.graph, this.wireTo(held, el));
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
      def = DEFS.get(this.app.node(id)!.type)!;
    this.held = {
      id,
      side,
      port: (side === "in" ? def.inputs : def.outputs).find((p) => p.id === el.dataset.port)!,
    };
    this.app.wire = undefined;
  }
  private drop() {
    this.held = undefined;
    this.loose = undefined;
    this.select();
  }

  private apply() {
    this.world.style.transform = `translate(${this.x}px, ${this.y}px) scale(${this.zoom})`;
    this.world.classList.toggle("far", this.zoom < 0.5);
    const dot = 24 * this.zoom * (this.zoom < 0.5 ? 2 : 1);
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
    this.zoom = next;
    this.apply();
  }
  fit() {
    const { nodes } = this.app.graph;
    if (!nodes.length) return;
    const r = this.view.getBoundingClientRect(),
      left = Math.min(...nodes.map((n) => n.x)),
      right = Math.max(...nodes.map((n) => n.x + 208)),
      top = Math.min(...nodes.map((n) => n.y)),
      bottom = Math.max(...nodes.map((n) => n.y + this.height(n.id))),
      zoom = Math.min((r.width - 36) / (right - left), (r.height - 56) / (bottom - top), 1.1);
    this.zoom = Math.max(0.3, zoom);
    this.x = (r.width - (left + right) * this.zoom) / 2;
    this.y = Math.max(28 - top * this.zoom, (r.height - (top + bottom) * this.zoom) / 2);
    this.apply();
  }
  /** Where a new node goes when nothing says otherwise. */
  spot(near?: { from?: string; to?: string; wire?: Wire }) {
    const a = near?.from ?? near?.wire?.from ?? (near?.to ? undefined : this.app.selected),
      b = near?.to ?? near?.wire?.to,
      free = (x: number, y: number) => {
        while (this.app.graph.nodes.some((n) => Math.abs(n.x - x) < 200 && Math.abs(n.y - y) < 100))
          x += 236;
        return { x, y };
      };
    const from = this.app.node(a),
      to = this.app.node(b);
    if (from && to) return { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
    if (from) return free(from.x, from.y + this.height(from.id) + 72);
    if (to) return free(to.x, to.y - 180);
    const r = this.view.getBoundingClientRect(),
      c = this.toWorld(r.left + r.width / 2, r.top + r.height / 2);
    return free(c.x - 104, c.y - 50);
  }
  reveal(id: string) {
    const n = this.app.node(id);
    if (!n) return;
    const r = this.view.getBoundingClientRect(),
      x = n.x * this.zoom + this.x,
      y = n.y * this.zoom + this.y,
      w = 208 * this.zoom,
      t = this.height(id) * this.zoom;
    if (x < 8) this.x += 8 - x;
    else if (x + w > r.width - 8) this.x -= x + w - r.width + 8;
    if (y < 24) this.y += 24 - y;
    else if (y + t > r.height - 24) this.y -= y + t - r.height + 24;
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
      span = 0;
    const portUnder = (x: number, y: number) => {
      // A thumb covers the port, so the nearest fitting one within reach counts.
      let best: HTMLElement | undefined,
        near = 46;
      for (const p of this.cards.querySelectorAll<HTMLElement>(".port")) {
        if (!this.held || !this.fits(this.held, p)) continue;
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
      if (el.closest("[data-act], #tools, #hint")) return;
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
        if (!wasHeld) this.hold(port);
      } else if (card) {
        mode = "node";
        id = card.dataset.id!;
        const n = this.app.node(id)!;
        origin = { x: n.x, y: n.y };
        before = JSON.stringify(this.app.graph);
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
        this.x = origin.x + dx;
        this.y = origin.y + dy;
        this.apply();
      } else if (mode === "node") {
        const n = this.app.node(id),
          el = this.parts.get(id)?.el;
        if (!n || !el) return;
        n.x = Math.round(origin.x + dx / this.zoom);
        n.y = Math.round(origin.y + dy / this.zoom);
        el.style.left = `${n.x}px`;
        el.style.top = `${n.y}px`;
        this.drawWires();
      } else if (mode === "wire" && this.held && !wasHeld) {
        this.loose = this.toWorld(e.clientX, e.clientY);
        const near = portUnder(e.clientX, e.clientY);
        if (near) {
          const r = near.firstElementChild!.getBoundingClientRect();
          this.loose = this.toWorld(r.left + r.width / 2, r.top + r.height / 2);
        }
        this.drawWires();
        this.drawHint();
      }
    });
    // What a tap does waits for the click that follows it. Opening a sheet sooner would put its
    // buttons under the finger, and that click would press one of them.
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
          this.app.wire = undefined;
          this.held = undefined;
          this.app.selected = id;
          tap(() => {
            this.app.tell("select");
            this.act.inspect(id);
          });
        }
      } else if (was === "wire") {
        const port = target!.closest<HTMLElement>(".port")!;
        if (wasHeld && !moved) {
          const wire = this.wireTo(this.held!, port);
          this.drop();
          this.app.connect(wire);
        } else if (moved && this.held) {
          const to = portUnder(e.clientX, e.clientY);
          if (to) {
            const wire = this.wireTo(this.held, to);
            this.drop();
            this.app.connect(wire);
          } else {
            const at = this.toWorld(e.clientX, e.clientY);
            tap(() => this.pickFromHeld(at));
          }
        } else this.select();
      } else if (was === "pan" && !moved) {
        const path = target!.closest<SVGElement>(".grab");
        if (path) {
          this.held = undefined;
          this.app.selected = undefined;
          this.app.wire = this.app.graph.wires[Number(path.dataset.wire)];
        } else {
          this.held = undefined;
          this.app.selected = undefined;
          this.app.wire = undefined;
        }
        this.app.tell("select");
      }
    };
    this.view.addEventListener("pointerup", up);
    this.view.addEventListener("pointercancel", up);
    this.view.addEventListener(
      "wheel",
      (e) => {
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
    const now = JSON.stringify(this.app.graph.nodes.map((n) => [n.id, n.x, n.y]));
    const was = JSON.parse(before) as typeof this.app.graph;
    for (const n of this.app.graph.nodes) {
      const old = was.nodes.find((v) => v.id === n.id);
      if (old) {
        n.x = old.x;
        n.y = old.y;
      }
    }
    this.app.change((g) => {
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

import { STUDIO_THEME_EVENT } from "@t3tools/client-runtime/studio/themeContract";
import type { App, Tab } from "./app.ts";
import { $, button, clock, fill, h, icon, iconButton, toast } from "./dom.ts";
import { DEVICE_NAMES, loadText, speakerColor, speakerToken } from "./features/sound-face.ts";
import { saveText, saveWav } from "./host.ts";
import { DEFS } from "./registry.ts";
import type { Recording, Track } from "./store.ts";
import type { Lane, Results } from "./results.ts";
import { compare } from "./score.ts";
import { isSpeakerHearKey } from "./speaker-track.ts";
import { SR, type TextItem } from "./types.ts";

const TABS: readonly (readonly [Tab, string])[] = [
  ["words", "תמלול"],
  ["time", "ציר זמן"],
  ["test", "ניסוי"],
  ["takes", "הקלטות"],
];
export interface PanelActions {
  speaker(speaker: number): void;
  keepVoice(x: Float32Array): void;
  importFile(): void;
  record(): void;
  variants(): void;
}
const EXAMPLE = "היום בודקים איך הטלפון שומע אותי, גם כשיש רעש ברקע וגם כשמישהו אחר מדבר";

function formatStamp(ms: number) {
  if (!ms) return "";
  const d = new Date(ms);
  return `${d.toLocaleDateString("he", { day: "numeric", month: "numeric" })} ${d.toLocaleTimeString("he", { hour: "2-digit", minute: "2-digit" })}`;
}

function sourceOriginLabel(t: Recording) {
  if (t.source === "file") return "קובץ מיובא";
  if (t.source === "demo") return "דוגמה מובנית";
  return t.pipeline ? `הקלטה (${t.pipeline})` : "הקלטת מיקרופון";
}

export class Panel {
  private readonly app: App;
  private readonly act: PanelActions;
  private host: HTMLElement = $("pane");
  private tabs: HTMLElement = $("tabs");
  private seen = -1;
  private textKey = "";
  /** The path the reader chose. Until then the most complete one is shown. */
  private wanted = "";
  private shownKeys = "";
  private lines = new Map<string, { el: HTMLElement; item: TextItem }>();
  private list: HTMLElement | undefined;
  /** What the empty panel was drawn for: a canvas that hears something, or one that only reads. */
  private hears = true;
  private from = 0;
  private span = 30;
  private follow = true;
  private draws: ((from: number, span: number) => void)[] = [];
  private lit: Element | undefined;
  private dirty = false;

  constructor(app: App, act: PanelActions) {
    this.app = app;
    this.act = act;
    // The time axis is drawn once a run ended, so a new theme has to ask for it again.
    document.addEventListener(STUDIO_THEME_EVENT, () => this.redraw());
  }
  /** The panel lives in the side column on a wide screen and in a sheet on a narrow one. */
  mount(tabs: HTMLElement, host: HTMLElement) {
    this.tabs = tabs;
    this.host = host;
    this.render();
  }
  render() {
    fill(
      this.tabs,
      TABS.map(([id, label]) =>
        h(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": String(this.app.tab === id),
            onclick: () => {
              this.app.tab = id;
              this.render();
            },
          },
          label,
        ),
      ),
    );
    this.lines.clear();
    this.list = undefined;
    this.draws = [];
    this.lit = undefined;
    this.seen = this.app.results?.version ?? -1;
    this.dirty = true;
    this.host.scrollTop = 0;
    if (this.app.tab === "words") this.words();
    else if (this.app.tab === "time") this.time();
    else if (this.app.tab === "test") this.test();
    else this.takes();
    this.tick();
  }
  /** Called a few times a second; does nothing while nothing changed. */
  tick() {
    const r = this.app.results,
      fresh = r !== undefined && r.version !== this.seen;
    if (this.app.tab === "words") {
      if (!this.list && this.hears !== this.app.hears) {
        this.render();
        return;
      }
      if (fresh) {
        if (this.textKeys().join() === this.shownKeys) this.fillWords();
        else {
          this.render();
          return;
        }
      }
      this.light();
    } else if (this.app.tab === "time") {
      if (fresh && this.laneKeys().length !== this.shownLanes) {
        this.render();
        return;
      }
      this.updateTracks();
      if (fresh || this.dirty || this.app.player.playing || this.app.engine.phase === "live")
        this.draw();
    } else if (this.app.tab === "test" && fresh && !this.app.engine.running) {
      this.render();
      return;
    }
    if (r) this.seen = r.version;
    this.dirty = false;
  }

  redraw() {
    this.dirty = true;
    this.tick();
  }

  private textKeys() {
    const r = this.app.results;
    if (!r) return [];
    const def = (id: string) => DEFS.get(r.graph.nodes.find((n) => n.id === id)?.type ?? ""),
      last = (key: string) =>
        r.graph.wires.some(
          (w) => `${w.from}.${w.out}` === key && def(w.to)?.outputs[0]?.kind === "text",
        );
    // The end of a chain says the most, so it comes first. What was typed is no transcript.
    return [...r.lanes]
      .filter(([k, l]) => l.kind === "text" && def(k.split(".")[0]!)?.role !== "source")
      .map(([k]) => k)
      .toSorted((a, b) => Number(last(a)) - Number(last(b)));
  }
  /** The newest words: the last sentence, or as much of the end as fits in `room` letters. */
  peek(room: number) {
    const key = this.textKeys()[0],
      lane = key === undefined ? undefined : this.app.results?.lanes.get(key);
    if (lane?.kind !== "text") return "";
    let text = "";
    for (const i of [...lane.items.values()].toSorted((a, b) => b.t0 - a.t0)) {
      if (!i.text) continue;
      text = `${i.text} ${text}`;
      if (text.length > room) break;
    }
    text = text.trim();
    return room && text.length > room
      ? `… ${text.slice(text.indexOf(" ", text.length - room) + 1)}`
      : text;
  }
  private runContext(nodeLabel?: string) {
    const r = this.app.results;
    if (!r) return undefined;
    const pipeline = r.pipelineName || this.app.pipelineLabel(r.graph);
    const source = this.app.take?.name || r.sourceName;
    const when = formatStamp(r.createdAt);
    const parts = [
      source ? `מקור: ${source}` : "",
      nodeLabel ? `צומת: ${nodeLabel}` : "",
      when ? `הורץ ${when}` : "",
    ].filter(Boolean);
    return h(
      "div",
      { class: "run-context-banner" },
      h("strong", {}, pipeline),
      parts.length ? h("span", {}, `· ${parts.join(" · ")}`) : undefined,
    );
  }
  private words() {
    const keys = this.textKeys(),
      { results } = this.app;
    this.textKey = keys.includes(this.wanted) ? this.wanted : (keys[0] ?? "");
    this.shownKeys = keys.join();
    this.hears = this.app.hears;
    if (!results || !keys.length) {
      fill(
        this.host,
        h(
          "div",
          { class: "empty" },
          h(
            "p",
            {},
            !this.app.hears
              ? "הקנבס הזה מקריא טקסט כתוב, ואין בו מה לתמלל."
              : this.app.engine.running
                ? "מדברים, והטקסט יופיע כאן."
                : "עוד אין תמלול. מקליטים, או מנסים על הדוגמה.",
          ),
          this.app.engine.running || !this.app.hears
            ? undefined
            : button("להריץ על הדוגמה", "play", () => void this.app.process("demo").catch(report), {
                class: "b",
              }),
        ),
      );
      return;
    }
    this.list = h("div");
    const activePath = this.app.path(results.graph, this.textKey.split(".")[0]!);
    fill(
      this.host,
      this.runContext(activePath),
      keys.length > 1
        ? h(
            "div",
            { class: "chips" },
            keys.map((k) =>
              h(
                "button",
                {
                  type: "button",
                  class: "chip",
                  "aria-pressed": String(k === this.textKey),
                  onclick: () => {
                    this.wanted = k;
                    this.render();
                  },
                },
                this.app.path(results.graph, k.split(".")[0]!),
              ),
            ),
          )
        : undefined,
      this.list,
      h(
        "div",
        { class: "actions" },
        button("העתקה", "copy", () => void this.copy(), { class: "b" }),
        button(
          "שמירה לקובץ",
          "download",
          () => void saveText(this.app.take?.name ?? "תמלול", this.plainText()).then(toast, report),
          { class: "b" },
        ),
      ),
    );
    this.fillWords();
  }
  private plainText() {
    const items = this.app.results?.text(this.textKey) ?? [];
    return items
      .map(
        (i) =>
          `[${clock(i.t0)}] ${i.speaker === undefined ? "" : `${this.app.speakerName(i.speaker)}: `}${i.text}`,
      )
      .join("\n");
  }
  private async copy() {
    try {
      await navigator.clipboard.writeText(this.plainText());
      toast("הועתק");
    } catch {
      toast("הדפדפן לא מאפשר העתקה כאן. אפשר לשמור לקובץ.");
    }
  }
  private fillWords() {
    const { list } = this,
      r = this.app.results;
    if (!list || !r) return;
    const box = this.host,
      atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 90,
      items = r.text(this.textKey),
      keep = new Set(items.map((i) => i.id));
    for (const [id, l] of this.lines)
      if (!keep.has(id)) {
        l.el.remove();
        this.lines.delete(id);
      }
    let before: HTMLElement | null = null;
    for (const item of items) {
      const old = this.lines.get(item.id);
      let el = old?.el;
      if (!old || old.item !== item) {
        el = this.line(item);
        old?.el.replaceWith(el);
        this.lines.set(item.id, { el, item });
      }
      const next: Element | null = before ? before.nextElementSibling : list.firstElementChild;
      if (next !== el) list.insertBefore(el!, next);
      before = el!;
    }
    if (atEnd && this.app.engine.phase === "live") box.scrollTop = box.scrollHeight;
  }
  private line(item: TextItem) {
    const source = () =>
      this.app.hearing && !isSpeakerHearKey(this.app.hearing) ? this.app.hearing : this.sourceKey();
    return h(
      "div",
      { class: `line${item.final ? "" : " soft"}` },
      h("time", { class: "num" }, clock(item.t0)),
      h(
        "div",
        {},
        item.speaker === undefined
          ? undefined
          : h(
              "button",
              {
                type: "button",
                class: "who",
                style: `--c:${speakerColor(item.speaker)}`,
                onclick: () => this.act.speaker(item.speaker!),
              },
              this.app.speakerName(item.speaker),
            ),
        h(
          "p",
          {
            onclick: (e: Event) => {
              const w = (e.target as Element).closest<HTMLElement>(".w"),
                key = source();
              if (w && key && this.app.engine.phase !== "live")
                void this.app.hear(key, Math.max(0, Number(w.dataset.t) - 0.25));
            },
          },
          item.words?.length
            ? item.words.map((w, i) => [
                i ? " " : "",
                h("span", { class: "w", "data-t": w.t0, "data-e": w.t1 }, w.text),
              ])
            : item.text,
        ),
      ),
    );
  }
  /** The untouched sound of the run. */
  private sourceKey() {
    const r = this.app.results,
      n = r?.graph.nodes.find(
        (v) => DEFS.get(v.type)?.role === "source" && r.lanes.get(`${v.id}.out`)?.kind === "audio",
      );
    return n && `${n.id}.out`;
  }
  private light() {
    if (!this.app.player.playing) {
      this.lit?.classList.remove("now");
      this.lit = undefined;
      return;
    }
    const at = this.app.now;
    for (const { el, item } of this.lines.values()) {
      if (at < item.t0 - 0.2 || at > item.t1 + 0.2) continue;
      for (const w of el.querySelectorAll<HTMLElement>(".w"))
        if (Number(w.dataset.t) <= at && at <= Number(w.dataset.e) + 0.15) {
          if (w === this.lit) return;
          this.lit?.classList.remove("now");
          w.classList.add("now");
          this.lit = w;
          return;
        }
    }
  }

  private shownLanes = 0;
  private laneKeys() {
    const r = this.app.results;
    if (!r) return [];
    // What was typed has no length, so it has no place in time.
    return r.graph.nodes
      .filter((n) => n.type !== "typed")
      .toSorted((a, b) => a.y - b.y || b.x - a.x)
      .flatMap((n) => (DEFS.get(n.type)?.outputs ?? []).map((p) => `${n.id}.${p.id}`))
      .filter((k) => r.lanes.has(k));
  }
  private get total() {
    const r = this.app.results;
    let end = this.app.take?.samples ?? 0;
    if (this.app.engine.running) end = Math.max(end, this.app.engine.head);
    for (const l of r?.lanes.values() ?? []) if (l.kind === "audio") end = Math.max(end, l.samples);
    return Math.max(1, end / SR);
  }
  private time() {
    const r = this.app.results,
      keys = this.laneKeys();
    this.shownLanes = keys.length;
    if (!r || !keys.length) {
      fill(
        this.host,
        h(
          "div",
          { class: "empty" },
          h("p", {}, "אחרי הקלטה או הרצה רואים כאן כל שלב לאורך הזמן, ואפשר להאזין לכל אחד."),
        ),
      );
      return;
    }
    this.span = this.app.engine.phase === "live" ? 30 : Math.min(this.total, 60);
    this.from = 0;
    this.follow = true;
    const axis = h("canvas"),
      tracks = keys.map((key) => {
        const lane = r.lanes.get(key)!,
          [id, port] = key.split(".") as [string, string],
          def = DEFS.get(r.graph.nodes.find((n) => n.id === id)!.type)!,
          canvas = h("canvas"),
          names = h("div", { class: "names" }),
          several =
            def.outputs.length > 1 ? `: ${def.outputs.find((p) => p.id === port)!.label}` : "",
          el = h(
            "div",
            { class: "track", "data-key": key },
            h(
              "div",
              { class: "head" },
              lane.kind === "audio"
                ? iconButton("האזנה", "play", () => void this.app.hear(key))
                : undefined,
              h("span", { class: "grow" }, `${this.app.path(r.graph, id) || def.title}${several}`),
            ),
            lane.kind === "speakers" ? names : undefined,
            canvas,
          );
        this.draws.push((from, span) => {
          if (lane.kind === "speakers") this.legend(names, lane);
          this.drawLane(canvas, lane, from, span);
        });
        this.drag(canvas);
        return el;
      });
    this.draws.push((from, span) => this.drawAxis(axis, from, span));
    this.drag(axis);
    fill(
      this.host,
      this.runContext(),
      h(
        "div",
        { class: "axis" },
        h(
          "div",
          { class: "row" },
          h("span", { class: "grow dim small", id: "axis-text" }),
          iconButton("הגדלה", "zoomin", () => this.zoom(0.5)),
          iconButton("הקטנה", "zoomout", () => this.zoom(2)),
        ),
        axis,
      ),
      tracks,
      h(
        "div",
        { class: "actions" },
        button("לשמור את הקטע שנראה כקול", "person", () => void this.window(), { class: "b" }),
      ),
    );
  }
  private legend(el: HTMLElement, lane: Extract<Lane, { kind: "speakers" }>) {
    const found = [...new Set([...lane.items.values()].map((s) => s.speaker))].toSorted(
      (a, b) => a - b,
    );
    if (el.dataset.of === found.join()) return;
    el.dataset.of = found.join();
    fill(
      el,
      found.map((n) =>
        h(
          "button",
          {
            type: "button",
            class: "who",
            style: `--c:${speakerColor(n)}`,
            onclick: () => this.act.speaker(n),
          },
          this.app.speakerName(n),
        ),
      ),
    );
  }
  private zoom(f: number) {
    const mid = this.from + this.span / 2;
    this.span = Math.min(Math.max(2, this.span * f), Math.max(4, this.total));
    this.from = Math.min(Math.max(0, mid - this.span / 2), Math.max(0, this.total - this.span));
    this.follow = false;
    this.draw();
  }
  private async window() {
    const key = this.app.hearing ?? this.sourceKey(),
      track = key && (await this.app.output(key));
    if (!track) return;
    const to = Math.min(this.from + this.span, this.from + 60),
      x = await track.read(Math.round(this.from * SR), Math.round(to * SR));
    if (x.length < 3 * SR) toast("צריך לפחות 3 שניות. מקטינים את התצוגה וממשיכים.");
    else this.act.keepVoice(x);
  }
  private drag(el: HTMLCanvasElement) {
    let start: { x: number; from: number } | undefined,
      moved = false;
    el.addEventListener("pointerdown", (e) => {
      start = { x: e.clientX, from: this.from };
      moved = false;
    });
    el.addEventListener("pointermove", (e) => {
      if (!start || (!moved && Math.abs(e.clientX - start.x) < 6)) return;
      if (!moved) el.setPointerCapture(e.pointerId);
      moved = true;
      this.follow = false;
      this.from = Math.min(
        Math.max(0, start.from - ((e.clientX - start.x) / el.clientWidth) * this.span),
        Math.max(0, this.total - this.span),
      );
      this.draw();
    });
    const end = (e: PointerEvent) => {
      if (start && !moved && e.type === "pointerup" && this.app.engine.phase !== "live") {
        const r = el.getBoundingClientRect();
        this.app.seek(this.from + ((e.clientX - r.left) / r.width) * this.span);
        this.dirty = true;
        this.tick();
      }
      start = undefined;
    };
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
  }
  private draw() {
    const at = this.app.now;
    if (this.follow || this.app.player.playing) {
      if (this.app.engine.phase === "live") this.from = Math.max(0, at - this.span);
      else if (this.app.player.playing && (at < this.from || at > this.from + this.span))
        this.from = Math.min(
          Math.max(0, at - this.span * 0.1),
          Math.max(0, this.total - this.span),
        );
    }
    this.colors.clear();
    for (const d of this.draws) d(this.from, this.span);
    const text = document.getElementById("axis-text");
    if (text)
      text.textContent = `${clock(this.from)} עד ${clock(Math.min(this.total, this.from + this.span))} מתוך ${clock(this.total)}`;
  }
  private updateTracks() {
    for (const el of this.host.querySelectorAll<HTMLElement>(".track")) {
      el.classList.toggle("flowing", this.app.engine.active(el.dataset.key!));
      const on = el.dataset.key === this.app.hearing;
      if (el.classList.contains("on") === on) continue;
      el.classList.toggle("on", on);
      const b = el.querySelector(".ib");
      if (b) fill(b, icon(on ? "pause" : "play"));
    }
  }
  private surface(canvas: HTMLCanvasElement) {
    const ratio = Math.min(2, devicePixelRatio || 1),
      w = canvas.clientWidth,
      t = canvas.clientHeight,
      c = canvas.getContext("2d")!;
    if (canvas.width !== Math.round(w * ratio)) {
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(t * ratio);
    }
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    c.clearRect(0, 0, w, t);
    return { c, w, t };
  }
  private readonly ink = h("i", { hidden: true });
  /** Asked once for every drawing, because each question makes the browser work out its styles. */
  private readonly colors = new Map<string, string>();
  /** A canvas does not understand light-dark(), so an element says which of the two it is now. */
  private color(name: string) {
    let color = this.colors.get(name);
    if (!color) {
      if (!this.ink.isConnected) document.body.append(this.ink);
      this.ink.style.color = `var(${name})`;
      color = getComputedStyle(this.ink).color;
      this.colors.set(name, color);
    }
    return color;
  }
  private drawAxis(canvas: HTMLCanvasElement, from: number, span: number) {
    const { c, w, t } = this.surface(canvas),
      steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600],
      step = steps.find((s) => (s / span) * w >= 52) ?? 3600;
    c.fillStyle = this.color("--muted-foreground");
    c.font = "11px system-ui";
    c.textAlign = "center";
    for (let s = Math.ceil(from / step) * step; s <= from + span; s += step) {
      const x = ((s - from) / span) * w;
      c.fillRect(x, t - 5, 1, 5);
      if (x < w - 14) c.fillText(clock(s, step < 1), Math.max(14, x), t - 10);
    }
    this.head(c, w, t, from, span);
  }
  private head(c: CanvasRenderingContext2D, w: number, t: number, from: number, span: number) {
    const x = ((this.app.now - from) / span) * w;
    if (x < 0 || x > w) return;
    c.fillStyle = this.color("--foreground");
    c.fillRect(Math.min(w - 2, x), 0, 2, t);
  }
  private drawLane(canvas: HTMLCanvasElement, lane: Lane, from: number, span: number) {
    const { c, w, t } = this.surface(canvas),
      x = (s: number) => ((s - from) / span) * w;
    c.fillStyle = this.color("--track");
    c.fillRect(0, 0, w, t);
    if (lane.kind === "audio") {
      c.fillStyle = this.color("--audio");
      for (let i = 0; i < w; i += 2) {
        const a = from + (i / w) * span,
          v = Math.sqrt(lane.peaks.top(a * SR, (a + (2 / w) * span) * SR));
        c.fillRect(i, t / 2 - (v * t) / 2.1, 1.4, Math.max(1, (v * t) / 1.05));
      }
    } else if (lane.kind === "gate") {
      const faint = this.color("--gate");
      for (let i = 0; i < w; i += 2) {
        const at = (from + (i / w) * span) * SR,
          v = lane.value.at(at),
          on = lane.on.at(at) > 0;
        c.globalAlpha = on ? 1 : 0.35;
        c.fillStyle = faint;
        c.fillRect(i, t - Math.max(1, v * t), 2, Math.max(1, v * t));
      }
      c.globalAlpha = 1;
    } else if (lane.kind === "speakers") {
      const all = [...lane.items.values()].filter((s) => s.t1 > from && s.t0 < from + span),
        rows = Math.max(2, ...[...lane.items.values()].map((s) => s.speaker + 1)),
        tall = t / rows;
      for (const s of all) {
        c.fillStyle = this.color(speakerToken(s.speaker));
        c.fillRect(x(s.t0), s.speaker * tall + 1, Math.max(2, x(s.t1) - x(s.t0)), tall - 2);
      }
    } else if (lane.kind === "text") {
      c.font = "13px system-ui";
      c.textBaseline = "middle";
      c.direction = "rtl";
      c.textAlign = "center";
      for (const i of lane.items.values()) {
        if (i.t1 < from || i.t0 > from + span) continue;
        const dense = (w / span) * 0.4 < 34,
          left = Math.max(0, x(i.t0)),
          wide = Math.min(w, x(i.t1)) - left;
        c.fillStyle = this.color("--text");
        c.globalAlpha = 0.25;
        c.fillRect(x(i.t0), 2, Math.max(2, x(i.t1) - x(i.t0) - 1), t - 4);
        c.globalAlpha = 1;
        c.fillStyle = this.color("--foreground");
        if (!dense)
          for (const word of i.words ?? [])
            c.fillText(word.text, x((word.t0 + word.t1) / 2), t / 2);
        else if (wide > 44) c.fillText(shorten(c, i.text, wide - 10), left + wide / 2, t / 2);
      }
      c.textBaseline = "alphabetic";
    } else {
      c.fillStyle = this.color("--events");
      const labels = [...new Set(lane.items.map((e) => e.label))],
        row = (t - 6) / Math.max(1, Math.min(4, labels.length));
      c.textAlign = "center";
      c.textBaseline = "middle";
      for (const e of lane.items) {
        if (e.t1 < from || e.t0 > from + span) continue;
        const y = 3 + (labels.indexOf(e.label) % 4) * row,
          wide = Math.max(4, x(e.t1) - x(e.t0));
        c.fillStyle = this.color("--events");
        c.globalAlpha = 0.35 + 0.65 * e.p;
        c.fillRect(x(e.t0), y, wide, row - 1);
        c.globalAlpha = 1;
        if (row < 9 || c.measureText(e.label).width > wide - 6) continue;
        c.fillStyle = this.color("--foreground");
        c.fillText(e.label, x(e.t0) + wide / 2, y + row / 2);
      }
      c.textBaseline = "alphabetic";
    }
    this.head(c, w, t, from, span);
  }

  private test() {
    const { results, take } = this.app,
      keys = this.textKeys(),
      field = h("textarea", {
        placeholder: EXAMPLE,
        "aria-label": "מה נאמר באמת",
        onchange: () => {
          this.app.said = field.value.trim();
          void this.app.store.set("said", this.app.said);
          this.render();
        },
      });
    field.value = this.app.said;
    const rows = results && !this.app.engine.running ? this.rank(results, keys) : [],
      scored = rows.some((r) => r.score);
    fill(
      this.host,
      this.runContext(),
      h(
        "div",
        { class: "field" },
        h("span", { class: "label" }, "המשפט שקוראים"),
        field,
        h("small", {}, "קוראים את המשפט בקול, והאולפן בודק באיזו דרך התמלול יצא הכי קרוב."),
      ),
      h(
        "div",
        { class: "actions" },
        this.app.said
          ? undefined
          : button(
              "למלא משפט לדוגמה",
              "edit",
              () => {
                this.app.said = EXAMPLE;
                void this.app.store.set("said", EXAMPLE);
                this.render();
              },
              { class: "b" },
            ),
        button("להקליט אותו", "record", () => this.act.record(), {
          class: "b",
          disabled: this.app.engine.running,
        }),
        take
          ? button("לבנות מסלולי ניקוי ולהריץ", "flask", () => this.act.variants(), {
              class: "b",
              disabled: this.app.engine.running,
            })
          : undefined,
      ),
      this.app.engine.running
        ? h("p", { class: "dim" }, "הדירוג יופיע כשהעיבוד יסתיים.")
        : undefined,
      rows.length
        ? h(
            "h3",
            {},
            scored ? `הדירוג על "${take?.name ?? ""}"` : `מה כל מסלול שמע ב"${take?.name ?? ""}"`,
          )
        : undefined,
      rows.map((r, i) =>
        h(
          "div",
          { class: `rank${scored && i === 0 && rows.length > 1 ? " first" : ""}` },
          h(
            "div",
            { class: "row" },
            h("strong", { class: "grow" }, r.path),
            r.score
              ? h("span", { class: "score num" }, `${Math.round(r.score.letters * 100)}%`)
              : undefined,
          ),
          h("p", { class: "dim small" }, r.cost),
          h(
            "p",
            {},
            r.score
              ? r.score.marks.map((m) => [h("span", { class: m.kind }, m.text), " "])
              : r.text || "לא נשמע כלום",
          ),
          h(
            "div",
            { class: "actions" },
            rows.length > 1
              ? button("להשאיר רק את המסלול הזה", "check", () => this.keep(r.id), { class: "b" })
              : undefined,
            r.score || !r.text
              ? undefined
              : button(
                  "זה מה שנאמר, בערך",
                  "edit",
                  () => {
                    this.app.said = r.text;
                    void this.app.store.set("said", r.text);
                    this.render();
                  },
                  { class: "b" },
                ),
          ),
        ),
      ),
      results || this.app.engine.running
        ? undefined
        : h(
            "p",
            { class: "dim" },
            "כל מסלול בקנבס שמסתיים בתמלול משתתף בניסוי. אפשר לשכפל ענף, לשנות בו צומת אחד ולהשוות.",
          ),
    );
  }
  private rank(r: Results, keys: readonly string[]) {
    // Only chains that end here compete; the text that feeds "who said what" would count twice.
    const feeds = new Set(
      r.graph.wires
        .filter(
          (w) => keys.includes(`${w.from}.${w.out}`) && keys.some((k) => k.startsWith(`${w.to}.`)),
        )
        .map((w) => `${w.from}.${w.out}`),
    );
    return keys
      .filter((k) => !feeds.has(k))
      .map((key) => {
        const id = key.split(".")[0]!,
          text = r
            .text(key)
            .map((i) => i.text)
            .join(" "),
          up = new Set([id]);
        for (const a of up) for (const w of r.graph.wires) if (w.to === a) up.add(w.from);
        const costs = [...up].flatMap((a) => (r.costs[a] ? [r.costs[a]] : [])),
          rate = costs.reduce((a, c) => a + c.rate, 0),
          devices = [...new Set(costs.flatMap((c) => c.devices.map((d) => DEVICE_NAMES[d])))];
        return {
          id,
          text,
          path: this.app.path(r.graph, id),
          rate,
          cost: rate ? `${devices.join(" ו‑")} · ${loadText(rate)}` : "",
          score: this.app.said ? compare(this.app.said, text) : undefined,
        };
      })
      .toSorted((a, b) => (b.score?.letters ?? 0) - (a.score?.letters ?? 0) || a.rate - b.rate);
  }
  private keep(id: string) {
    const r = this.app.results!,
      up = new Set([id]);
    for (const a of up) for (const w of r.graph.wires) if (w.to === a) up.add(w.from);
    this.app.replace({
      nodes: structuredClone(r.graph.nodes.filter((n) => up.has(n.id))),
      wires: structuredClone(r.graph.wires.filter((w) => up.has(w.from) && up.has(w.to))),
    });
    toast("נשאר המסלול המנצח", { label: "ביטול", run: () => this.app.undo() });
  }

  private takes() {
    const { app } = this,
      row = (id: string, name: string, about: string, own: boolean) =>
        h(
          "div",
          { class: "row", style: "border-bottom:1px solid var(--border)" },
          h(
            "button",
            {
              type: "button",
              class: `item grow${app.take?.id === id ? " on" : ""}`,
              style: "border:0",
              disabled: app.engine.running,
              onclick: () => void app.show(id).then(() => this.render()),
            },
            h("span", {}, h("strong", {}, name), h("small", { class: "num" }, about)),
          ),
          button("הרצה", undefined, () => void app.process(id).catch(report), {
            class: "b",
            "aria-label": `להריץ את הקנבס על ${name}`,
            disabled: app.engine.running,
          }),
          own
            ? iconButton("שמירה כקובץ שמע", "download", () => void this.exportTake(id, name))
            : undefined,
          own
            ? iconButton("מחיקה", "trash", (e) =>
                this.confirmDrop(e.currentTarget as HTMLElement, id),
              )
            : undefined,
        );
    fill(
      this.host,
      h(
        "div",
        { class: "run-context-banner" },
        h("strong", {}, "מקורות שמע להרצות אולפן קול"),
        h("span", {}, "· בחר הקלטה כדי לראות את תוצאות ההרצה שלה או להריץ עליה את הקנבס הנוכחי"),
      ),
      h(
        "div",
        { class: "actions" },
        button("להביא קובץ", "upload", () => this.act.importFile(), { class: "b" }),
        app.takes.some((t) => t.id === app.take?.id) && !app.engine.running
          ? this.renamer()
          : undefined,
      ),
      row(
        "demo",
        "דוגמה בעברית",
        "דוגמה מובנית · שני דוברים · 0:19 · Google FLEURS, CC BY 4.0",
        false,
      ),
      app.takes.map((t) =>
        row(
          t.id,
          t.name,
          [
            sourceOriginLabel(t),
            formatStamp(t.created),
            clock(t.samples / SR),
            missing(t, false),
            missing(t, true),
          ]
            .filter(Boolean)
            .join(" · "),
          true,
        ),
      ),
      app.store.lasting
        ? undefined
        : h(
            "p",
            { class: "dim small", style: "margin-top:12px" },
            "בעמוד הזה ההקלטות נשמרות רק עד שסוגרים אותו. באולפן שבתוך T3Code+\u200e הן נשארות.",
          ),
    );
  }
  private renamer() {
    const { app } = this,
      take = app.take!;
    return button(
      "שינוי שם",
      "edit",
      (e) => {
        const input = h("input", { type: "text", value: take.name, "aria-label": "שם ההקלטה" }),
          done = () => void app.rename(take.id, input.value);
        input.addEventListener("change", done);
        (e.currentTarget as HTMLElement).replaceWith(input);
        input.select();
      },
      { class: "b" },
    );
  }
  private confirmDrop(b: HTMLElement, id: string) {
    const yes = button("למחוק", undefined, () => void this.app.discard(id), { class: "b bad" });
    b.replaceWith(yes);
    yes.focus();
    setTimeout(() => yes.isConnected && yes.replaceWith(b), 3500);
  }
  private async exportTake(id: string, name: string) {
    const track = await this.app.trackOf(id);
    if (track) await this.saveSound(name, track);
  }
  async saveSound(name: string, track: Track) {
    let last = 0;
    await saveWav(name, track, (share) => {
      if (share - last > 0.1 && share < 1) toast(`שומר ${Math.round((last = share) * 100)}%`);
    }).then(toast, report);
  }
}
function shorten(c: CanvasRenderingContext2D, text: string, room: number) {
  let end = Math.min(text.length, Math.ceil(room / 3));
  if (end === text.length && c.measureText(text).width <= room) return text;
  while (end > 1 && c.measureText(`${text.slice(0, end)}…`).width > room) end--;
  return `${text.slice(0, end).trimEnd()}…`;
}
export const report = (e: unknown) => toast(e instanceof Error ? e.message : String(e));
/** Sound that never arrived, or time that is only silence because another app held the microphone. */
function missing(t: Recording, silent: boolean) {
  const seconds = (t.gaps ?? [])
    .filter((g) => (g.silent ?? false) === silent)
    .reduce((a, g) => a + g.seconds, 0);
  return seconds ? (silent ? `שקט במקום ${seconds} שניות` : `חסרות ${seconds} שניות`) : "";
}

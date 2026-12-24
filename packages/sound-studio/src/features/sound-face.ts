import type { App } from "../app.ts";
import type { CardFace, Face } from "../canvas.ts";
import { clock, fill, h, icon, iconButton, megabytes } from "../dom.ts";
import { lagOf, placesOf, rateOf } from "../engine.ts";
import { MODELS } from "../models.ts";
import { READERS } from "../names.ts";
import { modelsOf } from "../registry.ts";
import type { Lane } from "../results.ts";
import { SR, type SpeakerItem, type TextItem } from "../types.ts";

export const speakerColor = (n: number) => `hsl(${(205 + n * 137) % 360} 62% 55%)`;
export const DEVICE_NAMES = { cpu: "CPU", gpu: "GPU", npu: "NPU" } as const;
export const loadText = (rate: number) =>
  rate <= 1
    ? `עומס ${Math.max(1, Math.round(rate * 100))}%`
    : `איטי פי ${(Math.round(rate * 10) / 10).toLocaleString("he")} מהדיבור`;

/** What a sound card says while it works: the sound's level, the answer, the last words. */
export class SoundFace implements Face {
  private readonly app: App;
  constructor(app: App) {
    this.app = app;
  }

  title(id: string) {
    const n = this.app.node(id)!,
      def = this.app.def(id);
    if (n.type === "clip") {
      const take = this.app.takes.find((t) => t.id === n.params.clip);
      return take?.name ?? "דוגמה בעברית";
    }
    if (n.type === "speak")
      return `${def.title}: ${READERS.find(([file]) => file === n.params.voice)?.[1] ?? ""}`;
    if (def.voice && this.app.voicesOf(def.voice).length > 1 && n.type !== "diarize")
      return `${def.title.replace("?", "")}: ${this.app.voice(String(n.params.who), def.voice)?.name ?? ""}`;
    return def.title;
  }

  card(id: string, live: HTMLElement): CardFace {
    const { app } = this,
      audio = app.def(id).outputs.find((p) => p.kind === "audio"),
      play =
        audio &&
        iconButton("האזנה לנקודה הזאת", "play", () => void app.hear(`${id}.${audio.id}`), {
          "data-act": "",
        }),
      update = this.content(id, live);
    return {
      ...(play ? { button: play } : {}),
      update: () => {
        const { engine } = app,
          s = app.state(id);
        // While working, every card shows the moment it has reached, not the moment being recorded.
        update(
          engine.running && !app.player.playing ? engine.head / SR - (s ? lagOf(s) : 0) : app.now,
          engine.running || app.player.playing,
        );
        if (!play) return;
        const on = app.hearing?.startsWith(`${id}.`) ?? false;
        if (play.classList.contains("on") !== on) {
          play.classList.toggle("on", on);
          fill(play, icon(on ? "pause" : "play"));
        }
      },
    };
  }

  private content(id: string, live: HTMLElement): (at: number, moving: boolean) => void {
    const def = this.app.def(id),
      out = def.outputs[0] ?? def.inputs[0],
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
      if (def.type === "typed")
        return () => {
          const text = String(this.app.node(id)?.params.text ?? "").trim();
          words.textContent = text.length > 64 ? `${text.slice(0, 62)}…` : text;
        };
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

  foot(id: string): ReturnType<Face["foot"]> {
    const n = this.app.node(id)!,
      def = this.app.def(id),
      s = this.app.state(id),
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
    if (n.type === "typed") return [String(n.params.text).trim() ? "" : "לוחצים כאן וכותבים", ""];
    if (!modelsOf(n).length && !def.tool)
      return s?.status === "failed" ? [s.message, "failed"] : ["", ""];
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
}

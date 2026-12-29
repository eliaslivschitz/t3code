import { STUDIO_SPEAKER_COLORS } from "@t3tools/client-runtime/studio/themeContract";
import type { App } from "../app.ts";
import type { Wire } from "../board.ts";
import type { CardFace, Face } from "../canvas.ts";
import { button, clock, fill, h, icon, iconButton, megabytes } from "../dom.ts";
import { lagOf, placesOf, rateOf } from "../engine.ts";
import { stopped } from "../flow.ts";
import { MODELS } from "../models.ts";
import { READERS } from "../names.ts";
import { modelsOf } from "../registry.ts";
import type { Lane } from "../results.ts";
import { speakersOf } from "./speakers.ts";
import { speakerHearKey, summarizeSpeakers, type SpeakerPlayMode } from "../speaker-track.ts";
import { SR, type TextItem } from "../types.ts";

/** The theme has a color for each, so a card that is already drawn follows a new theme by itself. */
export const speakerToken = (n: number) => `--speaker-${Math.abs(n) % STUDIO_SPEAKER_COLORS}`;
export const speakerColor = (n: number) => `var(${speakerToken(n)})`;
export const DEVICE_NAMES = {
  cpu: "CPU",
  gpu: "GPU",
  npu: "NPU",
  "npu-trial": "NPU בניסיון",
  "npu-checked": "NPU",
} as const;
export const loadText = (rate: number) =>
  rate <= 1
    ? `עומס ${Math.max(1, Math.round(rate * 100))}%`
    : `איטי פי ${(Math.round(rate * 10) / 10).toLocaleString("he")} מהדיבור`;

/** What a sound card says while it works: the sound's level, the answer, the last words. */
export class SoundFace implements Face {
  readonly speakers = speakersOf;
  private readonly app: App;
  private readonly sample: () => void;
  private readonly onSpeaker: ((speaker: number) => void) | undefined;
  private readonly levels = new Map<string, number>();
  private readonly playModes = new Map<string, SpeakerPlayMode>();
  constructor(app: App, sample: () => void, onSpeaker?: (speaker: number) => void) {
    this.sample = sample;
    this.onSpeaker = onSpeaker;
    this.app = app;
  }

  active(part: string | Wire) {
    return this.app.engine.active(part);
  }

  /** A card says by itself that it failed, and its wires say how far that reaches. */
  wireTones() {
    return stopped(this.app.graph.wires, (id) => this.app.state(id)?.status);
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
      type = app.node(id)!.type,
      audio = app.def(id).outputs.find((p) => p.kind === "audio"),
      play =
        audio && type !== "mic"
          ? iconButton("האזנה לפלט", "play", () => void app.hear(`${id}.${audio.id}`), {
              "data-act": "",
            })
          : undefined,
      volume = () => Number(app.node(id)?.params.volume ?? 0),
      listen =
        type === "listen"
          ? h("button", {
              type: "button",
              role: "switch",
              "aria-label": "השמעה חיה",
              class: "flip",
              "data-act": "",
              onclick: () => {
                const level = volume();
                if (level > 0) this.levels.set(id, level);
                app.setParam(id, "volume", level > 0 ? 0 : (this.levels.get(id) ?? 0.2));
              },
            })
          : undefined,
      action = listen ?? play,
      update = this.content(id, live);
    return {
      ...(action ? { button: action } : {}),
      update: () => {
        const { engine } = app,
          s = app.state(id);
        // While working, every card shows the moment it has reached, not the moment being recorded.
        update(
          engine.running && !app.player.playing ? engine.head / SR - (s ? lagOf(s) : 0) : app.now,
          engine.running || app.player.playing,
        );
        if (listen) listen.setAttribute("aria-checked", String(volume() > 0));
        if (!play) return;
        const lane = app.results?.lanes.get(`${id}.${audio!.id}`);
        const hasAudio = lane?.kind === "audio" && lane.samples > 0;
        play.hidden = engine.running || !hasAudio;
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
      const wave = document.createElementNS("http://www.w3.org/2000/svg", "svg"),
        bars = document.createElementNS(wave.namespaceURI, "path"),
        mic = def.type === "mic",
        sample = button("דוגמה", "play", this.sample, { class: "sample", "data-act": "" }),
        hearTake = iconButton("האזן להקלטה", "play", () => void this.app.hear(`${id}.out`), {
          "data-act": "",
        }),
        status = h("span", { class: "dim small" }),
        time = h("span", { class: "num", dir: "ltr" });
      wave.setAttribute("class", "waveform");
      wave.setAttribute("viewBox", "0 0 480 48");
      wave.setAttribute("preserveAspectRatio", "none");
      wave.setAttribute("aria-hidden", "true");
      wave.append(bars);
      live.append(wave);
      if (mic) live.append(h("div", { class: "transport" }, sample, hearTake, status, time));
      let lastEnd = -1;
      return (at, moving) => {
        const l = lane(),
          audio = l?.kind === "audio" ? l : undefined,
          end = Math.max(0, Math.round(moving ? at * SR : (audio?.samples ?? 0)));
        if (mic) {
          const { take, engine, player } = this.app;
          const isLive = engine.phase === "live";
          const hasAudio = !engine.running && (audio?.samples ?? 0) > 0;
          sample.hidden = engine.running || player.playing;
          hearTake.hidden = !hasAudio;
          const on = this.app.hearing?.startsWith(`${id}.`) ?? false;
          if (hearTake.classList.contains("on") !== on) {
            hearTake.classList.toggle("on", on);
            fill(hearTake, icon(on ? "pause" : "play"));
          }
          const label = take?.samples ? "הפעל על ההקלטה" : "דוגמה";
          if (sample.textContent !== label) fill(sample, icon("play"), label);
          const saving = this.app.node(id)?.params.saveTake === true;
          const badge = isLive
            ? saving
              ? "המיקרופון פתוח · שומר"
              : "המיקרופון פתוח"
            : engine.phase === "starting"
              ? "פותח מיקרופון…"
              : saving
                ? "שומר הקלטה"
                : "ללא שמירה";
          if (status.textContent !== badge) status.textContent = badge;
          time.textContent = clock(end / SR);
        }
        if (lastEnd === end) return;
        lastEnd = end;
        let path = "";
        const step = SR / 40;
        for (let i = 0; i < 60; i++) {
          const start = end - (60 - i) * step,
            peak = audio?.peaks.top(start, start + step) ?? 0,
            amplitude = Math.round(21 * Math.sqrt(peak));
          path += `M${i * 8 + 4} ${23 - amplitude}V${25 + amplitude}`;
        }
        bars.setAttribute("d", path);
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
      const isOther = def.type === "other-voices",
        words = h("div", {
          class: isOther ? "words speaker-words other-voices" : "words",
          "data-empty":
            def.type === "typed"
              ? ""
              : isOther
                ? "כאן יופיעו קולות אחרים · לתצוגה בלבד"
                : "כאן יופיע הטקסט",
        });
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
        const limit = isOther ? 120 : 64;
        words.textContent = text.length > limit ? `…${text.slice(-(limit - 2))}` : text;
      };
    }
    if (out.kind === "speakers") {
      const box = h("div", { class: "speaker-monitor" });
      live.append(box);
      let shown = "";
      const paint = (at: number, moving: boolean) => {
        const l = lane(),
          { engine } = this.app,
          mode: SpeakerPlayMode = this.playModes.get(id) ?? "all",
          activeGraph = this.app.results?.graph ?? this.app.graph,
          wire = activeGraph.wires.find((w) => w.to === id && w.in === "in"),
          audioLane = wire ? this.app.results?.lanes.get(`${wire.from}.${wire.out}`) : undefined,
          hasAudio = audioLane?.kind === "audio" && audioLane.samples > 0,
          state = summarizeSpeakers(l?.kind === "speakers" ? l.items.values() : [], at, moving),
          sig = JSON.stringify([
            engine.running,
            engine.phase,
            def.late === true,
            mode,
            this.app.hearing ?? "",
            hasAudio,
            state.parallelNow,
            state.hasAnyOverlap,
            state.speakers.map((s) => [
              s.speaker,
              this.app.speakerName(s.speaker, s.me),
              s.active,
              s.overlappingNow,
              Math.floor(s.totalSeconds),
              Math.floor(s.soloSeconds),
              Math.floor(s.overlapSeconds),
            ]),
          ]);
        if (sig === shown) return;
        shown = sig;
        if (!state.speakers.length) {
          fill(
            box,
            h(
              "p",
              { class: "speaker-empty dim" },
              engine.running
                ? def.late
                  ? "מחכה לסיום ההקלטה לזיהוי דוברים"
                  : "מאזין לזיהוי דוברים במקביל…"
                : "כאן יופיעו הדוברים",
            ),
          );
          return;
        }
        const total = state.speakers.length;
        const countText = total === 1 ? "דובר אחד" : `${total} דוברים`;
        const canToggleMode = state.hasAnyOverlap && !engine.running;
        const modeSwitch = canToggleMode
          ? h(
              "div",
              { class: "speaker-mode", role: "group", "aria-label": "מצב השמעה", "data-act": "" },
              (
                [
                  ["all", "הכול"],
                  ["solo", "ללא חפיפות"],
                ] as const
              ).map(([value, label]) =>
                h(
                  "button",
                  {
                    type: "button",
                    "data-act": "",
                    "aria-pressed": String(mode === value),
                    onclick: (e: Event) => {
                      e.stopPropagation();
                      if (mode !== value && this.app.hearing?.startsWith(`speaker:${id}:`))
                        this.app.player.stop();
                      this.playModes.set(id, value);
                      shown = "";
                      paint(at, moving);
                    },
                  },
                  label,
                ),
              ),
            )
          : undefined;
        const head = h(
          "div",
          { class: "speaker-head" },
          h("span", { class: "speaker-count" }, countText),
          state.parallelNow >= 2
            ? h("span", { class: "speaker-parallel" }, `${state.parallelNow} במקביל`)
            : state.hasAnyOverlap
              ? h("span", { class: "speaker-parallel quiet" }, "יש חפיפות")
              : undefined,
          modeSwitch,
        );
        const rows = h(
          "div",
          { class: "speaker-rows" },
          state.speakers.map((s) => {
            const name = this.app.speakerName(s.speaker, s.me);
            const useMode = mode;
            const hearKey = speakerHearKey(id, s.speaker, useMode);
            const playing = this.app.hearing === hearKey;
            const duration = useMode === "solo" ? s.soloSeconds : s.totalSeconds;
            const noSoloLeft = mode === "solo" && !s.soloSpans.length;
            const label = engine.running
              ? `האזנה ל${name} אחרי עצירה`
              : !hasAudio
                ? `אין שמע זמין ל${name}`
                : noSoloLeft
                  ? `אין קטעים ללא חפיפה ל${name}`
                  : playing
                    ? `השהיית ${name}`
                    : `האזנה ל${name}`;
            const playBtn = iconButton(
              label,
              playing ? "pause" : "play",
              (e: Event) => {
                e.stopPropagation();
                void this.app.hearSpeaker(id, s.speaker, useMode);
              },
              {
                class: `ib speaker-play${playing ? " on" : ""}`,
                "data-act": "",
                disabled: engine.running || !hasAudio || noSoloLeft,
              },
            );
            const nameEl = this.onSpeaker
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "speaker-name",
                    "data-act": "",
                    onclick: (e: Event) => {
                      e.stopPropagation();
                      this.onSpeaker!(s.speaker);
                    },
                  },
                  h("i", { class: "speaker-dot", style: `--c:${speakerColor(s.speaker)}` }),
                  h("span", {}, name),
                )
              : h(
                  "span",
                  { class: "speaker-name" },
                  h("i", { class: "speaker-dot", style: `--c:${speakerColor(s.speaker)}` }),
                  h("span", {}, name),
                );
            return h(
              "div",
              {
                class: `speaker-row${s.active ? " active" : ""}${s.overlappingNow ? " overlap" : ""}${playing ? " playing" : ""}`,
                style: `--c:${speakerColor(s.speaker)}`,
              },
              nameEl,
              h(
                "span",
                { class: "speaker-meta" },
                s.overlappingNow
                  ? h("span", { class: "speaker-badge" }, "חופף")
                  : noSoloLeft
                    ? h("span", { class: "speaker-badge" }, "חופף בלבד")
                    : !moving && s.overlapSeconds >= 0.5
                      ? h("span", { class: "speaker-overlap-note" }, "חופף")
                      : undefined,
                h("span", { class: "speaker-dur num", dir: "ltr" }, clock(duration)),
              ),
              playBtn,
            );
          }),
        );
        fill(
          box,
          head,
          rows,
          engine.running
            ? h("p", { class: "speaker-hint dim" }, "להאזנה נפרדת לכל דובר עוצרים את ההקלטה")
            : h(
                "p",
                { class: "speaker-detail-note dim" },
                "מנגן את הקטעים שבהם כל דובר זוהה מתוך השמע הנכנס.",
              ),
        );
      };
      return paint;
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
    if (n.type === "mic") return ["", ""];
    if (n.type === "other-voices") return ["לתצוגה בלבד · לא נכנס לטיוטה", ""];
    if (n.type === "typed") return [String(n.params.text).trim() ? "" : "לוחצים כאן וכותבים", ""];
    if (!modelsOf(n).length && !def.tool)
      return s?.status === "failed" ? [s.message, "failed"] : ["", ""];
    const cost = this.app.engine.running ? undefined : this.app.results?.costs[id],
      ran = cost?.devices ?? s?.ran,
      places = (ran ?? placesOf(n, this.app.here.native)).map((d) => DEVICE_NAMES[d]).join(" + "),
      where = ran || !places ? places : `מתוכנן: ${places}`;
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

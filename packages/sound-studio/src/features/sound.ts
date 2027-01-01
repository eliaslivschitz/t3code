import { forgetLearning } from "../voice-learning.ts";
import { personAction } from "./person-voice.ts";
import type { App, Voice } from "../app.ts";
import { equalJson } from "@t3tools/client-runtime/studio/changes";
import type { Json, StudioToolAction } from "@t3tools/client-runtime/studio/protocol";
import { diffGraphChanges, formatGraphDiffToast } from "../pipe.ts";
import { openMic, type Mic } from "../audio.ts";
import { COLUMN, ROW, type Field, type Graph as AnyGraph } from "../board.ts";
import { $, button, clock, h, fill, iconButton, megabytes, toast } from "../dom.ts";
import { rms } from "../dsp.ts";
import { placesOf } from "../engine.ts";
import { select, type FieldEdit } from "../fields.ts";
import { MODELS, trialBlocked } from "../models.ts";
import { phone } from "../native.ts";
import { checkBlocked } from "../npu.ts";
import {
  dualSpeakerNodes,
  dualSpeakerWay,
  focusNodes,
  focusWay,
  npuDefaultWay,
  personalVoice,
} from "../focus.ts";
import { Panel, report } from "../panel.ts";
import { PRESETS } from "../presets.ts";
import {
  clean,
  devicesOf,
  downloadOf,
  missingHere,
  modelsOf,
  NODES,
  VOICES,
  type Graph,
  type NodeDef,
  type VoiceKind,
} from "../registry.ts";
import { sameCanvas } from "../bind.ts";
import type { Server } from "../server.ts";
import { Shelf } from "../shelf.ts";
import type { Bar, Desk, Feature, Preset, Shell } from "../shell.ts";
import type { Store } from "../store.ts";
import { SR } from "../types.ts";
import { npuPanel, npuReady } from "./npu-check.ts";
import { DEVICE_NAMES, SoundFace, speakerColor } from "./sound-face.ts";

export const SOUND = {
  id: "sound",
  title: "אולפן קול",
  note: "הקלטה, ניקוי, תמלול ומי אמר מה",
  icon: "mic",
};
interface FollowedCanvas {
  id: string;
  saved: AnyGraph;
  loaded: AnyGraph;
}
const FOLLOWING = "sound.following";
/** The canvas as it was loaded or saved last. What differs from it exists only on the screen. */
const BASELINE = "sound.baseline";

export function soundFeature(
  opening: Promise<App>,
  store: Store,
  server: Server | undefined,
): Feature {
  let engine: App["engine"] | undefined;
  opening.then(
    (app) => {
      engine = app.engine;
      npuReady(async () => {
        const track = await app.demoTrack();
        return track.read(0, track.samples);
      });
    },
    () => undefined,
  );
  return {
    ...SOUND,
    open: async (shell) => {
      const [app, shelf, following, baseline] = await Promise.all([
        opening,
        Shelf.open(SOUND.id, store, server),
        store.get<FollowedCanvas>(FOLLOWING),
        store.get<AnyGraph>(BASELINE),
      ]);
      return new SoundDesk(app, shell, shelf, following, baseline);
    },
    running: () =>
      engine?.phase === "live"
        ? `מיקרופון פתוח ${clock(engine.head / SR)}`
        : engine?.running
          ? "מעבד שמע"
          : undefined,
  };
}

/** The canvas of sound: recording, voices, and everything that listens. */
class SoundDesk implements Desk {
  readonly board: App;
  readonly face: SoundFace;
  readonly panel: Panel;
  readonly presets: readonly Preset[];
  private readonly shell: Shell;
  private readonly shelf: Shelf;
  private generation = 0;
  private voiceSheet = false;
  private following: FollowedCanvas | undefined;
  private follow(canvas: FollowedCanvas | undefined) {
    this.following = canvas;
    void this.board.store.set(FOLLOWING, canvas ?? null).catch(report);
  }
  private picked: ((id: string) => void) | undefined;

  private baseline: AnyGraph | undefined;

  constructor(
    app: App,
    shell: Shell,
    shelf: Shelf,
    following?: FollowedCanvas,
    baseline?: AnyGraph,
  ) {
    this.following = following;
    this.baseline = baseline ?? (app.fresh ? structuredClone(app.graph) : undefined);
    this.board = app;
    this.shell = shell;
    this.shelf = shelf;
    shelf.onChange = () => this.syncSaved();
    this.face = new SoundFace(
      app,
      () => this.second(),
      (n) => this.speaker(n),
    );
    this.panel = new Panel(app, {
      speaker: (n) => this.speaker(n),
      keepVoice: (x) => this.nameVoice(x),
      importFile: () => this.importFile(() => undefined),
      record: () => void this.start(),
      variants: () => void this.variants(),
    });
    const materialize = (
      nodes: readonly { id: string; type: string; params: Record<string, unknown> }[],
      wires: readonly { from: string; out: string; to: string; in: string }[],
    ) => {
      const who = personalVoice(app.voicesOf("person").map((v) => [v.id, v.name]));
      return {
        nodes: nodes.map(({ id, type, params }) => {
          const node = app.make(type, 0, 0);
          return {
            ...node,
            id,
            params: {
              ...node.params,
              ...params,
              ...(app.kit.defs.get(type)?.voice === "person" ? { who: who ?? "" } : {}),
            },
          };
        }),
        wires: [...wires],
      };
    };
    this.presets = [
      (() => {
        const preset = npuDefaultWay();
        return {
          title: preset.title,
          note: preset.note,
          graph: () => {
            const { nodes, wires } = focusNodes(false);
            return materialize(
              nodes.map((n) =>
                n.id === "voiceprint"
                  ? { ...n, params: { ...n.params, ...preset.cards.voiceprint } }
                  : n,
              ),
              wires,
            );
          },
        };
      })(),
      ...(["split-first", "transcribe-first"] as const).map((mode) => {
        const { title, note } = dualSpeakerWay(mode);
        return {
          title,
          note,
          graph: () => {
            const { nodes, wires } = dualSpeakerNodes(mode);
            return materialize(nodes, wires);
          },
        };
      }),
      ...[true, false].map((full) => {
        const { title, note } = focusWay(full);
        return {
          title,
          note,
          graph: () => {
            const { nodes, wires } = focusNodes(full);
            return materialize(nodes, wires);
          },
        };
      }),
      ...PRESETS.map((p) => ({
        title: p.title,
        note: p.note,
        graph: () => app.preset(p),
      })),
    ];
    $("picker").addEventListener("change", () => this.bring());
  }
  /** Another canvas can send here for a voice that it needs. */
  goTo(at: string) {
    if (at === VOICES) this.voices();
  }
  shown() {
    const { board } = this;
    board.engine.monitor(true);
    this.syncSaved();
    if (board.fresh) board.tidy(this.shell.canvas.height, false);
    board.fresh = false;
  }

  get saved() {
    return this.shelf.canvases;
  }
  saveAs = (name: string) => {
    const loaded = structuredClone(this.board.graph);
    return this.shelf.add(name, loaded, ({ id, graph }) => {
      this.follow({ id, saved: graph, loaded });
      this.keepBaseline(loaded);
    });
  };
  private keepBaseline(graph: AnyGraph) {
    this.baseline = graph;
    void this.board.store.set(BASELINE, graph).catch(report);
  }
  get unsaved() {
    const { graph } = this.board;
    if (!graph.nodes.length) return false;
    // A canvas from before this was remembered is safe only when a saved copy says the same.
    return this.baseline
      ? !sameCanvas(this.baseline, graph)
      : !this.saved.some((c) => sameCanvas(c.graph, graph));
  }
  get docTitle() {
    return this.board.pipelineName || undefined;
  }
  get openSaved() {
    return this.following && sameCanvas(this.following.loaded, this.board.graph)
      ? this.following.id
      : undefined;
  }
  holding(leaving: boolean) {
    const { engine } = this.board;
    if (!engine.running) return undefined;
    // The phone goes on recording without this page, and a file is worked on behind it.
    if (leaving && (engine.nativeRecording || engine.phase === "file")) return undefined;
    return engine.phase === "file"
      ? "הקובץ עוד מעובד. כשזה ייגמר אפשר להחליף קנבס"
      : "ההקלטה עוד פעילה. עוצרים אותה, ואז אפשר להחליף קנבס";
  }
  drop = (id: string) => this.shelf.drop(id);
  load(graph: AnyGraph, savedId?: string, label?: string) {
    this.board.replace(clean(graph as Graph), label ?? "");
    if (!savedId) this.follow(undefined);
    // Loading may also lay out the graph in this turn.
    queueMicrotask(() => {
      const loaded = structuredClone(this.board.graph);
      this.keepBaseline(loaded);
      if (savedId) this.follow({ id: savedId, saved: graph, loaded });
    });
  }

  tools(): readonly StudioToolAction[] {
    const source = this.board.results ? this.board.take?.name || this.board.results.sourceName : "";
    const runSummary = source ? `מקור: ${source}` : undefined;
    return [
      {
        id: "words",
        title: "תמלול לפי צומת",
        note: runSummary ?? "טקסט מתומלל עם מקור, פייפליין וזמן הרצה",
        icon: "words",
      },
      {
        id: "time",
        title: "ציר זמן שמע",
        note: runSummary ?? "רצועות שמע ודוברים לאורך ההרצה",
        icon: "time",
      },
      {
        id: "test",
        title: "ניסוי והשוואת מסלולים",
        note: "השוואת דיוק ומהירות בין ענפים בקנבס",
        icon: "test",
      },
      {
        id: "takes",
        title: "הקלטות וקבצי מקור",
        note: `${this.board.takes.length + 1} מקורות זמינים (כולל דוגמה)`,
        icon: "takes",
      },
      {
        id: "voices",
        title: "קולות ומילים שמורים",
        note: `${this.board.voices.length} דגימות קול במכשיר`,
        icon: "mic",
      },
    ];
  }

  openTool(id: string) {
    if (id === "voices") {
      this.voices();
      return;
    }
    if (id === "words" || id === "time" || id === "test" || id === "takes") {
      this.board.tab = id;
      this.panel.render();
      this.shell.toggleResults(true);
    }
  }

  private syncSaved() {
    const previous = this.following;
    if (!previous) return;
    const next = this.saved.find((c) => c.id === previous.id);
    if (!next) {
      this.follow(undefined);
      return;
    }
    if (equalJson(previous.saved as unknown as Json, next.graph as unknown as Json)) return;
    if (
      this.moving ||
      !equalJson(previous.loaded as unknown as Json, this.board.graph as unknown as Json)
    ) {
      this.follow(undefined);
      if (this.shell.desk === this)
        toast("הקנבס השמור השתנה. כדי לטעון אותו מחדש פותחים את רשימת הקנבסים.");
      return;
    }
    const prevGraph = structuredClone(this.board.graph);
    const nextGraph = structuredClone(next.graph);
    const diff = diffGraphChanges(prevGraph, nextGraph);
    this.load(nextGraph, next.id, next.name);
    if (this.shell.desk === this) {
      this.shell.canvas.fit();
      if (diff) {
        this.shell.canvas.highlightChanges(diff);
        toast(formatGraphDiffToast(diff));
      }
    }
  }

  offers = (def: NodeDef) => !missingHere(def, this.board.here);
  extra(def: NodeDef) {
    const size = downloadOf(def);
    return size === undefined ? undefined : [" ", h("bdi", {}, size)];
  }

  field(id: string, f: Field, { value, set }: FieldEdit) {
    const { board } = this,
      n = board.node(id)!,
      name = `f-${f.id}`;
    if (n.type === "mic" && f.id === "saveTake") {
      const toggle = h(
        "button",
        {
          type: "button",
          role: "switch",
          class: "toggle",
          id: name,
          "aria-checked": String(Boolean(value)),
          disabled: board.engine.running,
          onclick: () => {
            if (board.engine.running) return;
            const next = !board.node(id)?.params.saveTake;
            set(next);
            toggle.setAttribute("aria-checked", String(next));
          },
        },
        h("span", {}, f.label, f.hint ? h("small", {}, f.hint) : undefined),
      );
      return h("div", { class: "field" }, toggle);
    }
    if (n.type === "clip")
      return h(
        "div",
        { class: "field" },
        h("label", { for: name }, "מה לנגן"),
        select(
          name,
          [["demo", "דוגמה בעברית"], ...board.takes.map((t) => [t.id, t.name] as const)],
          String(value),
          set,
        ),
        button("להביא קובץ", "upload", () => this.importFile(set), { class: "b" }),
      );
    if (f.type !== "voice") return undefined;
    const kind = board.def(id).voice ?? "person",
      options = board.voicesOf(kind).map((v) => [v.id, v.name] as const);
    return h(
      "div",
      { class: "field" },
      h("label", { for: name }, f.label),
      options.length
        ? kind === "person"
          ? select(name, [["", "בחירת קול"], ...options], String(value || ""), set)
          : select(name, options, String(value || options[0]![0]), set)
        : button(
            kind === "word" ? "להקליט את המילה" : "לשמור קול ראשון",
            "person",
            () => this.voices(),
            { class: "b" },
          ),
      options.length
        ? button(
            kind === "word" ? "הוספת מילה וניהול דגימות" : "הוספת קול וניהול קולות",
            "mic",
            () => this.voices(),
            { class: "b small" },
          )
        : undefined,
      kind === "person" ? personAction(board, n, options) : undefined,
      f.hint ? h("small", {}, f.hint) : undefined,
    );
  }
  above(id: string) {
    const s = this.board.state(id);
    return s?.status === "failed"
      ? h(
          "p",
          { style: "color:var(--destructive);margin-top:8px" },
          s.message,
          s.detail ? h("small", { class: "dim detail", dir: "ltr" }, s.detail) : undefined,
        )
      : undefined;
  }
  private nodeResultCard(id: string) {
    const { board } = this,
      def = board.def(id),
      results = board.results;
    if (!def.outputs.length) return undefined;
    const metaParts = results
      ? [
          results.pipelineName || board.pipelineLabel(results.graph),
          board.take?.name || results.sourceName,
          results.createdAt
            ? new Date(results.createdAt).toLocaleTimeString("he", {
                hour: "2-digit",
                minute: "2-digit",
              })
            : "",
        ].filter(Boolean)
      : [];
    const meta = metaParts.join(" · ");

    if (results) {
      for (const port of def.outputs) {
        const key = `${id}.${port.id}`;
        const lane = results.lanes.get(key);
        if (!lane) continue;
        if (lane.kind === "text") {
          const items = results.text(key);
          const fullText = items
            .map((i) => i.text)
            .join(" ")
            .trim();
          return h(
            "div",
            { class: "node-result" },
            h(
              "div",
              { class: "node-result-head" },
              h("span", {}, "תוצאת הצומת"),
              fullText
                ? iconButton("העתקת תוצאת הצומת", "copy", () => {
                    void navigator.clipboard
                      .writeText(fullText)
                      .then(() => toast("תוצאת הצומת הועתקה"))
                      .catch(() => toast("הדפדפן לא מאפשר העתקה כאן"));
                  })
                : undefined,
            ),
            meta ? h("div", { class: "node-result-meta" }, meta) : undefined,
            h("div", { class: "node-result-text" }, fullText || "הצומת רץ אך לא זוהה בו טקסט."),
          );
        }
        if (lane.kind === "audio" && lane.samples > 0) {
          const playing = board.hearing === key && board.player.playing;
          return h(
            "div",
            { class: "node-result" },
            h(
              "div",
              { class: "node-result-head" },
              h("span", {}, `פלט שמע (${clock(lane.samples / SR)})`),
              iconButton(
                playing ? "עצירת האזנה" : "האזנה לפלט הצומת",
                playing ? "pause" : "play",
                () => {
                  void board.hear(key);
                },
              ),
            ),
            meta ? h("div", { class: "node-result-meta" }, meta) : undefined,
          );
        }
        if (lane.kind === "speakers") {
          const countSpeakers = new Set([...lane.items.values()].map((s) => s.speaker)).size;
          return h(
            "div",
            { class: "node-result" },
            h(
              "div",
              { class: "node-result-head" },
              h("span", {}, `תוצאת הצומת · ${countSpeakers} דוברים`),
              button("ציר זמן", "time", () => this.openTool("time"), { class: "b quiet" }),
            ),
            meta ? h("div", { class: "node-result-meta" }, meta) : undefined,
          );
        }
        if (lane.kind === "events") {
          return h(
            "div",
            { class: "node-result" },
            h(
              "div",
              { class: "node-result-head" },
              h("span", {}, `תוצאת הצומת · ${lane.items.length} אירועים`),
            ),
            meta ? h("div", { class: "node-result-meta" }, meta) : undefined,
          );
        }
      }
    }
    if (def.role === "source") return undefined;
    return h(
      "div",
      { class: "node-result" },
      h("div", { class: "node-result-head" }, h("span", {}, "תוצאת הצומת")),
      h(
        "div",
        { class: "node-result-meta" },
        "עוד אין הרצה בצומת הזה. הפעל את הפייפליין כדי לראות כאן את הפלט שלו.",
      ),
    );
  }
  /** Node result card + which processor the node runs on. */
  below(id: string) {
    const { board, shell } = this,
      { here } = board,
      n = board.node(id)!,
      can = devicesOf(n, here),
      resultCard = this.nodeResultCard(id);
    if ((!modelsOf(n).length && !board.def(id).tool) || !can.length) return resultCard;
    const trial = modelsOf(n).flatMap((m) => MODELS[m]!.trial ?? [])[0],
      checked = modelsOf(n).some((m) => MODELS[m]!.checked),
      names = ["cpu", "gpu", trial ? "npu-trial" : checked ? "npu-checked" : "npu"] as const,
      places = placesOf(n, here.native),
      place = board.state(id)?.place,
      why = names
        .filter((d) => !can.includes(d))
        .map((d) =>
          d === "npu-trial"
            ? trialBlocked(trial!, here.native, here.chip)
            : d === "npu-checked"
              ? (checkBlocked(phone) ?? "NPU נפתח לבחירה אחרי שהבדיקה כאן למטה עוברת.")
              : here.native.has(d) || (d === "gpu" && here.gpu)
                ? `המודל הזה לא רץ על ${DEVICE_NAMES[d]}.`
                : d === "npu"
                  ? "NPU עובד רק מתוך T3Code+‎ בטלפון."
                  : "אין GPU זמין לעמוד הזה.",
        );
    return [
      resultCard,
      h(
        "div",
        { class: "field" },
        h("span", { class: "label" }, "על מה לרוץ"),
        h(
          "div",
          { class: "seg" },
          names.map((d) =>
            h(
              "button",
              {
                type: "button",
                "aria-pressed": String(n.device === d),
                disabled: !can.includes(d),
                onclick: () => {
                  board.setDevice(id, d);
                  shell.again();
                },
              },
              DEVICE_NAMES[d],
            ),
          ),
        ),
        why.length ? h("small", {}, [...new Set(why)].join(" ")) : undefined,
        trial && can.includes("npu-trial")
          ? h(
              "small",
              {},
              `הניסיון על NPU מוריד ${megabytes(trial.data.bytes)} בפעם הראשונה. יש להתחבר לרשת הפרטית. פענוח המילים נשאר ב־CPU. אם ההרצה על ה־NPU נכשלת, הניסיון נעצר ומוצגת הסיבה.`,
            )
          : undefined,
        places.length > 1
          ? h(
              "small",
              {},
              `הצומת משלב כמה מודלים. חלק מהם רצים על ${DEVICE_NAMES[places.find((d) => d !== n.device)!]}.`,
            )
          : undefined,
        place ? h("small", {}, place) : undefined,
      ),
      checked && !checkBlocked(phone) ? npuPanel(() => shell.again()) : undefined,
    ];
  }
  actions(id: string) {
    const { board, shell } = this,
      out = board.def(id).outputs.find((p) => p.kind === "audio"),
      key = `${id}.${out?.id}`,
      lane = board.results?.lanes.get(key);
    return [
      board.state(id)?.status === "failed" && board.engine.phase === "live"
        ? button("לנסות שוב", "retry", () => board.engine.retry(id), { class: "b" })
        : undefined,
      lane?.kind === "audio" && board.def(id).role !== "source" && !board.engine.running
        ? button("שמירה כקובץ שמע", "download", () => void this.keep(key), { class: "b" })
        : undefined,
      board.def(id).role === "source"
        ? undefined
        : button(
            "שכפול הענף",
            "branch",
            () => {
              void shell.close();
              board.duplicate(id);
              shell.canvas.fit();
            },
            { class: "b" },
          ),
    ];
  }

  /** Saves the sound of one output, named after the node and what it worked on. */
  private async keep(key: string) {
    const { board, panel } = this,
      { graph } = board.results!,
      typed = graph.nodes.find((n) => n.type === "typed" && !board.take?.samples),
      track = await board.output(key);
    if (track)
      await panel.saveSound(
        typed
          ? String(typed.params.text).trim().slice(0, 40)
          : `${board.take?.name ?? ""} ${board.path(graph, key.split(".")[0]!)}`,
        track,
      );
  }

  get busy() {
    return this.board.engine.phase === "starting";
  }
  get moving() {
    return this.board.engine.running || this.board.player.playing;
  }
  left() {
    this.generation++;
    if (this.voiceSheet) void this.shell.close();
    const { engine, player } = this.board;
    player.stop();
    engine.monitor(false);
    if (engine.phase === "live" && !engine.nativeRecording) void engine.stop().catch(report);
    else if (engine.phase === "starting") void engine.cancel().catch(report);
  }
  visible() {
    this.board.engine.visible();
  }
  go(free: Promise<void>) {
    const { engine } = this.board;
    if (engine.phase === "live") void engine.stop();
    else if (engine.running) {
      // Text that is read aloud is heard while it is made, so both end together.
      if (!this.board.take?.samples) this.board.player.stop();
      void engine.cancel();
    }
    // A voice being recorded in an open sheet has to let go of the microphone first.
    else {
      const generation = this.generation;
      void free.then(() => (generation === this.generation ? this.start() : undefined));
    }
  }
  second() {
    const { board } = this;
    if (board.player.playing) board.player.stop();
    else void board.process().catch(report);
  }
  private async start() {
    const { board } = this,
      why = board.blocked();
    if (why) {
      toast(why);
      return;
    }
    try {
      const generation = this.generation;
      if (board.hasMic) await board.record(() => generation === this.generation);
      else await board.process();
    } catch (e) {
      report(e);
    }
  }
  bar(): Bar {
    const { board } = this,
      { engine: e, player, take, hasMic } = board,
      { phase } = e,
      [load] = e.loads.entries(),
      reads = !board.hears && board.graph.nodes.some((n) => n.type === "speak"),
      savesTake = board.graph.nodes.find((n) => n.type === "mic")?.params.saveTake === true,
      go = {
        label:
          phase === "live"
            ? "עצור"
            : phase === "idle" || phase === "starting"
              ? hasMic
                ? "פתח מיקרופון"
                : reads
                  ? "הקראה"
                  : "הפעל"
              : "ביטול",
        icon: phase === "live" ? "stop" : phase === "idle" ? "play" : "close",
        ...(phase === "live" ? { look: "stop" as const } : {}),
      },
      // While text is read aloud there is only one thing to stop.
      second = player.playing ? (take?.samples || phase === "idle" ? "עצירת ההאזנה" : "") : "";
    if (phase === "starting") return { go, second, text: "פותח מיקרופון…" };
    if (phase === "live") {
      const base = { go, second, time: clock(e.head / SR) };
      if (e.problem) return { ...base, text: e.problem, tone: "warn" };
      if (load)
        return {
          ...base,
          text: `מוריד ${load[0]}: ${megabytes(load[1].got)} מתוך ${megabytes(load[1].total)}.`,
        };
      if (e.lag > 6)
        return {
          ...base,
          text: `העיבוד מפגר ${clock(e.lag)} וישלים בסיום.`,
          tone: "warn",
        };
      return {
        ...base,
        text: savesTake
          ? board.store.lasting
            ? "המיקרופון פתוח · שומר הקלטה"
            : "המיקרופון פתוח · נשמר עד לסגירת העמוד"
          : "המיקרופון פתוח · ללא שמירה",
      };
    }
    if (phase === "idle") {
      const total = board.length / SR,
        failed = [...e.states.values()].find((s) => s.status === "failed"),
        base = {
          go,
          second,
          time: take
            ? player.playing || board.at
              ? `${clock(board.now)} / ${clock(total)}`
              : clock(total)
            : "0:00",
        };
      if (failed && take?.id === e.recording?.id)
        return { ...base, text: `${failed.def.title}: ${failed.message}`, tone: "bad" };
      if (e.problem) return { ...base, text: e.problem, tone: "warn" };
      return { ...base, text: take ? take.name : hasMic ? "בלי הגבלת זמן" : "מוכן" };
    }
    const end = Math.max(1, take?.samples ?? e.head),
      done = Math.max(0, Math.min(1, (e.head - e.lag * SR) / end));
    return {
      go,
      second,
      time:
        load || take?.samples
          ? `${Math.round((load ? load[1].got / load[1].total : done) * 100)}%`
          : clock(player.playing ? board.now : board.length / SR),
      text: load
        ? `מוריד ${load[0]}: ${megabytes(load[1].got)} מתוך ${megabytes(load[1].total)}`
        : reads
          ? [...e.states.values()].some((s) => s.status === "load")
            ? "טוען את הקול"
            : "מקריא"
          : phase === "finishing" && e.lag > 1
            ? `ההקלטה נשמרה. משלים עיבוד של ${clock(e.lag)}`
            : "מעבד",
    };
  }
  peek() {
    const live = this.board.engine.phase === "live";
    return {
      live,
      text: this.panel.peek(live ? 170 : 0),
      rest: live ? "המילים יופיעו כאן" : "תמלול, הקלטות וניסוי",
    };
  }

  /** One branch per way of cleaning, all feeding the same transcription, over the chosen recording. */
  private async variants() {
    const { board, shell } = this,
      { here } = board,
      id = (i: number) => `v${Date.now().toString(36)}${i}`,
      ways: string[][] = [
        [],
        ...NODES.filter(
          (d) =>
            d.group === "clean" &&
            (d.models || d.tool) &&
            !missingHere(d, here) &&
            (here.gpu || here.native.size > 0 || (d.cost ?? 0) <= 1),
        ).map((d) => [d.type]),
        ["highpass", "gain"],
        ...(board.voicesOf("person").length ? [["isolate"]] : []),
      ],
      g: Graph = {
        nodes: [{ ...board.make("mic", ((ways.length - 1) * COLUMN) / 2, 0), id: id(0) }],
        wires: [],
      };
    let n = 1;
    ways.forEach((way, column) => {
      let from = id(0);
      [...way, "zipformer"].forEach((type, row) => {
        const node = { ...board.make(type, column * COLUMN, (row + 1) * ROW), id: id(n++) };
        g.nodes.push(node);
        g.wires.push({ from, out: "out", to: node.id, in: "in" });
        from = node.id;
      });
    });
    board.replace(g);
    board.tidy(shell.canvas.height);
    shell.canvas.fit();
    await board.process().catch(report);
  }

  private speaker(n: number) {
    const { board, shell } = this,
      input = h("input", { type: "text", value: board.speakerName(n), "aria-label": "שם הדובר" }),
      lane = [...(board.results?.lanes.values() ?? [])].find((l) => l.kind === "speakers"),
      parts =
        lane?.kind === "speakers"
          ? [...lane.items.values()].filter(
              (s) =>
                s.speaker === n &&
                s.t1 - s.t0 > 0.6 &&
                ![...lane.items.values()].some(
                  (o) => o.speaker !== n && o.t0 < s.t1 && o.t1 > s.t0,
                ),
            )
          : [],
      seconds = parts.reduce((a, s) => a + s.t1 - s.t0, 0);
    const sound = async () => {
      const source = board.results!.graph.nodes.find((v) => {
          const def = board.kit.defs.get(v.type)!;
          return def.role === "source" && def.outputs[0]!.kind === "audio";
        })!,
        track = (await board.output(`${source.id}.out`))!,
        out: Float32Array[] = [];
      let got = 0;
      for (const s of parts) {
        if (got > 40 * SR) break;
        const x = await track.read(Math.round(s.t0 * SR), Math.round(s.t1 * SR));
        out.push(x);
        got += x.length;
      }
      return joined(out);
    };
    shell.sheet("דובר", [
      h(
        "div",
        { class: "row" },
        h("span", { class: "who", style: `--c:${speakerColor(n)}` }),
        input,
        button(
          "שמירה",
          undefined,
          () => {
            void board.nameSpeaker(n, input.value.trim());
            void shell.close();
          },
          { class: "b" },
        ),
      ),
      h(
        "p",
        { class: "dim small", style: "margin-top:12px" },
        `${clock(seconds)} של דיבור נקי, בלי קולות חופפים.`,
      ),
      h(
        "div",
        { class: "actions" },
        button(
          "לשמור כקול",
          "person",
          () => void sound().then((x) => this.nameVoice(x, input.value.trim())),
          { class: "b", disabled: seconds < 3 || board.engine.running },
        ),
      ),
    ]);
  }
  private nameVoice(x: Float32Array, name = "", kind: VoiceKind = "person") {
    const { board, shell } = this,
      input = h("input", {
        type: "text",
        value: name || (kind === "word" || board.voicesOf("person").length ? "" : "אני"),
        placeholder: kind === "word" ? "מה המילה?" : "של מי הקול?",
        "aria-label": kind === "word" ? "מה המילה" : "של מי הקול",
      }),
      track = board.store.track(`try-${Date.now()}`);
    track.append(x);
    shell.sheet(
      kind === "word" ? "שמירת מילה" : "שמירת קול",
      [
        h("p", { class: "dim" }, `${clock(x.length / SR)} של שמע. ההקלטה נשמרת רק כאן, במכשיר.`),
        h("div", { class: "field" }, input),
        h(
          "div",
          { class: "actions" },
          button("האזנה", "play", () => void board.player.play(track), { class: "b" }),
          button(
            "שמירה",
            "check",
            () => {
              void board
                .addVoice(input.value.trim() || `קול ${board.voices.length + 1}`, x, kind)
                .then((v) => {
                  void shell.close();
                  toast(kind === "word" ? `המילה "${v.name}" נשמרה` : `הקול של ${v.name} נשמר`);
                });
            },
            { class: "b main" },
          ),
        ),
      ],
      false,
      () => board.player.stop(),
    );
  }
  private voices() {
    const { board, shell } = this;
    let mic: Mic | undefined,
      opening = false,
      closed = false,
      parts: Float32Array[] = [],
      heard = 0,
      loud = 0,
      kind: VoiceKind = "person";
    const bar = h("i"),
      text = h("p", { class: "dim", role: "status" }),
      meter = h("div", { class: "meter", style: "margin:14px 0", hidden: true }, bar),
      actions = h("div", { class: "actions" }),
      stop = async (drain = false) => {
        const open = mic;
        mic = undefined;
        await open?.stop(drain);
      },
      finish = async () => {
        if (!mic || closed) return;
        try {
          await stop(true);
          if (!closed) this.nameVoice(joined(parts), "", kind);
        } catch (error) {
          if (!closed) {
            report(error);
            void shell.close();
          }
        }
      },
      begin = async (wanted: VoiceKind) => {
        if (opening || closed || mic) return;
        opening = true;
        kind = wanted;
        parts = [];
        heard = 0;
        const need = kind === "word" ? 1.2 : 3,
          end = button("עצירה", "stop", () => void finish(), {
            class: "b main",
            disabled: true,
          }) as HTMLButtonElement;
        try {
          const opened = await openMic(
            { echo: false, noise: false, gain: false },
            {
              hear(x) {
                parts.push(x);
                const v = rms(x);
                loud = Math.max(v, loud * 0.98);
                if (v > 0.004 && v > loud * 0.15) heard += x.length / SR;
                bar.style.transform = `scaleX(${Math.min(1, Math.sqrt(v) * 2).toFixed(2)})`;
                text.textContent =
                  kind === "word"
                    ? "אומרים רק את המילה, 4 או 5 פעמים, עם הפסקה קצרה בין פעם לפעם."
                    : heard < 6
                      ? `קוראים בקול רגיל. עוד כ־${Math.ceil(6 - heard)} שניות של דיבור.`
                      : `יש ${Math.floor(heard)} שניות של דיבור. אפשר לעצור.`;
                end.disabled = heard < need;
              },
              lost: (reason) => {
                if (closed) return;
                report(reason);
                void shell.close();
              },
              silenced: (on) => on && report("אפליקציה אחרת תפסה את המיקרופון."),
            },
          );
          if (closed) return await opened.stop(false);
          mic = opened;
          meter.hidden = false;
          fill(actions, end);
        } catch (e) {
          if (!closed) report(e);
        } finally {
          opening = false;
        }
      },
      row = (v: Voice) =>
        h(
          "div",
          { class: "row", style: "border-bottom:1px solid var(--border)" },
          h(
            "div",
            { class: "item grow", style: "border:0" },
            h(
              "span",
              {},
              h("strong", {}, v.name),
              h("small", { class: "num" }, `${v.word ? "מילה · " : ""}${clock(v.x.length / SR)}`),
            ),
          ),
          iconButton("האזנה", "play", () => {
            const t = board.store.track(`voice-${v.id}`);
            t.append(v.x);
            void board.player.play(t);
          }),
          v.word
            ? undefined
            : iconButton(
                "איפוס הלמידה מהודעות במכשיר הזה",
                "retry",
                () =>
                  void forgetLearning(board.store, v.id).then(() =>
                    toast("הלמידה אופסה. דגימת הקול נשמרה."),
                  ),
              ),
          iconButton("מחיקה", "trash", () => void board.dropVoice(v.id).then(() => this.voices())),
        );
    text.textContent =
      "קול: 10 שניות של דיבור במקום שקט. מילה: אומרים אותה כמה פעמים, והטלפון לומד לזהות אותה.";
    fill(
      actions,
      button("הקלטת קול", "record", () => void begin("person"), { class: "b main" }),
      button("הקלטת מילה", "quote", () => void begin("word"), { class: "b" }),
    );
    shell.sheet(
      "קולות ומילים",
      [
        h(
          "p",
          { class: "dim small" },
          "הדגימות נשמרות במכשיר. בחירה בדגימה ושמירת פייפליין משותף מעתיקות אותה גם להגדרות שלו.",
        ),
        board.voices.map(row),
        h("h3", {}, "הקלטה חדשה"),
        text,
        meter,
        actions,
      ],
      false,
      () => {
        closed = true;
        this.voiceSheet = false;
        board.player.stop();
        return stop();
      },
    );
    this.voiceSheet = true;
  }

  private importFile(then: (id: string) => void) {
    this.picked = then;
    ($("picker") as HTMLInputElement).click();
  }
  private bring() {
    const input = $("picker") as HTMLInputElement,
      file = input.files?.[0];
    input.value = "";
    if (!file) return;
    toast("קורא את הקובץ");
    this.board.import(file).then(
      (id) => {
        this.picked?.(id);
        void this.board.show(id);
        toast("הקובץ נוסף להקלטות");
      },
      () => toast("לא הצלחתי לקרוא את הקובץ הזה"),
    );
  }
}
function joined(parts: readonly Float32Array[]) {
  const all = new Float32Array(parts.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}

import { forgetLearning } from "./voice-learning.ts";
import { fillPerson } from "./features/person-voice.ts";
import { personalVoice } from "./focus.ts";
import DEMO from "./demo.mp3";
import { chime, decodeFile, Player } from "./audio.ts";
import { Board, defaults, freshId } from "./board.ts";
import { toast } from "./dom.ts";
import { Engine, type NodeState } from "./engine.ts";
import { hasGpu, vibrate } from "./host.ts";
import { connect, type Native } from "./native.ts";
import { build, PRESETS, type Preset } from "./presets.ts";
import {
  clean,
  DEFS,
  devicesOf,
  KIT,
  missingHere,
  type Graph,
  type GraphNode,
  type Here,
  type NodeDef,
  type VoiceKind,
} from "./registry.ts";
import { Results } from "./results.ts";
import {
  buildSpeakerTrack,
  isSpeakerHearKey,
  speakerHearKey,
  summarizeSpeakers,
  type PlayableTrack,
  type SpeakerPlayMode,
} from "./speaker-track.ts";
import { STORED_BLOCK, type Recording, type Store, type Track } from "./store.ts";
import { SR, type Device, type EventItem, type Params } from "./types.ts";
import WORKER from "studio:worker";

export interface Voice {
  readonly id: string;
  readonly name: string;
  /** A word said a few times, not a person to recognise. */
  readonly word?: boolean;
  readonly x: Float32Array;
}
export type Tab = "words" | "time" | "test" | "takes";

export const DEMO_ID = "demo";
/** What a canvas that hears nothing runs on: no recording, only the text that is written in it. */
const TYPED: Recording = { id: "typed", name: "טקסט כתוב", created: 0, samples: 0 };
const nameAt = (ms: number) => {
  const d = new Date(ms);
  return `הקלטה ${d.toLocaleDateString("he", { day: "numeric", month: "numeric" })} ${d.toLocaleTimeString("he", { hour: "2-digit", minute: "2-digit" })}`;
};

/** The sound canvas: its graph, the recordings it works on, and the engine that runs it. */
export class App extends Board<GraphNode, NodeDef> {
  readonly store: Store;
  readonly engine: Engine;
  readonly player: Player;
  tab: Tab = "words";
  takes: Recording[] = [];
  voices: Voice[] = [];
  /** The recording shown in the panel. It is the running one while something runs. */
  take: Recording | undefined;
  results: Results | undefined;
  /** Human label for the loaded preset or saved canvas, carried into run attribution. */
  pipelineName = "";
  /** What was really said, for scoring. */
  said = "";
  names: Record<string, string> = {};
  /** Which output is being heard, as "node.port". */
  hearing: string | undefined;
  /** Where listening starts, in seconds. */
  at = 0;
  /** Nothing was saved here before, so the first canvas still has to be laid out. */
  fresh = false;
  readonly here: Here;
  private demo: Track | undefined;
  private readonly native: Native | undefined;
  /** The page is inside the app, but the app's sound runner never answered. */
  get cutOff() {
    return !this.native && "t3plusSound" in globalThis;
  }

  private constructor(store: Store, gpu: boolean, native: Native | undefined) {
    super(KIT);
    this.store = store;
    this.native = native;
    this.here = {
      gpu,
      native: native?.devices ?? new Set(),
      chip: native?.chip,
      tools: native?.tools ?? new Set(),
    };
    this.engine = new Engine({
      store,
      worker: URL.createObjectURL(new Blob([WORKER], { type: "text/javascript" })),
      native,
      voice: (id, kind) => this.voice(id, kind)?.x ?? new Float32Array(0),
      onChange: () => this.followed(),
      onEvent: (e, params) => this.signal(e, params),
    });
    this.player = new Player(() => {
      if (!this.player.playing) {
        this.at = this.player.position;
        this.hearing = undefined;
      }
      this.tell("status");
    });
  }
  static async open(store: Store) {
    const [gpu, native] = await Promise.all([hasGpu(), connect()]),
      app = new App(store, gpu, native);
    await app.restore();
    return app;
  }
  private async restore() {
    const s = this.store;
    this.voices = (await s.get<Voice[]>("voices")) ?? [];
    this.said = (await s.get<string>("said")) ?? "";
    const saved = await s.get<Graph>("graph");
    this.fresh = !saved?.nodes.length;
    this.graph = this.settle(saved?.nodes.length ? clean(saved) : this.preset(PRESETS[0]!));
    this.takes = await s.recordings();
    for (const t of this.takes) {
      // The phone has the whole of these, so recover() brings the rest.
      if (!t.open || this.native?.takes.some((n) => n.id === t.id)) continue;
      // The page was closed while recording. Everything up to the last few seconds is there.
      const { open: _, ...rest } = t;
      await s.save({ ...rest, samples: await s.stored(t.id), name: `${t.name} (נקטעה)` });
    }
    this.takes = await s.recordings();
  }
  /** Set until the page follows the recording that the phone was already making, if there is one. */
  private rejoining: Promise<void> | undefined;
  /** The phone is making a recording that this page has not followed yet. */
  get rejoins() {
    return this.native?.takes.some((t) => t.running) ?? false;
  }
  /** Goes on with what the phone still records, then brings in what it recorded without this page. */
  async recover() {
    const takes = this.native?.takes ?? [];
    this.rejoining = this.fetch(takes.filter((t) => t.running)).finally(
      () => (this.rejoining = undefined),
    );
    await this.rejoining;
    await this.fetch(takes.filter((t) => !t.running));
  }
  private async fetch(takes: Native["takes"]) {
    const { native, store } = this;
    for (const { id, samples, running } of takes) {
      const created = parseInt(id.slice(1), 36),
        known = this.takes.find((t) => t.id === id),
        recording: Recording = known ?? {
          id,
          name: nameAt(created),
          created,
          samples: 0,
          source: "mic",
        },
        have = await store.stored(id),
        // Whole blocks only: the last one is still filling up on the phone.
        from = Math.floor(have / STORED_BLOCK) * STORED_BLOCK;
      if (running) {
        const saved = await store.get(`results:${id}`),
          results = saved ? Results.load(saved) : undefined;
        await this.engine.live(this.graph, recording.name, await this.clips(this.graph), {
          recording: { ...recording, open: true },
          from,
          results,
        });
        continue;
      }
      if (!known || known.open || known.samples < samples || have < samples) {
        const track = store.track(id, from, true),
          { gaps, reason } = await native!.fetchTake(id, from, (x) => track.append(x));
        await track.flush();
        if (track.failed) throw new Error("אין מקום להעתיק את ההקלטה מהטלפון. היא נשארת שם.");
        const { open: _, ...rest } = recording;
        await store.save({ ...rest, samples: track.samples, ...(gaps.length ? { gaps } : {}) });
        await this.reload();
        if (reason) toast(reason);
      }
      if (store.lasting) native!.dropTake(id);
    }
  }

  protected override edited() {
    void this.store.set("graph", structuredClone(this.graph));
    if (this.engine.phase === "live")
      void this.clips(this.graph).then((clips) => this.engine.edit(this.graph, clips));
  }
  override replace(graph: Graph) {
    super.replace(this.settle(graph));
  }
  device(node: Pick<GraphNode, "type" | "params">): Device {
    const can = devicesOf(node, this.here);
    if (can.includes("npu")) return "npu";
    // Heavier than the processor can carry live: the graphics chip, when there is one.
    return can.includes("gpu") && (DEFS.get(node.type)!.cost ?? 0) > 1 ? "gpu" : "cpu";
  }
  /** A canvas may have been made where there was more to choose from. */
  private settle(graph: Graph): Graph {
    fillPerson(
      graph,
      this.voicesOf("person").map((v) => [v.id, v.name]),
    );
    for (const n of graph.nodes)
      if (!devicesOf(n, this.here).includes(n.device)) n.device = this.device(n);
    return graph;
  }
  preset(p: Preset) {
    return build(p, (type) => this.device({ type, params: defaults(DEFS.get(type)!) }));
  }
  make(type: string, x: number, y: number) {
    return this.build(DEFS.get(type)!, { x, y });
  }
  protected override build(def: NodeDef, at: { x: number; y: number }): GraphNode {
    const node = { type: def.type, params: defaults(def) };
    if (def.voice === "person" && def.type !== "diarize")
      node.params.who = personalVoice(this.voicesOf("person").map((v) => [v.id, v.name])) ?? "";
    return { id: freshId(), ...at, ...node, device: this.device(node) };
  }
  protected override adjust(n: GraphNode) {
    // Another model may not run where the last one did.
    if (!devicesOf(n, this.here).includes(n.device)) n.device = this.device(n);
  }
  setDevice(id: string, device: Device) {
    this.change((g) => {
      const n = g.nodes.find((v) => v.id === id);
      if (n) n.device = device;
    });
  }

  voicesOf(kind: VoiceKind) {
    return this.voices.filter((v) => (v.word ? "word" : "person") === kind);
  }
  voice(id: string, kind: VoiceKind = "person") {
    const all = this.voicesOf(kind);
    return all.find((v) => v.id === id) ?? all[0];
  }
  async addVoice(name: string, x: Float32Array, kind: VoiceKind = "person") {
    const v: Voice = { id: Date.now().toString(36), name, x, word: kind === "word" };
    this.voices = [...this.voices, v];
    await this.store.set("voices", this.voices);
    this.tell("voices");
    return v;
  }
  async dropVoice(id: string) {
    await forgetLearning(this.store, id);
    this.voices = this.voices.filter((v) => v.id !== id);
    await this.store.set("voices", this.voices);
    this.tell("voices");
  }

  get hasMic() {
    return this.graph.nodes.some((n) => n.type === "mic");
  }
  /** Something on the canvas brings sound in. Without it, the canvas only reads what is written. */
  get hears() {
    return this.graph.nodes.some((n) => {
      const def = DEFS.get(n.type)!;
      return def.role === "source" && def.outputs[0]!.kind === "audio";
    });
  }
  /** Samples of the shown run. One that only reads aloud is as long as what it said. */
  get length() {
    let most = this.take?.samples ?? 0;
    if (!most)
      for (const l of this.results?.lanes.values() ?? [])
        if (l.kind === "audio") most = Math.max(most, l.samples);
    return most;
  }
  async demoTrack() {
    if (!this.demo) {
      const bytes = Uint8Array.from(atob(DEMO), (c) => c.charCodeAt(0)),
        x = await decodeFile(bytes.buffer),
        t = this.store.track(DEMO_ID);
      t.append(x);
      this.demo = t;
    }
    return this.demo;
  }
  async trackOf(id: string) {
    if (id === DEMO_ID) return this.demoTrack();
    if (id === TYPED.id) return this.store.track(id);
    const r = this.takes.find((t) => t.id === id);
    return r && this.store.track(r.id, r.samples);
  }
  private async clips(graph: Graph) {
    const out = new Map<string, Track>();
    for (const n of graph.nodes)
      if (n.type === "clip") {
        const t = await this.trackOf(String(n.params.clip));
        if (t) out.set(n.id, t);
      }
    return out;
  }
  /** What stops the canvas from running, in words, or nothing. */
  blocked(): string | undefined {
    const sources = this.graph.nodes.filter((n) => DEFS.get(n.type)!.role === "source");
    if (!sources.length) return "הקנבס צריך מקור: מיקרופון, קובץ או טקסט כתוב.";
    if (!this.hears && !sources.some((n) => String(n.params.text).trim()))
      return "עוד לא נכתב מה להקריא. לוחצים על הטקסט הכתוב וכותבים.";
    for (const n of this.graph.nodes) {
      const def = DEFS.get(n.type)!,
        { voice, title } = def;
      if (missingHere(def, this.here)) return `"${title}" רץ רק בתוך T3Code+\u200e בטלפון.`;
      if (n.params.verify === true) {
        const people = this.voicesOf("person");
        const selected = this.voice(String(n.params.who));
        if (!selected || (n.params.who ? n.params.who !== selected.id : people.length !== 1))
          return people.length
            ? "בחרו את הקול שלכם והחילו אותו על כל צומתי הקול."
            : "אין קול שמור באולפן הקול במכשיר הזה.";
        if (
          this.graph.nodes.some(
            (other) =>
              (other.type === "isolate" || other.params.verify === true) &&
              this.voice(String(other.params.who))?.id !== selected.id,
          )
        )
          return "בחרו קול אחד ולחצו על ״החל על כל צומתי הקול״.";
      }
      if (!voice || n.type === "diarize" || this.voice(String(n.params.who), voice)) continue;
      return voice === "word"
        ? `"${title}" צריך הקלטה של המילה. מקליטים אותה בכפתור הקולות.`
        : `"${title}" צריך קול שמור. שומרים אותו בכפתור הקולות.`;
    }
    return undefined;
  }
  /** Only the stop button ends a recording, also one that this page is still finding on the phone. */
  private async recording() {
    await this.rejoining;
    return this.engine.phase === "live";
  }
  pipelineLabel(graph: Graph = this.graph) {
    if (this.pipelineName && graph === this.graph) return this.pipelineName;
    if (graph.nodes.some((n) => n.type === "other-voices")) return "אני + קולות אחרים";
    if (graph.nodes.some((n) => n.type === "voiceprint")) return "מיקוד בקול שלי";
    if (graph.nodes.some((n) => n.type === "mic")) return "אולפן קול · מיקרופון";
    if (graph.nodes.some((n) => n.type === "speak")) return "הקראת טקסט";
    return "אולפן קול";
  }
  async record(current: () => boolean) {
    if (await this.recording()) return;
    this.player.stop();
    await this.engine.live(
      this.graph,
      nameAt(Date.now()),
      await this.clips(this.graph),
      undefined,
      current,
      this.pipelineLabel(),
    );
    if (!current()) return;
    this.at = 0;
    this.names = {};
    this.followed();
  }
  /** Runs the canvas on sound that already exists. */
  async process(id?: string) {
    if (await this.recording()) return;
    const clip = this.graph.nodes.find((n) => n.type === "clip"),
      wanted = id ?? this.take?.id ?? (clip ? String(clip.params.clip) : DEMO_ID),
      take: Recording = !this.hears
        ? TYPED
        : (this.takes.find((t) => t.id === wanted) ?? {
            id: DEMO_ID,
            name: "דוגמה בעברית",
            created: 0,
            samples: (await this.demoTrack()).samples,
            source: "demo",
          }),
      track = (await this.trackOf(take.id))!;
    this.player.stop();
    await this.engine.file(
      this.graph,
      take,
      track,
      await this.clips(this.graph),
      this.pipelineLabel(),
    );
    this.names = {};
    this.followed();
    const aloud = take === TYPED && this.engine.recording === TYPED && this.aloud();
    if (aloud) await this.play(aloud, this.engine.kept(aloud), 0);
  }
  /** What a canvas that only reads says in the end: the last sound of a chain, first of all one that goes to listening. */
  private aloud() {
    const { nodes, wires } = this.graph,
      defOf = (id: string) => DEFS.get(nodes.find((n) => n.id === id)!.type)!,
      port = (id: string) => defOf(id).outputs.find((p) => p.kind === "audio"),
      after = (id: string) =>
        wires.filter((w) => w.from === id && w.out === port(id)!.id).map((w) => w.to),
      ends = nodes.filter((n) => port(n.id) && !after(n.id).some(port)),
      end = ends.find((n) => after(n.id).some((id) => defOf(id).type === "listen")) ?? ends[0];
    return end && `${end.id}.${port(end.id)!.id}`;
  }
  async show(id: string) {
    const r = this.takes.find((t) => t.id === id) ?? {
        id: DEMO_ID,
        name: "דוגמה בעברית",
        created: 0,
        samples: (await this.demoTrack()).samples,
      },
      saved = await this.store.get(`results:${id}`);
    this.player.stop();
    this.take = r;
    this.results = saved ? Results.load(saved) : undefined;
    this.names = (await this.store.get<Record<string, string>>(`names:${id}`)) ?? {};
    this.at = 0;
    this.tell("panel");
    this.tell("status");
  }
  private phase = "idle";
  private followed() {
    const e = this.engine;
    // Nothing is replaced until the microphone is really open.
    if (e.phase === "starting") return this.tell("status");
    if (e.running || this.phase !== e.phase) {
      this.take = e.recording;
      this.results = e.results;
    }
    if (this.phase !== e.phase) {
      this.phase = e.phase;
      if (e.phase === "idle") {
        e.trim();
        // The list on disk follows in a moment; until then the old length would cut the recording.
        const done = e.recording;
        if (done && !e.ephemeral) this.takes = this.takes.map((t) => (t.id === done.id ? done : t));
        if (!e.ephemeral) void this.reload();
      }
      this.tell("panel");
    }
    this.tell("status");
  }
  async reload() {
    this.takes = await this.store.recordings();
    this.tell("takes");
  }
  async rename(id: string, name: string) {
    const r = this.takes.find((t) => t.id === id);
    if (!r || !name.trim()) return;
    const next = { ...r, name: name.trim() };
    await this.store.save(next);
    if (this.take?.id === id) this.take = next;
    await this.reload();
  }
  async discard(id: string) {
    await this.store.remove(id);
    this.native?.dropTake(id);
    if (this.take?.id === id) {
      this.take = undefined;
      this.results = undefined;
      this.player.stop();
      this.tell("panel");
    }
    await this.reload();
  }
  async import(file: File) {
    const x = await decodeFile(await file.arrayBuffer()),
      id = `r${Date.now().toString(36)}`,
      track = this.store.track(id);
    track.append(x);
    await track.flush();
    if (track.failed) throw new Error("אין מקום לשמור את הקובץ.");
    await this.store.save({
      id,
      name: file.name.replace(/\.[^.]+$/, ""),
      created: Date.now(),
      samples: x.length,
      source: "file",
      pipeline: this.pipelineLabel(),
    });
    await this.reload();
    return id;
  }
  async nameSpeaker(speaker: number, name: string) {
    this.names = { ...this.names, [speaker]: name };
    if (this.take) await this.store.set(`names:${this.take.id}`, this.names);
    this.tell("panel");
  }
  speakerName(speaker: number, me?: number) {
    return (
      this.names[speaker] ??
      (me !== undefined && me >= 0.45
        ? (this.voicesOf("person")[0]?.name ?? "אני")
        : `דובר ${speaker + 1}`)
    );
  }
  private readonly signalled = new Map<string, number>();
  private signal(e: EventItem, { sound, buzz }: Params) {
    // A sound that goes on for a while is reported every second, but rings once.
    const before = this.signalled.get(e.label);
    this.signalled.set(e.label, e.t1);
    if (before !== undefined && e.t0 >= before - 5 && e.t0 <= before + 2) return;
    if (sound !== false) chime();
    if (buzz !== false) vibrate([60, 50, 120]);
    toast(e.label);
  }

  /** The stored sound of an output of the shown run. */
  async output(key: string): Promise<Track | undefined> {
    const running =
      this.engine.recording?.id === this.take?.id ? this.engine.track(key) : undefined;
    if (running) return running;
    const lane = this.results?.lanes.get(key);
    if (!this.take || lane?.kind !== "audio") return undefined;
    const [id] = key.split("."),
      node = this.results!.graph.nodes.find((n) => n.id === id);
    if (node?.type === "mic") return this.trackOf(this.take.id);
    if (node?.type === "clip") return this.trackOf(String(node.params.clip));
    return this.store[DEFS.get(node?.type ?? "")?.speaks ? "speech" : "track"](
      `${this.take.id}/${key}`,
      lane.samples,
    );
  }
  /** Switching between outputs keeps the place, so two versions of the same moment can be compared. */
  async hear(key: string, from?: number) {
    if (this.hearing === key && from === undefined) {
      this.player.stop();
      return;
    }
    const track = await this.output(key);
    if (!track?.samples) {
      toast("אין עדיין שמע בנקודה הזאת. קודם מקליטים או מריצים.");
      return;
    }
    const end = track.samples / SR;
    const start = from ?? (this.player.playing ? this.player.position : this.at);
    await this.play(key, track, start >= end - 0.2 ? 0 : start);
  }
  /** Plays one detected speaker's segments separately from the node's input audio. */
  async hearSpeaker(nodeId: string, speaker: number, mode: SpeakerPlayMode = "all") {
    if (this.engine.running) {
      toast("כדי להאזין לכל דובר בנפרד יש לעצור קודם את ההקלטה או העיבוד.");
      return;
    }
    const key = speakerHearKey(nodeId, speaker, mode);
    if (this.hearing === key) {
      this.player.stop();
      return;
    }
    const results = this.results;
    if (!results) return;
    const def = DEFS.get(results.graph.nodes.find((n) => n.id === nodeId)?.type ?? "");
    const outPort = def?.outputs.find((p) => p.kind === "speakers");
    const lane = outPort ? results.lanes.get(`${nodeId}.${outPort.id}`) : undefined;
    if (lane?.kind !== "speakers") return;
    const wire = results.graph.wires.find((w) => w.to === nodeId && w.in === "in");
    if (!wire) {
      toast("אין חיבור שמע שמזין את הצומת הזה.");
      return;
    }
    const source = await this.output(`${wire.from}.${wire.out}`);
    if (!source?.samples) {
      toast("אין עדיין שמע להשמעה בצומת הזה.");
      return;
    }
    const summary = summarizeSpeakers(lane.items.values(), 0, false).speakers.find(
      (s) => s.speaker === speaker,
    );
    if (!summary) return;
    const spans = mode === "solo" ? summary.soloSpans : summary.allSpans;
    if (!spans.length) {
      toast("אין קטעים זמינים לדובר הזה.");
      return;
    }
    const track = buildSpeakerTrack(source, spans, key);
    if (!track.samples) {
      toast("אין עדיין שמע להשמעה לדובר הזה.");
      return;
    }
    await this.play(key, track, 0);
  }
  private async play(key: string, track: PlayableTrack, from: number) {
    const { engine } = this;
    this.hearing = undefined;
    const playing = this.player.play(
      track,
      from,
      () => engine.running && engine.phase !== "live" && engine.track(key) === track,
    );
    this.hearing = key;
    this.tell("status");
    await playing;
  }
  seek(second: number) {
    this.at = Math.max(0, second);
    if (this.hearing && !isSpeakerHearKey(this.hearing)) void this.hear(this.hearing, this.at);
    else {
      if (isSpeakerHearKey(this.hearing)) this.player.stop();
      this.tell("status");
    }
  }
  get now() {
    return this.player.playing
      ? this.player.position
      : this.engine.phase === "live"
        ? this.engine.head / SR
        : this.at;
  }
  state(id: string): NodeState | undefined {
    return this.engine.states.get(id);
  }
  /** "ניקוי רעש קל ← תמלול עברית חי": how the sound got to this node. */
  path(graph: Graph, id: string): string {
    const names: string[] = [];
    let at: string | undefined = id;
    const seen = new Set<string>();
    while (at && !seen.has(at)) {
      seen.add(at);
      const n: GraphNode | undefined = graph.nodes.find((v) => v.id === at);
      if (!n) break;
      const def: NodeDef = DEFS.get(n.type)!;
      if (def.role !== "source") names.unshift(def.title);
      at = graph.wires.find((w) => w.to === at && w.in === def.inputs[0]?.id)?.from;
    }
    return names.join(" ← ");
  }
}

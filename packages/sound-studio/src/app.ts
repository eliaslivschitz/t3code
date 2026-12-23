import DEMO from "./demo.mp3";
import { chime, decodeFile, Player } from "./audio.ts";
import { clock, toast } from "./dom.ts";
import { Engine, type NodeState } from "./engine.ts";
import { hasGpu, vibrate } from "./host.ts";
import { connect, type Native } from "./native.ts";
import { build, COLUMN, PRESETS, ROW, tidy, type Preset } from "./presets.ts";
import {
  clean,
  defaults,
  DEFS,
  devicesOf,
  missingHere,
  modelsOf,
  wireProblem,
  type Graph,
  type GraphNode,
  type Here,
  type NodeDef,
  type Wire,
  type VoiceKind,
} from "./registry.ts";
import { Results } from "./results.ts";
import { Store, STORED_BLOCK, type Recording, type Track } from "./store.ts";
import { SR, type Device, type EventItem, type ParamValue } from "./types.ts";
import WORKER from "studio:worker";

export interface Voice {
  readonly id: string;
  readonly name: string;
  /** A word said a few times, not a person to recognise. */
  readonly word?: boolean;
  readonly x: Float32Array;
}
export interface Canvas {
  readonly id: string;
  readonly name: string;
  readonly graph: Graph;
}
export type Tab = "words" | "time" | "test" | "takes";
type Part = "graph" | "status" | "select" | "panel" | "takes" | "voices";

export const DEMO_ID = "demo";
const same = (a: Wire, b: Wire) =>
  a.from === b.from && a.out === b.out && a.to === b.to && a.in === b.in;

const nameAt = (ms: number) => {
  const d = new Date(ms);
  return `הקלטה ${d.toLocaleDateString("he", { day: "numeric", month: "numeric" })} ${d.toLocaleTimeString("he", { hour: "2-digit", minute: "2-digit" })}`;
};

export class App {
  readonly store: Store;
  readonly engine: Engine;
  readonly player: Player;
  graph: Graph = { nodes: [], wires: [] };
  selected: string | undefined;
  wire: Wire | undefined;
  tab: Tab = "words";
  takes: Recording[] = [];
  voices: Voice[] = [];
  canvases: Canvas[] = [];
  /** The recording shown in the panel. It is the running one while something runs. */
  take: Recording | undefined;
  results: Results | undefined;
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
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private readonly listeners = new Set<(part: Part) => void>();
  private demo: Track | undefined;
  private readonly native: Native | undefined;
  /** The page is inside the app, but the app's sound runner never answered. */
  get cutOff() {
    return !this.native && "t3plusSound" in globalThis;
  }

  private constructor(store: Store, gpu: boolean, native: Native | undefined) {
    this.store = store;
    this.native = native;
    this.here = { gpu, native: native?.devices ?? new Set(), tools: native?.tools ?? new Set() };
    this.engine = new Engine({
      store,
      worker: URL.createObjectURL(new Blob([WORKER], { type: "text/javascript" })),
      native,
      voice: (id, kind) => this.voice(id, kind)?.x ?? new Float32Array(0),
      onChange: () => this.followed(),
      onEvent: (e) => this.signal(e),
    });
    this.player = new Player(() => {
      if (!this.player.playing) {
        this.at = this.player.position;
        this.hearing = undefined;
      }
      this.tell("status");
    });
  }
  static async open() {
    const [store, gpu, native] = await Promise.all([Store.open(), hasGpu(), connect()]),
      app = new App(store, gpu, native);
    await app.restore();
    return app;
  }
  onChange(f: (part: Part) => void) {
    this.listeners.add(f);
  }
  tell(part: Part) {
    for (const f of this.listeners) f(part);
  }
  private async restore() {
    const s = this.store;
    this.voices = (await s.get<Voice[]>("voices")) ?? [];
    this.canvases = (await s.get<Canvas[]>("canvases")) ?? [];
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
        recording: Recording = known ?? { id, name: nameAt(created), created, samples: 0 },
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

  node = (id: string | undefined) => this.graph.nodes.find((n) => n.id === id);
  /** Every edit goes through here, so all of them can be undone and reach a live run. */
  change(edit: (g: Graph) => void, step = true) {
    const before = JSON.stringify(this.graph);
    edit(this.graph);
    if (JSON.stringify(this.graph) === before) return;
    if (step) {
      this.undoStack.push(before);
      if (this.undoStack.length > 80) this.undoStack.shift();
      this.redoStack = [];
    }
    this.changed();
  }
  private changed() {
    if (!this.node(this.selected)) this.selected = undefined;
    if (this.wire && !this.graph.wires.some((w) => same(w, this.wire!))) this.wire = undefined;
    void this.store.set("graph", structuredClone(this.graph));
    if (this.engine.phase === "live")
      void this.clips(this.graph).then((clips) => this.engine.edit(this.graph, clips));
    this.tell("graph");
  }
  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }
  private step(from: string[], to: string[]) {
    const next = from.pop();
    if (!next) return;
    to.push(JSON.stringify(this.graph));
    this.graph = JSON.parse(next) as Graph;
    this.changed();
  }
  undo = () => this.step(this.undoStack, this.redoStack);
  redo = () => this.step(this.redoStack, this.undoStack);
  replace(graph: Graph) {
    this.change((g) => {
      g.nodes = this.settle(graph).nodes;
      g.wires = graph.wires;
    });
  }
  device(node: Pick<GraphNode, "type" | "params">): Device {
    const can = devicesOf(node, this.here);
    if (can.includes("npu")) return "npu";
    // Heavier than the processor can carry live: the graphics chip, when there is one.
    return can.includes("gpu") && (DEFS.get(node.type)!.cost ?? 0) > 1 ? "gpu" : "cpu";
  }
  /** A canvas may have been made where there was more to choose from. */
  private settle(graph: Graph): Graph {
    for (const n of graph.nodes)
      if (!devicesOf(n, this.here).includes(n.device)) n.device = this.device(n);
    return graph;
  }
  preset(p: Preset) {
    return build(p, (type) => this.device({ type, params: defaults(DEFS.get(type)!) }));
  }
  make(type: string, x: number, y: number): GraphNode {
    const def = DEFS.get(type)!,
      params = defaults(def),
      node = { type, params };
    return {
      id: Math.random().toString(36).slice(2, 9),
      type,
      x: Math.round(x),
      y: Math.round(y),
      params,
      device: this.device(node),
    };
  }
  connect(wire: Wire) {
    const problem = wireProblem(this.graph, wire);
    if (problem) {
      toast(problem);
      return;
    }
    this.change((g) => {
      g.wires = g.wires.filter((w) => w.to !== wire.to || w.in !== wire.in);
      g.wires.push(wire);
    });
  }
  disconnect(wire: Wire) {
    this.change((g) => {
      g.wires = g.wires.filter((w) => !same(w, wire));
    });
  }
  remove(id: string) {
    this.change((g) => {
      const ins = g.wires.filter((w) => w.to === id),
        outs = g.wires.filter((w) => w.from === id);
      g.nodes = g.nodes.filter((n) => n.id !== id);
      g.wires = g.wires.filter((w) => w.from !== id && w.to !== id);
      // Taking a cleaner out of a chain leaves the chain connected.
      if (ins.length === 1)
        for (const o of outs) {
          const wire = { from: ins[0]!.from, out: ins[0]!.out, to: o.to, in: o.in };
          if (!wireProblem(g, wire)) g.wires.push(wire);
        }
    });
  }
  setParam(id: string, key: string, value: ParamValue, step = true) {
    this.change((g) => {
      const n = g.nodes.find((v) => v.id === id);
      if (!n) return;
      n.params = { ...n.params, [key]: value };
      // Another model may not run where the last one did.
      if (!devicesOf(n, this.here).includes(n.device)) n.device = this.device(n);
    }, step);
  }
  setDevice(id: string, device: Device) {
    this.change((g) => {
      const n = g.nodes.find((v) => v.id === id);
      if (n) n.device = device;
    });
  }
  /** Copies a node and everything after it next to the original, fed by the same source. */
  duplicate(id: string) {
    const ids = new Set([id]);
    for (const a of ids) for (const w of this.graph.wires) if (w.from === a) ids.add(w.to);
    const fresh = new Map([...ids].map((a) => [a, Math.random().toString(36).slice(2, 9)]));
    this.change((g) => {
      const right = Math.max(...g.nodes.map((n) => n.x)) + COLUMN,
        left = Math.min(...[...ids].map((a) => this.node(a)!.x));
      for (const a of ids) {
        const n = this.node(a)!;
        g.nodes.push({ ...structuredClone(n), id: fresh.get(a)!, x: n.x - left + right });
      }
      for (const w of g.wires.filter((w) => ids.has(w.to)))
        g.wires.push({ ...w, from: fresh.get(w.from) ?? w.from, to: fresh.get(w.to)! });
    });
    this.selected = fresh.get(id);
    this.tell("select");
  }
  /** Adds a node, wired to `near` when that is given: after a port, before one, or on a wire. */
  add(
    def: NodeDef,
    at: { x: number; y: number },
    near?: { from?: { id: string; port: string }; to?: { id: string; port: string }; wire?: Wire },
  ) {
    const node = this.make(def.type, at.x, at.y);
    this.change((g) => {
      g.nodes.push(node);
      const kindOut = (id: string, port: string) =>
          DEFS.get(g.nodes.find((n) => n.id === id)!.type)!.outputs.find((p) => p.id === port)!
            .kind,
        kindIn = (id: string, port: string) =>
          DEFS.get(g.nodes.find((n) => n.id === id)!.type)!.inputs.find((p) => p.id === port)!.kind;
      const from = near?.wire ? { id: near.wire.from, port: near.wire.out } : near?.from,
        to = near?.wire ? { id: near.wire.to, port: near.wire.in } : near?.to;
      if (near?.wire) g.wires = g.wires.filter((w) => !same(w, near.wire!));
      if (from) {
        const into = def.inputs.find((p) => p.kind === kindOut(from.id, from.port));
        if (into) g.wires.push({ from: from.id, out: from.port, to: node.id, in: into.id });
      }
      if (to) {
        const out = def.outputs.find((p) => p.kind === kindIn(to.id, to.port));
        if (out) {
          g.wires = g.wires.filter((w) => w.to !== to.id || w.in !== to.port);
          g.wires.push({ from: node.id, out: out.id, to: to.id, in: to.port });
        }
      }
    });
    this.selected = node.id;
    this.wire = undefined;
    this.tell("select");
    return node;
  }
  tidy(heightOf: (id: string) => number, step = true) {
    this.change((g) => tidy(g, heightOf), step);
  }
  async saveCanvas(name: string) {
    this.canvases = [
      { id: Date.now().toString(36), name, graph: structuredClone(this.graph) },
      ...this.canvases,
    ];
    await this.store.set("canvases", this.canvases);
  }
  async dropCanvas(id: string) {
    this.canvases = this.canvases.filter((c) => c.id !== id);
    await this.store.set("canvases", this.canvases);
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
    this.voices = this.voices.filter((v) => v.id !== id);
    await this.store.set("voices", this.voices);
    this.tell("voices");
  }

  get hasMic() {
    return this.graph.nodes.some((n) => n.type === "mic");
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
    if (!sources.length) return "הקנבס צריך מקור: מיקרופון או קובץ.";
    for (const n of this.graph.nodes) {
      const def = DEFS.get(n.type)!,
        { voice, title } = def;
      if (missingHere(def, this.here)) return `"${title}" רץ רק בתוך T3Code+\u200e בטלפון.`;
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
  async record() {
    if (await this.recording()) return;
    this.player.stop();
    await this.engine.live(this.graph, nameAt(Date.now()), await this.clips(this.graph));
    this.at = 0;
    this.names = {};
    this.followed();
  }
  /** Runs the canvas on sound that already exists. */
  async process(id?: string) {
    if (await this.recording()) return;
    const clip = this.graph.nodes.find((n) => n.type === "clip"),
      wanted = id ?? this.take?.id ?? (clip ? String(clip.params.clip) : DEMO_ID),
      take: Recording = this.takes.find((t) => t.id === wanted) ?? {
        id: DEMO_ID,
        name: "דוגמה בעברית",
        created: 0,
        samples: (await this.demoTrack()).samples,
      },
      track = (await this.trackOf(take.id))!;
    this.player.stop();
    await this.engine.file(this.graph, take, track, await this.clips(this.graph));
    this.names = {};
    this.followed();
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
        if (done) this.takes = this.takes.map((t) => (t.id === done.id ? done : t));
        void this.reload();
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
  private signal(e: EventItem) {
    // A sound that goes on for a while is reported every second, but rings once.
    const before = this.signalled.get(e.label);
    this.signalled.set(e.label, e.t1);
    if (before !== undefined && e.t0 >= before - 5 && e.t0 <= before + 2) return;
    chime();
    vibrate([60, 50, 120]);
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
    return this.store.track(`${this.take.id}/${key}`, lane.samples);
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
    let start = from ?? (this.player.playing ? this.player.position : this.at);
    if (start >= end - 0.2) start = 0;
    this.hearing = undefined;
    const playing = this.player.play(track, start);
    this.hearing = key;
    this.tell("status");
    await playing;
  }
  seek(second: number) {
    this.at = Math.max(0, second);
    if (this.hearing) void this.hear(this.hearing, this.at);
    else this.tell("status");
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
export { clock, modelsOf, ROW };

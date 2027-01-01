import { Monitor, openMic, type Mic, type MicOptions } from "./audio.ts";
import { wireKey, type Wire } from "./board.ts";
import { MODELS, placeOf } from "./models.ts";
import type { Heard, Native, NativeTinyasr } from "./native.ts";
import {
  DEFS,
  modelsOf,
  type Graph,
  type GraphNode,
  type NodeDef,
  type VoiceKind,
} from "./registry.ts";
import { Results } from "./results.ts";
import { STORED_BLOCK, type Gap, type Recording, type Store, type Track } from "./store.ts";
import {
  SR,
  type AudioItem,
  type Device,
  type EventItem,
  type Item,
  type Kind,
  type SpeakerItem,
  type TextItem,
} from "./types.ts";
import { tinyasrFiles } from "./tinyasr.ts";
import type { FromWorker, ToWorker } from "./worker.ts";

export type Status = "missing" | "load" | "run" | "done" | "failed";
interface Entry {
  readonly port: string;
  /** Gone when the node is far behind: audio is read back from its track, or was only silence. */
  item: Item | undefined;
  readonly t: number;
  /** Samples of audio, 0 for everything else. */
  readonly n: number;
  readonly track: Track | undefined;
}
export interface NodeState {
  readonly id: string;
  readonly node: GraphNode;
  readonly def: NodeDef;
  /** The node's name inside its worker; a new one for every restart, so late answers are ignored. */
  readonly key: string;
  readonly epoch: number;
  readonly sign: string;
  readonly gpu: boolean;
  lane: Lane | undefined;
  status: Status;
  message: string;
  /** The untranslated reason behind `message`, when the failure did not come from our own code. */
  detail: string;
  /** Where the work really ran, when it differs from what was chosen. */
  place: string;
  ran: readonly Device[] | undefined;
  readonly waiting: Entry[];
  readonly sent: Entry[];
  /** Samples of audio waiting for this node or being worked on. */
  pending: number;
  /** What a node that reads aloud has ready and did not say yet. */
  readonly speech: AudioItem[];
  readonly next: Map<string, number>;
  readonly ended: Set<string>;
  flushing: boolean;
  reading: boolean;
  worked: number;
  heard: number;
}
/** Compute seconds per second of audio; above 1 the node cannot keep up with speech. */
export const rateOf = (s: NodeState) => (s.heard > SR ? (s.worked / s.heard) * (SR / 1000) : 0);
export const lagOf = (s: NodeState) => s.pending / SR;

class Lane {
  readonly worker: Worker;
  readonly gpu: boolean;
  readonly speaks: boolean;
  readonly keys = new Set<string>();
  readonly models = new Set<string>();
  cost = 0;
  constructor(url: string, gpu: boolean, speaks: boolean) {
    this.worker = new Worker(url);
    this.gpu = gpu;
    this.speaks = speaks;
  }
  post(m: ToWorker, transfer: Transferable[] = []) {
    this.worker.postMessage(m, transfer);
  }
}

/** Where the phone's TinyASR runs. The numbers wait for the end, so the card does not flicker. */
function tinyasrPlace(ended: boolean, { threads, npu }: Heard) {
  const own = `TinyASR רץ בטלפון, כקוד מקורי על ה־CPU (${threads} ליבות).`;
  if (!npu) return { text: own, ran: ["cpu"] as const };
  if (npu.why !== undefined)
    return { text: `${own} ה־NPU לא בשימוש: ${npu.why}`, ran: ["cpu"] as const };
  const each = npu.runs ? Math.round(npu.ms / npu.runs) : 0;
  return {
    text:
      "TinyASR רץ בטלפון, והחלק הכבד שלו על ה־NPU." +
      (ended && npu.runs ? ` ${npu.runs} חלונות, ${each} מילישניות בממוצע לחלון.` : "") +
      (npu.next ? ` ${npu.next}` : ""),
    ran: ["npu-trial", "cpu"] as const,
  };
}
const IN_FLIGHT = 6,
  /** Audio kept in memory per node before it is read back from storage instead. */
  IN_MEMORY = 30 * SR,
  CHUNK = 3200;

/** Where a node's models really run: some have a part that only the CPU can do. */
export const placesOf = (node: GraphNode, native: Iterable<Device>): Device[] => {
  if (DEFS.get(node.type)?.tool) return [node.device];
  return [...new Set(modelsOf(node).map((m) => placeOf(MODELS[m]!, node.device, native)))];
};
const inputsOf = (graph: Graph, id: string) =>
  graph.wires
    .filter((w) => w.to === id)
    .map((w) => `${w.in}<${w.from}.${w.out}`)
    .toSorted()
    .join();

export interface EngineOptions {
  readonly store: Store;
  readonly worker: string;
  readonly native: Native | undefined;
  /** The phone's TinyASR. A run that has no `native`, such as a trial over a file, can still have it. */
  readonly tinyasr?: NativeTinyasr | undefined;
  readonly voice: (id: string, kind: VoiceKind) => Float32Array;
  /** Something other than readings changed: a status, a phase, a message. */
  readonly onChange: () => void;
  readonly onEvent: (item: EventItem, params: GraphNode["params"]) => void;
}
export type Phase = "idle" | "starting" | "live" | "file" | "finishing";
/** A recording that the phone went on with while no page was open. */
export interface Resumed {
  readonly recording: Recording;
  /** Everything before this sample is already in the page's own storage. */
  readonly from: number;
  readonly results: Results | undefined;
}

export class Engine {
  private readonly o: EngineOptions;
  private lanes: Lane[] = [];
  /** Not from zero: a resumed recording still holds text named by an earlier page's numbers. */
  private epoch = Date.now();
  private mic: Mic | undefined;
  private opening: Promise<void> | undefined;
  private monitoring = true;
  get nativeRecording() {
    return !!this.o.native && this.phase === "live";
  }
  monitor(on: boolean) {
    this.monitoring = on;
    if (on) return;
    for (const m of this.monitors.values()) m.close();
    this.monitors.clear();
  }
  private monitors = new Map<string, Monitor>();
  private tracks = new Map<string, Track>();
  private clips = new Map<string, Track>();
  private began = 0;
  private lost = 0;
  private late = 0;
  /** Where another app took the microphone, until it gives it back. */
  private quiet: number | undefined;
  /** The phone has more of this recording than it could hand over. */
  private partial = false;
  private closing: Promise<void> | undefined;
  private ending: Promise<void> | undefined;
  private saveTimer: ReturnType<typeof setInterval> | undefined;
  private feeding = false;
  private end = 0;
  private turn = 0;
  private wake: { release(): Promise<void> } | undefined;
  phase: Phase = "idle";
  /** True when the live mic run is preview-only and must not persist a permanent take. */
  ephemeral = false;
  graph: Graph = { nodes: [], wires: [] };
  readonly states = new Map<string, NodeState>();
  private readonly activity = new Map<string, number>();
  results: Results | undefined;
  recording: Recording | undefined;
  /** Samples taken from the source since the run began. */
  head = 0;
  readonly loads = new Map<string, { got: number; total: number }>();
  problem = "";
  constructor(o: EngineOptions) {
    this.o = o;
    if (!o.native) return;
    o.native.onLoad = (label, got, total) => this.loading(label, got, total);
    o.native.onPlace = (key, text, devices) => {
      const s = this.stateOf(key);
      if (!s) return;
      s.place = text;
      s.ran = s.def.tool
        ? devices
        : [...new Set([...placesOf(s.node, o.native?.devices ?? []), ...devices])];
      o.onChange();
    };
  }
  get running() {
    return this.phase !== "idle";
  }
  /** Hold brief events on nodes, output tracks and wires across several 125 ms display ticks. */
  active(part: string | Wire) {
    if (!this.running || this.phase === "starting") return false;
    const state = typeof part === "string" ? this.states.get(part) : undefined;
    if (state?.status === "failed" || state?.status === "missing") return false;
    if (state?.status === "run" && (state.sent.length || state.flushing)) return true;
    const at = this.activity.get(typeof part === "string" ? part : wireKey(part));
    return at !== undefined && performance.now() - at < 500;
  }
  get lag() {
    let most = 0;
    for (const s of this.states.values())
      if ((s.status === "run" || s.status === "load") && !this.held(s))
        most = Math.max(most, lagOf(s));
    return most;
  }
  track(key: string) {
    return this.tracks.get(key);
  }
  /** Where the sound of an output is kept, also before there is any. */
  kept(key: string) {
    let track = this.tracks.get(key);
    if (!track) {
      const { store } = this.o,
        id = `${this.recording!.id}/${key}`,
        speaks = this.states.get(key.split(".")[0]!)?.def.speaks;
      track = this.ephemeral
        ? speaks
          ? store.tempSpeech(id)
          : store.tempTrack(id)
        : speaks
          ? store.speech(id)
          : store.track(id);
      this.tracks.set(key, track);
    }
    return track;
  }

  /** Records until stop(). Models may still be loading: the sound is on disk from the first moment. */
  async live(
    graph: Graph,
    name: string,
    clips: ReadonlyMap<string, Track>,
    resumed?: Resumed,
    stillVisible?: () => boolean,
    pipelineName?: string,
  ): Promise<void> {
    await this.cancel();
    if (stillVisible && !stillVisible()) return;
    const micNode = graph.nodes.find((n) => n.type === "mic"),
      ephemeral = !resumed && micNode?.params.saveTake !== true,
      recording: Recording = resumed?.recording ?? {
        id: `r${Date.now().toString(36)}`,
        name,
        created: Date.now(),
        samples: 0,
        source: "mic",
        ...(pipelineName ? { pipeline: pipelineName } : {}),
        ...(ephemeral ? {} : { open: true }),
      },
      { id } = recording,
      { native, store } = this.o,
      turn = ++this.turn,
      current = () => turn === this.turn,
      options = (micNode?.params ?? {}) as unknown as MicOptions,
      early: Float32Array[] = [],
      hooks = {
        hear: (x: Float32Array) => {
          if (!ready) early.push(x.slice());
          else if (current()) this.hear(x);
        },
        // The phone tells each of these once, possibly before the run below exists.
        lost: (reason: string) => {
          if (!ready) gone = reason;
          if (!ready || !current()) return;
          void this.stop().then(() => {
            if (current() && reason) this.problem = reason;
            this.o.onChange();
          });
        },
        silenced: (on: boolean) => {
          if (!ready) quiet = on;
          else if (current()) this.silenced(on);
        },
        gaps: (all: readonly Gap[]) => {
          if (!ready) missing = all;
          else if (current()) this.recording = { ...this.recording!, gaps: all };
        },
      };
    let ready = false,
      quiet = false,
      missing: readonly Gap[] | undefined,
      gone: string | undefined,
      mic: Mic | undefined;
    let opened = () => {};
    if (native)
      this.opening = new Promise<void>((resolve) => {
        opened = resolve;
      });
    this.ephemeral = ephemeral;
    this.phase = "starting";
    this.problem = "";
    this.o.onChange();
    try {
      mic = native
        ? await native.openMic(options, hooks, id, resumed?.from)
        : await openMic(options, hooks);
      // One that already runs goes on even when nothing can be saved here: the phone has it.
      if (current() && !ephemeral)
        await store.save(recording).catch((e: unknown) => {
          if (!resumed) throw e;
        });
      if (!current()) {
        await mic.stop(false).catch(() => undefined);
        if (!resumed) {
          native?.dropTake(id);
          if (!ephemeral) await store.remove(id);
        }
        return;
      }
    } catch (e) {
      await mic?.stop(false).catch(() => undefined);
      if (!resumed) native?.dropTake(id);
      if (!current()) return;
      this.phase = "idle";
      this.ephemeral = false;
      this.o.onChange();
      throw mic ? new Error("אין כאן מקום לשמור הקלטה, ולכן היא לא התחילה.") : e;
    } finally {
      if (native) {
        this.opening = undefined;
        opened();
      }
    }
    this.mic = mic;
    this.begin(graph, recording, clips, pipelineName);
    this.head = resumed?.from ?? 0;
    this.tracks.set(
      `mic/${id}`,
      ephemeral ? store.tempTrack(id, this.head) : store.track(id, this.head, !!native),
    );
    if (resumed?.results) {
      this.results = resumed.results;
      this.results.graph = this.graph;
    }
    this.phase = "live";
    this.began = performance.now();
    this.sync();
    ready = true;
    if (missing) hooks.gaps(missing);
    for (const x of early) this.hear(x);
    if (quiet) this.silenced(true);
    if (gone !== undefined) hooks.lost(gone);
    if (!ephemeral)
      this.saveTimer = setInterval(() => void this.save().catch(() => undefined), 5000);
    void this.stayAwake();
    this.o.onChange();
  }
  /** Runs the graph over sound that already exists, as fast as the device allows. */
  async file(
    graph: Graph,
    recording: Recording,
    source: Track,
    clips: ReadonlyMap<string, Track>,
    pipelineName?: string,
  ) {
    await this.cancel();
    this.ephemeral = false;
    const turn = ++this.turn,
      all = new Map(clips);
    for (const n of graph.nodes) if (n.type === "mic") all.set(n.id, source);
    this.begin(graph, recording, all, pipelineName);
    this.phase = "file";
    this.end = Math.max(0, ...[...all.values()].map((t) => t.samples));
    this.o.onChange();
    await this.o.store.clearOutputs(recording.id);
    if (turn !== this.turn) return;
    this.sync();
    this.o.onChange();
    if (turn === this.turn) void this.feed();
  }
  private begin(
    graph: Graph,
    recording: Recording,
    clips: ReadonlyMap<string, Track>,
    pipelineName?: string,
  ) {
    this.graph = structuredClone(graph);
    this.free();
    this.recording = recording;
    this.results = new Results(this.graph, {
      createdAt: Date.now(),
      sourceName: recording.name,
      ...(pipelineName ? { pipelineName } : {}),
    });
    this.states.clear();
    this.activity.clear();
    this.tracks = new Map();
    this.clips = new Map(clips);
    this.head = 0;
    this.lost = 0;
    this.late = 0;
    this.quiet = undefined;
    this.partial = false;
    this.order.clear();
    this.problem = "";
    for (const n of graph.nodes)
      if (n.type === "clip" && this.clips.has(n.id))
        this.tracks.set(`${n.id}.out`, this.clips.get(n.id)!);
      else if (n.type === "mic" && this.clips.has(n.id))
        this.tracks.set(`${n.id}.out`, this.clips.get(n.id)!);
  }
  /** Stops listening. Whatever is still waiting is finished first, however long the recording was. */
  async stop() {
    if (this.phase !== "live") return;
    const { turn } = this;
    this.phase = "finishing";
    // Missing seconds are kept with the recording and shown there from now on.
    this.problem = "";
    this.o.onChange();
    await this.closeMic();
    if (turn !== this.turn) return;
    await this.save().catch(() => undefined);
    this.endSources();
  }
  private closeMic() {
    return (this.closing ??= this.drain().finally(() => (this.closing = undefined)));
  }
  private async drain() {
    const { mic } = this;
    this.mic = undefined;
    for (const m of this.monitors.values()) m.close();
    this.monitors.clear();
    void this.wake?.release().catch(() => undefined);
    this.wake = undefined;
    try {
      await mic?.stop();
    } catch {
      this.partial = true;
    }
    this.silenced(false);
    if (this.partial)
      this.problem = "סוף ההקלטה לא הגיע מהטלפון. הוא שמור שם, ויגיע בפתיחה הבאה של האולפן.";
  }
  /** Drops the work that is left. The recording itself is kept. */
  async cancel() {
    if (!this.running) return;
    if (this.phase === "starting") {
      const cancelled = ++this.turn;
      // The phone owns a single recorder until the pending start releases it.
      if (this.opening) await this.opening;
      if (cancelled !== this.turn) return;
      this.phase = "idle";
      this.o.onChange();
      return;
    }
    if (this.phase === "live") this.phase = "finishing";
    await this.closeMic();
    this.turn++;
    for (const s of this.states.values()) this.close(s, s.status === "failed" ? "failed" : "done");
    await this.finish();
  }
  private finish() {
    return (this.ending ??= this.wrapUp().finally(() => (this.ending = undefined)));
  }
  private async wrapUp() {
    clearInterval(this.saveTimer);
    this.saveTimer = undefined;
    this.phase = "finishing";
    const id = this.recording!.id,
      source = this.tracks.get(`mic/${id}`);
    await Promise.all(
      [...this.tracks].filter(([, t]) => t.id.startsWith(`${id}/`)).map(([, t]) => t.flush()),
    );
    const saved = await this.save(true).then(
      () => true,
      () => false,
    );
    // Only now is the phone's own copy not needed any more.
    if (this.ephemeral) this.o.native?.dropTake(id);
    else if (saved && source && !source.failed && !this.partial && this.o.store.lasting)
      this.o.native?.dropTake(id);
    this.phase = "idle";
    this.o.onChange();
  }
  private async save(done = false) {
    const { results } = this,
      id = this.recording?.id;
    if (!id || !results) return;
    for (const s of this.states.values())
      if (rateOf(s))
        results.costs[s.id] = {
          rate: rateOf(s),
          devices: s.ran ?? placesOf(s.node, this.o.native?.devices ?? []),
        };
    const source = this.tracks.get(`mic/${id}`);
    if (this.ephemeral) {
      if (source && this.recording?.id === id) {
        await source.flush();
        const { open: _, ...rest } = this.recording;
        this.recording = { ...rest, samples: source.samples };
      }
      return;
    }
    if (source) {
      const { samples } = source;
      await source.flush();
      if (this.recording?.id !== id) return;
      const { open: _, ...rest } = this.recording;
      this.recording = { ...rest, samples, ...(this.phase === "live" ? { open: true } : {}) };
      if (source.failed && !this.problem)
        this.problem = "אין מקום פנוי לשמירה. ההקלטה ממשיכה, אבל הקטע האחרון לא נשמר.";
      await this.o.store.save(this.recording);
    }
    if (done || results.version)
      await this.o.store.set(`results:${id}`, results.save()).catch(() => undefined);
  }
  private async stayAwake() {
    const turn = this.turn,
      lock = (
        navigator as {
          wakeLock?: { request(kind: "screen"): Promise<{ release(): Promise<void> }> };
        }
      ).wakeLock;
    const held = await lock?.request("screen").catch(() => undefined);
    if (turn === this.turn && this.phase === "live") this.wake = held;
    else void held?.release().catch(() => undefined);
  }
  /** The system drops the screen lock whenever the page is hidden. */
  visible() {
    if (this.phase === "live") void this.stayAwake();
  }

  private silenced(on: boolean) {
    if (on) {
      this.quiet ??= this.head;
      this.problem = "אפליקציה אחרת תפסה את המיקרופון, ועכשיו נקלט רק שקט.";
    } else if (this.quiet !== undefined) {
      const from = this.quiet;
      this.quiet = undefined;
      this.problem = "";
      if (!this.o.native) this.missing(from, (this.head - from) / SR, true);
    } else return;
    this.o.onChange();
  }
  private missing(at: number, seconds: number, silent: boolean) {
    const r = this.recording!;
    if (Math.round(seconds))
      this.recording = {
        ...r,
        gaps: [...(r.gaps ?? []), { at, seconds: Math.round(seconds), silent }],
      };
  }
  /** Only for a microphone the page holds itself; the phone keeps count of its own recordings. */
  private watchClock() {
    const now = performance.now(),
      behind = (now - this.began) / 1000 - this.head / SR - this.lost;
    // A busy page delivers late but delivers everything; only time that never arrives was lost.
    if (behind < 1.5) {
      this.late = 0;
      this.lost += behind * 5e-4;
    } else if (!this.late) this.late = now;
    else if (now - this.late > 2000) {
      this.late = 0;
      this.lost += behind;
      this.missing(this.head, behind, false);
      this.problem = `חסרות כ־${Math.round(behind)} שניות: הטלפון היה עמוס, או שהעמוד עבר לרקע.`;
      this.o.onChange();
    }
  }
  private hear(x: Float32Array) {
    const t = this.head,
      { id } = this.recording!,
      track = this.tracks.get(`mic/${id}`)!;
    track.append(x);
    this.head += x.length;
    if (!this.o.native && this.phase === "live") this.watchClock();
    for (const m of this.graph.nodes) {
      if (m.type === "mic") {
        this.tracks.set(`${m.id}.out`, track);
        this.out(m.id, "out", "audio", { t, x }, track);
      }
      if (m.type === "clip") void this.clipPart(m.id, t, x.length);
    }
    for (const s of this.states.values())
      if (s.def.speaks && (s.status === "run" || s.status === "load")) this.say(s, this.head);
  }
  /**
   * Speech is ready long before its turn. Live it keeps the pace of the microphone, with silence in
   * between, so whatever follows hears one unbroken sound. Otherwise it follows its words.
   */
  private say(s: NodeState, to = Infinity) {
    const track = this.kept(`${s.id}.out`);
    for (;;) {
      const t = track.samples,
        [next] = s.speech,
        quiet = Math.min(next ? next.t : to, to) - t;
      if (quiet === Infinity) return;
      if (quiet > 0)
        this.sound(s, "out", { t, x: new Float32Array(Math.min(quiet, STORED_BLOCK)) });
      else if (!next || t >= to) return;
      else {
        const x = next.x.subarray(0, to - t),
          full = next.full!,
          // Both are cut at the same moment, and both end with the last part.
          cut = Math.round((x.length * full.length) / next.x.length);
        this.sound(s, "out", { t, x, full: full.subarray(0, cut) });
        if (x.length < next.x.length)
          s.speech[0] = { t, x: next.x.subarray(x.length), full: full.subarray(cut) };
        else s.speech.shift();
      }
    }
  }
  /** Written text goes out once, as soon as something is connected to it, and again when it changes. */
  private write() {
    for (const n of this.graph.nodes) {
      if (n.type !== "typed" || !this.graph.wires.some((w) => w.from === n.id)) continue;
      const text = String(n.params.text).trim(),
        said = this.results!.text(`${n.id}.out`),
        t = this.head / SR;
      if (text && said.at(-1)?.text !== text)
        this.out(n.id, "out", "text", { id: `${said.length}`, t0: t, t1: t, text, final: true });
    }
  }
  private readonly order = new Map<string, Promise<void>>();
  private clipPart(id: string, t: number, n: number) {
    const track = this.clips.get(id);
    if (!track) return Promise.resolve();
    const turn = this.turn,
      next = (this.order.get(id) ?? Promise.resolve()).then(async () => {
        const got = await track.read(t, t + n),
          x = new Float32Array(n);
        x.set(got);
        if (turn === this.turn) this.out(id, "out", "audio", { t, x }, track);
      });
    this.order.set(id, next);
    return next;
  }
  /** Hands out stored sound while no node has more than a few seconds waiting. */
  private async feed() {
    if (this.feeding || this.phase !== "file") return;
    this.feeding = true;
    const turn = this.turn;
    try {
      while (turn === this.turn && this.head < this.end) {
        if ([...this.states.values()].some((s) => s.pending > 3 * SR && !this.held(s))) return;
        const t = this.head,
          n = Math.min(CHUNK, this.end - t);
        this.head += n;
        await Promise.all([...this.clips.keys()].map((id) => this.clipPart(id, t, n)));
      }
      if (turn !== this.turn) return;
      this.phase = "finishing";
      this.endSources();
    } finally {
      this.feeding = false;
    }
  }
  private endSources() {
    const { turn } = this;
    void Promise.all(this.order.values()).then(() => {
      if (turn !== this.turn) return;
      this.order.clear();
      // A node with a loose input gives nothing, so whatever follows it is told so here.
      for (const n of this.graph.nodes)
        if (DEFS.get(n.type)?.role === "source" || this.states.get(n.id)?.status === "missing")
          this.ends(n.id);
      this.check();
    });
  }

  private out(from: string, port: string, kind: Kind, item: Item, track?: Track) {
    const key = `${from}.${port}`,
      now = performance.now();
    this.activity.set(from, now);
    this.activity.set(key, now);
    this.results?.add(key, kind, item);
    for (const w of this.graph.wires)
      if (w.from === from && w.out === port) this.deliver(w, kind, item, track);
  }
  private deliver(w: Wire, kind: Kind, item: Item, track: Track | undefined) {
    const s = this.states.get(w.to);
    if (!s) return;
    if (s.def.role === "sink") {
      if (this.phase !== "live" || s.status === "failed") return;
      try {
        this.play(s, item);
        const now = performance.now();
        this.activity.set(wireKey(w), now);
        this.activity.set(s.id, now);
      } catch {
        // One output that fails must not hold back the sound going to everything else.
        this.fail(s, "ההשמעה נכשלה.");
      }
      return;
    }
    if (s.status === "failed" || s.status === "done" || s.status === "missing") return;
    if (kind !== "audio") {
      const e: Entry = { port: w.in, item, t: 0, n: 0, track: undefined };
      // The answer a node waited for comes before the hours of sound that it is about.
      const sound = this.held(s) ? s.waiting.findIndex((v) => v.n) : -1;
      s.waiting.splice(sound < 0 ? s.waiting.length : sound, 0, e);
      this.activity.set(wireKey(w), performance.now());
      this.pump(s);
      return;
    }
    let { t, x } = item as AudioItem;
    const expected = s.next.get(w.in);
    if (expected !== undefined && t !== expected) {
      if (t + x.length <= expected) return;
      if (t < expected) {
        x = x.subarray(expected - t);
        t = expected;
      } else if (t - expected <= 10 * SR)
        this.push(s, w.in, expected, undefined, t - expected, undefined);
      else {
        // Too long a hole to pretend it was silence: the node starts again from here.
        this.restart(s, false);
        this.deliver(w, kind, item, track);
        return;
      }
    }
    // Every consumer hands its samples over to a worker, so each one needs its own.
    this.push(s, w.in, t, s.pending > IN_MEMORY && track ? undefined : x.slice(), x.length, track);
    this.activity.set(wireKey(w), performance.now());
    this.pump(s);
  }
  private play(s: NodeState, item: Item) {
    if (s.def.type === "other-voices") return;
    if (s.def.type === "signal") return this.o.onEvent(item as EventItem, s.node.params);
    if (!this.monitoring) return;
    let m = this.monitors.get(s.id);
    if (!m) this.monitors.set(s.id, (m = new Monitor(Number(s.node.params.volume))));
    m.push(item as AudioItem);
  }
  private push(
    s: NodeState,
    port: string,
    t: number,
    x: Float32Array | undefined,
    n: number,
    track: Track | undefined,
  ) {
    s.next.set(port, t + n);
    s.pending += n;
    s.waiting.push({ port, item: x && { t, x }, t, n, track });
  }
  /**
   * True while a node before this one answers only once, at the end. Until then its other sound
   * waits on disk instead of piling up in memory.
   */
  held(s: NodeState) {
    const seen = new Set([s.id]);
    for (const id of seen)
      for (const w of this.graph.wires) {
        const before = w.to === id && !seen.has(w.from) ? this.states.get(w.from) : undefined;
        if (!before) continue;
        if (before.def.late && (before.status === "run" || before.status === "load")) return true;
        seen.add(before.id);
      }
    return false;
  }
  private pump(s: NodeState) {
    if (s.status !== "run" || s.reading || this.held(s)) return;
    while (s.waiting.length && s.sent.length < IN_FLIGHT) {
      const e = s.waiting[0]!;
      if (!e.item && !e.track) e.item = { t: e.t, x: new Float32Array(e.n) };
      if (!e.item) {
        s.reading = true;
        const { key } = s;
        e.track!.read(e.t, e.t + e.n).then(
          (x) => {
            e.item = { t: e.t, x };
            s.reading = false;
            this.pump(s);
          },
          () => s.key === key && this.fail(s, "הקלטה שנשמרה לא נקראת מהאחסון."),
        );
        return;
      }
      s.waiting.shift();
      s.sent.push(e);
      this.activity.set(s.id, performance.now());
      s.lane!.post(
        { op: "push", node: s.key, port: e.port, item: e.item },
        e.n ? [(e.item as { x: Float32Array<ArrayBuffer> }).x.buffer] : [],
      );
      if (e.n) e.item = undefined;
    }
    if (!s.waiting.length && !s.flushing && s.def.inputs.every((p) => s.ended.has(p.id))) {
      s.flushing = true;
      s.lane!.post({ op: "flush", node: s.key });
    }
  }
  /** Tells everything after this node that no more will come from it. */
  private ends(id: string) {
    for (const w of this.graph.wires) {
      const s = w.from === id ? this.states.get(w.to) : undefined;
      if (!s) continue;
      s.ended.add(w.in);
      if (s.def.role === "sink") s.status = s.status === "failed" ? "failed" : "done";
      else if (s.status === "failed" || s.status === "missing") this.ends(s.id);
      else this.pump(s);
    }
    if (this.states.get(id)?.def.late) for (const s of this.states.values()) this.pump(s);
  }
  private check() {
    if (this.phase !== "finishing" || this.closing) return;
    for (const s of this.states.values()) if (s.status === "run" || s.status === "load") return;
    void this.finish();
  }

  /** Follows an edited graph. During a live run untouched nodes never notice. */
  edit(graph: Graph, clips: ReadonlyMap<string, Track>) {
    if (this.phase !== "live") return;
    this.activity.clear();
    this.graph = structuredClone(graph);
    this.clips = new Map(clips);
    for (const [id, track] of clips) this.tracks.set(`${id}.out`, track);
    this.results!.graph = this.graph;
    this.sync();
    this.o.onChange();
  }
  private sync() {
    const wanted = new Map(this.graph.nodes.map((n) => [n.id, n]));
    for (const [id, s] of this.states)
      if (!wanted.has(id)) {
        this.close(s, "done");
        this.states.delete(id);
        this.monitors.get(id)?.close();
        this.monitors.delete(id);
      }
    for (const n of this.graph.nodes) {
      const def = DEFS.get(n.type)!;
      if (def.role === "source") continue;
      const old = this.states.get(n.id);
      if (!old) this.open(n, def, []);
      else if (old.sign !== this.sign(n)) this.restart(old, true, n);
    }
    this.write();
  }
  private sign(n: GraphNode) {
    return JSON.stringify([n.params, n.device, inputsOf(this.graph, n.id)]);
  }
  /** `keep` hands the sound that was not processed yet to the new instance. */
  private restart(s: NodeState, keep: boolean, node = s.node) {
    const left = keep ? [...s.sent, ...s.waiting] : [];
    this.close(s, "done");
    this.monitors.get(s.id)?.close();
    this.monitors.delete(s.id);
    const wires = new Set(this.graph.wires.filter((w) => w.to === s.id).map((w) => w.in));
    this.open(
      node,
      s.def,
      left.filter((e) => wires.has(e.port)),
    );
  }
  retry(id: string) {
    const s = this.states.get(id);
    if (s && this.phase === "live") this.restart(s, false);
    this.o.onChange();
  }
  private open(node: GraphNode, def: NodeDef, left: Entry[]) {
    const epoch = ++this.epoch,
      missing = def.inputs.filter(
        (p) => !this.graph.wires.some((w) => w.to === node.id && w.in === p.id),
      ),
      s: NodeState = {
        id: node.id,
        node,
        def,
        epoch,
        key: `${node.id}#${epoch}`,
        sign: this.sign(node),
        gpu:
          node.device === "gpu" &&
          !this.o.native?.devices.has("gpu") &&
          modelsOf(node).some((m) => MODELS[m]!.devices.includes("gpu")),
        lane: undefined,
        status: missing.length ? "missing" : def.role === "sink" ? "run" : "load",
        message: missing.length ? `חסר חיבור: ${missing.map((p) => p.label).join(", ")}` : "",
        detail: "",
        place: "",
        ran: undefined,
        waiting: left,
        sent: [],
        pending: left.reduce((a, e) => a + e.n, 0),
        speech: [],
        next: new Map(),
        ended: new Set(),
        flushing: false,
        reading: false,
        worked: 0,
        heard: 0,
      };
    for (const e of left) if (e.n) s.next.set(e.port, e.t + e.n);
    this.states.set(node.id, s);
    if (this.phase === "live")
      for (const w of this.graph.wires) {
        const after = w.from === node.id ? this.states.get(w.to) : undefined;
        if (after?.ended.has(w.in)) this.restart(after, true);
      }
    if (missing.length || def.role === "sink") return;
    // Nothing can be said in the past, so one that joins later starts from here.
    if (def.speaks) this.kept(`${node.id}.out`).skipTo(this.head);
    const voice = def.voice
        ? this.o.voice(String(node.params.who ?? ""), def.voice)
        : new Float32Array(0),
      lane = (s.lane = this.laneFor(s));
    // A comparison can change what the phone offers while the page is open. A model that remembers
    // cannot change processors in the middle, so a lane hears of it only while nothing is open there.
    if (!lane.keys.size && (this.o.native?.devices.size || this.o.tinyasr))
      lane.post({
        op: "native",
        devices: [...(this.o.native?.devices ?? [])],
        tinyasr: !!this.o.tinyasr,
      });
    lane.keys.add(s.key);
    lane.cost += def.cost ?? 0.02;
    for (const m of modelsOf(node)) lane.models.add(m);
    lane.post({
      op: "open",
      node: s.key,
      type: def.type,
      params: node.params,
      device: node.device,
      voice,
    });
  }
  private laneFor(s: NodeState) {
    const cost = s.def.cost ?? 0.02,
      wanted = modelsOf(s.node),
      most = Math.max(2, Math.min(6, (navigator.hardwareConcurrency || 4) - 2)),
      speaks = s.def.speaks === true,
      // Reading aloud takes more than a gigabyte, and seconds without a break. So all voices share
      // one worker, and nothing that listens shares it with them.
      same = this.lanes.filter((l) => l.gpu === s.gpu && l.speaks === speaks),
      has = (l: Lane) => wanted.length > 0 && wanted.every((m) => l.models.has(m)),
      // A model that is already loaded saves memory and a wait, as long as its worker has room.
      score = (l: Lane) => l.cost - (has(l) ? 0.25 : 0),
      best = same.toSorted((a, b) => score(a) - score(b))[0],
      room = () => !best!.cost || best!.cost + cost <= 0.7 || this.lanes.length >= most || !cost;
    if (best && (speaks || s.gpu || room())) return best;
    const lane = new Lane(this.o.worker, s.gpu, speaks);
    lane.worker.addEventListener("message", (e: MessageEvent<FromWorker>) =>
      this.receive(lane, e.data),
    );
    lane.worker.addEventListener("error", () => this.crash(lane));
    this.lanes.push(lane);
    return lane;
  }
  private crash(lane: Lane) {
    this.lanes = this.lanes.filter((l) => l !== lane);
    lane.worker.terminate();
    for (const s of this.states.values())
      if (s.lane === lane) this.fail(s, "נגמר הזיכרון או שהמודל קרס. אפשר לנסות שוב.");
  }
  private close(s: NodeState, status: Status) {
    const lane = s.lane;
    s.status = s.status === "missing" ? "missing" : status;
    s.waiting.length = 0;
    s.sent.length = 0;
    s.speech.length = 0;
    s.pending = 0;
    s.lane = undefined;
    if (!lane) return;
    lane.keys.delete(s.key);
    lane.cost = lane.keys.size ? lane.cost - (s.def.cost ?? 0.02) : 0;
    lane.post({ op: "close", node: s.key });
    // The phone forgets a node whole, TinyASR with it.
    (this.o.native ?? this.o.tinyasr)?.close(s.key);
  }
  private fail(s: NodeState, message: string) {
    const ours = /[א-ת]/.test(message);
    s.message = ours ? message : "הצומת נכשל. אפשר לנסות שוב, או לבחור לו מעבד אחר.";
    s.detail = ours ? "" : message;
    this.close(s, "failed");
    this.ends(s.id);
    this.o.onChange();
    this.check();
    void this.feed();
  }
  /** Frees the memory of models that the current canvas no longer uses. */
  trim() {
    if (!this.running) this.free();
  }
  private free() {
    // A download that still goes on reports itself again.
    this.loads.clear();
    const used = new Set(this.graph.nodes.flatMap(modelsOf));
    this.o.native?.keep([
      ...used,
      ...this.graph.nodes.flatMap((n) =>
        n.type === "tinyasr" ? [tinyasrFiles(n.params).at(-1)!] : [],
      ),
    ]);
    this.lanes = this.lanes.filter((l) => {
      if ([...l.models].some((m) => used.has(m))) return true;
      l.worker.terminate();
      return false;
    });
  }
  private loading(label: string, got: number, total: number) {
    if (got >= total) this.loads.delete(label);
    else this.loads.set(label, { got, total });
    this.o.onChange();
  }
  /** The node behind a worker key, unless it was restarted since. */
  private stateOf(key: string) {
    const s = this.states.get(key.slice(0, key.lastIndexOf("#")));
    return s?.key === key ? s : undefined;
  }
  private receive(lane: Lane, m: FromWorker) {
    if (m.op === "load") return this.loading(m.label, m.got, m.total);
    if (m.op === "ready") return;
    if (m.op === "tinyasr") return this.recognize(lane, m);
    if (m.op === "remote" || m.op === "tool") {
      const native = this.o.native,
        // One that was closed meanwhile would only leave its state behind on the phone.
        ran = !this.stateOf(m.node)?.lane
          ? Promise.reject(new Error("closed"))
          : m.op === "remote"
            ? native!.run(m.node, m.model, m.device, m.feeds, m.options)
            : native?.tools.has(m.tool)
              ? native.tool(m.node, m.tool, m.device, m.x, m.options)
              : Promise.reject(new Error("הכלי הזה רץ רק בתוך T3Code+, בגרסה שכוללת אותו."));
      ran.then(
        (out) =>
          lane.post({ op: "remote", id: m.id, out }, [
            ...new Set(Object.values(out).map((t) => t.data.buffer as ArrayBuffer)),
          ]),
        (e: unknown) =>
          lane.post({ op: "remote", id: m.id, error: e instanceof Error ? e.message : String(e) }),
      );
      return;
    }
    const s = this.stateOf(m.node);
    if (!s?.lane) return;
    if (m.op === "opened") {
      s.status = "run";
      this.o.onChange();
      this.pump(s);
    } else if (m.op === "emit") this.emitted(s, m.port, m.kind, m.item);
    else if (m.op === "done") {
      const e = s.sent.shift();
      if (e) s.pending -= e.n;
      // About ten seconds of memory, so the number follows what is happening now.
      const keep = 0.99 ** ((e?.n ?? 0) / 1600);
      s.worked = s.worked * keep + m.ms;
      s.heard = s.heard * keep + (e?.n ?? 0);
      this.pump(s);
      void this.feed();
    } else if (m.op === "flushed") {
      if (s.def.speaks) this.say(s);
      this.close(s, "done");
      this.ends(s.id);
      this.o.onChange();
      this.check();
    } else if (m.op === "note") {
      s.message = m.message;
      this.o.onChange();
    } else if (m.op === "failed") this.fail(s, m.message);
  }
  private recognize(lane: Lane, { id, node, ask }: Extract<FromWorker, { op: "tinyasr" }>) {
    // One that was closed meanwhile would only leave its session behind on the phone.
    const heard = this.stateOf(node)?.lane
      ? this.o.tinyasr!.run(node, ask, (label, got, total) => this.loading(label, got, total))
      : Promise.reject(new Error("closed"));
    heard.then(
      (heard) => {
        const s = this.stateOf(node);
        const place = tinyasrPlace(ask.do === "finish", heard);
        if (s && s.place !== place.text) {
          s.place = place.text;
          s.ran = place.ran;
          this.o.onChange();
        }
        lane.post({ op: "remote", id, heard });
      },
      (e: unknown) =>
        lane.post({ op: "remote", id, error: e instanceof Error ? e.message : String(e) }),
    );
  }
  private emitted(s: NodeState, port: string, kind: Kind, item: Item) {
    if (kind !== "audio") {
      this.out(
        s.id,
        port,
        kind,
        kind === "text" || kind === "speakers"
          ? { ...(item as TextItem | SpeakerItem), id: `${s.epoch}.${(item as TextItem).id}` }
          : item,
      );
      return;
    }
    if (!s.def.speaks) return this.sound(s, port, item as AudioItem);
    s.speech.push(item as AudioItem);
    if (this.phase !== "live") this.say(s);
  }
  private sound(s: NodeState, port: string, item: AudioItem) {
    const { t, x, full } = item,
      track = this.kept(`${s.id}.${port}`);
    if (t + x.length <= track.samples) return;
    track.skipTo(t);
    track.append(t < track.samples ? x.subarray(track.samples - t) : x, full);
    this.out(s.id, port, "audio", item, track);
  }
}

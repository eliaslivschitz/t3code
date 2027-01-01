// Dictation through the steps that the user drew, for whoever runs it: a server or a phone. It uses
// only `chain`, so that it needs neither the types of Node nor those of a browser.
import { isMarker } from "@t3tools/client-runtime/voice-input/rehearing";
import type {
  SpeechStepActivity,
  SpeechStepReading,
  SpeechStepCard,
  SpeechSteps,
} from "@t3tools/contracts/speechSteps";
import {
  Chain,
  cleans,
  decodeVoice,
  HOSTED,
  plan,
  without,
  type AudioItem,
  type ChainEnd,
  type ChainGraph,
  type VoiceProfile,
  type ChainNode,
  type ChainProblem,
  type ChainWire,
  type EventItem,
  type GateItem,
  type Item,
  type Kind,
  type RunOptions,
  type SpeakerItem,
  type Tensors,
  type TextItem,
  type TinyasrAsk,
  type Word,
} from "@t3tools/sound-studio/chain";
import { encodeVoice } from "./voice-code.ts";
import { Stretches, type SoundStretch } from "./stretches.ts";

export const SR = 16_000;
/** Raw sound kept to hear again after a step fails; beyond this a broken graph may lose the oldest. */
export const MAX_KEPT = 120 * SR;
const REPLAY_CHUNK = SR / 2;
const LEVEL = 512;

const ENDS: Readonly<Record<string, ChainEnd>> = {
  mic: { inputs: [], outputs: [{ id: "out", kind: "audio" }] },
  engine: { inputs: [{ id: "in", kind: "audio" }], outputs: [{ id: "out", kind: "text" }] },
  draft: { inputs: [{ id: "in", kind: "text" }], outputs: [] },
};
/** Optional display sinks (e.g. secondary speakers) that run alongside the draft without writing into it. */
const EXTRA_SINKS: Readonly<Record<string, ChainEnd>> = {
  "other-voices": { inputs: [{ id: "in", kind: "text" }], outputs: [] },
};
const ALL_ENDS: Readonly<Record<string, ChainEnd>> = { ...ENDS, ...EXTRA_SINKS };
const endpoints = Object.keys(ENDS).map((id) => ({ id, type: id, params: {} }));
const words = (parts: readonly string[]) => parts.filter(Boolean).join(" ");

const voiceOf = ({ voices = {} }: SpeechSteps, who: unknown) => {
  if (typeof who !== "string" || !Object.hasOwn(voices, who)) return undefined;
  try {
    return decodeVoice(voices[who]!.sound);
  } catch {
    return undefined;
  }
};
export const graphOf = (steps: SpeechSteps): ChainGraph => ({
  nodes: steps.nodes.map((n) => ({
    id: n.id,
    type: n.type,
    params: n.params,
    voice: voiceOf(steps, n.params.who),
  })),
  wires: steps.wires,
});
/** What a rewriting step wants of its model. */
export const askOf = ({ params: { ask } }: ChainNode) =>
  typeof ask === "string" ? ask.trim() : "";

const isStep = (n: { readonly type: string }) => !Object.hasOwn(ENDS, n.type);

const filtersVoice = (n: ChainNode) =>
  n.type === "voiceprint" || n.type === "isolate" || n.type === "keyword";
export const requiresVoice = (graph: ChainGraph) => graph.nodes.some(filtersVoice);

/**
 * Plans the steps and closes the way where it would lose words: a draft that nothing writes takes
 * the recognition's text, and a recognition whose text is used hears the microphone if nothing else.
 */
export function shape(given: ChainGraph): { graph: ChainGraph; problems: ChainProblem[] } {
  const nodes = [
    ...endpoints,
    // Studio monitors the microphone locally. Playback never belongs in the recognition graph.
    ...given.nodes.filter((n) => n.type !== "listen" && isStep(n) && !Object.hasOwn(ENDS, n.id)),
  ];
  const first = plan({ nodes, wires: given.wires }, ALL_ENDS, "engine");
  let wires = [...first.graph.wires];
  if (!wires.some((w) => w.to === "draft"))
    wires.push({ from: "engine", out: "out", to: "draft", in: "in" });
  // Nobody reads its text, so it is not asked at all.
  if (!wires.some((w) => w.from === "engine")) wires = wires.filter((w) => w.to !== "engine");
  else if (!wires.some((w) => w.to === "engine"))
    wires.push({ from: "mic", out: "out", to: "engine", in: "in" });
  const second = plan({ nodes: first.graph.nodes, wires }, ALL_ENDS, "engine");
  const problems = [...first.problems, ...second.problems];
  if (requiresVoice(given)) {
    const missing = given.nodes.find(
      (n) =>
        filtersVoice(n) && (!second.graph.nodes.includes(n) || !guardsDraft(second.graph, n.id)),
    );
    if (missing)
      problems.push({
        id: missing.id,
        type: missing.type,
        message: "Voice verification is disconnected",
      });
    // Preserve the requirement even if planning dropped the broken node. No wire may carry raw sound.
    if (problems.length) return { graph: { nodes, wires: [] }, problems };
  }
  return { graph: second.graph, problems };
}
export const hasSteps = (graph: ChainGraph) => graph.nodes.some(isStep);
export const shapeWithout = (graph: ChainGraph, left: Iterable<string>): ChainGraph => {
  const absent = [...left];
  if (requiresVoice(graph) && (!graph.wires.length || absent.length))
    return { nodes: [], wires: [] };
  return shape(without(graph, absent, ALL_ENDS, "engine")).graph;
};
/** The recognition is asked. It can start mid-dictation, when a step that wrote the text fails. */
export const usesEngine = (graph: ChainGraph) => graph.wires.some((w) => w.to === "engine");

/** A detector must guard every branch of a mix that reaches the draft. */
function guardsDraft(graph: ChainGraph, detector: string) {
  const checked = new Map<string, boolean>();
  const guarded = (id: string): boolean => {
    if (id === detector) return true;
    const previous = checked.get(id);
    if (previous !== undefined) return previous;
    const node = graph.nodes.find((n) => n.id === id)!;
    const inputs = graph.wires.filter((w) => w.to === id);
    const required =
      node.type === "mix"
        ? inputs.every((wire) => guarded(wire.from))
        : node.type === "logic"
          ? node.params.mode !== "or" && inputs.some((wire) => guarded(wire.from))
          : inputs.some(
              (wire) =>
                (wire.in === "in" || (wire.in === "gate" && node.params.invert !== true)) &&
                guarded(wire.from),
            );
    checked.set(id, required);
    return required;
  };
  return guarded("draft");
}

function recordingProblem(steps: SpeechSteps, node: ChainNode): ChainProblem | undefined {
  const {
    id,
    type,
    voice,
    params: { who },
  } = node;
  const word = type === "keyword";
  if (
    voice &&
    voice.length >= SR &&
    typeof who === "string" &&
    (steps.voices?.[who]?.word === true) === word
  )
    return undefined;
  return {
    id,
    type,
    message: word ? "צריך לבחור הקלטה של מילת ההפעלה." : "צריך לבחור קול שמור לסינון.",
  };
}

/** Unlike a local draft, a call must never heal a broken wire by forwarding unfiltered speech. */
export function shapeForAssistant(
  steps: SpeechSteps,
  mode: "audio" | "text",
): ReturnType<typeof shape> {
  const given = graphOf(steps);
  const nodes = [...endpoints, ...given.nodes];
  const { graph, problems } = plan({ nodes, wires: given.wires }, ALL_ENDS);
  const draft = graph.wires.find((wire) => wire.to === "draft");
  // Two wires entering one port would let an unfiltered branch bypass a gate.
  const inputs = new Set(graph.wires.map((wire) => JSON.stringify([wire.to, wire.in])));
  if (
    graph.nodes.length !== nodes.length ||
    graph.wires.length !== given.wires.length ||
    inputs.size !== graph.wires.length ||
    !draft ||
    (mode === "audio"
      ? !usesEngine(graph) || draft.from !== "engine"
      : graph.wires.some((wire) => wire.from === "engine" || wire.to === "engine"))
  )
    problems.push({
      id: "draft",
      type: "draft",
      message: "צריך לחבר את המיקרופון עד לאסיסטנט בלי שלבים מנותקים.",
    });
  for (const node of given.nodes) {
    const { id, type } = node;
    // A call answers a phrase when it ends, and that card keeps it until the next one begins.
    if (!isStep(node) || type === "rewrite" || type === "punctuate") {
      problems.push({ id, type, message: "השלב הזה לא זמין בשיחה חיה." });
      continue;
    }
    if (!filtersVoice(node)) continue;
    const issue = recordingProblem(steps, node);
    if (issue) problems.push(issue);
    else if (!problems.length && !guardsDraft(graph, id))
      problems.push({
        id,
        type,
        message: "סינון הקול ומילת ההפעלה חייבים לחול על כל השמע לאסיסטנט.",
      });
  }
  return { graph: problems.length ? { nodes: [], wires: [] } : graph, problems };
}

/** A phone runs only a recognizer on the canvas. A broken connection must not install another. */
export function shapeForDevice(steps: SpeechSteps): ReturnType<typeof shape> {
  const given = graphOf(steps);
  const { graph, problems } = shape(given);
  const missing = usesEngine(graph) || !graph.wires.some((w) => w.to === "draft");
  if (missing)
    problems.push({
      id: "draft",
      type: "draft",
      message: "צריך לחבר בקנבס את Zipformer, TinyASR או Whisper Turbo לטיוטה.",
    });
  for (const node of given.nodes) {
    if (!filtersVoice(node)) continue;
    const issue = recordingProblem(steps, node);
    if (issue) problems.push(issue);
  }
  if (missing || (requiresVoice(given) && problems.length))
    return { graph: { nodes: [], wires: [] }, problems };
  return { graph, problems };
}
/** Cards that pass on the words they were given, or fewer of them, and write none but marks. */
const KEEPS_WORDS = new Set(["fluent", "punctuate", "gate-text", "who-said"]);
/** The recognizer card whose text reaches the draft, back through the cards that `through` lets by. */
function writerOf({ nodes, wires }: ChainGraph, through: (type: string) => boolean = () => true) {
  const visited = new Set<string>();
  for (let at = "draft"; !visited.has(at);) {
    visited.add(at);
    const input = wires.find((wire) => wire.to === at && wire.in === "in");
    if (!input) return undefined;
    at = input.from;
    const type = nodes.find((node) => node.id === at)?.type ?? "";
    if (type === "zipformer" || type === "tinyasr" || type === "whisper") return at;
    if (!through(type)) return undefined;
  }
  return undefined;
}
/** The sound that goes to be heard again ends here. No canvas has it. */
const EAR = "rehear";
const EARS: Readonly<Record<string, ChainEnd>> = {
  ...ALL_ENDS,
  [EAR]: { inputs: [{ id: "in", kind: "audio" }], outputs: [] },
};
/**
 * Leads the recognizer's sound out once more, for a recognizer that hears whole sentences. A gate
 * that opens for one voice clips its words, so here it opens at least `around` seconds before and
 * after. Cleaning that follows a gate is passed by: Hex needs none, and it would run twice.
 */
function withEar(graph: ChainGraph, around: number) {
  const writer = writerOf(graph, isMarker),
    /** The gates that were added, by the ones they stand for. */
    ears = new Map<string, string>([[EAR, EAR]]),
    into = (id: string, port = "in") => graph.wires.find((w) => w.to === id && w.in === port),
    /** The gate that this sound went through last. */
    gateOf = (sound: ChainWire | undefined): ChainNode | undefined => {
      const node = graph.nodes.find((n) => n.id === sound?.from);
      return node && cleans(node.type) ? gateOf(into(node.id)) : node;
    };
  let wire = writer === undefined ? undefined : into(writer);
  if (!wire) return undefined;
  const nodes: ChainNode[] = [...graph.nodes, { id: EAR, type: EAR, params: {} }],
    wires = [...graph.wires];
  let to = EAR;
  for (;;) {
    const gate = gateOf(wire),
      sound = gate && into(gate.id),
      when = gate && into(gate.id, "gate");
    if (gate?.type !== "gate-audio" || !sound || !when) break;
    const id = `${EAR}/${gate.id}`,
      { before, invert } = gate.params,
      wide = typeof before === "number" ? before : 1;
    ears.set(id, gate.id);
    nodes.push({
      ...gate,
      id,
      // One that opens where nobody is heard closes around whoever is.
      params: {
        ...gate.params,
        before: invert === true ? Math.max(0, wide - around) : Math.max(wide, around),
      },
    });
    wires.push({ ...when, to: id }, { from: id, out: "out", to, in: "in" });
    to = id;
    wire = sound;
  }
  return { graph: { nodes, wires: [...wires, { ...wire, to, in: "in" }] }, ears };
}
/** The words of these texts in order, when each of them has its own. */
const wordsOf = (texts: readonly { readonly words?: readonly Word[] | undefined }[]) =>
  texts.length && texts.every((t) => t.words) ? texts.flatMap((t) => t.words!) : undefined;
/** Steps stand between the recognition and the draft, so its open text is not shown. */
export const hasTextSteps = (graph: ChainGraph) =>
  graph.wires.some((w) => w.from === "engine" && w.to !== "draft");

export type StepsHost = {
  /** PCM reaching the draft's recognizer. Side branches can carry other people's voices. */
  readonly recognitionAudio?: (samples: Float32Array) => void;
  readonly assistant?: boolean;
  readonly profile?: VoiceProfile | undefined;
  readonly localDevice?: NonNullable<SpeechStepCard["localRun"]>["device"];
  /**
   * Milliseconds that only go forward. Whoever gives a recording faster than it was said tells here
   * when each part would have come: an early draft is shown only for sound that came in time.
   */
  readonly now?: (() => number) | undefined;
  /**
   * The end was asked for while `sound` still works, so `last` cannot say it yet: an early draft
   * gives its look up.
   */
  readonly hurried?: (() => boolean) | undefined;
  /** Ask for the words behind what is written. Off: replies are exactly as before. */
  readonly words?: boolean;
  /** Give the words that were written with their sound, for a recognizer that hears them again. */
  readonly rehear?: { readonly around: number } | undefined;
  readonly run: (
    key: string,
    model: string,
    feeds: Tensors,
    options: RunOptions,
  ) => Promise<Tensors>;
  readonly bytes: (file: string) => Promise<Uint8Array>;
  /** TinyASR built into the device. `drop` forgets what it opened for a key. */
  readonly tinyasr?: ((key: string, ask: TinyasrAsk) => Promise<string>) | undefined;
  /** A model's own words for what this step was given. */
  readonly rewrite: (node: string, text: string) => Promise<string>;
  /** Forgets what `carry` kept for every key that starts with this. */
  readonly drop: (prefix: string) => void;
  /** A way that is only tried lit a wire, or a step began or ended its work: `progress` tells it. */
  readonly moved?: () => void;
};

/** What one call gave: sound for the recognition, and text for the draft. */
export type StepsReply = {
  readonly heard: Float32Array<ArrayBuffer>;
  readonly add: string;
  readonly tentative: string;
  /**
   * With `words` on the host: the recognizer's words of `add`, in order, with times and `sure`.
   * Absent when the text no longer maps to the recognizer's words (a rewrite, a translation), or
   * the engine gives no words.
   */
  readonly said?: readonly Word[];
  /** The same for `tentative` (the draft that may still change). */
  readonly saying?: readonly Word[];
  /** Something was said that is not in `add` yet, or steps are still working. */
  readonly open: boolean;
  /**
   * A phrase that `tentative` showed ended without words, so no `add` closes it. Whatever was
   * waiting for its words waits no more: `add` and `tentative` here are of other phrases.
   */
  readonly unsaid?: boolean;
  readonly usesEngine: boolean;
  readonly textSteps: boolean;
  /** Words that text steps still have. If the thread dies with them, they go on as they are. */
  readonly held: string;
  /** Words of this `add` or of earlier ones that can be heard again now. */
  readonly rehear?: readonly SoundStretch[];
  /** The first sample whose words are neither with the recognition nor in `add` or `held`. */
  readonly keepFrom: number;
  readonly problems: ReadonlyArray<ChainProblem>;
  /** What each step did so far, when a way is only tried. */
  readonly cards?: ReadonlyArray<SpeechStepCard>;
  readonly activity?: readonly SpeechStepActivity[];
  /** The steps that still hold something they were given, when a way is only tried. */
  readonly working?: readonly string[];
};

/** What each card did with a tried recording, also those that it went on without. */
export const triedCards = (
  cards: ReadonlyArray<SpeechStepCard>,
  failed: ReadonlyMap<string, string>,
): ReadonlyArray<SpeechStepCard> => [
  ...cards.filter(({ id }) => !failed.has(id)),
  ...[...failed].map(([id, why]) => ({ ...cards.find((c) => c.id === id), id, failed: why })),
];

function observe(kind: Kind, item: Item): SpeechStepReading {
  if (kind === "audio") {
    const { t, x, gateOpen } = item as AudioItem;
    const rms = loudness(x);
    return {
      at: Math.round(t / 16),
      end: Math.round((t + x.length) / 16),
      state:
        gateOpen === false ? "blocked" : rms >= 0.002 ? (gateOpen ? "open" : "sound") : "quiet",
      value: Math.round(20 * Math.log10(Math.max(0.000001, rms))),
    };
  }
  if (kind === "gate") {
    const { t, n, on, v, inputs, veto } = item as GateItem;
    return {
      at: Math.round(t / 16),
      end: Math.round((t + n) / 16),
      state: on ? "yes" : "no",
      value: Math.round(v * 1000) / 1000,
      ...(inputs && { inputs }),
      ...(veto !== undefined && { veto }),
    };
  }
  const { t0, t1 } = item as TextItem | EventItem | SpeakerItem;
  const text = kind === "text" ? (item as TextItem) : undefined;
  return {
    at: Math.round(t0 * 1000),
    end: Math.round(t1 * 1000),
    state: !text ? "event" : !text.text.trim() ? "empty" : text.final ? "final" : "partial",
  };
}

/** What the nodes of a tried way gave, in short. */
class Trace {
  private readonly activity = new Map<ChainWire, SpeechStepReading[]>();
  private readonly failed = new Set<ChainWire>();
  failure(out: ChainWire) {
    this.failed.add(out);
    if (!this.activity.has(out)) this.activity.set(out, []);
  }
  // Keep one copy per output, even when a signal feeds multiple inputs.
  private readonly outputs = new Map<
    string,
    { wire: ChainWire; parts: Float32Array[]; size: number }
  >();
  passed(wire: ChainWire, kind: Kind, item: Item) {
    if (kind === "audio" && wire.from !== "mic") {
      const key = JSON.stringify([wire.from, wire.out]);
      if (!this.outputs.has(key) && this.outputs.size < 8)
        this.outputs.set(key, { wire, parts: [], size: 0 });
      const output = this.outputs.get(key);
      const { x } = item as AudioItem;
      if (output && output.wire === wire && x.length) {
        const chunk = x.slice(-4 * SR);
        output.parts.push(chunk);
        output.size += chunk.length;
        while (output.size - output.parts[0]!.length >= 4 * SR)
          output.size -= output.parts.shift()!.length;
      }
    }
    const readings = this.activity.get(wire) ?? [];
    this.activity.set(wire, readings);
    const reading = observe(kind, item);
    const last = readings.at(-1);
    // A fast detector can emit several frames per tenth. Preserve every decision change.
    if (
      last &&
      last.state === reading.state &&
      last.inputs === reading.inputs &&
      last.end === reading.at &&
      reading.end - last.at <= 100
    ) {
      readings[readings.length - 1] = { ...reading, at: last.at };
    } else readings.push(reading);
  }
  readonly working = new Set<string>();

  /** What moved since this was last asked, and who has not finished with what it was given. */
  drain() {
    const activity = [...this.activity].map(([wire, readings]) => ({
      ...wire,
      readings,
      ...(this.failed.has(wire) && { failed: true }),
    }));
    this.failed.clear();
    this.activity.clear();
    return { activity, working: [...this.working] };
  }
  private readonly models = new Map<string, Set<string>>();

  private readonly device: StepsHost["localDevice"];
  constructor(device: StepsHost["localDevice"]) {
    this.device = device;
  }

  ran(id: string, model: string) {
    const models = this.models.get(id) ?? new Set<string>();
    this.models.set(id, models.add(model));
  }

  private readonly texts = new Map<string, Map<string, string>>();
  private readonly gates = new Map<string, { on: number; until: number }>();
  private readonly labels = new Map<string, Set<string>>();
  private readonly speakers = new Map<string, Map<string, number>>();

  add(node: string, kind: Kind, item: Item) {
    if (kind === "text") {
      const { id, text, final } = item as TextItem;
      if (final) this.texts.set(node, (this.texts.get(node) ?? new Map()).set(id, text.trim()));
    } else if (kind === "gate") {
      const { t, n, on } = item as GateItem,
        gate = this.gates.get(node) ?? { on: 0, until: 0 },
        // After a step failed, a gate can judge the same moments again.
        fresh = Math.max(0, t + n - Math.max(t, gate.until));
      this.gates.set(node, { on: gate.on + (on ? fresh : 0), until: gate.until + fresh });
    } else if (kind === "events")
      this.labels.set(node, (this.labels.get(node) ?? new Set()).add((item as EventItem).label));
    else if (kind === "speakers") {
      const { id, speaker, drop } = item as SpeakerItem,
        said = this.speakers.get(node) ?? new Map<string, number>();
      if (drop) said.delete(id);
      else said.set(id, speaker);
      this.speakers.set(node, said);
    }
  }
  card(id: string, finished: boolean): SpeechStepCard {
    const previews = finished
      ? [...this.outputs.values()]
          .filter((o) => o.wire.from === id && o.size)
          .map((o) => ({
            port: o.wire.out,
            sound: encodeVoice(concat(o.parts).subarray(-4 * SR)),
          }))
      : [];
    const models = this.models.get(id),
      text = this.texts.get(id),
      gate = this.gates.get(id),
      speakers = this.speakers.get(id),
      labels =
        this.labels.get(id) ??
        (speakers && new Set([...speakers.values()].sort((a, b) => a - b).map((n) => `${n + 1}`)));
    return {
      id,
      ...(previews.length && { previews }),
      ...(this.device && models && { localRun: { device: this.device, models: [...models] } }),
      ...(text && { text: words([...text.values()]) }),
      ...(gate && { share: gate.until ? gate.on / gate.until : 0 }),
      ...(labels && { labels: [...labels] }),
    };
  }
}

export function concat(parts: readonly Float32Array[]) {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
const joined = (items: readonly TextItem[], instead: TextItem) => ({
  t0: (items[0] ?? instead).t0,
  t1: (items.at(-1) ?? instead).t1,
});
/** A step can make sound louder than a recognition takes, and one such sample is refused as no audio. */
const inRange = (v: number) => Math.max(-1, Math.min(1, v));
const loudness = (x: Float32Array) => Math.sqrt(x.reduce((sum, v) => sum + v * v, 0) / x.length);

/** Writes who speaks into the text itself, once for every time that it is somebody else. */
class Script {
  private last: number | undefined;
  named(item: TextItem): TextItem {
    const { speaker } = item,
      text = item.text.trim();
    if (!text || speaker === undefined || speaker === this.last) return item;
    this.last = speaker;
    const who = /[א-ת]/.test(text) ? "דובר" : "Speaker";
    return { ...item, text: `${who} ${speaker + 1}: ${text}` };
  }
}

/** A step that rewrites everything it was given at once, because a sentence alone has no context. */
type Rewrite = {
  finals: TextItem[];
  readonly script: Script;
  readonly open: Map<string, TextItem>;
  shown: string;
  /** What it shows may still be taken back. */
  guessed: boolean;
  answer?: Promise<string | undefined>;
};

/**
 * One dictation through the user's steps. A step that fails is left out and the chain is built
 * again; what it held is heard again from the raw sound. Closed-gate sound stays as silence of the
 * same length: Hex ends a phrase after 0.8 s of quiet, so cutting it would join two sentences.
 */
export class StepsDictation {
  private readonly base: ChainGraph;
  private readonly key: string;
  private readonly host: StepsHost;
  private readonly left: Set<string>;
  private graph: ChainGraph;
  private chain: Chain;
  private turn = 0;
  private broken: ChainProblem | undefined;
  private problems: ChainProblem[] = [];
  private head = 0;
  private keptFrom = 0;
  private kept: Float32Array[] = [];
  private micEnded = false;
  private engineEnded = false;
  /** Where the sound that the recognition got ends. */
  private heard = 0;
  private forEngine: Float32Array[] = [];
  /** How loud the recognition's sound was since its last text: that is where its words were. */
  private levels: { t: number; v: number }[] = [];
  private finals: TextItem[] = [];
  private saidUntil = 0;
  private drafted = 0;
  private adds: { readonly text: string; readonly words: readonly Word[] | undefined }[] = [];
  /** The host asks for the words, and those that reach the draft are the recognizer's own. */
  private own = false;
  private openTexts = new Map<string, TextItem>();
  private unsaid = false;
  private engineTentative = "";
  private readonly script = new Script();
  private readonly rewrites = new Map<string, Rewrite>();
  private asked: Promise<void>[] = [];
  private stretches: Stretches | undefined;
  private readonly trace: Trace | undefined;

  constructor(
    graph: ChainGraph,
    key: string,
    host: StepsHost,
    left: Iterable<string> = [],
    tried = false,
  ) {
    this.trace = tried ? new Trace(host.localDevice) : undefined;
    this.base = graph;
    this.key = key;
    this.host = host;
    this.stretches = host.rehear && new Stretches();
    this.left = new Set(left);
    this.graph = host.assistant ? graph : shapeWithout(graph, this.left);
    this.chain = this.build();
  }

  /** The microphone's next samples. One call at a time: each waits for the steps to finish. */
  async sound(x: Float32Array, last: boolean) {
    if (!this.graph.wires.length) return this.reply();
    if (x.length) {
      const t = this.head;
      this.head += x.length;
      if (!this.host.assistant && !requiresVoice(this.base)) {
        this.kept.push(x);
        const from = Math.max(this.head - MAX_KEPT, this.keepFrom());
        while (this.kept.length && this.keptFrom + this.kept[0]!.length <= from)
          this.keptFrom += this.kept.shift()!.length;
      }
      this.chain.push("mic", "out", "audio", { t, x });
    }
    if (last && !this.micEnded) {
      this.micEnded = true;
      this.chain.end("mic");
    }
    await this.settle();
    return this.reply();
  }

  /** What the recognition answered: text it locked, and text still open. `last` ends it. */
  async said(add: string, tentative: string, last: boolean) {
    if (add.trim()) this.finals.push(this.timed(add.trim()));
    if (add.trim()) this.chain.push("engine", "out", "text", this.finals.at(-1)!);
    const before = this.engineTentative;
    this.engineTentative = hasTextSteps(this.graph) ? "" : tentative.trim();
    const at = this.saidUntil,
      open: TextItem = { id: "engine", t0: at, t1: at, text: tentative.trim(), final: false };
    for (const w of this.graph.wires) {
      if (w.from !== "engine") continue;
      if (this.rewrites.has(w.to)) this.hold(w.to, open);
      if (w.to === "draft" && before !== this.engineTentative) this.trace?.passed(w, "text", open);
    }
    if (last && !this.engineEnded) {
      this.engineEnded = true;
      this.chain.end("engine");
    }
    await this.settle();
    return this.reply();
  }

  private reply(): StepsReply {
    const add = this.adds.map((a) => a.text).join(" "),
      said = wordsOf(this.adds),
      heard = concat(this.forEngine),
      { problems, unsaid } = this,
      drafts = [...this.openTexts.values()].toSorted((a, b) => a.t0 - b.t0),
      open = drafts.map((i) => i.text),
      // The recognition's own open text comes without words.
      saying = this.own && !this.engineTentative ? wordsOf(drafts) : undefined,
      rehear = this.stretches?.take(this.head / SR, drafts[0]?.t0, this.micEnded);
    this.adds = [];
    this.forEngine = [];
    this.problems = [];
    this.unsaid = false;
    if (this.engineTentative) open.push(this.engineTentative);
    return {
      heard,
      add,
      tentative: open.join(" ").trim(),
      open: this.openTexts.size > 0,
      ...(said && { said }),
      ...(saying && { saying }),
      ...(unsaid && { unsaid }),
      ...(rehear?.length && { rehear }),
      usesEngine: usesEngine(this.graph),
      textSteps: hasTextSteps(this.graph),
      held: this.held(),
      keepFrom: usesEngine(this.graph) ? this.heard : this.keepFrom(),
      problems,
      ...(this.trace && { cards: this.cards(this.trace), ...this.trace.drain() }),
    };
  }

  /** What a tried way did since it was last asked, for a host that tells it while a step works. */
  progress() {
    return this.trace?.drain();
  }

  private cards(trace: Trace) {
    return this.graph.nodes.flatMap((n) =>
      isStep(n) || (n.id === "engine" && usesEngine(this.graph))
        ? [trace.card(n.id, this.micEnded)]
        : [],
    );
  }

  async close() {
    this.chain.close();
    await this.chain.idle();
    this.host.drop(`${this.key}/`);
  }

  /** Where hearing again starts: what the recognition has not heard, or the draft not written. */
  private keepFrom() {
    const written = Math.floor(this.written() * SR);
    if (!usesEngine(this.graph)) return written;
    return hasTextSteps(this.graph) ? Math.min(this.heard, written) : this.heard;
  }

  /** The first rewriting step on the way of the draft's words: what it holds is as good as written. */
  private keeper() {
    let found: string | undefined;
    for (let at: string | undefined = "draft"; at !== undefined;) {
      at = this.graph.wires.find((w) => w.to === at && w.in === "in")?.from;
      if (at !== undefined && this.rewrites.has(at)) found = at;
    }
    return found === undefined ? undefined : this.rewrites.get(found);
  }
  private written() {
    return Math.max(this.drafted, this.keeper()?.finals.at(-1)?.t1 ?? 0);
  }
  private held() {
    const keeper = this.keeper(),
      written = this.written(),
      waiting = this.engineEnded ? [] : this.finals.filter((i) => i.t0 >= written),
      kept = keeper && !keeper.answer ? keeper.finals : [];
    return words([...kept, ...waiting].map((i) => i.text));
  }

  /** Shows what a rewriting step was given so far; its answer replaces that at the end. */
  private hold(node: string, item: TextItem) {
    const rewrite = this.rewrites.get(node)!;
    if (rewrite.answer) return;
    rewrite.open.delete(item.id);
    if (item.text.trim()) {
      if (item.final) rewrite.finals.push(rewrite.script.named(item));
      else rewrite.open.set(item.id, item);
    }
    const all = [...rewrite.finals, ...rewrite.open.values()],
      text = words(all.map((i) => i.text.trim())),
      guess = all.some((i) => i.guess);
    // The same words are told again once they are no longer a guess.
    if (text === rewrite.shown && guess === rewrite.guessed) return;
    rewrite.shown = text;
    rewrite.guessed = guess;
    const { t0, t1 } = joined(all, item);
    this.chain.push(node, "out", "text", {
      id: node,
      t0,
      t1,
      text,
      final: false,
      ...(guess && { guess: true }),
    });
  }

  /** Everything is in, so the model is asked, once. Without its answer the words go on as they were. */
  private rewrite(node: string) {
    const rewrite = this.rewrites.get(node);
    if (!rewrite) return;
    const { finals } = rewrite,
      { chain } = this,
      text = words(finals.map((i) => i.text));
    if (!text) return chain.end(node);
    rewrite.answer ??= this.host.rewrite(node, text).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      this.problems.push({ id: node, type: "rewrite", message });
      return undefined;
    });
    const { t0, t1 } = joined(finals, finals[0]!);
    const said = finals.flatMap((i) => i.words ?? [{ text: i.text, t0: i.t0, t1: i.t1 }]);
    this.asked.push(
      rewrite.answer.then((answer) => {
        if (chain !== this.chain) return;
        // After a later step failed, the draft can already have it.
        if (t0 >= this.drafted)
          chain.push(node, "out", "text", {
            id: node,
            t0,
            t1,
            final: true,
            ...(answer ? { text: answer } : { text, words: said }),
          });
        chain.end(node);
      }),
    );
  }

  /** The recognition gives no times, so its letters are spread over the loud moments it heard. */
  private timed(text: string): TextItem {
    const top = this.levels.reduce((most, l) => Math.max(most, l.v), 0),
      loud = this.levels.filter((l) => l.v >= top * 0.15),
      list = text.split(/\s+/),
      letters = list.reduce((n, w) => n + w.length + 1, 0),
      when = (letter: number) =>
        loud[Math.min(loud.length - 1, Math.floor((letter / letters) * loud.length))]?.t ??
        this.saidUntil;
    let at = 0;
    // A moment inside each word, not its length: one that reached over a pause would count as quiet.
    const words = list.map((w) => {
      const t0 = Math.max(this.saidUntil, when(at + w.length / 2));
      at += w.length + 1;
      return { text: w, t0, t1: t0 + 0.05 };
    });
    const item: TextItem = {
      id: `e${this.finals.length}`,
      t0: words[0]!.t0,
      t1: words.at(-1)!.t1,
      text,
      final: true,
      words,
    };
    this.saidUntil = item.t1;
    this.levels = [];
    return item;
  }

  private build() {
    const turn = ++this.turn,
      prefix = `${this.key}/${turn}/`,
      keeper = this.keeper();
    // The chain before this one is closed, and never says that its steps stopped.
    this.trace?.working.clear();
    for (const { id, type } of this.graph.nodes) {
      if (!Object.hasOwn(HOSTED, type)) continue;
      const before = this.rewrites.get(id);
      if (before?.answer) continue;
      // What the first one holds is not heard again; the others get theirs a second time.
      const { finals, script } =
        before && before === keeper ? before : { finals: [], script: new Script() };
      this.rewrites.set(id, { finals, script, open: new Map(), shown: "", guessed: false });
    }
    const recognizer = this.host.recognitionAudio && writerOf(this.graph);
    this.own =
      this.host.words === true &&
      writerOf(this.graph, (type) => KEEPS_WORDS.has(type)) !== undefined;
    const rehear = this.stretches && withEar(this.graph, this.host.rehear!.around),
      ears = rehear?.ears;
    if (!rehear) this.stretches = undefined;
    return new Chain(rehear?.graph ?? this.graph, EARS, {
      profile: this.host.profile,
      now: this.host.now,
      hurried: this.host.hurried,
      run: (node, model, feeds, options) => {
        const running = this.host.run(prefix + node, model, feeds, options);
        if (!this.trace || !this.host.localDevice) return running;
        return running.then((output) => {
          if (turn === this.turn) this.trace?.ran(node, model);
          return output;
        });
      },
      bytes: (file) => this.host.bytes(file),
      tinyasr: this.host.tinyasr && ((node, ask) => this.host.tinyasr!(prefix + node, ask)),
      take: (node, _port, kind, item) => {
        if (turn === this.turn) this.received(node, kind, item);
      },
      ...(this.trace || recognizer
        ? {
            passed: (wire, kind, item) => {
              if (turn !== this.turn) return;
              if (wire.to === recognizer && wire.in === "in" && kind === "audio")
                this.host.recognitionAudio?.((item as AudioItem).x);
              if (!this.trace || ears?.has(wire.to)) return;
              this.trace.passed(wire, kind, item);
              this.host.moved?.();
            },
          }
        : {}),
      ...(this.trace && {
        gave: (node, kind, item) => this.trace?.add(node, kind, item),
        working: (node, on) => {
          if (turn !== this.turn || ears?.has(node)) return;
          if (on) this.trace?.working.add(node);
          else this.trace?.working.delete(node);
          this.host.moved?.();
        },
      }),
      ended: (node) => {
        if (turn === this.turn) this.rewrite(node);
      },
      fail: (failed, message) => {
        if (turn !== this.turn) return;
        const node = ears?.get(failed) ?? failed;
        const type = this.graph.nodes.find((n) => n.id === node)?.type ?? "";
        if (this.trace)
          for (const wire of this.graph.wires) if (wire.from === node) this.trace.failure(wire);
        this.broken ??= { id: node, type, message };
      },
    });
  }

  private received(node: string, kind: Kind, item: Item) {
    if (node === "engine" && kind === "audio") {
      const { t, x } = item as AudioItem,
        // After a step failed, sound it already had comes by a second time.
        fresh = x.subarray(Math.max(0, this.heard - t));
      if (!fresh.length) return;
      this.forEngine.push(fresh.map(inRange));
      if (!this.host.assistant) {
        const from = t + x.length - fresh.length;
        for (let i = 0; i < fresh.length; i += LEVEL)
          this.levels.push({ t: (from + i) / SR, v: loudness(fresh.subarray(i, i + LEVEL)) });
      }
      this.heard = t + x.length;
    } else if (node === EAR) this.stretches?.hear(item as AudioItem);
    else if (node === "draft" && kind === "text") {
      const text = item as TextItem,
        shown = this.openTexts.delete(text.id);
      if (!text.final) {
        if (text.text.trim()) this.openTexts.set(text.id, text);
        return;
      }
      if (text.text.trim()) {
        this.adds.push({
          text: this.script.named(text).text.trim(),
          words: this.own ? text.words : undefined,
        });
        this.stretches?.write(text);
      } else if (shown) this.unsaid = true;
      this.drafted = Math.max(this.drafted, text.t1);
    } else if (
      kind === "text" &&
      this.graph.nodes.some((n) => n.id === node && Object.hasOwn(EXTRA_SINKS, n.type))
    ) {
      this.trace?.add(node, kind, item);
    } else if (kind === "text" && this.rewrites.has(node)) this.hold(node, item as TextItem);
  }

  private async settle() {
    for (;;) {
      await this.chain.idle();
      if (this.asked.length) {
        await Promise.all(this.asked.splice(0));
        continue;
      }
      const problem = this.broken;
      if (!problem) return;
      if (this.host.assistant) throw new Error(problem.message);
      this.broken = undefined;
      this.problems.push(problem);
      this.rebuild(problem.id);
    }
  }

  private rebuild(failed: string) {
    const from = Math.max(this.keptFrom, this.keepFrom()),
      written = this.written();
    this.chain.close();
    this.host.drop(`${this.key}/${this.turn}/`);
    this.left.add(failed);
    this.graph = shapeWithout(this.base, this.left);
    this.chain = this.build();
    this.openTexts.clear();
    if (!this.graph.wires.length) {
      this.kept = [];
      return;
    }
    this.saidUntil = Math.max(this.saidUntil, written);
    let at = this.keptFrom;
    for (const part of this.kept) {
      const rest = part.subarray(Math.max(0, from - at)),
        start = at + part.length - rest.length;
      for (let i = 0; i < rest.length; i += REPLAY_CHUNK)
        this.chain.push("mic", "out", "audio", {
          t: start + i,
          x: rest.subarray(i, i + REPLAY_CHUNK),
        });
      at += part.length;
    }
    if (this.micEnded) this.chain.end("mic");
    // One that begins after the last written text has not come through yet.
    for (const item of this.finals)
      if (item.t0 >= written) this.chain.push("engine", "out", "text", item);
    if (this.engineEnded) this.chain.end("engine");
  }
}

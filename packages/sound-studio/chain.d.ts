/**
 * What `@t3tools/sound-studio/chain` offers a server: the studio's own processors run over a small
 * graph without a page. Written by hand because the page's files need the types of a browser;
 * `src/chain.ts` takes its types from here, so they cannot part.
 */
export type Kind = "audio" | "gate" | "text" | "speakers" | "events";

/** 16 kHz mono samples; `t` is the index of the first one since the run began. */
export interface AudioItem {
  readonly gateOpen?: boolean;
  readonly t: number;
  readonly x: Float32Array;
}
export interface Word {
  readonly text: string;
  readonly t0: number;
  readonly t1: number;
  /**
   * The recognizer's own probability for this word, from 0 to 1, from its scores as they are: it is
   * not calibrated. Absent when the engine gives none, and never 0 in place of "unknown".
   */
  readonly sure?: number;
}
/** Seconds since the run began. An item with a known `id` replaces the earlier one. */
export interface TextItem {
  readonly id: string;
  readonly t0: number;
  readonly t1: number;
  readonly text: string;
  readonly final: boolean;
  readonly speaker?: number;
  readonly words?: readonly Word[];
  /** Words that may still be taken back whole. They are shown, and nothing acts on them. */
  readonly guess?: boolean;
}
/** One yes/no reading over [t, t + n), in samples. */
export interface GateItem {
  readonly inputs?: string;
  /** Unscored quiet or the single half-second score that vetoed the longer average. */
  readonly veto?: "quiet" | number;
  readonly t: number;
  readonly n: number;
  readonly v: number;
  readonly on: boolean;
}
export interface EventItem {
  readonly t0: number;
  readonly t1: number;
  readonly label: string;
  readonly p: number;
}
/** Who spoke, by number. An item with a known `id` replaces the earlier one, or takes it back. */
export interface SpeakerItem {
  readonly t0: number;
  readonly t1: number;
  readonly id: string;
  readonly speaker: number;
  readonly drop?: boolean;
}
export type Item = AudioItem | TextItem | GateItem | EventItem | SpeakerItem;

export interface Tensor {
  readonly type: "float32" | "int64" | "int32" | "bool";
  readonly data: Float32Array | BigInt64Array | Int32Array | Uint8Array;
  readonly dims: readonly number[];
}
export type Tensors = Record<string, Tensor>;
export interface RunOptions {
  /** Outputs kept and fed back on the next call of the same node: output name to input name. */
  readonly carry?: Readonly<Record<string, string>>;
  readonly reset?: boolean;
  /** Reads what is kept and leaves it as it was, so the next call answers as if this one never ran. */
  readonly peek?: boolean;
}

/** One request to a TinyASR that is built into the host. Each answers with its events, as JSON. */
export type TinyasrAsk =
  | {
      readonly do: "open";
      readonly lang: "he" | "en";
      readonly known: string;
      /** The heavy part on the phone's NPU, where there is one that can. */
      readonly npu?: boolean;
    }
  | { readonly do: "push"; readonly x: Float32Array }
  | { readonly do: "finish" };

export interface ChainPort {
  readonly id: string;
  readonly kind: Kind;
}
/** A node the host stands for: what it gives goes in with `push`, what reaches it comes out in `take`. */
export interface ChainEnd {
  readonly inputs: readonly ChainPort[];
  readonly outputs: readonly ChainPort[];
}
export interface ChainNode {
  readonly id: string;
  readonly type: string;
  readonly params: Readonly<Record<string, unknown>>;
  /** Samples of the saved voice this node needs. */
  readonly voice?: Float32Array | undefined;
}
export interface ChainWire {
  readonly from: string;
  readonly out: string;
  readonly to: string;
  readonly in: string;
}
export interface ChainGraph {
  readonly nodes: readonly ChainNode[];
  readonly wires: readonly ChainWire[];
}
export interface ChainProblem {
  readonly id: string;
  readonly type: string;
  readonly message: string;
}
export interface VoiceProfile {
  reference(model: string, anchor: Float32Array): Promise<Float32Array>;
  /** Sample offset is present only for a verified, unclipped half-second. */
  observe(model: string, vector: Float32Array, similarity: number, acceptedAt?: number): void;
}
export interface ChainHost {
  readonly profile?: VoiceProfile | undefined;
  /**
   * Milliseconds that only go forward. A host that gives sound faster than it was said tells here
   * when each part would have come, so a node that works against time sees what a listener would.
   */
  readonly now?: (() => number) | undefined;
  /**
   * The host was asked for the end and can only say so once what it gave is finished with: work
   * that only shows something sooner gives way.
   */
  readonly hurried?: (() => boolean) | undefined;
  /** One model of `models.ts` for one node; what `carry` keeps belongs to that node. */
  run(node: string, model: string, feeds: Tensors, options: RunOptions): Promise<Tensors>;
  /** One file of `FILES` in `models.ts`. */
  bytes(file: string): Promise<Uint8Array>;
  /** Only in a host that has TinyASR as its own code; without it the node runs the WebAssembly. */
  readonly tinyasr?: ((node: string, ask: TinyasrAsk) => Promise<string>) | undefined;
  take(node: string, port: string, kind: Kind, item: Item): void;
  /** Every item that a node or an end gives, as it is given. */
  gave?(node: string, kind: Kind, item: Item): void;
  passed?(wire: ChainWire, kind: Kind, item: Item): void;
  /** A node holds something it was given and has not finished with, or finished all of it. */
  working?(node: string, on: boolean): void;
  /** Nothing more comes into this node, which the host stands for or whose work it does. */
  ended?(node: string): void;
  /** The first node that failed. The chain gives nothing more after it. */
  fail(node: string, message: string): void;
}
export interface Chain {
  push(from: string, port: string, kind: Kind, item: Item): void;
  /** No more comes from this end; whatever only it fed is flushed. */
  end(from: string): void;
  /** Settles once nothing given so far is still being worked on. */
  idle(): Promise<void>;
  close(): void;
}

/** A saved voice from the text that settings hold it as. Throws when that is not base64. */
export declare function decodeVoice(text: string): Float32Array;
/** Node types that need nothing of the page or of the app. */
export declare const PORTABLE: readonly string[];
/** Node types that make sound clearer, and never decide whose it is. */
export declare function cleans(type: string): boolean;
/**
 * Node types whose work the host does: their input reaches it in `take`, and it answers with `push`
 * and `end`, as an end does. Unlike an end they can be used many times and left out.
 */
export declare const HOSTED: Readonly<Record<string, ChainEnd>>;
/** The pinned files a node needs with its settings, by the names that `run` and `bytes` ask for. */
export declare function filesOf(
  node: ChainNode,
): ReadonlyMap<string, { readonly url: string; readonly bytes: number; readonly sha256: string }>;
export declare function plan(
  graph: ChainGraph,
  ends: Readonly<Record<string, ChainEnd>>,
  spare?: string,
): { graph: ChainGraph; problems: ChainProblem[] };
/** Leaves nodes out as if they were not there. `spare`, an unwired end, stands in for a transcription. */
export declare function without(
  graph: ChainGraph,
  ids: Iterable<string>,
  ends: Readonly<Record<string, ChainEnd>>,
  spare?: string,
): ChainGraph;
export declare const Chain: new (
  graph: ChainGraph,
  ends: Readonly<Record<string, ChainEnd>>,
  host: ChainHost,
) => Chain;

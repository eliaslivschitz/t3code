export const SR = 16_000;
/** Speech is made with more detail than the models listen to, and ears notice. */
export const FULL = 44_100;

/** What a wire can carry. A port only accepts its own kind. */
export type Kind = "audio" | "gate" | "text" | "speakers" | "events";

/** Contiguous 16 kHz mono samples; `t` is the index of the first one since the run began. */
export interface AudioItem {
  readonly gateOpen?: boolean;
  readonly t: number;
  readonly x: Float32Array;
  /** The same sound at FULL samples a second, from a node that makes its own. Only for playing. */
  readonly full?: Float32Array;
}
/** One yes/no reading over [t, t + n); `v` runs from 0 to 1 and `on` is the node's decision. */
export interface GateItem {
  readonly inputs?: string;
  /** Unscored quiet or the single half-second score that vetoed the longer average. */
  readonly veto?: "quiet" | number;
  readonly t: number;
  readonly n: number;
  readonly v: number;
  readonly on: boolean;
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
export interface SpeakerItem {
  readonly id: string;
  readonly t0: number;
  readonly t1: number;
  readonly speaker: number;
  /** Similarity to the saved voice when one exists. */
  readonly me?: number;
  readonly drop?: boolean;
}
export interface EventItem {
  readonly t0: number;
  readonly t1: number;
  readonly label: string;
  readonly p: number;
}
export interface Items {
  audio: AudioItem;
  gate: GateItem;
  text: TextItem;
  speakers: SpeakerItem;
  events: EventItem;
}
export type Item = Items[Kind];

/**
 * Only a person chooses the last two. "npu-trial" runs a model that was compiled ahead for one phone.
 * "npu-checked" runs one that this phone compared with its CPU, and is there only after that.
 */
export type Device = "cpu" | "gpu" | "npu" | "npu-trial" | "npu-checked";
export type ParamValue = number | string | boolean;
export type Params = Readonly<Record<string, ParamValue>>;

export interface Tensor {
  readonly type: "float32" | "int64" | "int32" | "bool";
  readonly data: Float32Array | BigInt64Array | Int32Array | Uint8Array;
  readonly dims: readonly number[];
}
export type Tensors = Record<string, Tensor>;

export type Tool = "clear" | "who" | "ear" | "uhm";
export interface RunOptions {
  /**
   * Outputs the runner keeps and feeds back on the next call: output name to input name. What an
   * earlier call left stays until it is replaced. After a reset, an input that is also given is used.
   */
  readonly carry?: Readonly<Record<string, string>>;
  readonly reset?: boolean;
  /**
   * Reads what is kept and leaves it as it was: nothing of this call is kept, and a reset only
   * makes this call begin from nothing. The next call that keeps answers as if this one never ran.
   */
  readonly peek?: boolean;
}

/** What a processor may use. It never sees the graph, the page or the device it runs on. */
export interface NodeContext {
  /** Raw simultaneous speech, including speakers too brief for a stable identity. */
  readonly overlap?: (t0: number, t1: number) => void;
  readonly profile?: import("../chain.d.ts").VoiceProfile | undefined;
  readonly params: Params;
  readonly emit: <K extends Kind>(port: string, kind: K, item: Items[K]) => void;
  readonly run: (model: string, feeds: Tensors, options?: RunOptions) => Promise<Tensors>;
  /**
   * More was given to this node than it has taken up, its end was asked for, or nobody listens to
   * it any more: what it holds is not the latest, and work that only shows something sooner can stop.
   */
  readonly behind?: () => boolean;
  /**
   * Milliseconds that only go forward, by the clock that the sound comes by. Without it that is the
   * clock of the machine.
   */
  readonly now?: (() => number) | undefined;
  /** One of the ready-made sound tools inside T3Code+. Fails anywhere else. */
  readonly tool: (
    name: Tool,
    x: Float32Array,
    options?: Readonly<Record<string, number | string>>,
  ) => Promise<Tensors>;
  readonly text: (file: string) => Promise<string>;
  /** The phone's own TinyASR, when the app has one. The node then needs no files here. */
  readonly tinyasr?: ((ask: import("../chain.d.ts").TinyasrAsk) => Promise<string>) | undefined;
  readonly bytes: (file: string) => Promise<Uint8Array>;
  /** Samples of the saved voice, or an empty array. */
  readonly voice: Float32Array;
  readonly note: (message: string) => void;
}
export interface Processor {
  push(port: string, item: Item): Promise<void> | void;
  flush?(): Promise<void> | void;
}
export type CreateProcessor = (context: NodeContext) => Processor | Promise<Processor>;

export const f32 = (data: Float32Array, dims: readonly number[]): Tensor => ({
  type: "float32",
  data,
  dims,
});
export const i64 = (data: readonly number[], dims: readonly number[]): Tensor => ({
  type: "int64",
  data: BigInt64Array.from(data, BigInt),
  dims,
});

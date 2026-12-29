import type { SpeechSteps } from "@t3tools/contracts/speechSteps";
import type { RunOptions, Tensors } from "@t3tools/sound-studio/chain";

export type Value = string | number | boolean;
/** One card that can stand in a place, with the settings to try. The first value is the usual one. */
export interface Option {
  /** Left out for a place that stays empty. */
  readonly card?: string;
  readonly params?: Readonly<Record<string, readonly Value[]>>;
}
/** The places between the microphone and the draft, in the order that the sound passes them. */
export type Grid = readonly (readonly Option[])[];

export interface Combo {
  /** The same for every graph that does the same, whatever its cards are called. */
  readonly id: string;
  readonly title: string;
  readonly steps: SpeechSteps;
  readonly cards: number;
}
export interface Matrix {
  /** The first one is what is saved now. */
  readonly combos: readonly Combo[];
  /** Distinct ones that the limit left out. */
  readonly dropped: number;
  /** Options that could not be tried at all. */
  readonly skipped: readonly { readonly card: string; readonly why: string }[];
}

/** Seconds since the recording began. */
export type Span = readonly [from: number, to: number];
export interface Case {
  /** A hash of the samples. */
  readonly id: string;
  readonly name: string;
  /** 16 kHz mono. */
  readonly samples: Float32Array;
  readonly reference?: string;
  /** Where somebody else talks. Left out when nobody marked it, which is not the same as none. */
  readonly foreign?: readonly Span[];
}

/** What runs the models, in a page or under Node. */
export interface LabHost {
  /** Milliseconds on a clock that never goes back. */
  now(): number;
  /** Opens a model, and answers how long that took: 0 for one that is open already. */
  load(model: string): Promise<number>;
  run(node: string, model: string, feeds: Tensors, options: RunOptions): Promise<Tensors>;
  bytes(file: string): Promise<Uint8Array>;
  /** Forgets what `carry` kept for every node that starts with this. */
  drop(prefix: string): void;
}

export interface CardCost {
  readonly id: string;
  readonly type: string;
  readonly runs: number;
  readonly ms: number;
}
/** What came out of one recording in one combination, before anyone judges it. */
export interface Heard {
  /** Why it did not get to the end. Nothing else here counts then. */
  readonly failed?: string;
  readonly seconds: number;
  /**
   * Finished phrases, and when each came. This and the next moments are in ms since the recording
   * began, on the clock of somebody who speaks it now to this machine.
   */
  readonly phrases: readonly { readonly text: string; readonly at: number }[];
  /** At every change of the text. */
  readonly updates: readonly number[];
  readonly firstTentative: number | null;
  /** When each word of the phrases was said, in ms of sound. As exact as one step of the recognizer. */
  readonly times: readonly number[];
  /** How loud the recognizer's sound was every `FRAME`, in dBFS. Null where its input is not known. */
  readonly levels: readonly number[] | null;
  /** Where a gate before the draft was closed, in ms. */
  readonly blocked: readonly Span[];
  readonly computeMs: number;
  readonly loadMs: number;
  readonly cards: readonly CardCost[];
}
/** The recording itself: how loud each frame is, and whether it is speech. */
export interface Source {
  readonly levels: readonly number[];
  readonly speech: readonly boolean[];
}

export type MetricId =
  | "wer"
  | "letters"
  | "matched"
  | "leakedShare"
  | "leakedWords"
  | "longestCut"
  | "blockedShare"
  | "edgeMisses"
  | "firstTentative"
  | "firstFinal"
  | "largestGap"
  | "endToFinal"
  | "compute"
  | "rtf"
  | "load";
export interface Reading {
  readonly value: number | null;
  /** Why there is no number. */
  readonly why?: string;
  /** How much this recording counts in an average over several. */
  readonly weight: number;
}
export interface Measures {
  readonly metrics: Readonly<Record<MetricId, Reading>>;
  /** For each word of the reference, whether it was heard. Undefined without a reference. */
  readonly right?: readonly boolean[];
}

export interface Row {
  readonly combo: string;
  readonly title: string;
  readonly cards: number;
  readonly failed?: string;
  /** Why it cannot stand above a saved way that lets in only its owner, whatever its numbers are. */
  readonly risk?: string;
  readonly metrics: Readonly<Record<MetricId, Reading>>;
}
export interface Delta {
  readonly metric: MetricId;
  readonly before: number;
  readonly after: number;
  readonly change: "better" | "worse" | "same";
}
export interface Verdict {
  /** `thin`: what was measured cannot tell the winner from the baseline. */
  readonly kind: "change" | "keep" | "thin";
  readonly winner: string;
  readonly reasons: readonly string[];
  /** The winner against the baseline. */
  readonly deltas: readonly Delta[];
}
/** What is kept of a run to compare the next one with. It has numbers and names, and no transcript. */
export interface LabRun {
  readonly v: 1;
  readonly at: number;
  readonly machine: string;
  readonly code: string;
  /** The same for the same recordings with the same marks. */
  readonly set: string;
  readonly cases: readonly {
    readonly id: string;
    readonly name: string;
    readonly seconds: number;
    readonly words: number;
    readonly foreign: boolean;
  }[];
  /** Best first. */
  readonly rows: readonly Row[];
  readonly baseline: string;
  readonly each: readonly (Row & { readonly case: string })[];
  /** How far two runs of the baseline were from each other. */
  readonly noise: Readonly<Partial<Record<MetricId, number>>>;
  readonly dropped: number;
  readonly skipped: Matrix["skipped"];
  readonly verdict: Verdict;
  readonly regressions: readonly (Delta & { readonly combo: string; readonly title: string })[];
}

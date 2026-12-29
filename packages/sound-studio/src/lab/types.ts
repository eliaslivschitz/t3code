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
  /** The recognizer's own score of each of these words, from 0 to 1. Null for a word without one. */
  readonly sure: readonly (number | null)[];
  /** Which of these words only name who speaks. A card wrote them, and nobody said them. */
  readonly names: readonly number[];
  /** Every word that the draft showed, by its first score, and whether it stayed. */
  readonly drafts: readonly { readonly sure: number | null; readonly kept: boolean }[];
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

/** Words with a score in one range, and how many of them were wrong. */
export interface Scored {
  /** From this score up to `to`, which only the last range has in it. */
  readonly from: number;
  readonly to: number;
  readonly words: number;
  readonly wrong: number;
}
/** What the raw score of a word says about whether it is wrong. */
export interface ScoreTable {
  readonly scored: number;
  readonly unscored: number;
  /** Wrong words, of those with a score and of those without one. */
  readonly wrong: number;
  readonly wrongUnscored: number;
  /** Ten equal ranges of the score. */
  readonly bins: readonly Scored[];
  /** What a mark on every word under `to` would find. */
  readonly marks: readonly Scored[];
  /**
   * How often words of a range were wrong here, in ranges that hold enough words, with the span that
   * holds the real share in 95 of 100 such sets. It is about these recordings and not about others.
   */
  readonly measured: readonly (Scored & { readonly low: number; readonly high: number })[];
  /**
   * How often a wrong word has a lower score than a right one: 0.5 is by chance. `low` is the least
   * that it can be, again in 95 of 100. Null under ten wrong words or ten right ones.
   */
  readonly apart: { readonly share: number; readonly low: number } | null;
}
/** How a recognizer's score of its words stands to what was really said, in one combination. */
export interface Sureness {
  readonly combo: string;
  readonly title: string;
  /** Recordings that have a reference, and the words in it. */
  readonly recordings: number;
  readonly reference: number;
  /** The words that were written in the end. */
  readonly final: ScoreTable & {
    readonly substituted: number;
    readonly inserted: number;
    /** Words of the reference that were never written. No score can tell of them. */
    readonly omitted: number;
  };
  /** The words of the draft in all recordings. A wrong one is one that did not stay. */
  readonly draft: ScoreTable;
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
  /** In the order of the rows. It has no part in that order, nor in the verdict. */
  readonly sure: readonly Sureness[];
  readonly regressions: readonly (Delta & { readonly combo: string; readonly title: string })[];
}

/** `page` is the processor too, but inside the page, where it is several times slower. */
export type PerfPlace = "page" | "cpu" | "gpu" | "npu";
export interface ModelPerf {
  readonly model: string;
  readonly runs: number;
  readonly totalMs: number;
  /** Half of the runs, and 95 of 100, took no longer than this. Within 5%. */
  readonly p50Ms: number;
  readonly p95Ms: number;
  /** How many runs each processor did. */
  readonly on: Readonly<Partial<Record<PerfPlace, number>>>;
  /** Runs of which the chip gave a part back to the processor. */
  readonly partial?: number;
  /** How long opening it took, maybe for an earlier dictation. */
  readonly loadMs?: number;
  /** Lost on the way to the phone's own runner and back, without the first run, which can also open it. */
  readonly bridgeMs?: number;
}
/** What the phone said about itself at one moment. Every part but the time can be missing. */
export interface PerfPower {
  readonly at: number;
  readonly thermalStatus?: number;
  readonly thermalHeadroom?: number;
  readonly batteryPercent?: number;
  readonly batteryCurrentMicroAmps?: number;
  readonly batteryTempDeciC?: number;
  readonly charging?: boolean;
}
/** How sure the recognizer was of its words, by its own score from 0 to 1, as counts alone. */
export interface WordScores {
  /** Words that came with a score, and words that came without one. */
  readonly scored: number;
  readonly unscored: number;
  /** Of the scored, how many are under the mark of their card. */
  readonly below: number;
  /** The scored by tenths, from 0 to 0.1 up to 0.9 to 1. */
  readonly bins: readonly number[];
}
export interface PerfWords extends WordScores {
  /** The mark, in percent. At 0 nothing is under it. */
  readonly doubt: number;
  /**
   * Words of the draft, by the score that each was first shown with, and how many did not stay. Only
   * of a tried way that marks doubtful words, because following them takes time.
   */
  readonly draft?: WordScores & { readonly replaced: number };
}
/**
 * How one dictation on this device went. Only numbers and the names of models, never words or
 * sound. Moments are in ms since the page was asked to open it, and null for what did not happen.
 */
export interface DictationPerf {
  readonly v: 1;
  /** The clock on the wall when it opened. */
  readonly at: number;
  /** Not set while it goes on. */
  readonly ended?: "finished" | "failed" | "cancelled";
  readonly audioMs: number;
  /** When the microphone gave its first sound. Before 0 when sound waited for the page to start. */
  readonly soundMs: number | null;
  /** When it was first as loud as speech. */
  readonly speechMs: number | null;
  /** When the first words were there, and the first that no longer change. */
  readonly tentativeMs: number | null;
  readonly finalMs: number | null;
  /** The longest that somebody spoke before the text changed, also where it never did. */
  readonly gapMs: number | null;
  /** From the end of the sound until the text was whole. */
  readonly endMs: number | null;
  /** The most sound that waited to be worked on, in ms of sound. */
  readonly queuedMs: number;
  readonly models: readonly ModelPerf[];
  readonly power?: PerfPower;
  /** Of the words that stay. Not set before the first one. */
  readonly words?: PerfWords;
}

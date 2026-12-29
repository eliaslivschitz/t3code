/**
 * What `@t3tools/sound-studio/lab` offers a script: many ways through one set of recordings, compared.
 * Written by hand because the page's files need the types of a browser.
 */
import type { SpeechSteps } from "@t3tools/contracts/speechSteps";
import type {
  Case,
  Combo,
  Grid,
  Heard,
  LabHost,
  LabRun,
  Matrix,
  Source,
  Sureness,
  Value,
} from "./src/lab/types.ts";

export type * from "./src/lab/types.ts";

export declare const MOST_COMBOS: number;
export declare const GRID: Grid;
/** The settings of a way to try next to the one that is saved now, which always comes first. */
export declare function matrix(
  base: SpeechSteps,
  options?: {
    readonly grid?: Grid;
    readonly most?: number;
    /** The saved voice that a card which checks a voice listens for. */
    readonly who?: string;
    /** Why a card with these settings cannot run here. */
    readonly lacks?: (card: string, params: Readonly<Record<string, Value>>) => string | undefined;
  },
): Matrix;
export declare function hash(text: string): string;
export declare function audioId(samples: Float32Array): Promise<string>;
/** The same sound counts once, however often it was given. */
export declare function distinct(cases: readonly Case[]): readonly Case[];
export declare function sourceOf(one: Case, host: LabHost): Promise<Source>;
export declare function keyOf(
  code: string,
  one: Pick<Case, "id">,
  combo: Pick<Combo, "id">,
  again?: boolean,
): string;
export declare function runLab(input: {
  readonly cases: readonly Case[];
  readonly combos: readonly Combo[];
  readonly code: string;
  readonly host: LabHost;
  readonly done: ReadonlySet<string>;
  readonly keep: (key: string, heard: Heard) => Promise<void> | void;
  readonly signal: AbortSignal;
}): Promise<void>;
export declare function setOf(cases: readonly Case[]): string;
export declare function summarize(input: {
  readonly cases: readonly Case[];
  readonly matrix: Matrix;
  readonly sources: ReadonlyMap<string, Source>;
  readonly heard: ReadonlyMap<string, Heard>;
  readonly code: string;
  readonly machine: string;
  readonly at: number;
  readonly previous?: LabRun | undefined;
}): LabRun;
/** What the scores of one combination say to do next, and no more than they say. */
export declare function toImprove(sureness: Sureness): string;
export declare function csv(run: LabRun): string;
export declare function html(run: LabRun): string;
/** Refuses anything but 16-bit PCM at 16 kHz. */
export declare function wavSamples(bytes: Uint8Array): Float32Array;

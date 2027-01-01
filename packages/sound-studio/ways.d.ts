/**
 * What `@t3tools/sound-studio/ways` offers an app: the canvases of dictation for a menu at the
 * microphone. Written by hand because the page's own files need the types of a browser;
 * `src/ways.ts` takes its types from here, so they cannot part.
 */
import type { StudioHost } from "@t3tools/client-runtime/studio/host";
import type { SpeechSteps } from "@t3tools/contracts/speechSteps";

/** Device-only recognition. Undefined follows the shared way, null selects the regular recognizer. */
export interface DeviceDictationWay {
  read(): SpeechSteps | null | undefined;
  save(steps: SpeechSteps | null | undefined): void;
}

export interface DictationWay {
  readonly id: string;
  readonly title: string;
  /** What it is for, or the cards between the microphone and the draft. */
  readonly note: string;
  /** The owner saved it under this name. The others are ready-made. */
  readonly saved: boolean;
  /** Dictation goes this way now. */
  readonly current: boolean;
  readonly available?: boolean;
  readonly issue?: string;
}
export interface DictationWaysView {
  /** Unset until everything that they depend on is known, so a list never moves under a finger. */
  readonly ways?: readonly DictationWay[];
  /** Its id, while it is being saved. */
  readonly choosing?: string;
  /** Why there is no list, or why the last choice did not work, in words. */
  readonly trouble?: string;
  /** Only a refused configuration has a canvas to repair. */
  readonly repair?: { readonly feature: "dictation"; readonly at: string; readonly env?: string };
}
export interface DictationWays {
  /**
   * Selects the local way when supplied, otherwise the shared way. A drawn way that
   * nobody saved is saved first, so choosing loses nothing.
   */
  choose(id: string, readVoice?: () => Promise<DictationReference | null>): Promise<boolean>;
  /** Tells nothing more. What is being saved is still saved. */
  close(): void;
}
export interface DictationReference {
  readonly id: string;
  readonly name: string;
  readonly x: Float32Array;
}
export declare function openDictationWays(
  host: StudioHost,
  on: (view: DictationWaysView) => void,
  deviceWay?: DeviceDictationWay,
  includeHidden?: boolean,
): DictationWays;
export declare function configureDictation(
  host: StudioHost,
  input: Parameters<NonNullable<StudioHost["configureDictation"]>>[1],
  deviceWay?: DeviceDictationWay,
): ReturnType<NonNullable<StudioHost["configureDictation"]>>;

import type {
  EnvironmentDraftCorrectionResult,
  EnvironmentSpeechModelState,
  HexModelEntry,
  HexPhase,
} from "@t3tools/contracts/speech";
import type {
  SpeechStepCard,
  SpeechStepFailure,
  SpeechStepActivity,
  SpeechSteps,
} from "@t3tools/contracts/speechSteps";

import type { StudioChange, StudioValues } from "./coreProtocol.ts";
import type { AssistantPipeline } from "../voice-input/assistantPipeline.ts";
import type { DictationPerf } from "../voice-input/dictationPerf.ts";

/** What the person chose on this device. Where the sound goes is chosen on the voice page only. */
export interface StudioVoiceDevice {
  /** `unset` is a browser where nobody chose yet: the first press on the microphone chooses. */
  readonly route: "unset" | "off" | "device" | "cloud" | "computer";
  /** The computer that gets the sound. With `cloud`, the one that passes it on. */
  readonly computer: string | null;
  /** Whether that computer is set to write the words down while they are spoken. */
  readonly computerLive: boolean;
  readonly service: string | null;
  readonly model: string | null;
  /** Whether this device can show words while they are spoken. */
  readonly live: boolean;
  /** Which computer corrects the words: the one that holds the draft, or the one that got the sound. */
  readonly corrects: "draft" | "sound";
  /** `null` in an app that never corrects what was dictated. */
  readonly correction: boolean | null;
  /** `null` in an app that never cleans a transcript. */
  readonly cleanup: boolean | null;
  /** Models that hear sound get the recording itself. */
  readonly attach: boolean;
  /** With `device`: this app runs the drawn steps by itself. `null` where a computer runs them. */
  readonly steps: {
    /** What its last dictation went on without. */
    readonly failures: readonly SpeechStepFailure[];
    /** Part of the models that came, from 0 to 1, while somebody waits for them. */
    readonly loading?: number | null;
    /** Whether a computer with Hex is connected now, for a way whose words are heard again. */
    readonly hex?: boolean;
  } | null;
}

/** How speech recognition stands on one computer. A part that did not answer is `null`. */
export interface StudioVoiceStatus {
  readonly hex: { readonly phase: HexPhase; readonly models: readonly HexModelEntry[] } | null;
  readonly builtin: {
    /** `null` while Hex is chosen there: the computer then tells only about Hex. */
    readonly supported: boolean | null;
    readonly gpus: readonly { readonly id: string; readonly name: string }[];
    readonly models: readonly {
      readonly id: string;
      readonly name: string;
      readonly state: EnvironmentSpeechModelState;
      /** Of a download that is running. */
      readonly percent: number | null;
    }[];
  } | null;
  /** The studio's cards that it can take in a dictation. `null` when its T3 Code knows none. */
  readonly steps: readonly string[] | null;
  /** The cards that dictation goes on without, and why. */
  readonly failures: readonly SpeechStepFailure[];
}

export interface StudioDictationOps {
  readonly "dictation.menu": {
    readonly input: {
      readonly action: "list" | "enable" | "disable" | "default";
      readonly id: string;
    };
    readonly output: readonly import("./protocol.ts").StudioPipelineOption[];
  };
  readonly "assistant.menu": {
    readonly input: {
      readonly action: "list" | "enable" | "disable" | "default";
      readonly id: string;
      readonly pipeline?: AssistantPipeline;
    };
    readonly output: readonly string[];
  };
  readonly "assistant.select": { readonly input: AssistantPipeline | null; readonly output: null };
  /** One ordered PCM16 frame. Null drains the trial and returns the final report. */
  "voice.frame": {
    readonly input: { readonly key: string; readonly pcm: string | null };
    readonly output: StudioDictationOps["voice.hear"]["output"] | null;
  };
  /** Checks and corrects a sentence with what is saved now, the way it is done to a dictated one. */
  "voice.try": {
    readonly input: { readonly text: string };
    readonly output: {
      readonly text: string;
      readonly edits: readonly { readonly old: string; readonly new: string }[];
      /** How many changes the model asked for. The app leaves out those that are not safe. */
      readonly asked: number;
      readonly decision?: NonNullable<EnvironmentDraftCorrectionResult["decision"]>;
    };
  };
  /**
   * Takes a recording of up to a minute through a way that need not be saved, on the computer that
   * hears this device anyway. `sound` is PCM16LE at 16 kHz in base64.
   */
  "voice.hear": {
    readonly input: { readonly sound: string; readonly steps: SpeechSteps | null };
    readonly output: {
      /** What would stand in the draft. */
      readonly text: string;
      readonly cards: readonly SpeechStepCard[];
      readonly ms: number;
      /** Told where this device runs the steps. */
      readonly perf?: DictationPerf;
      /**
       * The recognizer's own score from 0 to 1 of every word of `text`, null for a word without one.
       * Told where this device runs a way that marks doubtful words.
       */
      readonly sure?: readonly (number | null)[];
    };
  };
  /**
   * The same on this device itself, where it runs the drawn steps. The sound leaves it only when
   * the way asks that a computer hears the words again.
   */
  "voice.hear.device": {
    readonly input: { readonly sound: string; readonly steps: SpeechSteps };
    readonly output: StudioDictationOps["voice.hear"]["output"];
  };
  /** Like `settings.save`, for what this device chose. An agent has no such device. */
  "voice.save": {
    readonly input: { readonly changes: readonly StudioChange[] };
    readonly output: StudioValues;
  };
}
export interface StudioDictationTopics {
  readonly "assistant.active": {
    readonly input: null;
    readonly data: (Pick<AssistantPipeline, "id" | "name"> & { readonly snapshot?: string }) | null;
  };
  "voice.live": {
    readonly input: { readonly key: string; readonly device: boolean; readonly steps: SpeechSteps };
    readonly data: {
      readonly seq: number;
      readonly text: string;
      readonly activity: readonly SpeechStepActivity[];
      /** The cards that still hold what they were given. Told where this device runs the steps. */
      readonly working?: readonly string[];
      /** About once a second, where this device runs the steps. */
      readonly perf?: DictationPerf;
    };
  };
  /**
   * Whether dictated words may go to a model from this device: `voice.correction` after they stand
   * in the draft, and `voice.cleanup` before that. `null` in an app that never does it.
   */
  readonly voice: {
    readonly input: { readonly paths: readonly string[] };
    readonly data: StudioValues;
  };
  /** Includes the on-device cleanup prompt and correction cue on hosts that support them. */
  readonly "voice.preferences": StudioDictationTopics["voice"];
  readonly "voice.device": { readonly input: null; readonly data: StudioVoiceDevice };
  readonly "voice.status": { readonly input: null; readonly data: StudioVoiceStatus };
}

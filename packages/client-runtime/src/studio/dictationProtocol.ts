import type { EnvironmentSpeechModelState, HexModelEntry, HexPhase } from "@t3tools/contracts";

/**
 * What the person chose on this device. These are consents, so the page shows them and only the
 * voice page of the settings changes them.
 */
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
}

export interface StudioDictationOps {
  /** Checks and corrects a sentence with what is saved now, the way it is done to a dictated one. */
  "voice.try": {
    readonly input: { readonly text: string };
    readonly output: {
      readonly text: string;
      readonly edits: readonly { readonly old: string; readonly new: string }[];
      /** How many changes the model asked for. The app leaves out those that are not safe. */
      readonly asked: number;
    };
  };
}
export interface StudioDictationTopics {
  readonly "voice.device": { readonly input: null; readonly data: StudioVoiceDevice };
  readonly "voice.status": { readonly input: null; readonly data: StudioVoiceStatus };
}

import type { StudioChange, StudioValues } from "./coreProtocol.ts";

/** What can read text aloud in one place: the models of a computer, or a cloud service through it. */
export interface StudioSpeechCatalog {
  /** The computer or the service did not answer. */
  readonly failed: boolean;
  readonly defaultModel: string;
  readonly choosesVoice: boolean;
  readonly models: readonly {
    readonly id: string;
    readonly name: string;
    /** False until it is downloaded there. */
    readonly ready: boolean;
    readonly voices: readonly (readonly [id: string, name: string])[];
  }[];
}
export interface StudioAloudOps {
  /**
   * Like `settings.save`, for what this device keeps. Text that starts going to a cloud service, or
   * through another computer, is refused: a person agrees to that in the settings.
   */
  "aloud.save": {
    readonly input: { readonly changes: readonly StudioChange[] };
    readonly output: StudioValues;
  };
  /** Reads a text aloud on this device with these values, saved or not. */
  "aloud.try": {
    readonly input: { readonly text: string; readonly values: StudioValues };
    readonly output: null;
  };
  "aloud.stop": { readonly input: null; readonly output: null };
}
/**
 * How this device reads replies aloud. The paths are `aloud.` and a key of `ReadAloudSettings`.
 * `aloud.backgroundPlayback` is `null` in an app that cannot go on in the background.
 */
export interface StudioAloudTopics {
  readonly aloud: {
    readonly input: { readonly paths: readonly string[] };
    readonly data: StudioValues;
  };
  /** The voices of the device itself. */
  readonly "aloud.voices": {
    readonly input: null;
    readonly data: readonly (readonly [id: string, name: string])[];
  };
  /**
   * By where the text goes, such as `local:<computer>`: every connected computer, and the cloud
   * service that is chosen now.
   */
  readonly "aloud.catalogs": {
    readonly input: null;
    readonly data: Readonly<Record<string, StudioSpeechCatalog>>;
  };
  /** The sample of `aloud.try`. It stops when nobody follows this any more. */
  readonly "aloud.state": {
    readonly input: null;
    readonly data: {
      readonly status: "idle" | "loading" | "playing" | "paused" | "error";
      readonly error: string | null;
    };
  };
}

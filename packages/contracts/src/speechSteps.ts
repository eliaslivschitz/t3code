import * as Schema from "effect/Schema";

const Name = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100));

export const SpeechStepNode = Schema.Struct({
  id: Name,
  /**
   * A node type of the sound studio, or an end of the way: `mic`, `engine` (the recognition that the
   * other settings choose) or `draft`. A newer app may send types this server does not know.
   */
  type: Name,
  x: Schema.optionalKey(Schema.Finite),
  y: Schema.optionalKey(Schema.Finite),
  /** What the node's settings hold. A node that needs a saved voice has its id in `who`. */
  params: Schema.Record(Schema.String, Schema.Json),
});
export type SpeechStepNode = typeof SpeechStepNode.Type;

export const SpeechStepWire = Schema.Struct({ from: Name, out: Name, to: Name, in: Name });
export type SpeechStepWire = typeof SpeechStepWire.Type;

/** Trial-only observations use the audio clock in milliseconds. No samples or words. */
export const SpeechStepReading = Schema.Struct({
  at: Schema.Finite,
  end: Schema.Finite,
  state: Schema.Literals([
    "sound",
    "quiet",
    "blocked",
    "open",
    "yes",
    "no",
    "partial",
    "final",
    "empty",
    "event",
  ]),
  value: Schema.optionalKey(Schema.Finite),
  inputs: Schema.optionalKey(Schema.String),
  veto: Schema.optionalKey(Schema.Union([Schema.Literal("quiet"), Schema.Finite])),
});
export type SpeechStepReading = typeof SpeechStepReading.Type;
export const SpeechStepActivity = Schema.Struct({
  ...SpeechStepWire.fields,
  readings: Schema.optionalKey(Schema.Array(SpeechStepReading)),
  failed: Schema.optionalKey(Schema.Boolean),
});
export type SpeechStepActivity = typeof SpeechStepActivity.Type;

/** A voice that the user recorded, so that a node can tell it from others. */
export const SpeechStepVoice = Schema.Struct({
  name: Schema.String.check(Schema.isMaxLength(200)),
  /** A word that was said a few times, not a person. */
  word: Schema.optionalKey(Schema.Boolean),
  /** At most eight seconds, the way `encodeVoice` of the sound studio writes them. */
  sound: Schema.String.check(Schema.isMaxLength(100_000)),
});
export type SpeechStepVoice = typeof SpeechStepVoice.Type;

/** The user's own steps between the microphone and the draft. Without them the server recognizes as always. */
export const SpeechSteps = Schema.Struct({
  nodes: Schema.Array(SpeechStepNode).check(Schema.isMaxLength(40)),
  wires: Schema.Array(SpeechStepWire).check(Schema.isMaxLength(120)),
  /** The voices that nodes name, by their ids. */
  voices: Schema.optionalKey(Schema.Record(Name, SpeechStepVoice)),
});
export type SpeechSteps = typeof SpeechSteps.Type;

/** A step that this server left out of a dictation, and why. */
export const SpeechStepFailure = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  message: Schema.String,
  /** Its files are on their way, so it will work without anyone doing anything. */
  downloading: Schema.optionalKey(Schema.Boolean),
});
export type SpeechStepFailure = typeof SpeechStepFailure.Type;

/** What a step did with a recording that tries a drawn way. */
export const SpeechStepCard = Schema.Struct({
  /** Bounded ADPCM output previews, only in the final report of a Studio trial. */
  previews: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        port: Schema.String,
        sound: Schema.String.check(Schema.isMaxLength(44_000)),
      }),
    ).check(Schema.isMaxLength(8)),
  ),
  id: Schema.String,
  /** Local models that returned output during a trial, independent of the graph's requested route. */
  localRun: Schema.optionalKey(
    Schema.Struct({
      device: Schema.Literals(["cpu", "gpu", "npu"]),
      models: Schema.Array(Name),
    }),
  ),
  /** What it wrote. */
  text: Schema.optionalKey(Schema.String),
  /** The part of the time that its gate was on, from 0 to 1. */
  share: Schema.optionalKey(Schema.Finite),
  /** The names of its events, each once, in the order they came, or the numbers of its speakers. */
  labels: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Why the recording went on without it. */
  failed: Schema.optionalKey(Schema.String),
});
export type SpeechStepCard = typeof SpeechStepCard.Type;

export const SPEECH_STEPS_TRY_SECONDS = 60;
export const EnvironmentSpeechStepsTryRequest = Schema.Struct({
  /** PCM16LE at 16 kHz. */
  sound: Schema.Uint8ArrayFromBase64.check(
    Schema.makeFilter(
      (sound) =>
        (sound.byteLength % 2 === 0 && sound.byteLength <= SPEECH_STEPS_TRY_SECONDS * 32_000) ||
        "Expected at most a minute of 16-bit samples.",
    ),
  ),
  /** `null` tries the recognition without steps. */
  steps: Schema.NullOr(SpeechSteps),
});
export const EnvironmentSpeechStepsTryResult = Schema.Struct({
  /** What would stand in the draft. */
  text: Schema.String,
  /** One for every node that got to work, or that was left out. */
  cards: Schema.Array(SpeechStepCard),
  ms: Schema.Finite,
});
export type EnvironmentSpeechStepsTryResult = typeof EnvironmentSpeechStepsTryResult.Type;

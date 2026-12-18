import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { SettingsSecretValue } from "./settingsSecretValue.ts";

/** Decision 2 envelope. Jev stays on the previous text-only limits below. */
export const DECISION_ENGINE_LIMITS = {
  stateChars: 1_000_000,
  instructionsChars: 4_000,
  criterionChars: 2_000,
  nameChars: 200,
  questions: 1_000,
  choiceOptions: 255,
  scoreLevels: 255,
  mediaBlocks: 32,
  mediaDataChars: 8_000_000,
  mediaUriChars: 8_000,
} as const;

/** Text-only limits Jev accepted before Decision 2. Larger or multimodal requests skip Jev. */
export const JEV_DECISION_LIMITS = {
  stateChars: 100_000,
  questions: 64,
  choiceOptions: 100,
  scoreLevels: 20,
} as const;

const DECISION_ENGINE_FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export const DecisionEngineName = Schema.Literals(["jev", "gemini"]);
export type DecisionEngineName = typeof DecisionEngineName.Type;

const DecisionKey = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(DECISION_ENGINE_LIMITS.nameChars),
  Schema.makeFilter((key: string) =>
    DECISION_ENGINE_FORBIDDEN_KEYS.has(key) ? `"${key}" is reserved` : true,
  ),
);

const Instructions = TrimmedNonEmptyString.check(
  Schema.isMaxLength(DECISION_ENGINE_LIMITS.instructionsChars),
);
const Criterion = Schema.String.check(Schema.isMaxLength(DECISION_ENGINE_LIMITS.criterionChars));
const ScoreLevel = TrimmedNonEmptyString.check(
  Schema.isMaxLength(DECISION_ENGINE_LIMITS.criterionChars),
);

const recordSizeBetween = (min: number, max: number, label: string) =>
  Schema.makeFilter(
    (record: Readonly<Record<string, unknown>>) => {
      const count = Object.keys(record).length;
      return count >= min && count <= max
        ? true
        : `${label} must have between ${min} and ${max} entries`;
    },
    {
      expected: `${min}..${max} ${label}`,
      toJsonSchema: () => [{ minProperties: min, maxProperties: max }, true],
    },
  );

export const DecisionNoulQuestion = Schema.Struct({
  type: Schema.Literal("noul"),
  instructions: Instructions,
  criteria: Schema.optionalKey(
    Schema.Struct({
      true: Criterion,
      false: Criterion,
    }),
  ),
});
export type DecisionNoulQuestion = typeof DecisionNoulQuestion.Type;

export const DecisionChoiceQuestion = Schema.Struct({
  type: Schema.Literal("choice"),
  instructions: Instructions,
  criteria: Schema.Record(DecisionKey, Criterion).check(
    recordSizeBetween(2, DECISION_ENGINE_LIMITS.choiceOptions, "choice options"),
  ),
});
export type DecisionChoiceQuestion = typeof DecisionChoiceQuestion.Type;

export const DecisionScoreQuestion = Schema.Struct({
  type: Schema.Literal("score"),
  instructions: Instructions,
  criteria: Schema.Array(ScoreLevel).check(
    Schema.isMinLength(2),
    Schema.isMaxLength(DECISION_ENGINE_LIMITS.scoreLevels),
  ),
});
export type DecisionScoreQuestion = typeof DecisionScoreQuestion.Type;

export const DecisionEngineQuestion = Schema.Union([
  DecisionNoulQuestion,
  DecisionChoiceQuestion,
  DecisionScoreQuestion,
]);
export type DecisionEngineQuestion = typeof DecisionEngineQuestion.Type;

const MediaResolution = Schema.Literals(["low", "medium", "high", "ultra_high"]);
const PdfOrVideoResolution = Schema.Literals(["low", "medium", "high"]);

const hasMediaSource = Schema.makeFilter(
  (block: { readonly data?: string; readonly uri?: string }) =>
    (block.data !== undefined && block.data.length > 0) ||
    (block.uri !== undefined && block.uri.length > 0)
      ? true
      : "media block needs data or uri",
);

const MediaData = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(DECISION_ENGINE_LIMITS.mediaDataChars),
  Schema.makeFilter((value: string) =>
    /^[A-Za-z0-9+/]+={0,2}$/.test(value) ? true : "media data must be base64",
  ),
);

const isAllowedDecisionUri = (value: string): boolean => {
  try {
    const url = new URL(value);
    return url.protocol === "https:";
  } catch {
    return false;
  }
};

const MediaUri = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(DECISION_ENGINE_LIMITS.mediaUriChars),
  Schema.makeFilter((value: string) =>
    isAllowedDecisionUri(value) ? true : "media uri must be https",
  ),
);

export const DecisionEngineTextBlock = Schema.Struct({
  type: Schema.Literal("text"),
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(DECISION_ENGINE_LIMITS.stateChars)),
});
export type DecisionEngineTextBlock = typeof DecisionEngineTextBlock.Type;

export const DecisionEngineImageBlock = Schema.Struct({
  type: Schema.Literal("image"),
  data: Schema.optionalKey(MediaData),
  uri: Schema.optionalKey(MediaUri),
  mime_type: Schema.Literals([
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/heic",
    "image/heif",
    "image/gif",
    "image/bmp",
    "image/tiff",
  ]),
  resolution: Schema.optionalKey(MediaResolution),
}).check(hasMediaSource);
export type DecisionEngineImageBlock = typeof DecisionEngineImageBlock.Type;

export const DecisionEngineAudioBlock = Schema.Struct({
  type: Schema.Literal("audio"),
  data: Schema.optionalKey(MediaData),
  uri: Schema.optionalKey(MediaUri),
  mime_type: Schema.Literals([
    "audio/wav",
    "audio/mp3",
    "audio/mpeg",
    "audio/aiff",
    "audio/aac",
    "audio/ogg",
    "audio/flac",
    "audio/m4a",
    "audio/opus",
    "audio/webm",
    "audio/l16",
    "audio/alaw",
    "audio/mulaw",
  ]),
  channels: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  sample_rate: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  processing: Schema.optionalKey(
    Schema.Union([
      Schema.Literal("static"),
      Schema.Struct({
        type: Schema.Literal("static"),
        start_offset: Schema.optionalKey(Schema.String),
        end_offset: Schema.optionalKey(Schema.String),
      }),
    ]),
  ),
}).check(hasMediaSource);
export type DecisionEngineAudioBlock = typeof DecisionEngineAudioBlock.Type;

export const DecisionEngineVideoBlock = Schema.Struct({
  type: Schema.Literal("video"),
  data: Schema.optionalKey(MediaData),
  uri: Schema.optionalKey(MediaUri),
  mime_type: Schema.Literals([
    "video/mp4",
    "video/mpeg",
    "video/mpg",
    "video/mov",
    "video/avi",
    "video/webm",
    "video/wmv",
    "video/x-flv",
    "video/3gpp",
  ]),
  resolution: Schema.optionalKey(PdfOrVideoResolution),
  processing: Schema.optionalKey(
    Schema.Union([
      Schema.Literals(["static", "agentic", "auto"]),
      Schema.Struct({
        type: Schema.Literals(["static", "agentic", "auto"]),
        start_offset: Schema.optionalKey(Schema.String),
        end_offset: Schema.optionalKey(Schema.String),
        fps: Schema.optionalKey(Schema.Number.check(Schema.isGreaterThan(0))),
        content_layers: Schema.optionalKey(
          Schema.Array(Schema.Literals(["frames", "audio", "transcript"])).check(
            Schema.isMinLength(1),
            Schema.isMaxLength(3),
          ),
        ),
      }),
    ]),
  ),
}).check(hasMediaSource);
export type DecisionEngineVideoBlock = typeof DecisionEngineVideoBlock.Type;

export const DecisionEngineDocumentBlock = Schema.Struct({
  type: Schema.Literal("document"),
  data: Schema.optionalKey(MediaData),
  uri: Schema.optionalKey(MediaUri),
  mime_type: Schema.Literal("application/pdf"),
  resolution: Schema.optionalKey(PdfOrVideoResolution),
  processing: Schema.optionalKey(
    Schema.Union([
      Schema.Literal("static"),
      Schema.Struct({
        type: Schema.Literal("static"),
        page_options: Schema.optionalKey(
          Schema.Struct({
            start_page: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
            end_page: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
            content_layers: Schema.optionalKey(
              Schema.Array(Schema.Literals(["page_image", "page_text"])).check(
                Schema.isMinLength(1),
                Schema.isMaxLength(2),
              ),
            ),
          }),
        ),
      }),
    ]),
  ),
}).check(hasMediaSource);
export type DecisionEngineDocumentBlock = typeof DecisionEngineDocumentBlock.Type;

export const DecisionEngineMediaBlock = Schema.Union([
  DecisionEngineTextBlock,
  DecisionEngineImageBlock,
  DecisionEngineAudioBlock,
  DecisionEngineVideoBlock,
  DecisionEngineDocumentBlock,
]);
export type DecisionEngineMediaBlock = typeof DecisionEngineMediaBlock.Type;

const hasDecideInput = Schema.makeFilter(
  (input: { readonly state?: string; readonly media?: ReadonlyArray<unknown> }) =>
    (input.state !== undefined && input.state.trim().length > 0) ||
    (input.media !== undefined && input.media.length > 0)
      ? true
      : "decision request needs state or media",
);

export const DecisionEngineDecideInput = Schema.Struct({
  state: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isMaxLength(DECISION_ENGINE_LIMITS.stateChars)),
  ),
  media: Schema.optionalKey(
    Schema.Array(DecisionEngineMediaBlock).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(DECISION_ENGINE_LIMITS.mediaBlocks),
    ),
  ),
  questions: Schema.Record(DecisionKey, DecisionEngineQuestion).check(
    recordSizeBetween(1, DECISION_ENGINE_LIMITS.questions, "questions"),
  ),
  // Explicit engine forces that engine with no fallback.
  engine: Schema.optionalKey(DecisionEngineName),
}).check(hasDecideInput);
export type DecisionEngineDecideInput = typeof DecisionEngineDecideInput.Type;

export const decisionRequestNeedsGemini = (input: {
  readonly state?: string;
  readonly media?: ReadonlyArray<unknown>;
  readonly questions: Readonly<Record<string, DecisionEngineQuestion>>;
}): boolean => {
  if ((input.media?.length ?? 0) > 0) return true;
  if ((input.state?.length ?? 0) > JEV_DECISION_LIMITS.stateChars) return true;
  const questions = Object.values(input.questions);
  if (questions.length > JEV_DECISION_LIMITS.questions) return true;
  for (const question of questions) {
    if (
      question.type === "choice" &&
      Object.keys(question.criteria).length > JEV_DECISION_LIMITS.choiceOptions
    ) {
      return true;
    }
    if (question.type === "score" && question.criteria.length > JEV_DECISION_LIMITS.scoreLevels) {
      return true;
    }
  }
  return false;
};

export const DecisionNoulAnswer = Schema.Struct({
  type: Schema.Literal("noul"),
  noul: Schema.Number,
  confidence: Schema.Number,
});
export type DecisionNoulAnswer = typeof DecisionNoulAnswer.Type;

export const DecisionChoiceAnswer = Schema.Struct({
  type: Schema.Literal("choice"),
  choice: Schema.String,
  probabilities: Schema.Record(Schema.String, Schema.Number),
  confidence: Schema.Number,
});
export type DecisionChoiceAnswer = typeof DecisionChoiceAnswer.Type;

export const DecisionScoreAnswer = Schema.Struct({
  type: Schema.Literal("score"),
  score: Schema.Number,
  probabilities: Schema.Record(Schema.String, Schema.Number),
  confidence: Schema.Number,
  legend: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});
export type DecisionScoreAnswer = typeof DecisionScoreAnswer.Type;

export const DecisionEngineAnswer = Schema.Union([
  DecisionNoulAnswer,
  DecisionChoiceAnswer,
  DecisionScoreAnswer,
]);
export type DecisionEngineAnswer = typeof DecisionEngineAnswer.Type;

export const DecisionEngineUsage = Schema.Struct({
  totalInputTokens: Schema.Number,
  totalOutputTokens: Schema.Number,
  totalTokens: Schema.Number,
});
export type DecisionEngineUsage = typeof DecisionEngineUsage.Type;

export const DecisionEngineDecideResult = Schema.Struct({
  engine: DecisionEngineName,
  model: Schema.String,
  answers: Schema.Record(Schema.String, DecisionEngineAnswer),
  ms: Schema.Number,
  usage: Schema.optionalKey(DecisionEngineUsage),
});
export type DecisionEngineDecideResult = typeof DecisionEngineDecideResult.Type;

export class DecisionEngineError extends Schema.TaggedError<DecisionEngineError>()(
  "DecisionEngineError",
  {
    message: Schema.String,
    engine: Schema.optionalKey(DecisionEngineName),
    status: Schema.optionalKey(Schema.Number),
    reason: Schema.optionalKey(Schema.Literals(["not_configured"])),
  },
) {}

const DEFAULT_DECISION_ENGINE = "gemini";

export const DecisionEngineSettings = Schema.Struct({
  engine: DecisionEngineName.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_DECISION_ENGINE)),
  ),
  jevKey: SettingsSecretValue.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  geminiKey: SettingsSecretValue.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
});
export type DecisionEngineSettings = typeof DecisionEngineSettings.Type;

export const DEFAULT_DECISION_ENGINE_SETTINGS: DecisionEngineSettings = {
  engine: DEFAULT_DECISION_ENGINE,
  jevKey: "",
  geminiKey: "",
};

export const DecisionEngineSettingsPatch = Schema.Struct({
  engine: Schema.optionalKey(DecisionEngineName),
  jevKey: Schema.optionalKey(SettingsSecretValue),
  geminiKey: Schema.optionalKey(SettingsSecretValue),
});
export type DecisionEngineSettingsPatch = typeof DecisionEngineSettingsPatch.Type;

/** Fixed request sent by Settings' Test buttons. */
export const decisionEngineTestInput = (engine: DecisionEngineName): DecisionEngineDecideInput => ({
  state: "2 + 2 = 4",
  engine,
  questions: {
    correct: {
      type: "noul",
      instructions: "Is the statement correct?",
    },
  },
});

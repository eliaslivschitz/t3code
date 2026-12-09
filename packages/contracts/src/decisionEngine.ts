import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { SettingsSecretValue } from "./settingsSecretValue.ts";

export const DECISION_ENGINE_LIMITS = {
  stateChars: 100_000,
  instructionsChars: 4_000,
  criterionChars: 2_000,
  nameChars: 200,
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
  criteria: Schema.Array(Criterion).check(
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

export const DecisionEngineDecideInput = Schema.Struct({
  state: TrimmedNonEmptyString.check(Schema.isMaxLength(DECISION_ENGINE_LIMITS.stateChars)),
  questions: Schema.Record(DecisionKey, DecisionEngineQuestion).check(
    recordSizeBetween(1, DECISION_ENGINE_LIMITS.questions, "questions"),
  ),
  // Explicit engine forces that engine with no fallback.
  engine: Schema.optionalKey(DecisionEngineName),
});
export type DecisionEngineDecideInput = typeof DecisionEngineDecideInput.Type;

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
});
export type DecisionScoreAnswer = typeof DecisionScoreAnswer.Type;

export const DecisionEngineAnswer = Schema.Union([
  DecisionNoulAnswer,
  DecisionChoiceAnswer,
  DecisionScoreAnswer,
]);
export type DecisionEngineAnswer = typeof DecisionEngineAnswer.Type;

export const DecisionEngineDecideResult = Schema.Struct({
  engine: DecisionEngineName,
  model: Schema.String,
  answers: Schema.Record(Schema.String, DecisionEngineAnswer),
  ms: Schema.Number,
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

export const DecisionEngineSettings = Schema.Struct({
  engine: DecisionEngineName.pipe(Schema.withDecodingDefault(Effect.succeed("jev" as const))),
  jevKey: SettingsSecretValue.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  geminiKey: SettingsSecretValue.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  /** Off keeps task text away from the engine; task features then behave as if no key were set. */
  taskTracking: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
});
export type DecisionEngineSettings = typeof DecisionEngineSettings.Type;

export const DEFAULT_DECISION_ENGINE_SETTINGS: DecisionEngineSettings = {
  engine: "jev",
  jevKey: "",
  geminiKey: "",
  taskTracking: true,
};

export const DecisionEngineSettingsPatch = Schema.Struct({
  engine: Schema.optionalKey(DecisionEngineName),
  jevKey: Schema.optionalKey(SettingsSecretValue),
  geminiKey: Schema.optionalKey(SettingsSecretValue),
  taskTracking: Schema.optionalKey(Schema.Boolean),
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

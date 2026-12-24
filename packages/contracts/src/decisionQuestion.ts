import * as Schema from "effect/Schema";

import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** The longest text of a question that a person writes for the Decision Engine. */
export const DECISION_QUESTION_MAX_CHARS = 600;

const QuestionId = TrimmedNonEmptyString.check(Schema.isMaxLength(64));
const Certainty = Schema.Finite.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(1),
);

/** What every such question has, whatever its answers look like. */
export const DecisionQuestionFields = {
  id: QuestionId,
  /** An answer that is less sure than this does not count. */
  sure: Certainty,
  /** Without an answer that counts: go on as if nobody asked, or wait for the person. */
  unsure: Schema.Literals(["continue", "confirm"]),
};

/** What became of one question. Places in the text are word numbers, so it never quotes the text. */
export const AnsweredDecisionQuestion = Schema.Struct({
  id: QuestionId,
  /** The chosen answer, in the words of the person who wrote the question. */
  answer: Schema.optionalKey(TrimmedNonEmptyString),
  /** For a question about places: the numbers of the chosen words, counted from 1. */
  words: Schema.optionalKey(Schema.Array(NonNegativeInt)),
  /** Absent when no answer arrived. */
  certainty: Schema.optionalKey(Certainty),
  /** `used` did what the answer says, `confirm` waits for the person, `skipped` changed nothing. */
  outcome: Schema.Literals(["used", "confirm", "skipped"]),
  latencyMs: NonNegativeInt,
});
export type AnsweredDecisionQuestion = typeof AnsweredDecisionQuestion.Type;

import * as Schema from "effect/Schema";
import {
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

export const UserQuestionStatus = Schema.Literals(["open", "partial", "answered", "dismissed"]);
export type UserQuestionStatus = typeof UserQuestionStatus.Type;

export const UserQuestionSource = Schema.Literals(["magicComposer", "turnEnd", "backfill"]);
export type UserQuestionSource = typeof UserQuestionSource.Type;

export const UserQuestion = Schema.Struct({
  id: TrimmedNonEmptyString,
  threadId: ThreadId,
  projectId: Schema.NullOr(ProjectId),
  threadTitle: Schema.String,
  messageId: MessageId,
  runId: Schema.NullOr(RunId),
  shortQuestion: TrimmedNonEmptyString,
  originalText: Schema.String,
  shortAnswer: Schema.String,
  topic: Schema.String,
  status: UserQuestionStatus,
  source: UserQuestionSource,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  answeredAt: Schema.NullOr(IsoDateTime),
});
export type UserQuestion = typeof UserQuestion.Type;

export const UserQuestionsListInput = Schema.Struct({
  status: Schema.optionalKey(UserQuestionStatus),
  topic: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(ThreadId),
  query: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
  offset: Schema.optionalKey(NonNegativeInt),
});
export type UserQuestionsListInput = typeof UserQuestionsListInput.Type;

export const UserQuestionsCounts = Schema.Struct({
  total: NonNegativeInt,
  open: NonNegativeInt,
  partial: NonNegativeInt,
  answered: NonNegativeInt,
  dismissed: NonNegativeInt,
});
export type UserQuestionsCounts = typeof UserQuestionsCounts.Type;

export const UserQuestionsListResult = Schema.Struct({
  items: Schema.Array(UserQuestion),
  total: NonNegativeInt,
  counts: UserQuestionsCounts,
});
export type UserQuestionsListResult = typeof UserQuestionsListResult.Type;

export const UserQuestionUpdateInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  status: Schema.optionalKey(UserQuestionStatus),
  shortQuestion: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(400))),
  shortAnswer: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2_000))),
  topic: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(120))),
});
export type UserQuestionUpdateInput = typeof UserQuestionUpdateInput.Type;

export const UserQuestionsBackfillInput = Schema.Struct({
  limitThreads: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2_000 })),
  ),
});
export type UserQuestionsBackfillInput = typeof UserQuestionsBackfillInput.Type;

export const UserQuestionsBackfillResult = Schema.Struct({
  scannedThreads: NonNegativeInt,
  scannedMessages: NonNegativeInt,
  inserted: NonNegativeInt,
  skippedExisting: NonNegativeInt,
});
export type UserQuestionsBackfillResult = typeof UserQuestionsBackfillResult.Type;

export class UserQuestionsError extends Schema.TaggedError<UserQuestionsError>()(
  "UserQuestionsError",
  {
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

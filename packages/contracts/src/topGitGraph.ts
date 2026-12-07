import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { PullRequestState } from "./pullRequest.ts";

export const TopGitApprovalKindSchema = Schema.Literals([
  "technical",
  "product-decision",
  "release",
]);
export type TopGitApprovalKindSchema = typeof TopGitApprovalKindSchema.Type;

export const ThreadGraphEdgeKind = Schema.Literals([
  "related_to",
  "split_from",
  "feeds_spec",
  "blocks",
  "supersedes",
]);
export type ThreadGraphEdgeKind = typeof ThreadGraphEdgeKind.Type;

export const ThreadGraphEdgeLayer = Schema.Literals(["semantic", "subagents", "git"]);
export type ThreadGraphEdgeLayer = typeof ThreadGraphEdgeLayer.Type;

export const TopGitThreadNode = Schema.Struct({
  id: ThreadId,
  projectId: ProjectId,
  projectTitle: Schema.String,
  title: Schema.String,
  summary: Schema.NullOr(Schema.String),
  status: Schema.String,
  model: Schema.NullOr(Schema.String),
  tags: Schema.Array(Schema.String),
  archived: Schema.Boolean,
  parentThreadId: Schema.NullOr(ThreadId),
  branch: Schema.NullOr(Schema.String),
  worktreePath: Schema.NullOr(Schema.String),
  baseRef: Schema.NullOr(Schema.String),
  commitSha: Schema.NullOr(Schema.String),
  prUrl: Schema.NullOr(Schema.String),
  taskIds: Schema.Array(Schema.String),
  touchedPaths: Schema.Array(Schema.String),
  updatedAt: IsoDateTime,
});
export type TopGitThreadNode = typeof TopGitThreadNode.Type;

export const TopGitGraphTaskNode = Schema.Struct({
  id: TrimmedNonEmptyString,
  number: PositiveInt,
  title: TrimmedNonEmptyString,
  conciseTitle: Schema.optional(TrimmedNonEmptyString),
  projectLabel: TrimmedNonEmptyString,
  kind: TopGitApprovalKindSchema,
  state: PullRequestState,
  branch: TrimmedNonEmptyString,
  baseBranch: TrimmedNonEmptyString,
  decisionId: Schema.optional(TrimmedNonEmptyString),
  sourceThreadId: Schema.NullOr(ThreadId),
  executingThreadIds: Schema.Array(ThreadId),
  touchedPaths: Schema.Array(Schema.String),
  updatedAt: IsoDateTime,
});
export type TopGitGraphTaskNode = typeof TopGitGraphTaskNode.Type;

export const TopGitThreadEdge = Schema.Struct({
  id: TrimmedNonEmptyString,
  sourceThreadId: ThreadId,
  targetThreadId: ThreadId,
  kind: ThreadGraphEdgeKind,
  layer: ThreadGraphEdgeLayer,
  reason: Schema.NullOr(Schema.String),
  decisionId: Schema.optional(TrimmedNonEmptyString),
  confidence: Schema.optional(Schema.Finite),
  explicit: Schema.Boolean,
  createdAt: IsoDateTime,
});
export type TopGitThreadEdge = typeof TopGitThreadEdge.Type;

export const TopGitHiddenLinkSuggestion = Schema.Struct({
  sourceThreadId: ThreadId,
  targetThreadId: ThreadId,
  suggestedKind: ThreadGraphEdgeKind,
  reason: TrimmedNonEmptyString,
  score: Schema.Finite,
  sharedPaths: Schema.Array(Schema.String),
});
export type TopGitHiddenLinkSuggestion = typeof TopGitHiddenLinkSuggestion.Type;

export const TopGitGraphSnapshot = Schema.Struct({
  nodes: Schema.Array(TopGitThreadNode),
  tasks: Schema.Array(TopGitGraphTaskNode),
  edges: Schema.Array(TopGitThreadEdge),
  suggestions: Schema.Array(TopGitHiddenLinkSuggestion),
  generatedAt: IsoDateTime,
});
export type TopGitGraphSnapshot = typeof TopGitGraphSnapshot.Type;

export const TopGitGraphInput = Schema.Struct({
  projectId: Schema.optional(ProjectId),
  includeArchived: Schema.optional(Schema.Boolean),
});
export type TopGitGraphInput = typeof TopGitGraphInput.Type;

export const TopGitLinkThreadsInput = Schema.Struct({
  sourceThreadId: ThreadId,
  targetThreadId: ThreadId,
  kind: ThreadGraphEdgeKind,
  reason: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(500))),
  decisionId: Schema.optional(TrimmedNonEmptyString),
});
export type TopGitLinkThreadsInput = typeof TopGitLinkThreadsInput.Type;

export const TopGitUnlinkThreadsInput = Schema.Struct({
  edgeId: TrimmedNonEmptyString,
});
export type TopGitUnlinkThreadsInput = typeof TopGitUnlinkThreadsInput.Type;

export class TopGitGraphOperationError extends Schema.TaggedError<TopGitGraphOperationError>()(
  "TopGitGraphOperationError",
  {
    message: Schema.String,
  },
) {}

export const TopGitIntakePreviewPhase = Schema.Literals([
  "triaging",
  "awaiting-confirm",
  "routing",
  "done",
  "dismissed",
]);
export type TopGitIntakePreviewPhase = typeof TopGitIntakePreviewPhase.Type;

export const TopGitIntakePreviewQuestion = Schema.Struct({
  id: TrimmedNonEmptyString,
  question: TrimmedNonEmptyString,
  answer: Schema.NullOr(Schema.String),
  confidence: Schema.optional(Schema.Finite),
});
export type TopGitIntakePreviewQuestion = typeof TopGitIntakePreviewQuestion.Type;

export const TopGitIntakeSplitTopic = Schema.Struct({
  id: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  conciseTitle: Schema.optional(TrimmedNonEmptyString),
  excerpt: TrimmedNonEmptyString,
  kind: TopGitApprovalKindSchema,
  targetAction: Schema.Literals(["stay", "new-thread", "attach-task"]),
  targetTaskId: Schema.optional(TrimmedNonEmptyString),
  targetThreadId: Schema.optional(ThreadId),
  confidence: Schema.Finite,
});
export type TopGitIntakeSplitTopic = typeof TopGitIntakeSplitTopic.Type;

export const TopGitIntakePreviewEvent = Schema.Struct({
  previewId: TrimmedNonEmptyString,
  threadId: ThreadId,
  sourceEventId: TrimmedNonEmptyString,
  phase: TopGitIntakePreviewPhase,
  decisionId: Schema.optional(TrimmedNonEmptyString),
  confidence: Schema.optional(Schema.Finite),
  requiresConfirm: Schema.Boolean,
  questions: Schema.Array(TopGitIntakePreviewQuestion),
  topics: Schema.Array(TopGitIntakeSplitTopic),
  summary: Schema.NullOr(Schema.String),
  updatedAt: IsoDateTime,
});
export type TopGitIntakePreviewEvent = typeof TopGitIntakePreviewEvent.Type;

export const TopGitConfirmSplitAction = Schema.Literals(["confirm", "keep-in-thread", "dismiss"]);
export type TopGitConfirmSplitAction = typeof TopGitConfirmSplitAction.Type;

export const TopGitConfirmSplitInput = Schema.Struct({
  previewId: TrimmedNonEmptyString,
  threadId: ThreadId,
  action: TopGitConfirmSplitAction,
  selectedTopicIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
});
export type TopGitConfirmSplitInput = typeof TopGitConfirmSplitInput.Type;

export const TopGitConfirmSplitResult = Schema.Struct({
  previewId: TrimmedNonEmptyString,
  action: TopGitConfirmSplitAction,
  createdThreadIds: Schema.Array(ThreadId),
  createdTaskIds: Schema.Array(TrimmedNonEmptyString),
  createdEdgeIds: Schema.Array(TrimmedNonEmptyString),
});
export type TopGitConfirmSplitResult = typeof TopGitConfirmSplitResult.Type;

export const TopGitSubscribeIntakePreviewInput = Schema.Struct({
  threadId: Schema.optional(ThreadId),
});
export type TopGitSubscribeIntakePreviewInput = typeof TopGitSubscribeIntakePreviewInput.Type;

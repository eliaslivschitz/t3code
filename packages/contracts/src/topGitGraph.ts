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

export const TopGitIntakeHistoryStatus = Schema.Literals([
  "pending-retry",
  "awaiting-confirm",
  "done",
]);
export type TopGitIntakeHistoryStatus = typeof TopGitIntakeHistoryStatus.Type;

export const TopGitIntakeHistoryAction = Schema.Literals([
  "split",
  "created",
  "attached",
  "chat-only",
  "awaiting-confirm",
  "deferred",
  "dismissed",
  "kept-in-thread",
  "ignored",
]);
export type TopGitIntakeHistoryAction = typeof TopGitIntakeHistoryAction.Type;

export const TopGitIntakeHistoryEntry = Schema.Struct({
  sourceEventId: TrimmedNonEmptyString,
  status: TopGitIntakeHistoryStatus,
  action: TopGitIntakeHistoryAction,
  origin: Schema.Literals(["thread-message", "external-task", "user-feedback"]),
  projectLabel: Schema.String,
  sourceThreadId: Schema.NullOr(ThreadId),
  promptText: Schema.String,
  decisionId: Schema.optional(TrimmedNonEmptyString),
  engine: Schema.optional(Schema.Literals(["jev", "gemini"])),
  model: Schema.optional(Schema.String),
  latencyMs: Schema.optional(Schema.Finite),
  confidence: Schema.optional(Schema.Finite),
  questions: Schema.Array(TopGitIntakePreviewQuestion),
  topics: Schema.Array(TopGitIntakeSplitTopic),
  createdThreadIds: Schema.Array(ThreadId),
  createdTaskIds: Schema.Array(TrimmedNonEmptyString),
  attachedTaskId: Schema.optional(TrimmedNonEmptyString),
  lastError: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type TopGitIntakeHistoryEntry = typeof TopGitIntakeHistoryEntry.Type;

export const TopGitIntakeHistoryInput = Schema.Struct({
  threadId: Schema.optional(ThreadId),
  action: Schema.optional(TopGitIntakeHistoryAction),
  query: Schema.optional(Schema.String),
  limit: Schema.optional(PositiveInt),
});
export type TopGitIntakeHistoryInput = typeof TopGitIntakeHistoryInput.Type;

export const TopGitIntakeHistoryStatusSummary = Schema.Struct({
  topGitConfigured: Schema.Boolean,
  enabled: Schema.Boolean,
  hasJevKey: Schema.Boolean,
  hasGeminiKey: Schema.Boolean,
  pendingRetryCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  awaitingConfirmCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  totalCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type TopGitIntakeHistoryStatusSummary = typeof TopGitIntakeHistoryStatusSummary.Type;

export const TopGitIntakeHistoryResult = Schema.Struct({
  status: TopGitIntakeHistoryStatusSummary,
  entries: Schema.Array(TopGitIntakeHistoryEntry),
});
export type TopGitIntakeHistoryResult = typeof TopGitIntakeHistoryResult.Type;

export const TopGitDryRunIntakeInput = Schema.Struct({
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(20_000)),
  projectLabel: Schema.optional(Schema.String),
});
export type TopGitDryRunIntakeInput = typeof TopGitDryRunIntakeInput.Type;

export const TopGitDryRunIntakeResult = Schema.Struct({
  engine: Schema.Literals(["jev", "gemini"]),
  model: Schema.String,
  latencyMs: Schema.Finite,
  predictedAction: Schema.Literals([
    "split",
    "awaiting-confirm",
    "created",
    "attached",
    "chat-only",
  ]),
  kind: TopGitApprovalKindSchema,
  confidence: Schema.Finite,
  attachedTaskId: Schema.optional(TrimmedNonEmptyString),
  questions: Schema.Array(TopGitIntakePreviewQuestion),
  topics: Schema.Array(TopGitIntakeSplitTopic),
});
export type TopGitDryRunIntakeResult = typeof TopGitDryRunIntakeResult.Type;

export const TopGitClearIntakeHistoryInput = Schema.Struct({});
export type TopGitClearIntakeHistoryInput = typeof TopGitClearIntakeHistoryInput.Type;

export const TopGitClearIntakeHistoryResult = Schema.Struct({
  cleared: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type TopGitClearIntakeHistoryResult = typeof TopGitClearIntakeHistoryResult.Type;

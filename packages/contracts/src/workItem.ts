import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  ForwardCompatibleArray,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  WorkItemId,
} from "./baseSchemas.ts";
import { OrchestrationV2Actor, OrchestrationV2CreationSource } from "./orchestrationV2.ts";

export const WORK_ITEM_TITLE_MAX_LENGTH = 240;
export const WORK_ITEM_NOTES_MAX_LENGTH = 32_768;

const WORK_ITEM_TITLE_DISALLOWED_CONTROLS = /[\u2028\u2029\u202A-\u202E\u2066-\u2069]/;
const WORK_ITEM_TITLE_INVISIBLE_OR_COMBINING =
  /[\u00AD\u115F\u1160\u180E\u200B-\u200F\u2060-\u2065\u2800\u3164\uFEFF\p{M}]/gu;

function hasAsciiControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export const WorkItemTitle = TrimmedNonEmptyString.check(
  Schema.isMaxLength(WORK_ITEM_TITLE_MAX_LENGTH),
  Schema.makeFilter(
    (value: string) =>
      !hasAsciiControlChar(value) &&
      !WORK_ITEM_TITLE_DISALLOWED_CONTROLS.test(value) &&
      value.replace(WORK_ITEM_TITLE_INVISIBLE_OR_COMBINING, "").trim().length > 0,
    { expected: "a visible single-line title without control or bidi override characters" },
  ),
);
export type WorkItemTitle = typeof WorkItemTitle.Type;

export const WorkItemNotes = Schema.String.check(Schema.isMaxLength(WORK_ITEM_NOTES_MAX_LENGTH));
export type WorkItemNotes = typeof WorkItemNotes.Type;

export const WorkItemStatus = Schema.Literals(["todo", "in_progress", "done", "canceled"]);
export type WorkItemStatus = typeof WorkItemStatus.Type;

export const WorkItemRevision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
export type WorkItemRevision = typeof WorkItemRevision.Type;

export const WorkItemClientCreationSource = Schema.Literals(["web", "mobile"]);
export type WorkItemClientCreationSource = typeof WorkItemClientCreationSource.Type;

export const WorkItemHome = Schema.Union([
  Schema.TaggedStruct("environment", {}),
  Schema.TaggedStruct("project", { projectId: ProjectId }),
  Schema.TaggedStruct("thread", { threadId: ThreadId }),
]);
export type WorkItemHome = typeof WorkItemHome.Type;

export const WorkItemOrigin = Schema.Struct({
  createdBy: OrchestrationV2Actor,
  creationSource: OrchestrationV2CreationSource,
  threadId: Schema.NullOr(ThreadId),
});
export type WorkItemOrigin = typeof WorkItemOrigin.Type;

export const WorkItemChildrenCount = Schema.Struct({
  total: NonNegativeInt,
  closed: NonNegativeInt,
});
export type WorkItemChildrenCount = typeof WorkItemChildrenCount.Type;

export const WORK_ITEM_CLAIM_MAX_LENGTH = 4_000;

/** Outcome of a clean-context Decision Engine check of an agent's "I finished this task" claim. */
export const WorkItemVerificationVerdict = Schema.Literals(["accepted", "rejected", "needs_owner"]);
export type WorkItemVerificationVerdict = typeof WorkItemVerificationVerdict.Type;

export const WorkItemVerificationGap = Schema.Literals(["partial", "no_evidence", "unrelated"]);
export type WorkItemVerificationGap = typeof WorkItemVerificationGap.Type;

export const WorkItemReview = Schema.Struct({
  verdict: WorkItemVerificationVerdict,
  gap: Schema.NullOr(WorkItemVerificationGap),
  at: IsoDateTime,
});
export type WorkItemReview = typeof WorkItemReview.Type;

export const WorkItemVerification = Schema.Struct({
  id: TrimmedNonEmptyString,
  verdict: WorkItemVerificationVerdict,
  gap: Schema.NullOr(WorkItemVerificationGap),
  claim: Schema.String.check(Schema.isMaxLength(WORK_ITEM_CLAIM_MAX_LENGTH)),
  probability: Schema.NullOr(Schema.Number),
  engine: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(ThreadId),
  createdAt: IsoDateTime,
});
export type WorkItemVerification = typeof WorkItemVerification.Type;

export const WorkItemSummary = Schema.Struct({
  id: WorkItemId,
  title: WorkItemTitle,
  status: WorkItemStatus,
  home: WorkItemHome,
  /** Derived from the home project or thread's owning non-Scratch project; never stored on thread-homed rows. */
  resolvedProjectId: Schema.NullOr(ProjectId),
  parentId: Schema.NullOr(WorkItemId),
  sortKey: TrimmedNonEmptyString,
  origin: WorkItemOrigin,
  children: WorkItemChildrenCount,
  revision: WorkItemRevision,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  completedAt: Schema.NullOr(IsoDateTime),
  // Defaults keep newer clients decoding feeds from servers that predate these fields.
  /** Thread currently working on this task; set on entering in_progress from a thread, cleared on leaving it. */
  activeThreadId: Schema.NullOr(ThreadId).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  /** Latest completion verification; `needs_owner` while in_progress means "awaiting your confirmation". */
  review: Schema.NullOr(WorkItemReview).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
});
export type WorkItemSummary = typeof WorkItemSummary.Type;

export const WorkItemDetail = Schema.Struct({
  ...WorkItemSummary.fields,
  notes: WorkItemNotes,
  /** Newest first, capped by the server. */
  verifications: Schema.Array(WorkItemVerification).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
});
export type WorkItemDetail = typeof WorkItemDetail.Type;

export const WorkItemSubscribeScope = Schema.Union([
  Schema.TaggedStruct("all", {}),
  Schema.TaggedStruct("thread", { threadId: ThreadId }),
]);
export type WorkItemSubscribeScope = typeof WorkItemSubscribeScope.Type;

export function matchesWorkItemScope(
  item: Pick<WorkItemSummary, "home" | "origin">,
  scope: WorkItemSubscribeScope,
): boolean {
  if (scope._tag === "all") return true;
  return (
    (item.home._tag === "thread" && item.home.threadId === scope.threadId) ||
    item.origin.threadId === scope.threadId
  );
}

export const WorkItemSubscribeInput = Schema.Struct({
  scope: WorkItemSubscribeScope,
  /** Optional opaque resume cursor from a prior feed event; when from this server boot and still buffered, the server sends only missed deltas. */
  afterCursor: Schema.optional(TrimmedNonEmptyString),
});
export type WorkItemSubscribeInput = typeof WorkItemSubscribeInput.Type;

export const WorkItemFeedEvent = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    items: ForwardCompatibleArray(WorkItemSummary),
    /** True when the row or byte snapshot cap omitted items; in-scope ancestors of selected open items are still included. */
    truncated: Schema.optional(Schema.Boolean),
    totalCount: Schema.optional(NonNegativeInt),
    cursor: Schema.optional(TrimmedNonEmptyString),
  }),
  Schema.TaggedStruct("upsert", {
    items: ForwardCompatibleArray(WorkItemSummary),
    cursor: Schema.optional(TrimmedNonEmptyString),
  }),
  Schema.TaggedStruct("remove", {
    ids: Schema.Array(WorkItemId),
    cursor: Schema.optional(TrimmedNonEmptyString),
  }),
]);
export type WorkItemFeedEvent = typeof WorkItemFeedEvent.Type;

export const WorkItemPlacement = Schema.Union([
  Schema.TaggedStruct("start", {}),
  Schema.TaggedStruct("end", {}),
  Schema.TaggedStruct("between", {
    prevId: Schema.NullOr(WorkItemId),
    nextId: Schema.NullOr(WorkItemId),
  }),
]);
export type WorkItemPlacement = typeof WorkItemPlacement.Type;

export const WorkItemGetInput = Schema.Struct({
  id: WorkItemId,
});
export type WorkItemGetInput = typeof WorkItemGetInput.Type;

export const WorkItemGetResult = Schema.Struct({
  item: WorkItemDetail,
});
export type WorkItemGetResult = typeof WorkItemGetResult.Type;

export const WorkItemCreateInput = Schema.Struct({
  /** Client-generated ID makes retries idempotent across dropped WebSocket acks. */
  id: Schema.optional(WorkItemId),
  title: WorkItemTitle,
  notes: Schema.optional(WorkItemNotes),
  status: Schema.optional(WorkItemStatus),
  home: Schema.optional(WorkItemHome),
  parentId: Schema.optional(Schema.NullOr(WorkItemId)),
  placement: Schema.optional(WorkItemPlacement),
  /** Client surface hint only; the server always stamps `origin.createdBy` and `origin.threadId`. */
  creationSource: Schema.optional(WorkItemClientCreationSource),
});
export type WorkItemCreateInput = typeof WorkItemCreateInput.Type;

export const WorkItemUpdateInput = Schema.Struct({
  id: WorkItemId,
  title: Schema.optional(WorkItemTitle),
  notes: Schema.optional(WorkItemNotes),
  status: Schema.optional(WorkItemStatus),
  home: Schema.optional(WorkItemHome),
  parentId: Schema.optional(Schema.NullOr(WorkItemId)),
  placement: Schema.optional(WorkItemPlacement),
  expectedRevision: Schema.optional(WorkItemRevision),
});
export type WorkItemUpdateInput = typeof WorkItemUpdateInput.Type;

export const WorkItemMutationResult = Schema.Struct({
  item: WorkItemDetail,
});
export type WorkItemMutationResult = typeof WorkItemMutationResult.Type;

export const WorkItemDeleteInput = Schema.Struct({
  id: WorkItemId,
});
export type WorkItemDeleteInput = typeof WorkItemDeleteInput.Type;

export const WorkItemDeleteResult = Schema.Struct({
  removedIds: Schema.Array(WorkItemId),
  /** Deleted items ordered parents-before-children. Server Undo (`workItems.restore`) lasts until server restart (for short Undo toasts, not a persistent trash view). */
  removedItems: Schema.Array(WorkItemDetail),
});
export type WorkItemDeleteResult = typeof WorkItemDeleteResult.Type;

export const WorkItemRestoreInput = Schema.Struct({
  id: WorkItemId,
});
export type WorkItemRestoreInput = typeof WorkItemRestoreInput.Type;

export const WorkItemRestoreResult = Schema.Struct({
  items: Schema.Array(WorkItemDetail),
});
export type WorkItemRestoreResult = typeof WorkItemRestoreResult.Type;

export class WorkItemNotFoundError extends Schema.TaggedError<WorkItemNotFoundError>()(
  "WorkItemNotFoundError",
  {
    id: WorkItemId,
  },
) {
  override get message(): string {
    return "Task not found.";
  }
}

export class WorkItemParentCycleError extends Schema.TaggedError<WorkItemParentCycleError>()(
  "WorkItemParentCycleError",
  {
    id: WorkItemId,
    parentId: WorkItemId,
  },
) {
  override get message(): string {
    return this.id === this.parentId
      ? "A task can't be its own parent."
      : "A task can't be moved under its own subtask.";
  }
}

export class WorkItemHomeError extends Schema.TaggedError<WorkItemHomeError>()(
  "WorkItemHomeError",
  {
    reason: Schema.Literals([
      "project_not_found",
      "scratch_project_not_allowed",
      "thread_not_found",
    ]),
    projectId: Schema.optional(ProjectId),
    threadId: Schema.optional(ThreadId),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "project_not_found":
        return this.projectId === undefined
          ? "The target project was not found."
          : `Project ${this.projectId} was not found.`;
      case "scratch_project_not_allowed":
        return "Tasks can't be saved in No project (Scratch); use General or a thread instead.";
      case "thread_not_found":
        return this.threadId === undefined
          ? "The target thread was not found."
          : `Thread ${this.threadId} was not found.`;
    }
  }
}

export class WorkItemRevisionConflictError extends Schema.TaggedError<WorkItemRevisionConflictError>()(
  "WorkItemRevisionConflictError",
  {
    id: WorkItemId,
    expectedRevision: WorkItemRevision,
    actualRevision: WorkItemRevision,
  },
) {
  override get message(): string {
    return "This task changed since you read it. Read it again, then retry.";
  }
}

export class WorkItemIdConflictError extends Schema.TaggedError<WorkItemIdConflictError>()(
  "WorkItemIdConflictError",
  {
    id: WorkItemId,
  },
) {
  override get message(): string {
    return "A different task already uses this id.";
  }
}

export class WorkItemOperationError extends Schema.TaggedError<WorkItemOperationError>()(
  "WorkItemOperationError",
  {
    operation: Schema.Literals([
      "create",
      "get",
      "list",
      "update",
      "delete",
      "restore",
      "subscribe",
      "detach-thread",
      "detach-project",
      "touch-threads",
    ]),
    id: Schema.optional(WorkItemId),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Task action '${this.operation}' failed.`;
  }
}

export const WorkItemError = Schema.Union([
  WorkItemNotFoundError,
  WorkItemParentCycleError,
  WorkItemHomeError,
  WorkItemRevisionConflictError,
  WorkItemIdConflictError,
  WorkItemOperationError,
]);
export type WorkItemError = typeof WorkItemError.Type;

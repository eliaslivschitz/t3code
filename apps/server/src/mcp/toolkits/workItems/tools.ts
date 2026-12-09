import {
  NonNegativeInt,
  OrchestratorMcpFailure,
  ProjectId,
  ThreadId,
  WORK_ITEM_CLAIM_MAX_LENGTH,
  WORK_ITEM_TITLE_MAX_LENGTH,
  WorkItemChildrenCount,
  WorkItemDetail,
  WorkItemHome,
  WorkItemId,
  WorkItemNotes,
  WorkItemRevision,
  WorkItemStatus,
  WorkItemTitle,
  WorkItemVerificationGap,
  WorkItemVerificationVerdict,
} from "@t3tools/contracts";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Schema from "effect/Schema";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as WorkItemService from "../../../workItems/WorkItemService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolExposure from "../../McpToolExposure.ts";

export const WORK_ITEM_READ_ACTIONS = ["list", "read"] as const;

const McpWorkItemHomeInput = Schema.Union([
  Schema.TaggedStruct("environment", {}),
  Schema.TaggedStruct("project", { projectId: ProjectId }),
  Schema.TaggedStruct("thread", { threadId: Schema.optional(ThreadId) }),
]).annotate({
  description:
    "Where the task lives: environment, project (with projectId), or thread (threadId defaults to this thread).",
});

const McpWorkItemScopeInput = Schema.Union([
  Schema.TaggedStruct("all", {}),
  Schema.TaggedStruct("thread", { threadId: Schema.optional(ThreadId) }),
]).annotate({
  description:
    "List scope: all tasks, or thread (tasks owned by or created from a thread; threadId defaults to this thread).",
});

const McpWorkItemParentIdInput = Schema.Union([
  WorkItemId,
  Schema.Literal(""),
  Schema.Null,
]).annotate({
  description: 'Parent task id. Pass null or "" on update to move a subtask to the top level.',
});

// Plain string checks advertise minLength/maxLength/description in JSON Schema; handlers decode
// through WorkItemTitle/WorkItemId/ProjectId to enforce full Unicode/trimming rules.
const McpWorkItemIdInput = Schema.String.check(Schema.isMinLength(1)).annotate({
  description: "Task id for read or update.",
});
const McpWorkItemTitleInput = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(WORK_ITEM_TITLE_MAX_LENGTH),
).annotate({
  description: "Single-line task title (max 240 chars).",
});
const McpWorkItemSummaryInput = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(WORK_ITEM_CLAIM_MAX_LENGTH),
).annotate({
  description: "For submit: what you did and how you verified it.",
});
const McpProjectIdInput = Schema.String.check(Schema.isMinLength(1)).annotate({
  description: "Filter list to tasks in a project and its threads.",
});

const McpWorkItemListItem = Schema.Struct({
  id: WorkItemId,
  title: WorkItemTitle,
  status: WorkItemStatus,
  home: WorkItemHome,
  homeLabel: Schema.String,
  parentId: Schema.NullOr(WorkItemId),
  position: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  children: WorkItemChildrenCount,
});

const McpWorkItemMutationItem = Schema.Struct({
  id: WorkItemId,
  title: WorkItemTitle,
  status: WorkItemStatus,
  home: WorkItemHome,
  homeLabel: Schema.String,
  parentId: Schema.NullOr(WorkItemId),
  revision: WorkItemRevision,
  children: WorkItemChildrenCount,
});

const WorkItemsTool = Tool.make("t3_work_items", {
  description:
    "User tasks, to-dos, backlog, and follow-ups across T3 Code (not scheduled tasks or your per-turn coding plan; use built-in todo/plan tools for that). Actions: list (optional scope/home/projectId/status/parentId/limit, default 25; home lists return manual depth-first order, pass parentId null for top-level only; parentId lists return manual child order; cross-list queries return recent open-first order; rows include homeLabel, 1-based sibling position, order/totalCount/truncated), read (by id, returns full metadata and notes), create (title required; defaults home to this thread unless home/parentId set; returns compact row, or an existing duplicate), update (id + title/notes/status/home/parentId/expectedRevision; moving home moves same-home subtasks; pass parentId null to un-nest; returns compact row; you cannot set status done), submit (finished a task: id + summary; a reviewer marks it done or returns verdict and gap so you can continue). No delete; set status to canceled.",
  parameters: Schema.Struct({
    action: Schema.Literals([...WORK_ITEM_READ_ACTIONS, "create", "update", "submit"]),
    id: Schema.optional(McpWorkItemIdInput),
    title: Schema.optional(McpWorkItemTitleInput),
    notes: Schema.optional(WorkItemNotes),
    status: Schema.optional(WorkItemStatus),
    home: Schema.optional(McpWorkItemHomeInput),
    parentId: Schema.optional(McpWorkItemParentIdInput),
    expectedRevision: Schema.optional(WorkItemRevision),
    summary: Schema.optional(McpWorkItemSummaryInput),
    scope: Schema.optional(McpWorkItemScopeInput),
    projectId: Schema.optional(McpProjectIdInput),
    limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  }),
  success: Schema.Struct({
    item: Schema.optional(Schema.Union([WorkItemDetail, McpWorkItemMutationItem])),
    items: Schema.optional(Schema.Array(McpWorkItemListItem)),
    totalCount: Schema.optional(NonNegativeInt),
    truncated: Schema.optional(Schema.Boolean),
    order: Schema.optional(Schema.Literals(["manual", "recent"])),
    verdict: Schema.optional(WorkItemVerificationVerdict),
    gap: Schema.optional(Schema.NullOr(WorkItemVerificationGap)),
    created: Schema.optional(Schema.Boolean),
    duplicateOf: Schema.optional(WorkItemId),
    next: Schema.optional(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    WorkItemService.WorkItemService,
    // Required by McpToolAccess.writes(...) to enforce thread write capability at runtime.
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Tasks")
  .annotate(Tool.OpenWorld, false)
  .annotate(McpToolExposure.SearchKeywords, [
    "task",
    "tasks",
    "todo",
    "to-do",
    "todos",
    "backlog",
    "checklist",
    "track",
    "followup",
    "follow-up",
    "followups",
    "follow up",
    "follow ups",
    "to do",
    "need to do",
    "track this",
    "task done",
    "mark done",
    "task list",
    "todo list",
    "to-do list",
    "my list",
  ])
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromSubagents);

export const WorkItemsToolkit = Toolkit.make(WorkItemsTool);

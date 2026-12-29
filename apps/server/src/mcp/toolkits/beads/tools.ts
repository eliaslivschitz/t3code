import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as BeadBranchStatus from "../../../beads/BeadBranchStatus.ts";
import * as BeadsService from "../../../beads/BeadsService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  success: Schema.Unknown,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    BeadsService.BeadsService,
  ],
};

const Id = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200));
const Text = (max: number) => Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(max));
const Priority = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4 }));
const Limit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }));
const Labels = Schema.Array(Text(100));

/** Which beads a read covers. The database is the project's own. */
const BeadsScope = Schema.Literals(["project", "thread"]).annotate({
  description:
    "project (default): every bead in this project's database; thread: made in this thread.",
});

const BeadsReadyTool = Tool.make("beads_ready", {
  ...shared,
  description:
    "List Beads issues in this thread's project database ready to work on (open, nothing blocking), highest priority first.",
  parameters: Schema.Struct({
    scope: Schema.optionalKey(BeadsScope),
    limit: Schema.optionalKey(Limit),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileBeadsOff);

const BeadsListTool = Tool.make("beads_list", {
  ...shared,
  description:
    "List Beads issues in this thread's project database. Without status, closed ones are left out; pass status to choose (open, in_progress, blocked, deferred, closed).",
  parameters: Schema.Struct({
    scope: Schema.optionalKey(BeadsScope),
    status: Schema.optionalKey(Schema.Array(Text(40))),
    query: Schema.optionalKey(Text(200).annotate({ description: "Text search." })),
    assignee: Schema.optionalKey(Text(200)),
    limit: Schema.optionalKey(Limit),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileBeadsOff);

const BeadsShowTool = Tool.make("beads_show", {
  ...shared,
  description: "Show one Beads issue with its dependencies, dependents, and comments.",
  parameters: Schema.Struct({ id: Id }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileBeadsOff);

const BeadsCreateTool = Tool.make("beads_create", {
  ...shared,
  description:
    "Create a Beads issue in this thread's project database. Only when the user or your task asks to track work.",
  parameters: Schema.Struct({
    title: Text(500),
    description: Schema.optionalKey(Text(20_000)),
    type: Schema.optionalKey(
      Text(40).annotate({ description: "task (default), bug, feature, epic, chore, decision." }),
    ),
    priority: Schema.optionalKey(Priority.annotate({ description: "0 highest, 2 default." })),
    labels: Schema.optionalKey(Labels),
    parentId: Schema.optionalKey(Id),
    dependsOn: Schema.optionalKey(
      Schema.Array(Id).annotate({ description: "Issues that block this one." }),
    ),
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileBeadsOff);

const BeadsClaimTool = Tool.make("beads_claim", {
  ...shared,
  dependencies: [
    ...shared.dependencies,
    BeadBranchStatus.BeadBranchStatus,
    ServerSettings.ServerSettingsService,
  ],
  description:
    "Claim a Beads issue for this thread: assigns it and marks it in_progress. Claiming from a branch thread links the issue to that branch.",
  parameters: Schema.Struct({ id: Id }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileBeadsOff);

const BeadsUpdateTool = Tool.make("beads_update", {
  ...shared,
  description: "Update fields of a Beads issue. Use beads_close and beads_reopen for those moves.",
  parameters: Schema.Struct({
    id: Id,
    title: Schema.optionalKey(Text(500)),
    description: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(20_000))),
    appendNotes: Schema.optionalKey(Text(20_000)),
    status: Schema.optionalKey(Text(40)),
    priority: Schema.optionalKey(Priority),
    assignee: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
    addLabels: Schema.optionalKey(Labels),
    removeLabels: Schema.optionalKey(Labels),
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileBeadsOff);

const BeadsCloseTool = Tool.make("beads_close", {
  ...shared,
  description:
    "Close a Beads issue as done, with an optional reason. An issue labeled owner-closes is closed only by the owner: append a note saying what is done and what is still missing.",
  parameters: Schema.Struct({ id: Id, reason: Schema.optionalKey(Text(2_000)) }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileBeadsOff);

const BeadsReopenTool = Tool.make("beads_reopen", {
  ...shared,
  description: "Reopen a closed Beads issue.",
  parameters: Schema.Struct({ id: Id, reason: Schema.optionalKey(Text(2_000)) }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileBeadsOff);

const BeadsDepTool = Tool.make("beads_dep", {
  ...shared,
  description: "Add or remove a dependency: issueId depends on dependsOnId.",
  parameters: Schema.Struct({
    action: Schema.Literals(["add", "remove"]),
    issueId: Id,
    dependsOnId: Id,
    type: Schema.optionalKey(
      Text(40).annotate({
        description: "blocks (default), parent-child, related, discovered-from.",
      }),
    ),
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileBeadsOff);

const BeadsCommentTool = Tool.make("beads_comment", {
  ...shared,
  description: "Add a comment to a Beads issue.",
  parameters: Schema.Struct({ id: Id, text: Text(20_000) }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileBeadsOff);

/** Listed while Beads is off, or nothing could turn it on. */
const BeadsSetupTool = Tool.make("beads_setup", {
  ...shared,
  dependencies: [...shared.dependencies, ServerSettings.ServerSettingsService],
  description:
    "Set up Beads, the issue tracker for projects here. Use only when the user asks to set it up or turn it on or off. `status` reports and starts nothing; `enable`/`disable` switch it for every project. `init` creates this project's database: `bd init` adds a `.beads` folder to its repository and commits it, so only when the user asked for a database on this project.",
  parameters: Schema.Struct({
    action: Schema.Literals(["status", "enable", "disable", "init"]),
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const BeadsToolkit = Toolkit.make(
  BeadsSetupTool,
  BeadsReadyTool,
  BeadsListTool,
  BeadsShowTool,
  BeadsCreateTool,
  BeadsClaimTool,
  BeadsUpdateTool,
  BeadsCloseTool,
  BeadsReopenTool,
  BeadsDepTool,
  BeadsCommentTool,
);

import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as LifecycleHooks from "../../../lifecycleHooks/LifecycleHooks.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as AgentStudio from "../../../studio/AgentStudio.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolExposure from "../../McpToolExposure.ts";

const Text = Schema.optionalKey(TrimmedNonEmptyString);

const Step = Schema.Struct({
  do: Schema.Literals([
    "set",
    "add",
    "remove",
    "connect",
    "disconnect",
    "move",
    "preset",
    "create",
    "delete",
  ]),
  card: Text,
  values: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  type: Text,
  as: Text,
  from: Text,
  to: Text,
  after: Text,
  before: Text,
  title: Text,
});

const StudioTool = Tool.make("t3_studio", {
  description:
    "T3 Code's own pipelines, on the owner's Studio canvases: Magic Composer, hook rules and what happens in chats, scheduled tasks, memory, dictation, chat context, camera videos, project actions, Beads. list: features and canvases. read: one canvas; `cards` (ids or types) for every field and choice. edit: does `steps` in order and tells what would change; saves only with `save: true` and all steps again. Steps: set {card, values}; add {type, after and/or before (connects it there), values, as: a name for later steps}; remove {card}; connect, disconnect {from, to} as `card` or `card.port`; move {card, after or before}; preset {title}; create {title}, first, for a new canvas; delete, alone. The owner approves some saves. A hook on one thread: t3_hooks. A simple reminder: schedule_task.",
  parameters: Schema.Struct({
    action: Schema.Literals(["list", "read", "edit"]),
    feature: Text,
    canvas: Text,
    cards: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
    steps: Schema.optionalKey(Schema.Array(Step).check(Schema.isMaxLength(50))),
    save: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    AgentStudio.AgentStudio,
    LifecycleHooks.LifecycleHooks,
    ThreadCommandExecutor.ThreadCommandExecutor,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Studio canvases")
  .annotate(Tool.Destructive, true)
  .annotate(McpToolExposure.SearchKeywords, [
    "canvas",
    "pipeline",
    "automation",
    "hook",
    "reviewer",
    "step",
    "סטודיו",
    "קנבס",
    "צינור",
    "הוק",
    "סוקר",
    "כלל",
    "שלב",
    "משימה מתוזמנת",
    "כל בוקר",
    "זיכרון",
    "הכתבה",
  ]);

export type StudioInput = Tool.Parameters<typeof StudioTool>;
export const StudioToolkit = Toolkit.make(StudioTool);

import {
  LIFECYCLE_HOOK_MAX_NEXT_STEPS,
  LIFECYCLE_HOOK_MAX_PROMPT_LENGTH,
  LIFECYCLE_HOOK_MAX_REVIEWERS,
  LifecycleHookActionType,
  LifecycleHookFlow,
  LifecycleHookContinueOn,
  LifecycleHookDelivery,
  LifecycleHookRunOutcome,
  LifecycleHookScriptAction,
  LifecycleHookWorkflowAction,
  OrchestratorMcpFailure,
  OrchestratorMcpModelSelection,
  ProjectId,
  ProviderInteractionMode,
  RuntimeMode,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as LifecycleHooks from "../../../lifecycleHooks/LifecycleHooks.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

export const HOOK_READ_ACTIONS = ["list", "runs"] as const;
const HOOK_RUNS_MAX_LIMIT = 50;
export const HOOK_RUNS_DEFAULT_LIMIT = 20;

// What MCP can write: a thread-scope rule, with the model shape the other orchestrator tools take.
// The handler maps it onto the contract's rule.
const HookActionInput = {
  action: LifecycleHookActionType,
  script: Schema.optionalKey(LifecycleHookScriptAction),
  agents: Schema.optionalKey(
    Schema.Struct({
      prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(LIFECYCLE_HOOK_MAX_PROMPT_LENGTH)),
      reviewers: Schema.Array(
        Schema.Struct({ modelSelection: Schema.optionalKey(OrchestratorMcpModelSelection) }),
      ).check(Schema.isMinLength(1), Schema.isMaxLength(LIFECYCLE_HOOK_MAX_REVIEWERS)),
      interactionMode: Schema.optionalKey(ProviderInteractionMode),
      runtimeMode: Schema.optionalKey(RuntimeMode),
    }),
  ),
  workflow: Schema.optionalKey(LifecycleHookWorkflowAction),
};
const HookRuleInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
  threadId: ThreadId,
  outcomes: Schema.optionalKey(Schema.Array(LifecycleHookRunOutcome)),
  includeChildThreads: Schema.optionalKey(Schema.Boolean),
  ...HookActionInput,
  on: Schema.optionalKey(LifecycleHookFlow.fields.on),
  ...Struct.pick(LifecycleHookFlow.fields, ["when", "judge", "wakeMessage", "wakeOn"]),
  next: Schema.optionalKey(
    Schema.Array(Schema.Struct({ ...HookActionInput, after: LifecycleHookContinueOn })).check(
      Schema.isMaxLength(LIFECYCLE_HOOK_MAX_NEXT_STEPS),
    ),
  ),
  delivery: Schema.optionalKey(LifecycleHookDelivery),
});
export type HookRuleInput = typeof HookRuleInput.Type;

const HooksTool = Tool.make("t3_hooks", {
  description:
    "Lifecycle hooks: rules that run an action at a moment in a thread's life, by default when an agent finishes an answer. list: rules, optionally for a `threadId` or `projectId`. runs: recent hook runs, optionally for a `threadId`, up to `limit`. upsert: create or replace one `rule` on `rule.threadId`. toggle: set `enabled` on `ruleId`. delete: remove `ruleId`. cancel: stop the hook run `hookRunId`. Only thread-scope rules can be changed, and a rule on this thread can only be tightened. The owner changes anything else in Settings → Hooks.",
  parameters: Schema.Struct({
    action: Schema.Literals([...HOOK_READ_ACTIONS, "upsert", "toggle", "delete", "cancel"]),
    threadId: Schema.optionalKey(ThreadId),
    projectId: Schema.optionalKey(ProjectId),
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: HOOK_RUNS_MAX_LIMIT })),
    ),
    rule: Schema.optionalKey(HookRuleInput),
    ruleId: Schema.optionalKey(TrimmedNonEmptyString),
    enabled: Schema.optionalKey(Schema.Boolean),
    hookRunId: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    LifecycleHooks.LifecycleHooks,
    ServerSettings.ServerSettingsService,
    ProjectStore.ProjectStoreV2,
  ],
})
  .annotate(Tool.Title, "Lifecycle hooks")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromSubagents);

export const HooksToolkit = Toolkit.make(HooksTool);

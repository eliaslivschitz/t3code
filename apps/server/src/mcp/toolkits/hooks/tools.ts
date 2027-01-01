import { ProjectId, ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import {
  LIFECYCLE_HOOK_MAX_NEXT_STEPS,
  LIFECYCLE_HOOK_MAX_PROMPT_LENGTH,
  LIFECYCLE_HOOK_MAX_REVIEWERS,
  LifecycleHookActionType,
  LifecycleHookFlow,
  LifecycleHookContinueOn,
  LifecycleHookDecisionAction,
  LifecycleHookDelivery,
  LifecycleHookRunOutcome,
  LifecycleHookScriptAction,
  LifecycleHookSessionAction,
  LifecycleHookTextAction,
  LifecycleHookWorkflowAction,
} from "@t3tools/contracts/lifecycleHooks";
import {
  OrchestratorMcpFailure,
  OrchestratorMcpModelSelection,
} from "@t3tools/contracts/orchestratorMcp";
import { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as LifecycleHooks from "../../../lifecycleHooks/LifecycleHooks.ts";
import * as OwnerNotifications from "../../../lifecycleHooks/OwnerNotifications.ts";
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
  session: Schema.optionalKey(LifecycleHookSessionAction),
  text: Schema.optionalKey(
    Schema.Struct({
      ...LifecycleHookTextAction.fields,
      writer: Schema.optionalKey(
        Schema.Struct({ modelSelection: Schema.optionalKey(OrchestratorMcpModelSelection) }),
      ),
    }),
  ),
};
const HookRuleInput = Schema.Struct({
  decision: Schema.optionalKey(LifecycleHookDecisionAction),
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
    "Lifecycle hooks: rules that run an action at a moment in a thread's life, by default when an agent finishes an answer. list: rules, optionally for a `threadId` or `projectId`. runs: recent hook runs, optionally for a `threadId`, up to `limit`. upsert: create or replace one `rule` on `rule.threadId`. toggle: set `enabled` on `ruleId`. delete: remove `ruleId`. cancel: stop the hook run `hookRunId`. notify: tell the owner `title` and `text` now, on their phone and in T3 Code on this thread or `threadId`, without starting a turn; repeat the same `idempotencyKey` when retrying. Use it only when the owner asked to be told or has to act. The `decision` rule action lets the Decision Engine choose, after a completed answer, to continue, ask for a verified integration, notify the owner or do nothing; its rule takes only `decision`, with no `next`, `when`, `judge` or delivery. Two actions shape the thread's own turns. `session` starts a turn in a fresh session. `text` fills a template that may hold `{{message}}`, `{{answer}}` and `{{memory.<name>}}`, and puts it in front of the turn's message (`to.type` context) or, after a turn, in the thread's memory (`to.type` memory), where `writer` lets a model answer the template first. `on` turn_starting takes only `session` and `text` to context, with `when.from`, `idle`, `quietMinutes` or `contextTokens`. Only thread-scope rules can be changed, and a rule on this thread can only be tightened. The owner changes anything else in Settings → Hooks.",
  parameters: Schema.Struct({
    action: Schema.Literals([
      ...HOOK_READ_ACTIONS,
      "upsert",
      "toggle",
      "delete",
      "cancel",
      "notify",
    ]),
    threadId: Schema.optionalKey(ThreadId),
    projectId: Schema.optionalKey(ProjectId),
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: HOOK_RUNS_MAX_LIMIT })),
    ),
    rule: Schema.optionalKey(HookRuleInput),
    ruleId: Schema.optionalKey(TrimmedNonEmptyString),
    enabled: Schema.optionalKey(Schema.Boolean),
    hookRunId: Schema.optionalKey(TrimmedNonEmptyString),
    title: Schema.optionalKey(
      TrimmedNonEmptyString.check(
        Schema.isMaxLength(OwnerNotifications.OWNER_NOTIFICATION_MAX_TITLE_LENGTH),
      ),
    ),
    text: Schema.optionalKey(
      TrimmedNonEmptyString.check(
        Schema.isMaxLength(OwnerNotifications.OWNER_NOTIFICATION_MAX_TEXT_LENGTH),
      ),
    ),
    idempotencyKey: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
  }),
  success: Schema.Unknown,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    LifecycleHooks.LifecycleHooks,
    OwnerNotifications.OwnerNotifications,
    ServerSettings.ServerSettingsService,
    ProjectStore.ProjectStoreV2,
  ],
})
  .annotate(Tool.Title, "Lifecycle hooks")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromSubagents);

export const HooksToolkit = Toolkit.make(HooksTool);

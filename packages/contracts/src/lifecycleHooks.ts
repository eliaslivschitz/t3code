import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderInteractionMode, RuntimeMode } from "./providerPolicy.ts";

/** Every reviewer thread id starts with this, so a settled run can be told apart without a read. */
export const LIFECYCLE_HOOK_REVIEWER_ID_PREFIX = "hook:";
export const LIFECYCLE_HOOK_MAX_REVIEWERS = 8;
export const LIFECYCLE_HOOK_MAX_RULES = 50;
/** Rules ride in every settings sync, so prompts stay bounded. */
export const LIFECYCLE_HOOK_MAX_PROMPT_LENGTH = 8_000;
/** Hook runs ride in thread snapshots and a polled list; full text stays in the reviewer thread. */
export const LIFECYCLE_HOOK_MAX_REASON_LENGTH = 300;
export const LIFECYCLE_HOOK_MAX_OUTPUT_LENGTH = 2_000;
export const LIFECYCLE_HOOK_MAX_REPLY_PREVIEW_LENGTH = 1_000;
export const LIFECYCLE_HOOK_SCRIPT_TIMEOUT_SECONDS = { minimum: 1, maximum: 3600 } as const;
export const LIFECYCLE_HOOK_ACTIVE_RUNS_PER_THREAD = { minimum: 1, maximum: 20 } as const;

const intBetween = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));
const Reason = Schema.String.check(Schema.isMaxLength(LIFECYCLE_HOOK_MAX_REASON_LENGTH));

/** A union of moments, so later moments add members. */
export const LifecycleHookEvent = Schema.Literals(["run_settled"]);
export type LifecycleHookEvent = typeof LifecycleHookEvent.Type;

export const LifecycleHookRunOutcome = Schema.Literals([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
]);
export type LifecycleHookRunOutcome = typeof LifecycleHookRunOutcome.Type;

export const LifecycleHookScope = Schema.Union([
  Schema.Struct({ type: Schema.Literal("global") }),
  Schema.Struct({ type: Schema.Literal("project"), projectId: ProjectId }),
  Schema.Struct({ type: Schema.Literal("thread"), threadId: ThreadId }),
]);
export type LifecycleHookScope = typeof LifecycleHookScope.Type;

export const LifecycleHookActionType = Schema.Literals(["off", "script", "agents", "workflow"]);
export type LifecycleHookActionType = typeof LifecycleHookActionType.Type;

/** Names a declared project script; never a command string. */
export const LifecycleHookScriptAction = Schema.Struct({
  scriptId: TrimmedNonEmptyString,
  timeoutSeconds: Schema.optionalKey(
    intBetween(
      LIFECYCLE_HOOK_SCRIPT_TIMEOUT_SECONDS.minimum,
      LIFECYCLE_HOOK_SCRIPT_TIMEOUT_SECONDS.maximum,
    ),
  ),
});
export type LifecycleHookScriptAction = typeof LifecycleHookScriptAction.Type;

export const LifecycleHookReviewer = Schema.Struct({
  /** Absent means the project's default model. */
  modelSelection: Schema.optionalKey(ModelSelection),
});
export type LifecycleHookReviewer = typeof LifecycleHookReviewer.Type;

export const LifecycleHookAgentsAction = Schema.Struct({
  prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(LIFECYCLE_HOOK_MAX_PROMPT_LENGTH)),
  reviewers: Schema.Array(LifecycleHookReviewer).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(LIFECYCLE_HOOK_MAX_REVIEWERS),
  ),
  interactionMode: Schema.optionalKey(ProviderInteractionMode),
  runtimeMode: Schema.optionalKey(RuntimeMode),
});
export type LifecycleHookAgentsAction = typeof LifecycleHookAgentsAction.Type;

export const LifecycleHookWorkflowAction = Schema.Struct({
  workflow: TrimmedNonEmptyString,
});
export type LifecycleHookWorkflowAction = typeof LifecycleHookWorkflowAction.Type;

export const LifecycleHookDelivery = Schema.Literals(["notice", "wake"]);
export type LifecycleHookDelivery = typeof LifecycleHookDelivery.Type;

/** `action` selects which config block runs; the others stay so switching loses nothing. */
export const LifecycleHookRule = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(80)),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  enabled: Schema.Boolean,
  scope: LifecycleHookScope,
  on: LifecycleHookEvent,
  outcomes: Schema.Array(LifecycleHookRunOutcome).pipe(
    Schema.withDecodingDefault(Effect.succeed(["completed"] as const)),
  ),
  includeChildThreads: Schema.optionalKey(Schema.Boolean),
  action: LifecycleHookActionType,
  script: Schema.optionalKey(LifecycleHookScriptAction),
  agents: Schema.optionalKey(LifecycleHookAgentsAction),
  workflow: Schema.optionalKey(LifecycleHookWorkflowAction),
  delivery: Schema.optionalKey(LifecycleHookDelivery),
});
export type LifecycleHookRule = typeof LifecycleHookRule.Type;

/**
 * A rule carrying an action block starts work on the host after a run settles, so saving one
 * needs `orchestration:operate`, whichever action is selected.
 */
export const lifecycleHookRuleStartsWork = (rule: LifecycleHookRule): boolean =>
  rule.script !== undefined || rule.agents !== undefined || rule.workflow !== undefined;

const LifecycleHookRules = Schema.Array(LifecycleHookRule).check(
  Schema.isMaxLength(LIFECYCLE_HOOK_MAX_RULES),
  // A hook run is keyed by (rule id, run id), so two rules may not share an id.
  Schema.makeFilter(
    (rules: ReadonlyArray<LifecycleHookRule>) =>
      new Set(rules.map((rule) => rule.id)).size === rules.length,
    { expected: "hook rules with unique ids" },
  ),
);
const LifecycleHookMaxActiveRunsPerThread = intBetween(
  LIFECYCLE_HOOK_ACTIVE_RUNS_PER_THREAD.minimum,
  LIFECYCLE_HOOK_ACTIVE_RUNS_PER_THREAD.maximum,
);

export const LifecycleHookSettings = Schema.Struct({
  rules: LifecycleHookRules.pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  maxActiveRunsPerThread: LifecycleHookMaxActiveRunsPerThread.pipe(
    Schema.withDecodingDefault(Effect.succeed(3)),
  ),
});
export type LifecycleHookSettings = typeof LifecycleHookSettings.Type;

export const DEFAULT_LIFECYCLE_HOOK_SETTINGS: LifecycleHookSettings = {
  rules: [],
  maxActiveRunsPerThread: 3,
};

/** `rules` replaces the whole array. */
export const LifecycleHookSettingsPatch = Schema.Struct({
  rules: Schema.optionalKey(LifecycleHookRules),
  maxActiveRunsPerThread: Schema.optionalKey(LifecycleHookMaxActiveRunsPerThread),
});
export type LifecycleHookSettingsPatch = typeof LifecycleHookSettingsPatch.Type;

export const LifecycleHookRunStatus = Schema.Literals([
  "queued",
  "running",
  "completed",
  "failed",
  "skipped",
  "cancelled",
  "unknown",
]);
export type LifecycleHookRunStatus = typeof LifecycleHookRunStatus.Type;

export const LifecycleHookRunReviewer = Schema.Struct({
  threadId: ThreadId,
  providerInstanceId: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.Literals(["running", "completed", "failed", "stopped"])),
  /** A preview; the reviewer thread holds the full answer. */
  reply: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(LIFECYCLE_HOOK_MAX_REPLY_PREVIEW_LENGTH)),
  ),
});
export type LifecycleHookRunReviewer = typeof LifecycleHookRunReviewer.Type;

export const LifecycleHookRunResult = Schema.Struct({
  reviewers: Schema.optionalKey(Schema.Array(LifecycleHookRunReviewer)),
  workflowRunId: Schema.optionalKey(TrimmedNonEmptyString),
  exitCode: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  timedOut: Schema.optionalKey(Schema.Boolean),
  /** The tail of stdout then stderr. */
  output: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(LIFECYCLE_HOOK_MAX_OUTPUT_LENGTH)),
  ),
  pendingChildren: Schema.optionalKey(NonNegativeInt),
});
export type LifecycleHookRunResult = typeof LifecycleHookRunResult.Type;

export const LifecycleHookRun = Schema.Struct({
  id: TrimmedNonEmptyString,
  ruleId: TrimmedNonEmptyString,
  ruleName: TrimmedNonEmptyString,
  ruleVersion: TrimmedNonEmptyString,
  action: LifecycleHookActionType,
  event: LifecycleHookEvent,
  outcome: LifecycleHookRunOutcome,
  threadId: ThreadId,
  runId: RunId,
  projectId: ProjectId,
  status: LifecycleHookRunStatus,
  reason: Schema.optionalKey(Reason),
  result: Schema.optionalKey(LifecycleHookRunResult),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type LifecycleHookRun = typeof LifecycleHookRun.Type;

/** On a thread a hook started. `depth` records how many hooks deep it is; the loop guard follows lineage, not depth. */
export const LifecycleHookOrigin = Schema.Struct({
  hookRunId: TrimmedNonEmptyString,
  ruleId: TrimmedNonEmptyString,
  sourceThreadId: ThreadId,
  sourceRunId: RunId,
  depth: PositiveInt,
});
export type LifecycleHookOrigin = typeof LifecycleHookOrigin.Type;

/**
 * Carried by a source thread's `system_notice` item. Thread history outlives client builds, so
 * `action` and `status` decode as plain strings: a later action or status must not break a phone.
 */
export const LifecycleHookNotice = Schema.Struct({
  hookRunId: TrimmedNonEmptyString,
  ruleId: TrimmedNonEmptyString,
  ruleName: TrimmedNonEmptyString,
  action: TrimmedNonEmptyString,
  status: TrimmedNonEmptyString,
  reason: Schema.optionalKey(Reason),
  reviewerThreadIds: Schema.optionalKey(Schema.Array(ThreadId)),
  workflowRunId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type LifecycleHookNotice = typeof LifecycleHookNotice.Type;

export const LifecycleHooksListRunsInput = Schema.Struct({
  threadId: Schema.optionalKey(ThreadId),
  limit: Schema.optionalKey(intBetween(1, 200)),
});
export type LifecycleHooksListRunsInput = typeof LifecycleHooksListRunsInput.Type;

export const LifecycleHooksListRunsResult = Schema.Struct({
  runs: Schema.Array(LifecycleHookRun),
});
export type LifecycleHooksListRunsResult = typeof LifecycleHooksListRunsResult.Type;

export const LifecycleHooksCancelRunInput = Schema.Struct({
  hookRunId: TrimmedNonEmptyString,
});
export type LifecycleHooksCancelRunInput = typeof LifecycleHooksCancelRunInput.Type;

export const LifecycleHooksCancelRunResult = Schema.Struct({
  run: LifecycleHookRun,
});
export type LifecycleHooksCancelRunResult = typeof LifecycleHooksCancelRunResult.Type;

export class LifecycleHooksError extends Schema.TaggedError<LifecycleHooksError>()(
  "LifecycleHooksError",
  { message: Schema.String },
) {}

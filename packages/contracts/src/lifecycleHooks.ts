import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { assistantInbox } from "./assistantInbox.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ThreadMemoryName } from "./threadMemory.ts";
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

export const LIFECYCLE_HOOK_MAX_NEXT_STEPS = 5;
const LIFECYCLE_HOOK_MAX_QUESTION_LENGTH = 1_000;
export const LIFECYCLE_HOOK_MAX_GUIDANCE_LENGTH = 1_000;
export const LIFECYCLE_HOOK_DEFAULT_DECISION_CONFIDENCE = 0.8;
const LIFECYCLE_HOOK_MAX_WAKE_MESSAGE_LENGTH = 2_000;
const LIFECYCLE_HOOK_RUN_MINUTES = { minimum: 1, maximum: 720 } as const;

/** The moment of a plain rule. Released apps read this strictly: later moments go in a flow. */
export const LifecycleHookEvent = Schema.Literals(["run_settled"]);
export type LifecycleHookEvent = typeof LifecycleHookEvent.Type;

/**
 * `run_settled` is the only one with outcomes to choose from. `turn_starting` is the only one that
 * comes before the agent: its rules shape the turn that is about to start, so they never wait.
 */
export const LifecycleHookMoment = Schema.Literals([
  "turn_starting",
  "thread_opened",
  "run_waiting",
  "run_settled",
  "limit_reached",
  "pull_request_merged",
  "thread_settled",
]);
export type LifecycleHookMoment = typeof LifecycleHookMoment.Type;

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

export const LifecycleHookActionType = Schema.Literals([
  "off",
  "script",
  "agents",
  "workflow",
  "decision",
  "session",
  "text",
]);
export type LifecycleHookActionType = typeof LifecycleHookActionType.Type;

/** The only things a `decision` can lead to. None of them runs git, answers a request or changes a mode. */
export const LifecycleHookDecisionRoute = Schema.Literals([
  "continue",
  "integrate",
  "notify",
  "done",
]);
export type LifecycleHookDecisionRoute = typeof LifecycleHookDecisionRoute.Type;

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

const DecisionConfidence = Schema.Number.check(Schema.isBetween({ minimum: 0.5, maximum: 0.95 }));

/** The Decision Engine picks a route for a finished run. Anything but a sure answer notifies the owner. */
export const LifecycleHookDecisionAction = Schema.Struct({
  confidence: DecisionConfidence.pipe(
    Schema.withDecodingDefault(Effect.succeed(LIFECYCLE_HOOK_DEFAULT_DECISION_CONFIDENCE)),
  ),
  /** What the owner wants weighed, such as which work may be integrated. */
  guidance: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isMaxLength(LIFECYCLE_HOOK_MAX_GUIDANCE_LENGTH)),
  ),
});
export type LifecycleHookDecisionAction = typeof LifecycleHookDecisionAction.Type;

/** What the turn does with the provider session: `fresh` starts one that saw nothing before it. */
export const LifecycleHookSessionAction = Schema.Struct({
  start: Schema.Literal("fresh"),
  /** A message that could join the running turn waits for a turn of its own instead. */
  busy: Schema.optionalKey(Schema.Literal("wait")),
});
export type LifecycleHookSessionAction = typeof LifecycleHookSessionAction.Type;

/**
 * Text with a place to go. The template may hold `{{message}}`, `{{answer}}` and
 * `{{memory.<name>}}`; `renderHookTemplate` on the server fills them.
 */
export const LifecycleHookTextAction = Schema.Struct({
  template: TrimmedNonEmptyString.check(Schema.isMaxLength(LIFECYCLE_HOOK_MAX_PROMPT_LENGTH)),
  /** `context` goes in front of the message that starts the turn. */
  to: Schema.Union([
    Schema.Struct({ type: Schema.Literal("context") }),
    Schema.Struct({ type: Schema.Literal("memory"), name: ThreadMemoryName }),
  ]),
  /** A model answers the template, and its answer is the text. Absent: the template is the text. */
  writer: Schema.optionalKey(
    Schema.Struct({
      /** Absent means the server's text generation model. */
      modelSelection: Schema.optionalKey(ModelSelection),
    }),
  ),
});
export type LifecycleHookTextAction = typeof LifecycleHookTextAction.Type;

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
  decision: Schema.optionalKey(LifecycleHookDecisionAction),
  session: Schema.optionalKey(LifecycleHookSessionAction),
  text: Schema.optionalKey(LifecycleHookTextAction),
  delivery: Schema.optionalKey(LifecycleHookDelivery),
});
export type LifecycleHookRule = typeof LifecycleHookRule.Type;

/** How the step before this one, or the rule's own action, has to end for this one to start. */
export const LifecycleHookContinueOn = Schema.Literals(["any", "completed", "failed"]);
export type LifecycleHookContinueOn = typeof LifecycleHookContinueOn.Type;

export const LifecycleHookStep = Schema.Struct({
  ...Struct.pick(LifecycleHookRule.fields, [
    "action",
    "script",
    "agents",
    "workflow",
    "session",
    "text",
  ]),
  after: LifecycleHookContinueOn,
});
export type LifecycleHookStep = typeof LifecycleHookStep.Type;

/** Who the message that started a turn came from. */
export const LifecycleHookSource = Schema.Literals(["owner", "guest", "agent", "schedule"]);
export type LifecycleHookSource = typeof LifecycleHookSource.Type;

/** Checked before anything starts; every one that is set has to hold. */
export const LifecycleHookConditions = Schema.Struct({
  /** The run left changed files behind. */
  changedFiles: Schema.optionalKey(Schema.Boolean),
  minMinutes: Schema.optionalKey(
    intBetween(LIFECYCLE_HOOK_RUN_MINUTES.minimum, LIFECYCLE_HOOK_RUN_MINUTES.maximum),
  ),
  /** The turn's message came from one of these. */
  from: Schema.optionalKey(Schema.Array(LifecycleHookSource).check(Schema.isMinLength(1))),
  /** Only before a turn: no task that the thread delegated is still running. */
  idle: Schema.optionalKey(Schema.Boolean),
  /** Only before a turn: the thread did nothing for this long. */
  quietMinutes: Schema.optionalKey(intBetween(1, 43_200)),
  /** Only before a turn: the session already holds this much. Unknown counts as not. */
  contextTokens: Schema.optionalKey(intBetween(1_000, 10_000_000)),
});
export type LifecycleHookConditions = typeof LifecycleHookConditions.Type;

/** A yes or no question the Decision Engine answers about the run. Anything but a yes stops it. */
export const LifecycleHookJudge = Schema.Struct({
  question: TrimmedNonEmptyString.check(Schema.isMaxLength(LIFECYCLE_HOOK_MAX_QUESTION_LENGTH)),
  confidence: DecisionConfidence,
});
export type LifecycleHookJudge = typeof LifecycleHookJudge.Type;

/** A rule with anything beyond what released apps and servers read in a `LifecycleHookRule`. */
export const LifecycleHookFlow = Schema.Struct({
  ...LifecycleHookRule.fields,
  on: LifecycleHookMoment,
  when: Schema.optionalKey(LifecycleHookConditions),
  judge: Schema.optionalKey(LifecycleHookJudge),
  /** Run one after another once the rule's own action ends. */
  next: Schema.optionalKey(
    Schema.Array(LifecycleHookStep).check(Schema.isMaxLength(LIFECYCLE_HOOK_MAX_NEXT_STEPS)),
  ),
  /**
   * With `delivery: "wake"` the last agents or script step answers. `wakeMessage` comes before its
   * answer, and `wakeOn` says after which of its endings.
   */
  wakeMessage: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isMaxLength(LIFECYCLE_HOOK_MAX_WAKE_MESSAGE_LENGTH)),
  ),
  wakeOn: Schema.optionalKey(LifecycleHookContinueOn),
});
export type LifecycleHookFlow = typeof LifecycleHookFlow.Type;

const hasAction = (step: LifecycleHookRule | LifecycleHookFlow | LifecycleHookStep) =>
  step.action === "decision" ||
  step.script !== undefined ||
  step.agents !== undefined ||
  step.workflow !== undefined ||
  step.session !== undefined ||
  step.text !== undefined ||
  ("decision" in step && step.decision !== undefined);

export type LifecycleHookDecisionProblem = "moment" | "conditions" | "steps" | "delivery";

/** What keeps a `decision` rule from being one: it answers a completed run, alone, with fixed texts. */
export const lifecycleHookDecisionProblem = (
  rule: LifecycleHookRule | LifecycleHookFlow,
): LifecycleHookDecisionProblem | undefined => {
  const flow: LifecycleHookFlow = rule;
  if ((flow.next ?? []).some(({ action }) => action === "decision")) return "steps";
  if (flow.action !== "decision") return undefined;
  if (
    flow.on !== "run_settled" ||
    flow.outcomes.length === 0 ||
    flow.outcomes.some((outcome) => outcome !== "completed")
  ) {
    return "moment";
  }
  if (flow.when !== undefined || flow.judge !== undefined) return "conditions";
  if (flow.next !== undefined) return "steps";
  return flow.delivery === "wake" || flow.wakeMessage !== undefined || flow.wakeOn !== undefined
    ? "delivery"
    : undefined;
};

/**
 * A rule carrying an action block starts work on the host after a run settles, so saving one
 * needs `orchestration:operate`, whichever action is selected.
 */
export const lifecycleHookRuleStartsWork = (rule: LifecycleHookRule | LifecycleHookFlow): boolean =>
  hasAction(rule) || ("next" in rule && (rule.next ?? []).some(hasAction));

const stepsOf = (rule: LifecycleHookFlow) => [rule, ...(rule.next ?? [])];

/** Whether a rule uses what servers and apps from before `lifecycleHooks.turns` cannot read. */
const usesTurnParts = (rule: LifecycleHookFlow): boolean =>
  rule.on === "turn_starting" ||
  stepsOf(rule).some((step) => step.action === "session" || step.action === "text") ||
  rule.when?.from !== undefined ||
  rule.when?.idle !== undefined ||
  rule.when?.quietMinutes !== undefined ||
  rule.when?.contextTokens !== undefined;

export type LifecycleHookTurnProblem =
  | "slow_step"
  | "slow_condition"
  | "delivery"
  | "session_after"
  | "context_after"
  | "turn_condition";

/**
 * What keeps a rule from working at its moment. Before a turn nothing may take time, because the
 * message waits for it; after one, there is no longer a turn to shape.
 */
export const lifecycleHookTurnProblem = (
  rule: LifecycleHookFlow,
): LifecycleHookTurnProblem | undefined => {
  const steps = stepsOf(rule);
  if (rule.on === "turn_starting") {
    if (
      steps.some(
        ({ action, text }) =>
          (action !== "off" && action !== "session" && action !== "text") ||
          (action === "text" && (text?.writer !== undefined || text?.to.type === "memory")),
      )
    ) {
      return "slow_step";
    }
    if (
      rule.judge !== undefined ||
      rule.when?.changedFiles !== undefined ||
      rule.when?.minMinutes !== undefined
    ) {
      return "slow_condition";
    }
    return rule.delivery === "wake" ? "delivery" : undefined;
  }
  if (steps.some(({ action }) => action === "session")) return "session_after";
  if (steps.some(({ action, text }) => action === "text" && text?.to.type === "context")) {
    return "context_after";
  }
  return rule.when?.idle !== undefined ||
    rule.when?.quietMinutes !== undefined ||
    rule.when?.contextTokens !== undefined
    ? "turn_condition"
    : undefined;
};

// A hook run is keyed by (rule id, run id), so two rules may not share an id.
const uniqueIds = Schema.makeFilter(
  (rules: ReadonlyArray<{ readonly id: string }>) =>
    new Set(rules.map((rule) => rule.id)).size === rules.length,
  { expected: "hook rules with unique ids" },
);
// Released apps fail to read their settings over an action they do not know.
const noDecisions = Schema.makeFilter(
  (rules: ReadonlyArray<LifecycleHookRule | LifecycleHookFlow>) =>
    rules.every(
      (rule) => rule.action !== "decision" && lifecycleHookDecisionProblem(rule) === undefined,
    ),
  { expected: "decision rules only in lifecycleHooks.decisions, without next steps" },
);
const onlyDecisions = Schema.makeFilter(
  (rules: ReadonlyArray<LifecycleHookRule>) =>
    rules.every(
      (rule) => rule.action === "decision" && lifecycleHookDecisionProblem(rule) === undefined,
    ),
  { expected: "decision rules for completed runs, without a delivery" },
);
// The same goes for the parts that only `turns` may hold.
const noTurnParts = Schema.makeFilter(
  (rules: ReadonlyArray<LifecycleHookRule | LifecycleHookFlow>) => !rules.some(usesTurnParts),
  { expected: "rules that shape a turn or write text only in lifecycleHooks.turns" },
);
const LifecycleHookRules = Schema.Array(LifecycleHookRule).check(
  Schema.isMaxLength(LIFECYCLE_HOOK_MAX_RULES),
  uniqueIds,
  noDecisions,
  noTurnParts,
);
export const LifecycleHookFlows = Schema.Array(LifecycleHookFlow).check(
  Schema.isMaxLength(LIFECYCLE_HOOK_MAX_RULES),
  uniqueIds,
  noDecisions,
  noTurnParts,
);
const turnRulesFit = Schema.makeFilter(
  (rules: ReadonlyArray<LifecycleHookFlow>) =>
    rules.every((rule) => lifecycleHookTurnProblem(rule) === undefined),
  { expected: "steps and conditions that work at the moment of their rule" },
);
export const LifecycleHookTurns = Schema.Array(LifecycleHookFlow).check(
  Schema.isMaxLength(LIFECYCLE_HOOK_MAX_RULES),
  uniqueIds,
  noDecisions,
  turnRulesFit,
);
export const LifecycleHookDecisions = Schema.Array(LifecycleHookRule).check(
  Schema.isMaxLength(LIFECYCLE_HOOK_MAX_RULES),
  uniqueIds,
  onlyDecisions,
);
/** Rules of every list together. Each still has to fit the list that `lifecycleHookFlowsPatch` puts it in. */
export const LifecycleHookAnyRules = Schema.Array(LifecycleHookFlow).check(
  Schema.isMaxLength(LIFECYCLE_HOOK_MAX_RULES),
  uniqueIds,
  Schema.makeFilter(
    (rules: ReadonlyArray<LifecycleHookFlow>) =>
      rules.every((rule) => lifecycleHookDecisionProblem(rule) === undefined),
    { expected: "decision rules for completed runs, on their own" },
  ),
  turnRulesFit,
);
const LifecycleHookMaxActiveRunsPerThread = intBetween(
  LIFECYCLE_HOOK_ACTIVE_RUNS_PER_THREAD.minimum,
  LIFECYCLE_HOOK_ACTIVE_RUNS_PER_THREAD.maximum,
);

export const UNIFIED_HOOK_RULE_IDS = {
  threadOpened: "unified:thread-opened",
  runSettled: "unified:run-settled",
  runWaiting: "unified:run-waiting",
  verifyBeforeMain: "unified:verify-before-main",
} as const;

export const LifecycleHookUnifiedSettings = Schema.Struct({
  /** Master switch for default unified Magic Composer + Beads + Lifecycle Hooks automation. */
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** thread_opened: find or create a matching Bead via Magic Composer and warn on duplicate work. */
  threadOpenedBeadSync: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** run_settled: single Decision Engine pass that routes next action and updates Bead status. */
  runSettledDecision: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** run_settled (integrate): a strong Magic Composer model reviews before every automatic integration. */
  verifyBeforeMain: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** run_waiting: filter pending questions/approvals against rules and memory before notifying mobile. */
  filterWaitingNotifications: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** branch merge: after a merged branch closes its Bead, start the Beads it unblocked. */
  chainAfterMerge: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Confidence threshold for the unified run_settled decision. */
  decisionConfidence: DecisionConfidence.pipe(
    Schema.withDecodingDefault(Effect.succeed(LIFECYCLE_HOOK_DEFAULT_DECISION_CONFIDENCE)),
  ),
});
export type LifecycleHookUnifiedSettings = typeof LifecycleHookUnifiedSettings.Type;

const DEFAULT_LIFECYCLE_HOOK_UNIFIED_SETTINGS: LifecycleHookUnifiedSettings = {
  enabled: false,
  threadOpenedBeadSync: true,
  runSettledDecision: true,
  verifyBeforeMain: true,
  filterWaitingNotifications: true,
  chainAfterMerge: true,
  decisionConfidence: LIFECYCLE_HOOK_DEFAULT_DECISION_CONFIDENCE,
};

export const LifecycleHookUnifiedSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  threadOpenedBeadSync: Schema.optionalKey(Schema.Boolean),
  runSettledDecision: Schema.optionalKey(Schema.Boolean),
  verifyBeforeMain: Schema.optionalKey(Schema.Boolean),
  filterWaitingNotifications: Schema.optionalKey(Schema.Boolean),
  chainAfterMerge: Schema.optionalKey(Schema.Boolean),
  decisionConfidence: Schema.optionalKey(DecisionConfidence),
});
export type LifecycleHookUnifiedSettingsPatch = typeof LifecycleHookUnifiedSettingsPatch.Type;

/**
 * Unified default hooks run automatically on every thread once Beads or Magic Composer is turned
 * on, unless the owner switches `lifecycleHooks.unified.enabled` off.
 */
export const unifiedHooksActive = (settings: {
  readonly beads: { readonly enabled: boolean };
  readonly magicComposer: { readonly enabled: boolean; readonly newThreadEnabled: boolean };
  readonly lifecycleHooks: { readonly unified: LifecycleHookUnifiedSettings };
}): boolean =>
  settings.lifecycleHooks.unified.enabled &&
  (settings.beads.enabled ||
    settings.magicComposer.enabled ||
    settings.magicComposer.newThreadEnabled);

/** The assistant's own pipeline, as a saved rule like any other, so the owner can see and edit it. */
const ASSISTANT_TURNS: ReadonlyArray<LifecycleHookFlow> = [
  {
    id: "assistant:router",
    name: "T3 Assistant",
    enabled: true,
    scope: { type: "thread", threadId: ThreadId.make(assistantInbox.threadId) },
    on: "turn_starting",
    outcomes: ["completed"],
    when: { from: ["owner"] },
    action: "session",
    session: { start: "fresh", busy: "wait" },
    next: [
      {
        action: "text",
        after: "completed",
        text: {
          template:
            "You are the T3 Assistant command router. Handle the current request only. Do short tasks directly. For complex work, verify the existing owner and route only the remaining work, or delegate with minimal context. Respect the owner's permissions. For an ambiguous follow-up, verify the relevant prior exchange before acting. Reply briefly in Hebrew and number any follow-up options.",
          to: { type: "context" },
        },
      },
    ],
  },
];

export const LifecycleHookSettings = Schema.Struct({
  rules: LifecycleHookRules.pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /**
   * Rules that use anything a plain rule has no field for. Apart from `rules`, so an app or server
   * that predates them neither fails on one nor runs it without its conditions.
   */
  flows: LifecycleHookFlows.pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /** Rules whose action is `decision`. Apart for the same reason as `flows`. */
  decisions: LifecycleHookDecisions.pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /** Rules that shape a turn or write text. Apart for the same reason as `flows`. */
  turns: LifecycleHookTurns.pipe(Schema.withDecodingDefault(Effect.succeed(ASSISTANT_TURNS))),
  maxActiveRunsPerThread: LifecycleHookMaxActiveRunsPerThread.pipe(
    Schema.withDecodingDefault(Effect.succeed(3)),
  ),
  unified: LifecycleHookUnifiedSettings.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_LIFECYCLE_HOOK_UNIFIED_SETTINGS)),
  ),
});
export type LifecycleHookSettings = typeof LifecycleHookSettings.Type;

export const DEFAULT_LIFECYCLE_HOOK_SETTINGS: LifecycleHookSettings = {
  rules: [],
  flows: [],
  decisions: [],
  turns: ASSISTANT_TURNS,
  maxActiveRunsPerThread: 3,
  unified: DEFAULT_LIFECYCLE_HOOK_UNIFIED_SETTINGS,
};

/** Every rule of the settings, whichever list keeps it. */
export const lifecycleHookFlows = ({
  rules,
  flows,
  decisions,
  turns,
}: Pick<
  LifecycleHookSettings,
  "rules" | "flows" | "decisions" | "turns"
>): ReadonlyArray<LifecycleHookFlow> => {
  const all: LifecycleHookFlow[] = [...lifecycleHookRules({ rules, decisions })];
  for (const rule of [...flows, ...turns]) {
    if (!all.some(({ id }) => id === rule.id)) all.push(rule);
  }
  return all;
};

/** The rules with no field beyond a plain rule's, which is what the settings pages edit. */
export const lifecycleHookRules = ({
  rules,
  decisions,
}: Pick<LifecycleHookSettings, "rules" | "decisions">): ReadonlyArray<LifecycleHookRule> => [
  ...rules,
  ...decisions.filter((decision) => !rules.some((rule) => rule.id === decision.id)),
];

/** The reverse of `lifecycleHookRules`. */
export const lifecycleHookRulesPatch = (
  rules: ReadonlyArray<LifecycleHookRule>,
): Pick<LifecycleHookSettings, "rules" | "decisions"> => ({
  rules: rules.filter(({ action }) => action !== "decision"),
  decisions: rules.filter(({ action }) => action === "decision"),
});

const isPlainRule = (flow: LifecycleHookFlow): flow is LifecycleHookRule =>
  flow.on === "run_settled" &&
  !usesTurnParts(flow) &&
  flow.when === undefined &&
  flow.judge === undefined &&
  flow.next === undefined &&
  flow.wakeMessage === undefined &&
  flow.wakeOn === undefined;

/** The reverse of `lifecycleHookFlows`: each rule in the list that can hold it. */
export const lifecycleHookFlowsPatch = (
  flows: ReadonlyArray<LifecycleHookFlow>,
): Pick<LifecycleHookSettings, "rules" | "flows" | "decisions" | "turns"> => ({
  ...lifecycleHookRulesPatch(flows.filter(isPlainRule)),
  flows: flows.filter((flow) => !isPlainRule(flow) && !usesTurnParts(flow)),
  turns: flows.filter(usesTurnParts),
});

/** `rules`, `flows`, `decisions` and `turns` each replace their whole array. */
export const LifecycleHookSettingsPatch = Schema.Struct({
  rules: Schema.optionalKey(LifecycleHookRules),
  flows: Schema.optionalKey(LifecycleHookFlows),
  decisions: Schema.optionalKey(LifecycleHookDecisions),
  turns: Schema.optionalKey(LifecycleHookTurns),
  maxActiveRunsPerThread: Schema.optionalKey(LifecycleHookMaxActiveRunsPerThread),
  unified: Schema.optionalKey(LifecycleHookUnifiedSettingsPatch),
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

/** `unavailable`: no trusted phone was connected. */
export const LifecycleHookPhoneDelivery = Schema.Literals(["posted", "unavailable", "failed"]);
export type LifecycleHookPhoneDelivery = typeof LifecycleHookPhoneDelivery.Type;
export const LifecycleHookInAppDelivery = Schema.Literals(["recorded", "failed"]);
export type LifecycleHookInAppDelivery = typeof LifecycleHookInAppDelivery.Type;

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
  /** Set once the route is chosen and before it is taken, so a restart never decides again. */
  decisionRoute: Schema.optionalKey(LifecycleHookDecisionRoute),
  /** How sure the engine was of its own answer; absent when it gave none. */
  decisionConfidence: Schema.optionalKey(Schema.Number),
  phoneDelivery: Schema.optionalKey(LifecycleHookPhoneDelivery),
  inAppDelivery: Schema.optionalKey(LifecycleHookInAppDelivery),
  /** Verdict of the Strong-model review run before an automatic integration into main. */
  verificationVerdict: Schema.optionalKey(Schema.Literals(["pass", "fail"])),
  /** Bead id matched, created, or updated by a unified hook step. */
  linkedBeadId: Schema.optionalKey(TrimmedNonEmptyString),
  /** Unblocked Bead ids automatically launched after a merge. */
  chainedBeadIds: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
});
export type LifecycleHookRunResult = typeof LifecycleHookRunResult.Type;

export const LifecycleHookRun = Schema.Struct({
  id: TrimmedNonEmptyString,
  ruleId: TrimmedNonEmptyString,
  ruleName: TrimmedNonEmptyString,
  ruleVersion: TrimmedNonEmptyString,
  /** Released apps read this strictly, so a decision says "off" here and sets `decision`. */
  action: Schema.Literals(["off", "script", "agents", "workflow"]),
  decision: Schema.optionalKey(Schema.Literal(true)),
  /** Like `decision`: what `action` would say if released apps could read it. */
  wrote: Schema.optionalKey(Schema.Literal(true)),
  event: LifecycleHookEvent,
  /** What `event` would say if released apps could read it; absent when it is `run_settled`. */
  moment: Schema.optionalKey(LifecycleHookMoment),
  /** Which step of the rule this is, from 1; absent on the rule's own action. */
  step: Schema.optionalKey(PositiveInt),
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

export const lifecycleHookRunAction = (
  run: Pick<LifecycleHookRun, "action" | "decision" | "wrote">,
): LifecycleHookActionType =>
  run.decision === true ? "decision" : run.wrote === true ? "text" : run.action;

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

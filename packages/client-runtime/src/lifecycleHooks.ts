import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import {
  LIFECYCLE_HOOK_DEFAULT_DECISION_CONFIDENCE,
  LIFECYCLE_HOOK_MAX_REVIEWERS,
  type LifecycleHookActionType,
  type LifecycleHookDecisionRoute,
  type LifecycleHookReviewer,
  type LifecycleHookRule,
  type LifecycleHookRun,
  type LifecycleHookRunOutcome,
} from "@t3tools/contracts/lifecycleHooks";
import { magicComposerProjectKey, namesMagicComposerProject } from "@t3tools/shared/magicComposer";
import { msg, type M } from "gt-i18n";

/** Recent hook runs are polled and listed, so every client asks for the same small page. */
export const HOOK_RUNS_PAGE_SIZE = 20;

const HOOK_OUTCOMES: ReadonlyArray<LifecycleHookRunOutcome> = [
  "completed",
  "interrupted",
  "failed",
  "cancelled",
];

/** What a plain rule can do. Rules that shape a turn or write a text are edited in the studio. */
const HOOK_ACTIONS: ReadonlyArray<LifecycleHookActionType> = [
  "off",
  "script",
  "agents",
  "workflow",
  "decision",
];

/** The actions to offer for a computer. An older one drops a decision rule without a word. */
export const hookActionsFor = (
  environment: Pick<ExecutionEnvironmentDescriptor, "capabilities"> | null | undefined,
): ReadonlyArray<LifecycleHookActionType> =>
  environment?.capabilities.studioSettings?.includes("decisions") === true
    ? HOOK_ACTIONS
    : HOOK_ACTIONS.filter((action) => action !== "decision");

/**
 * The rule with another action. A decision answers completed runs and delivers by itself, so it
 * takes no other outcome or delivery.
 */
export function withHookAction(
  rule: LifecycleHookRule,
  action: LifecycleHookActionType,
): LifecycleHookRule {
  if (action !== "decision") return { ...rule, action };
  const { delivery: _delivery, ...rest } = rule;
  return {
    ...rest,
    action,
    outcomes: ["completed"],
    decision: rule.decision ?? { confidence: LIFECYCLE_HOOK_DEFAULT_DECISION_CONFIDENCE },
  };
}

/** How sure the engine has to be, in the whole percents that the settings show. */
export const HOOK_DECISION_CONFIDENCE_PERCENT = { minimum: 50, maximum: 95 } as const;

/** The outcomes to show: a decision answers completed runs alone. */
export const hookOutcomesFor = (
  action: LifecycleHookActionType,
): ReadonlyArray<LifecycleHookRunOutcome> =>
  action === "decision" ? ["completed"] : HOOK_OUTCOMES;

/** Whether a rule with this action has a result to deliver. */
export const hookTakesDelivery = (action: LifecycleHookActionType): boolean =>
  action !== "off" && action !== "decision";

export const hookDecisionPercent = (rule: LifecycleHookRule): number =>
  Math.round((rule.decision?.confidence ?? LIFECYCLE_HOOK_DEFAULT_DECISION_CONFIDENCE) * 100);

export const withHookDecisionPercent = (
  rule: LifecycleHookRule,
  percent: number,
): LifecycleHookRule => ({
  ...rule,
  decision: {
    ...rule.decision,
    confidence:
      Math.min(
        HOOK_DECISION_CONFIDENCE_PERCENT.maximum,
        Math.max(HOOK_DECISION_CONFIDENCE_PERCENT.minimum, Math.round(percent)),
      ) / 100,
  },
});

/** Empty text takes the owner's guidance away. */
export const withHookDecisionGuidance = (
  rule: LifecycleHookRule,
  text: string,
): LifecycleHookRule => {
  const guidance = text.trim();
  return {
    ...rule,
    decision: {
      confidence: rule.decision?.confidence ?? LIFECYCLE_HOOK_DEFAULT_DECISION_CONFIDENCE,
      ...(guidance === "" ? {} : { guidance }),
    },
  };
};

export const HOOK_DECISION_DESCRIPTION = msg(
  "Continue, request verified integration, or alert me on my phone and in T3 Code.",
);

const DECISION_ROUTE_LABELS: Readonly<Record<LifecycleHookDecisionRoute, string>> = {
  continue: msg("Asked the agent to continue"),
  integrate: msg("Asked the agent to verify and integrate"),
  notify: msg("Alerted you"),
  done: msg("Nothing left to do"),
};
/** For a route that was dropped before it was carried out, or that failed. */
const DECISION_CHOICE_LABELS: Readonly<Record<LifecycleHookDecisionRoute, string>> = {
  continue: msg("Chose to continue"),
  integrate: msg("Chose verified integration"),
  notify: msg("Chose to alert you"),
  done: msg("Chose to do nothing"),
};
const PHONE_DELIVERY_LABELS = {
  posted: msg("Phone: alerted"),
  unavailable: msg("Phone: not connected"),
  failed: msg("Phone: failed"),
} as const;
const IN_APP_DELIVERY_LABELS = {
  recorded: msg("T3 Code: shown"),
  failed: msg("T3 Code: failed"),
} as const;

/** What a decision run chose and where its alert arrived; null for any other run. */
export function hookDecisionSummary(
  run: Pick<LifecycleHookRun, "result" | "status">,
  m: M,
): string | null {
  const { decisionRoute, decisionConfidence, phoneDelivery, inAppDelivery } = run.result ?? {};
  if (decisionRoute === undefined) return null;
  return [
    m((run.status === "completed" ? DECISION_ROUTE_LABELS : DECISION_CHOICE_LABELS)[decisionRoute]),
    ...(decisionConfidence === undefined
      ? []
      : [m(msg`${{ percent: Math.round(decisionConfidence * 100) }}% sure`)]),
    ...(phoneDelivery === undefined ? [] : [m(PHONE_DELIVERY_LABELS[phoneDelivery])]),
    ...(inAppDelivery === undefined ? [] : [m(IN_APP_DELIVERY_LABELS[inAppDelivery])]),
  ].join(" · ");
}

export function newHookRule(id: string, name: string): LifecycleHookRule {
  return {
    id,
    name,
    enabled: false,
    scope: { type: "global" },
    on: "run_settled",
    outcomes: ["completed"],
    action: "off",
  };
}

export type HookRuleProblem = "script" | "agents" | "workflow" | null;

/** What stops an enabled rule from running, so a client can say so before the server does. */
export function hookRuleProblem(rule: LifecycleHookRule): HookRuleProblem {
  switch (rule.action) {
    case "off":
    case "decision":
    case "session":
    case "text":
      return null;
    case "script":
      return rule.script === undefined ? "script" : null;
    case "agents":
      return rule.agents === undefined ? "agents" : null;
    case "workflow":
      return rule.workflow === undefined ? "workflow" : null;
  }
}

/** A rule with no outcome would never fire, so the last one stays. */
export function toggleHookOutcome(
  outcomes: ReadonlyArray<LifecycleHookRunOutcome>,
  outcome: LifecycleHookRunOutcome,
): ReadonlyArray<LifecycleHookRunOutcome> {
  if (outcomes.includes(outcome)) {
    return outcomes.length <= 1 ? outcomes : outcomes.filter((entry) => entry !== outcome);
  }
  return HOOK_OUTCOMES.filter((entry) => entry === outcome || outcomes.includes(entry));
}

/** Apply one rule's change to the rules as they are now, so a stale copy never drops a rule. */
export function replaceHookRule(
  rules: ReadonlyArray<LifecycleHookRule>,
  next: LifecycleHookRule,
): ReadonlyArray<LifecycleHookRule> {
  return rules.some((rule) => rule.id === next.id)
    ? rules.map((rule) => (rule.id === next.id ? next : rule))
    : [...rules, next];
}

export function removeHookRule(
  rules: ReadonlyArray<LifecycleHookRule>,
  ruleId: string,
): ReadonlyArray<LifecycleHookRule> {
  return rules.filter((rule) => rule.id !== ruleId);
}

export function setHookReviewer(
  reviewers: ReadonlyArray<LifecycleHookReviewer>,
  index: number,
  reviewer: LifecycleHookReviewer,
): ReadonlyArray<LifecycleHookReviewer> {
  return reviewers.map((entry, at) => (at === index ? reviewer : entry));
}

export function addHookReviewer(
  reviewers: ReadonlyArray<LifecycleHookReviewer>,
): ReadonlyArray<LifecycleHookReviewer> {
  return reviewers.length >= LIFECYCLE_HOOK_MAX_REVIEWERS ? reviewers : [...reviewers, {}];
}

export function removeHookReviewer(
  reviewers: ReadonlyArray<LifecycleHookReviewer>,
  index: number,
): ReadonlyArray<LifecycleHookReviewer> {
  return reviewers.length <= 1 ? reviewers : reviewers.filter((_, at) => at !== index);
}

/** Takes a plain string: in-thread notices carry statuses newer builds may add. */
export function hookRunIsActive(status: string): boolean {
  return status === "queued" || status === "running";
}

export type HookStatusTone = "danger" | "active" | "success" | "muted";

/** Takes a plain string for the same reason as `hookRunIsActive`. Each client maps the tone to its own colors. */
export function hookStatusTone(status: string): HookStatusTone {
  switch (status) {
    case "failed":
      return "danger";
    case "queued":
    case "running":
      return "active";
    case "completed":
      return "success";
    default:
      return "muted";
  }
}

/** Rules that will fire: enabled with an action other than off. */
export function countHookRulesOn(rules: ReadonlyArray<LifecycleHookRule>): number {
  return rules.filter((rule) => rule.enabled && rule.action !== "off").length;
}

export function countActiveHookRuns(runs: ReadonlyArray<Pick<LifecycleHookRun, "status">>): number {
  return runs.filter((run) => hookRunIsActive(run.status)).length;
}

/**
 * The project of one environment that the rule is for. A rule from another of the user's computers
 * names it by its repository.
 */
export function hookRuleProject<Project extends Parameters<typeof magicComposerProjectKey>[0]>(
  { scope }: Pick<LifecycleHookRule, "scope">,
  projects: ReadonlyArray<Project>,
): Project | undefined {
  return scope.type === "project"
    ? projects.find((project) => namesMagicComposerProject([scope.projectId], project))
    : undefined;
}

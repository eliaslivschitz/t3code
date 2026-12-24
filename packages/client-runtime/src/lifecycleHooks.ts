import {
  LIFECYCLE_HOOK_MAX_REVIEWERS,
  type LifecycleHookActionType,
  type LifecycleHookReviewer,
  type LifecycleHookRule,
  type LifecycleHookRun,
  type LifecycleHookRunOutcome,
} from "@t3tools/contracts";
import { magicComposerProjectKey, namesMagicComposerProject } from "@t3tools/shared/magicComposer";

/** Recent hook runs are polled and listed, so every client asks for the same small page. */
export const HOOK_RUNS_PAGE_SIZE = 20;

export const HOOK_OUTCOMES: ReadonlyArray<LifecycleHookRunOutcome> = [
  "completed",
  "interrupted",
  "failed",
  "cancelled",
];

export const HOOK_ACTIONS: ReadonlyArray<LifecycleHookActionType> = [
  "off",
  "script",
  "agents",
  "workflow",
];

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

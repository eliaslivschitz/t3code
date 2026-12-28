import { hookStatusTone, type HookRuleProblem } from "@t3tools/client-runtime/lifecycle-hooks";
import type {
  LifecycleHookActionType,
  LifecycleHookDelivery,
  LifecycleHookRunOutcome,
  LifecycleHookRunReviewer,
  LifecycleHookRunStatus,
} from "@t3tools/contracts";
import { msg, type Msg } from "gt-i18n";

import type { MessageResolver } from "../../i18n/messages.ts";
import type { Theme } from "../../ui/theme.ts";

export const HOOK_ACTION_LABELS: Record<LifecycleHookActionType, string | Msg> = {
  off: msg({ context: "lifecycle hook action, does nothing" })`Off`,
  script: msg({ context: "lifecycle hook action, runs a project script" })`Script`,
  agents: msg({ context: "lifecycle hook action, starts reviewer agents" })`Agents`,
  workflow: msg({ context: "lifecycle hook action, starts a workflow" })`Workflow`,
  decision: msg({ context: "lifecycle hook action, the engine picks what happens next" })`Decision Engine`,
};

export const HOOK_OUTCOME_LABELS: Record<LifecycleHookRunOutcome, string | Msg> = {
  completed: msg({ context: "lifecycle hook outcome, run finished normally" })`Completed`,
  interrupted: msg({ context: "lifecycle hook outcome, run was interrupted" })`Interrupted`,
  failed: msg({ context: "lifecycle hook outcome, run failed" })`Failed`,
  cancelled: msg({ context: "lifecycle hook outcome, run was cancelled" })`Cancelled`,
};

export const HOOK_DELIVERIES: ReadonlyArray<LifecycleHookDelivery> = ["notice", "wake"];

export const HOOK_DELIVERY_LABELS: Record<LifecycleHookDelivery, string | Msg> = {
  notice: msg({ context: "lifecycle hook delivery, adds a note to the thread" })`Notice`,
  wake: msg({ context: "lifecycle hook delivery, wakes the agent" })`Wake agent`,
};

export const HOOK_STATUS_LABELS: Record<LifecycleHookRunStatus, string | Msg> = {
  queued: msg({ context: "lifecycle hook run status" })`Queued`,
  running: msg({ context: "lifecycle hook run status" })`Running`,
  completed: msg({ context: "lifecycle hook run status" })`Completed`,
  failed: msg({ context: "lifecycle hook run status" })`Failed`,
  skipped: msg({ context: "lifecycle hook run status" })`Skipped`,
  cancelled: msg({ context: "lifecycle hook run status" })`Cancelled`,
  unknown: msg({ context: "lifecycle hook run status" })`Unknown`,
};

export const HOOK_REVIEWER_STATUS_LABELS: Record<
  NonNullable<LifecycleHookRunReviewer["status"]>,
  string | Msg
> = {
  running: msg({ context: "lifecycle hook reviewer status" })`Running`,
  completed: msg({ context: "lifecycle hook reviewer status" })`Done`,
  failed: msg({ context: "lifecycle hook reviewer status" })`Failed`,
  stopped: msg({ context: "lifecycle hook reviewer status" })`Stopped`,
};

/** Statuses and actions on a notice are plain strings, so a newer server's value shows as sent. */
export function hookStatusLabel(status: string, resolve: MessageResolver): string {
  const label = (HOOK_STATUS_LABELS as Readonly<Record<string, string | Msg>>)[status];
  return label === undefined ? status : resolve(label);
}

export function hookActionLabel(action: string, resolve: MessageResolver): string {
  const label = (HOOK_ACTION_LABELS as Readonly<Record<string, string | Msg>>)[action];
  return label === undefined ? action : resolve(label);
}

export function hookStatusColor(theme: Theme, status: string) {
  switch (hookStatusTone(status)) {
    case "success":
      return theme.online;
    case "danger":
      return theme.danger;
    case "active":
      return theme.primary;
    case "muted":
      return theme.muted;
  }
}

export const HOOK_PROBLEM_LABELS: Record<NonNullable<HookRuleProblem>, string | Msg> = {
  script: msg("Choose a script to run."),
  agents: msg("Add a prompt for the reviewers."),
  workflow: msg("Enter a workflow name."),
};

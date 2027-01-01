import type {
  LifecycleHookActionType,
  LifecycleHookRunOutcome,
  LifecycleHookRunReviewer,
  LifecycleHookRunStatus,
} from "@t3tools/contracts/lifecycleHooks";
import { useGT } from "gt-react-native";

export function useHookLabels() {
  const gt = useGT();
  return {
    status: (status: LifecycleHookRunStatus | (string & {})): string => {
      switch (status) {
        case "queued":
          return gt`Queued`;
        case "running":
          return gt`Running`;
        case "completed":
          return gt`Completed`;
        case "failed":
          return gt`Failed`;
        case "skipped":
          return gt`Skipped`;
        case "cancelled":
          return gt`Cancelled`;
        case "unknown":
          return gt`Unknown`;
        default:
          return status;
      }
    },
    action: (action: LifecycleHookActionType | (string & {})): string => {
      switch (action) {
        case "off":
          return gt`Off`;
        case "script":
          return gt`Script`;
        case "agents":
          return gt`Agents`;
        case "workflow":
          return gt`Workflow`;
        case "decision":
          return gt`Decision Engine`;
        case "session":
          return gt`Fresh session`;
        case "text":
          return gt`Text`;
        default:
          return action;
      }
    },
    outcome: (outcome: LifecycleHookRunOutcome): string => {
      switch (outcome) {
        case "completed":
          return gt`Completed`;
        case "interrupted":
          return gt`Interrupted`;
        case "failed":
          return gt`Failed`;
        case "cancelled":
          return gt`Cancelled`;
      }
    },
    reviewerStatus: (status: NonNullable<LifecycleHookRunReviewer["status"]>): string => {
      switch (status) {
        case "running":
          return gt`Running`;
        case "completed":
          return gt`Done`;
        case "failed":
          return gt`Failed`;
        case "stopped":
          return gt`Stopped`;
      }
    },
  };
}

export const HOOK_STATUS_TEXT_CLASS = {
  danger: "text-danger-foreground",
  active: "text-primary-text",
  success: "text-foreground",
  muted: "text-foreground-muted",
} as const;

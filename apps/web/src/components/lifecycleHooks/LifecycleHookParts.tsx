import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { hookStatusTone } from "@t3tools/client-runtime/lifecycle-hooks";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";

/** Statuses and actions arrive as plain strings in notices, so a newer server's value shows as sent. */
export function useHookStatusLabel() {
  const gt = useGT();
  return (status: string): string => {
    switch (status) {
      case "queued":
        return gt({ context: "lifecycle hook run status" })`Queued`;
      case "running":
        return gt({ context: "lifecycle hook run status" })`Running`;
      case "completed":
        return gt({ context: "lifecycle hook run status" })`Completed`;
      case "failed":
        return gt({ context: "lifecycle hook run status" })`Failed`;
      case "skipped":
        return gt({ context: "lifecycle hook run status" })`Skipped`;
      case "cancelled":
        return gt({ context: "lifecycle hook run status" })`Cancelled`;
      case "unknown":
        return gt({ context: "lifecycle hook run status" })`Unknown`;
      default:
        return status;
    }
  };
}

export function useHookActionLabel() {
  const gt = useGT();
  return (action: string): string => {
    switch (action) {
      case "off":
        return gt({ context: "lifecycle hook action" })`Off`;
      case "script":
        return gt({ context: "lifecycle hook action" })`Script`;
      case "agents":
        return gt({ context: "lifecycle hook action" })`Agents`;
      case "workflow":
        return gt({ context: "lifecycle hook action" })`Workflow`;
      case "decision":
        return gt({ context: "lifecycle hook action" })`Decision Engine`;
      case "session":
        return gt({ context: "lifecycle hook action" })`Fresh session`;
      case "text":
        return gt({ context: "lifecycle hook action" })`Text`;
      default:
        return action;
    }
  };
}

export function hookStatusBadgeVariant(status: string) {
  switch (hookStatusTone(status)) {
    case "success":
      return "success";
    case "danger":
      return "error";
    case "active":
      return "info";
    case "muted":
      return "secondary";
  }
}

export function HookCancelButton(props: {
  readonly environmentId: EnvironmentId;
  readonly hookRunId: string;
  readonly onCancelled?: () => void;
}) {
  const { environmentId, hookRunId, onCancelled } = props;
  const canCancel = useAtomValue(
    serverEnvironment.lifecycleHooksCancelRun.permissionAtom(environmentId),
  );
  const cancel = useAtomCommand(serverEnvironment.lifecycleHooksCancelRun, {
    label: "cancel lifecycle hook run",
  });
  const [cancelling, setCancelling] = useState(false);
  return (
    <Button
      size="xs"
      variant="outline"
      disabled={!canCancel || cancelling}
      onClick={() => {
        setCancelling(true);
        void cancel({ environmentId, input: { hookRunId } }).finally(() => {
          setCancelling(false);
          onCancelled?.();
        });
      }}
    >
      <T>Cancel</T>
    </Button>
  );
}

export function HookThreadLink(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly children: string;
}) {
  return (
    <Link
      to="/$environmentId/$threadId"
      params={{ environmentId: props.environmentId, threadId: props.threadId }}
      className="wrap-anywhere text-primary underline-offset-2 hover:underline"
    >
      {props.children}
    </Link>
  );
}

export function HookWorkflowRunLink(props: {
  readonly environmentId: EnvironmentId;
  readonly workflowRunId: string;
}) {
  return (
    <Link
      to="/workflows"
      search={{ env: props.environmentId, run: props.workflowRunId }}
      className="text-primary underline-offset-2 hover:underline"
    >
      <T>Workflow run</T>
    </Link>
  );
}

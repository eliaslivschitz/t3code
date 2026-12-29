import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { LifecycleHookNotice } from "@t3tools/contracts/lifecycleHooks";
import { useGT } from "gt-react";
import { WebhookIcon } from "lucide-react";

import { hookRunIsActive } from "@t3tools/client-runtime/lifecycle-hooks";
import {
  HookCancelButton,
  HookWorkflowRunLink,
  useHookStatusLabel,
} from "../lifecycleHooks/LifecycleHookParts";
import { WorkLogRow } from "./WorkLog";

/** One line per hook run in the source thread; the server updates the item as the run settles. */
export function TimelineHookNoticeRow(props: {
  readonly environmentId: EnvironmentId;
  readonly hook: LifecycleHookNotice;
  readonly message: string;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const { environmentId, hook, message, onOpenThread } = props;
  const gt = useGT();
  const statusLabel = useHookStatusLabel();
  const reviewerThreadIds = hook.reviewerThreadIds ?? [];
  return (
    <WorkLogRow
      data-v2-item-type="system_notice"
      data-hook-run-id={hook.hookRunId}
      icon={<WebhookIcon aria-hidden className="size-4 text-muted-foreground" />}
      label={
        <span className="text-sm">
          <span className="font-medium text-foreground/80">
            {gt`Hook · ${{ name: hook.ruleName }}`}
          </span>
          <span className="text-muted-foreground">
            {message.trim() === ""
              ? ` · ${statusLabel(hook.status)}`
              : ` · ${statusLabel(hook.status)} · ${message}`}
          </span>
        </span>
      }
      trailing={
        <span className="flex shrink-0 items-center gap-2 text-sm">
          {reviewerThreadIds.map((threadId, index) => (
            <button
              key={threadId}
              type="button"
              className="shrink-0 rounded-sm text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => onOpenThread(threadId)}
            >
              {gt`Reviewer ${{ number: index + 1 }}`}
            </button>
          ))}
          {hook.workflowRunId === undefined ? null : (
            <HookWorkflowRunLink environmentId={environmentId} workflowRunId={hook.workflowRunId} />
          )}
          {hookRunIsActive(hook.status) ? (
            <HookCancelButton environmentId={environmentId} hookRunId={hook.hookRunId} />
          ) : null}
        </span>
      }
    />
  );
}

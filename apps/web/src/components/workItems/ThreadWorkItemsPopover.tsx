/* oxlint-disable t3code/no-untranslated-copy -- English-only work-item labels per owner decision */
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  formatTaskControlStatus,
  isAwaitingConfirmation,
  isClosedStatus,
} from "@t3tools/work-items-dom/model";
import { ListTodoIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentScope } from "../../state/session";
import { useThreadWorkItems } from "../../state/workItems";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ThreadWorkItemsContent } from "./ThreadWorkItemsContent";

/** Direct thread-bar tasks popover for viewing, completing, and deleting tasks linked to this thread. */
export function ThreadWorkItemsPopover({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const navigate = useNavigate();
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canWrite = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [open, setOpen] = useState(false);

  const feed = useThreadWorkItems(environmentId, threadId, canRead);

  if (!canRead) return null;

  const openCount = feed.items.filter((item) => !isClosedStatus(item.status)).length;
  const hasToConfirm = feed.items.some(isAwaitingConfirmation);
  const status = formatTaskControlStatus(feed.items);

  return (
    <div
      className="shrink-0 [-webkit-app-region:no-drag]"
      onContextMenu={(event) => event.stopPropagation()}
    >
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button
              size="xs"
              variant="ghost-muted"
              aria-label={status === null ? "Task control" : `Task control (${status})`}
            />
          }
        >
          <span className="relative inline-flex">
            <ListTodoIcon aria-hidden />
            {hasToConfirm ? (
              <span
                aria-hidden
                className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-primary ring-1 ring-background"
              />
            ) : null}
          </span>
          {openCount > 0 ? <span className="tabular-nums">{openCount}</span> : null}
        </PopoverTrigger>
        <PopoverPopup align="end" width="md" padding="compact">
          <div className="mb-1.5 flex items-center justify-between gap-2 border-b border-border/60 pb-1.5">
            <div className="flex items-center gap-1.5 text-xs font-medium">
              <span>Task control</span>
              {status !== null ? (
                <span className="text-2xs text-muted-foreground tabular-nums">{status}</span>
              ) : null}
            </div>
            <Button
              size="micro"
              variant="ghost-muted"
              onClick={() => {
                setOpen(false);
                void navigate({ to: "/tasks" });
              }}
            >
              All tasks
            </Button>
          </div>
          <ThreadWorkItemsContent
            environmentId={environmentId}
            threadId={threadId}
            items={feed.items}
            isPending={feed.isPending}
            error={feed.error}
            canWrite={canWrite}
            onRetry={feed.retry}
            onNavigated={() => setOpen(false)}
          />
        </PopoverPopup>
      </Popover>
    </div>
  );
}

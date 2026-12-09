/* oxlint-disable t3code/no-untranslated-copy -- English-only work-item labels per owner decision */
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { partitionThreadWorkItems } from "@t3tools/client-runtime/state/work-item-tree";
import { collectActiveWorkItemThreadIds } from "@t3tools/client-runtime/state/work-items";
import type {
  EnvironmentId,
  ThreadId,
  WorkItemId,
  WorkItemStatus,
  WorkItemSummary,
} from "@t3tools/contracts";
import {
  isClosedStatus,
  judgeRejectedLabel,
  nextToggleStatus,
  resolveWorkingThread,
  workingThreadStateLabel,
  workItemReviewState,
  type WorkItemsThreadRef,
} from "@t3tools/work-items-dom/model";
import { useNavigate } from "@tanstack/react-router";
import {
  CheckCircle2Icon,
  CircleDotIcon,
  CircleIcon,
  CircleSlashIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { formatEnvironmentQueryError } from "../../state/query";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { useWorkItemThreadRefs, workItemEnvironment } from "../../state/workItems";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";

interface UndoEntry {
  readonly id: WorkItemId;
  readonly title: string;
  readonly removedCount: number;
}

function StatusIcon({ status }: { readonly status: WorkItemStatus }) {
  if (status === "done") return <CheckCircle2Icon className="size-3.5 text-success" aria-hidden />;
  if (status === "in_progress")
    return <CircleDotIcon className="size-3.5 text-primary" aria-hidden />;
  if (status === "canceled")
    return <CircleSlashIcon className="size-3.5 text-muted-foreground/60" aria-hidden />;
  return <CircleIcon className="size-3.5 text-muted-foreground/60" aria-hidden />;
}

interface ThreadWorkItemRowContext {
  readonly threadId: ThreadId;
  readonly canWrite: boolean;
  readonly confirmDeleteId: WorkItemId | null;
  readonly findThread: (id: ThreadId) => WorkItemsThreadRef | undefined;
  readonly onRequestConfirmDelete: (id: WorkItemId) => void;
  readonly onCancelConfirmDelete: () => void;
  readonly onToggle: (item: WorkItemSummary) => void;
  readonly onConfirmDone: (item: WorkItemSummary) => void;
  readonly onDelete: (item: WorkItemSummary) => void;
  readonly onOpenThread: (threadId: ThreadId) => void;
}

function ThreadWorkItemRow({
  item,
  context,
}: {
  readonly item: WorkItemSummary;
  readonly context: ThreadWorkItemRowContext;
}) {
  const {
    canWrite,
    confirmDeleteId,
    onRequestConfirmDelete,
    onCancelConfirmDelete,
    onToggle,
    onConfirmDone,
    onDelete,
    onOpenThread,
  } = context;
  const closed = isClosedStatus(item.status);
  const confirming = confirmDeleteId === item.id;
  const subtaskCount = item.children.total;
  const review = workItemReviewState(item);
  const workingThread = resolveWorkingThread(item, context.findThread);
  const workingHere = workingThread?.id === context.threadId;

  return (
    <li className="group/wi-row flex min-w-0 items-start gap-2 rounded-md px-1.5 py-1 hover:bg-accent/50">
      <button
        type="button"
        disabled={!canWrite}
        aria-label={closed ? `Reopen ${item.title}` : `Mark ${item.title} done`}
        onClick={() => onToggle(item)}
        className="mt-0.5 flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-50"
      >
        <StatusIcon status={item.status} />
      </button>

      <div className="min-w-0 flex-1">
        <span
          dir="auto"
          className={cn(
            "block min-w-0 wrap-anywhere text-xs leading-snug",
            closed ? "text-muted-foreground line-through" : "text-foreground",
          )}
        >
          {item.title}
        </span>
        {item.status === "in_progress" || item.status === "canceled" || subtaskCount > 0 ? (
          <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1.5 text-2xs text-muted-foreground tabular-nums">
            {review?.kind === "awaiting_confirmation" ? (
              <span className="rounded-full bg-primary/12 px-1.5 font-medium text-primary">
                Awaiting your confirmation
              </span>
            ) : item.status === "in_progress" ? (
              <span>In progress</span>
            ) : null}
            {workingThread !== null ? (
              <span className="flex min-w-0 items-center gap-1">
                {workingHere ? null : (
                  <button
                    type="button"
                    dir="auto"
                    aria-label={`Open thread ${workingThread.title}`}
                    onClick={() => onOpenThread(workingThread.id)}
                    className="min-w-0 max-w-40 cursor-pointer truncate text-foreground/80 underline-offset-2 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    {workingThread.title}
                  </button>
                )}
                <span className={workingThread.running ? "text-primary" : undefined}>
                  {workingHere
                    ? `${workingThreadStateLabel(workingThread.running)} here`
                    : workingThreadStateLabel(workingThread.running)}
                </span>
              </span>
            ) : null}
            {review?.kind === "judge_rejected" ? (
              <span className="text-muted-foreground/80">{judgeRejectedLabel(review.gap)}</span>
            ) : null}
            {item.status === "canceled" ? <span>Canceled</span> : null}
            {subtaskCount > 0 ? (
              <span>
                {item.children.closed}/{subtaskCount} subtasks
              </span>
            ) : null}
          </div>
        ) : null}
        {review?.kind === "awaiting_confirmation" && canWrite ? (
          <div className="mt-1">
            <Button
              size="micro"
              variant="default"
              aria-label={`Confirm ${item.title} done`}
              onClick={() => onConfirmDone(item)}
            >
              Confirm done
            </Button>
          </div>
        ) : null}
      </div>

      {canWrite ? (
        confirming ? (
          <div
            className="flex shrink-0 items-center gap-1"
            role="group"
            aria-label={`Confirm deleting ${item.title}`}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                onCancelConfirmDelete();
              }
            }}
          >
            <Button
              size="micro"
              variant="destructive"
              onClick={() => {
                onCancelConfirmDelete();
                onDelete(item);
              }}
            >
              Delete
            </Button>
            <Button size="micro" variant="ghost-muted" onClick={onCancelConfirmDelete}>
              Cancel
            </Button>
          </div>
        ) : (
          <Button
            size="icon-micro"
            variant="ghost-destructive"
            aria-label={`Delete ${item.title}`}
            onClick={() => {
              if (subtaskCount > 0) {
                onRequestConfirmDelete(item.id);
              } else {
                onCancelConfirmDelete();
                onDelete(item);
              }
            }}
          >
            <Trash2Icon aria-hidden />
          </Button>
        )
      ) : null}
    </li>
  );
}

/** Live thread task list (view, toggle done/reopen, delete+Undo). No manual task creation. */
export function ThreadWorkItemsContent({
  environmentId,
  threadId,
  items,
  isPending,
  error,
  canWrite,
  onRetry,
  onNavigated,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly items: ReadonlyArray<WorkItemSummary>;
  readonly isPending: boolean;
  readonly error: string | null;
  readonly canWrite: boolean;
  readonly onRetry: () => void;
  /** Called after a working-thread link navigates, so a popover can close. */
  readonly onNavigated?: (() => void) | undefined;
}) {
  const navigate = useNavigate();
  const updateTask = useOrchestrationCommand(workItemEnvironment.update, "update task");
  const removeTask = useOrchestrationCommand(workItemEnvironment.remove, "delete task");
  const restoreTask = useOrchestrationCommand(workItemEnvironment.restore, "restore task");

  const [showCompleted, setShowCompleted] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<WorkItemId | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lastDeleted, setLastDeleted] = useState<UndoEntry | null>(null);

  const { owned, createdForElsewhere } = partitionThreadWorkItems(items, threadId);
  const openOwned = owned.filter((item) => !isClosedStatus(item.status));
  const openElsewhere = createdForElsewhere.filter((item) => !isClosedStatus(item.status));
  const closedItems = [...owned, ...createdForElsewhere].filter((item) =>
    isClosedStatus(item.status),
  );
  const openCount = openOwned.length + openElsewhere.length;
  const displayError = actionError || error;
  const threadRefs = useWorkItemThreadRefs(environmentId, collectActiveWorkItemThreadIds(items));

  const setStatus = (item: WorkItemSummary, status: WorkItemStatus) => {
    setActionError(null);
    void updateTask({
      environmentId,
      input: { id: item.id, status },
    }).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        setActionError(formatEnvironmentQueryError(result.cause));
      }
    });
  };

  const handleDelete = (item: WorkItemSummary) => {
    setActionError(null);
    void removeTask({
      environmentId,
      input: { id: item.id },
    }).then((result) => {
      if (result._tag === "Success") {
        setLastDeleted({
          id: item.id,
          title: result.value.removedItems[0]?.title ?? item.title,
          removedCount: result.value.removedIds.length,
        });
      } else if (!isAtomCommandInterrupted(result)) {
        setActionError(formatEnvironmentQueryError(result.cause));
      }
    });
  };

  const handleRestore = (entry: UndoEntry) => {
    setActionError(null);
    void restoreTask({
      environmentId,
      input: { id: entry.id },
    }).then((result) => {
      if (result._tag === "Success") {
        setLastDeleted((current) => (current?.id === entry.id ? null : current));
      } else if (!isAtomCommandInterrupted(result)) {
        setActionError(formatEnvironmentQueryError(result.cause));
      }
    });
  };

  const rowContext: ThreadWorkItemRowContext = {
    threadId,
    canWrite,
    confirmDeleteId,
    findThread: (id) => threadRefs.find((ref) => ref.id === id),
    onRequestConfirmDelete: setConfirmDeleteId,
    onCancelConfirmDelete: () => setConfirmDeleteId(null),
    onToggle: (item) => setStatus(item, nextToggleStatus(item.status)),
    onConfirmDone: (item) => setStatus(item, "done"),
    onDelete: handleDelete,
    onOpenThread: (targetThreadId) => {
      onNavigated?.();
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams({ environmentId, threadId: targetThreadId }),
      });
    },
  };

  return (
    <div className="flex flex-col gap-1.5">
      {displayError ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-2 py-1 text-2xs text-destructive"
        >
          <span className="min-w-0 flex-1 wrap-anywhere">{displayError}</span>
          {error ? (
            <Button size="micro" variant="ghost-muted" onClick={onRetry}>
              Retry
            </Button>
          ) : (
            <Button size="micro" variant="ghost-muted" onClick={() => setActionError(null)}>
              Dismiss
            </Button>
          )}
        </div>
      ) : null}

      {lastDeleted ? (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-2 py-1 text-2xs"
        >
          <span className="min-w-0 flex-1 truncate" dir="auto">
            Deleted “{lastDeleted.title}”
            {lastDeleted.removedCount > 1 ? ` (+${lastDeleted.removedCount - 1})` : ""}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            <Button size="micro" variant="ghost" onClick={() => handleRestore(lastDeleted)}>
              Undo
            </Button>
            <Button size="micro" variant="ghost-muted" onClick={() => setLastDeleted(null)}>
              Dismiss
            </Button>
          </div>
        </div>
      ) : null}

      {isPending && items.length === 0 ? (
        <p className="px-1.5 py-2 text-xs text-muted-foreground">Loading tasks…</p>
      ) : openCount === 0 && closedItems.length === 0 ? (
        <div className="px-1.5 py-2">
          <p className="text-xs text-muted-foreground">No tasks for this thread.</p>
          <p className="mt-0.5 text-2xs text-muted-foreground/75">
            Ask this thread to track a task.
          </p>
        </div>
      ) : (
        <div className="flex max-h-64 flex-col gap-2 overflow-y-auto">
          {openOwned.length > 0 ? (
            <ul className="flex flex-col gap-0.5">
              {openOwned.map((item) => (
                <ThreadWorkItemRow key={item.id} item={item} context={rowContext} />
              ))}
            </ul>
          ) : null}

          {openElsewhere.length > 0 ? (
            <div className="flex flex-col gap-0.5">
              <p className="px-1.5 text-2xs font-medium text-muted-foreground">Created here</p>
              <ul className="flex flex-col gap-0.5">
                {openElsewhere.map((item) => (
                  <ThreadWorkItemRow key={item.id} item={item} context={rowContext} />
                ))}
              </ul>
            </div>
          ) : null}

          {openCount === 0 && closedItems.length > 0 && !showCompleted ? (
            <p className="px-1.5 py-1 text-xs text-muted-foreground">All thread tasks are done.</p>
          ) : null}

          {closedItems.length > 0 ? (
            <div className="flex flex-col gap-0.5 border-t border-border/60 pt-1">
              <div className="flex items-center justify-between px-1">
                <Button
                  size="micro"
                  variant="ghost-muted"
                  aria-expanded={showCompleted}
                  onClick={() => setShowCompleted((value) => !value)}
                >
                  {showCompleted
                    ? `Hide completed (${closedItems.length})`
                    : `Completed (${closedItems.length})`}
                </Button>
              </div>
              {showCompleted ? (
                <ul className="flex flex-col gap-0.5">
                  {closedItems.map((item) => (
                    <ThreadWorkItemRow key={item.id} item={item} context={rowContext} />
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

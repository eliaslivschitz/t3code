/* oxlint-disable t3code/no-untranslated-copy -- English-only work-item labels per owner decision */
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { formatTaskControlStatus, isClosedStatus } from "@t3tools/work-items-dom/model";

import { useEnvironmentScope } from "../../state/session";
import { useThreadWorkItems } from "../../state/workItems";
import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";
import { Button } from "../ui/button";
import { ThreadWorkItemsContent } from "./ThreadWorkItemsContent";

/** Thread-details panel section displaying work items belonging to or created in this thread. */
export function ThreadDetailsWorkItems({
  environmentId,
  threadId,
  compact,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly compact: boolean;
}) {
  const navigate = useNavigate();
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canWrite = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const feed = useThreadWorkItems(environmentId, threadId, canRead);

  if (!canRead) return null;

  const openCount = feed.items.filter((item) => !isClosedStatus(item.status)).length;
  const totalCount = feed.items.length;
  const status = formatTaskControlStatus(feed.items);

  if (compact) {
    return (
      <ThreadDetailsSection
        headingId="thread-details-work-items-heading"
        title="Tasks"
        showHeading={false}
      >
        <div className="flex h-6 min-w-0 items-center justify-between gap-2 px-2.5 text-xs">
          <span className="shrink-0 text-muted-foreground">Tasks</span>
          <span className="min-w-0 flex-1 truncate text-right text-foreground/80 tabular-nums">
            {totalCount === 0
              ? "None"
              : openCount === 0 || status === null
                ? `${totalCount} done`
                : status}
          </span>
          <Button
            size="micro"
            variant="ghost-muted"
            onClick={() => void navigate({ to: "/tasks" })}
          >
            All
          </Button>
        </div>
      </ThreadDetailsSection>
    );
  }

  return (
    <ThreadDetailsSection
      headingId="thread-details-work-items-heading"
      title="Tasks"
      actions={
        <Button size="micro" variant="ghost-muted" onClick={() => void navigate({ to: "/tasks" })}>
          All tasks
        </Button>
      }
    >
      <div className="px-1">
        <ThreadWorkItemsContent
          environmentId={environmentId}
          threadId={threadId}
          items={feed.items}
          isPending={feed.isPending}
          error={feed.error}
          canWrite={canWrite}
          onRetry={feed.retry}
        />
      </div>
    </ThreadDetailsSection>
  );
}

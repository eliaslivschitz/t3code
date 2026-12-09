import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { workItemThreadRefFromShell } from "@t3tools/client-runtime/state/work-items";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type ThreadId,
  type WorkItemSummary,
} from "@t3tools/contracts";
import {
  WorkItemsDom,
  type WorkItemsEnvironmentInput,
  type WorkItemsExpandedRef,
  type WorkItemsProjectRef,
  type WorkItemsThreadRef,
  type WorkItemsUndoState,
} from "@t3tools/work-items-dom";
import "@t3tools/work-items-dom/style.css";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { isElectron } from "../../env";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useProjects, useQuietThreadShells } from "../../state/entities";
import { useConnectedEnvironmentIds, useEnvironmentIdentities } from "../../state/environments";
import { formatEnvironmentQueryError } from "../../state/query";
import { useEnvironmentsWithScope } from "../../state/session";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import {
  useWorkItemDetail,
  useWorkItemList,
  workItemEnvironment,
  type WorkItemListTarget,
} from "../../state/workItems";
import { buildThreadRouteParams } from "../../threadRoutes";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { SidebarInset } from "../ui/sidebar";

const ALL_WORK_ITEMS_SCOPE = { _tag: "all" } as const;

export function WorkItemsPage() {
  const navigate = useNavigate();
  const connectedIds = useConnectedEnvironmentIds();
  const identities = useEnvironmentIdentities();
  const projects = useProjects();
  const threadShells = useQuietThreadShells();

  const connectedRefs = connectedIds.map((environmentId) => ({ environmentId }));
  const readableIds = useEnvironmentsWithScope(connectedRefs, AuthOrchestrationReadScope);
  const writableIds = useEnvironmentsWithScope(connectedRefs, AuthOrchestrationOperateScope);

  const targets: Array<WorkItemListTarget> = [];
  for (const environmentId of connectedIds) {
    if (readableIds.has(environmentId)) {
      targets.push({
        environmentId,
        input: { scope: ALL_WORK_ITEMS_SCOPE },
      });
    }
  }

  const list = useWorkItemList(targets);
  const updateTask = useOrchestrationCommand(workItemEnvironment.update, "update task");
  const removeTask = useOrchestrationCommand(workItemEnvironment.remove, "delete task");
  const restoreTask = useOrchestrationCommand(workItemEnvironment.restore, "restore task");

  const [actionError, setActionError] = useState<string | null>(null);
  const [lastDeleted, setLastDeleted] = useState<WorkItemsUndoState | null>(null);
  const [expanded, setExpanded] = useState<WorkItemsExpandedRef | null>(null);

  const labelByEnvironment = new Map<EnvironmentId, string>();
  for (const identity of identities) {
    labelByEnvironment.set(identity.environmentId, identity.label);
  }

  const itemsByEnvironment = new Map<EnvironmentId, ReadonlyArray<WorkItemSummary>>();
  const referencedThreadsByEnvironment = new Map<EnvironmentId, Set<ThreadId>>();
  for (const [environmentId, feed] of list.byEnvironment) {
    itemsByEnvironment.set(environmentId, feed.items);
    const threadIds = new Set<ThreadId>();
    for (const item of feed.items) {
      if (item.home._tag === "thread") {
        threadIds.add(item.home.threadId);
      }
      if (item.activeThreadId !== null) threadIds.add(item.activeThreadId);
    }
    referencedThreadsByEnvironment.set(environmentId, threadIds);
  }
  const expandedSummary =
    expanded === null
      ? undefined
      : itemsByEnvironment.get(expanded.environmentId)?.find((item) => item.id === expanded.id);
  const expandedDetail = useWorkItemDetail(
    expandedSummary === undefined ? null : expanded,
    expandedSummary,
  );

  const projectsByEnvironment = new Map<EnvironmentId, Array<WorkItemsProjectRef>>();
  for (const project of projects) {
    if (project.isScratch) continue;
    const bucket = projectsByEnvironment.get(project.environmentId);
    const ref: WorkItemsProjectRef = { id: project.id, title: project.title };
    if (bucket) bucket.push(ref);
    else projectsByEnvironment.set(project.environmentId, [ref]);
  }

  const threadsByEnvironment = new Map<EnvironmentId, Array<WorkItemsThreadRef>>();
  for (const thread of threadShells) {
    if (!referencedThreadsByEnvironment.get(thread.environmentId)?.has(thread.id)) continue;
    const bucket = threadsByEnvironment.get(thread.environmentId);
    const ref: WorkItemsThreadRef = workItemThreadRefFromShell(thread);
    if (bucket) bucket.push(ref);
    else threadsByEnvironment.set(thread.environmentId, [ref]);
  }

  const environments: Array<WorkItemsEnvironmentInput> = targets.map(({ environmentId }) => ({
    environmentId,
    environmentLabel: labelByEnvironment.get(environmentId) ?? environmentId,
    canWrite: writableIds.has(environmentId),
    items: itemsByEnvironment.get(environmentId) ?? [],
    projects: projectsByEnvironment.get(environmentId) ?? [],
    threads: threadsByEnvironment.get(environmentId) ?? [],
  }));

  const handleToggleStatus: Parameters<typeof WorkItemsDom>[0]["onToggleStatus"] = (input) => {
    setActionError(null);
    void updateTask({
      environmentId: input.environmentId,
      input: {
        id: input.id,
        status: input.status,
      },
    }).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        setActionError(formatEnvironmentQueryError(result.cause));
      }
    });
  };

  const handleDelete: Parameters<typeof WorkItemsDom>[0]["onDelete"] = (input) => {
    setActionError(null);
    const fallbackTitle =
      itemsByEnvironment.get(input.environmentId)?.find((candidate) => candidate.id === input.id)
        ?.title ?? "";
    void removeTask({
      environmentId: input.environmentId,
      input: { id: input.id },
    }).then((result) => {
      if (result._tag === "Success") {
        setLastDeleted({
          environmentId: input.environmentId,
          id: input.id,
          title: result.value.removedItems[0]?.title ?? fallbackTitle,
          removedCount: result.value.removedIds.length,
        });
      } else if (!isAtomCommandInterrupted(result)) {
        setActionError(formatEnvironmentQueryError(result.cause));
      }
    });
  };

  const handleRestore: NonNullable<Parameters<typeof WorkItemsDom>[0]["onRestore"]> = (input) => {
    setActionError(null);
    void restoreTask({
      environmentId: input.environmentId,
      input: { id: input.id },
    }).then((result) => {
      if (result._tag === "Success") {
        setLastDeleted((current) =>
          current?.environmentId === input.environmentId && current.id === input.id
            ? null
            : current,
        );
      } else if (!isAtomCommandInterrupted(result)) {
        setActionError(formatEnvironmentQueryError(result.cause));
      }
    });
  };

  return (
    <SidebarInset {...workspaceAreaProps("tasks", 1)} className="h-dvh min-h-0 overflow-hidden">
      <WorkspacePageHeader electron={isElectron} className="border-b">
        {/* oxlint-disable-next-line t3code/no-untranslated-copy -- English-only label per owner decision */}
        <WorkspaceBreadcrumb ariaLabel="Tasks">
          <WorkspaceBreadcrumbItem current>
            {/* oxlint-disable-next-line t3code/no-untranslated-copy -- English-only label per owner decision */}
            <h1>Tasks</h1>
          </WorkspaceBreadcrumbItem>
        </WorkspaceBreadcrumb>
      </WorkspacePageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <WorkspacePageContainer width="readable">
          <WorkItemsDom
            environments={environments}
            connectedWithoutReadAccess={connectedIds.length > 0 && targets.length === 0}
            isPending={list.isPending}
            error={list.error}
            truncated={list.truncated}
            totalCount={list.totalCount}
            actionError={actionError}
            lastDeleted={lastDeleted}
            onToggleStatus={handleToggleStatus}
            onDelete={handleDelete}
            onRestore={handleRestore}
            onDismissUndo={() => setLastDeleted(null)}
            onDismissActionError={() => setActionError(null)}
            onRetry={list.retry}
            onOpenThread={(input) =>
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(input),
              })
            }
            expanded={expandedSummary === undefined ? null : expanded}
            expandedDetail={expandedDetail}
            onToggleExpanded={setExpanded}
          />
        </WorkspacePageContainer>
      </div>
    </SidebarInset>
  );
}

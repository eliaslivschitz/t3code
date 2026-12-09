import { useAtomValue } from "@effect/atom-react";
import {
  createMergedWorkItemListAtoms,
  createWorkItemEnvironmentAtoms,
  createWorkItemThreadRefsAtoms,
  workItemDetailView,
  type MergedWorkItemList,
  type WorkItemDetailView,
  type WorkItemListTarget,
  type WorkItemThreadRef,
} from "@t3tools/client-runtime/state/work-items";
import type {
  EnvironmentId,
  ThreadId,
  WorkItemGetResult,
  WorkItemId,
  WorkItemSummary,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { formatEnvironmentQueryError } from "./query";
import { environmentThreadShells } from "./threads";

export type { WorkItemListTarget, WorkItemThreadRef };

const EMPTY_WORK_ITEMS: ReadonlyArray<WorkItemSummary> = [];

export const workItemEnvironment = createWorkItemEnvironmentAtoms(connectionAtomRuntime);

const mergedWorkItemLists = createMergedWorkItemListAtoms(
  workItemEnvironment,
  formatEnvironmentQueryError,
);

export function useWorkItemList(targets: ReadonlyArray<WorkItemListTarget>): MergedWorkItemList & {
  readonly retry: () => void;
} {
  const list = mergedWorkItemLists.atom(targets);
  const view = useAtomValue(list);
  return {
    ...view,
    retry: () => mergedWorkItemLists.retry(appAtomRegistry, targets),
  };
}

export function useThreadWorkItems(
  environmentId: EnvironmentId,
  threadId: ThreadId | null,
  enabled: boolean,
) {
  const targets: ReadonlyArray<WorkItemListTarget> =
    enabled && threadId !== null
      ? [{ environmentId, input: { scope: { _tag: "thread", threadId } } }]
      : [];
  const list = useWorkItemList(targets);
  const feed = list.byEnvironment[0]?.[1];
  return {
    items: feed?.items ?? EMPTY_WORK_ITEMS,
    error: list.error,
    isPending: list.isPending,
    truncated: list.truncated,
    totalCount: list.totalCount,
    retry: list.retry,
  };
}

const workItemThreadRefs = createWorkItemThreadRefsAtoms(
  environmentThreadShells.quietThreadShellAtom,
);

/** Names and running state of only the given threads in one environment. */
export function useWorkItemThreadRefs(
  environmentId: EnvironmentId,
  threadIds: ReadonlyArray<ThreadId>,
): ReadonlyArray<WorkItemThreadRef> {
  return useAtomValue(workItemThreadRefs(environmentId, threadIds));
}

const NO_WORK_ITEM_DETAIL_ATOM = Atom.make(AsyncResult.initial<WorkItemGetResult, unknown>()).pipe(
  Atom.withLabel("work-items:detail:none"),
);

/** Detail (verification history) of one task, refetched when its live summary moves past it. */
export function useWorkItemDetail(
  target: { readonly environmentId: EnvironmentId; readonly id: WorkItemId } | null,
  summary: WorkItemSummary | undefined,
): WorkItemDetailView | null {
  const atom: Atom.Atom<AsyncResult.AsyncResult<WorkItemGetResult, unknown>> =
    target === null
      ? NO_WORK_ITEM_DETAIL_ATOM
      : workItemEnvironment.detail({
          environmentId: target.environmentId,
          input: { id: target.id },
        });
  const result = useAtomValue(atom);
  const view = workItemDetailView(result, summary, formatEnvironmentQueryError);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refetch server detail once the live feed shows a newer revision or review for the open task
  useEffect(() => {
    if (target !== null && view.stale) appAtomRegistry.refresh(atom);
  }, [atom, target, view.stale]);
  return target === null ? null : view;
}

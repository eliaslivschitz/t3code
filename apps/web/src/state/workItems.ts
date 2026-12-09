import { useAtomValue } from "@effect/atom-react";
import {
  createMergedWorkItemListAtoms,
  createWorkItemEnvironmentAtoms,
  createUseWorkItemDetail,
  createWorkItemThreadRefsAtoms,
  type MergedWorkItemList,
  type WorkItemListTarget,
  type WorkItemThreadRef,
} from "@t3tools/client-runtime/state/work-items";
import type { EnvironmentId, ThreadId, WorkItemSummary } from "@t3tools/contracts";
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

export const useWorkItemDetail = createUseWorkItemDetail({
  workItemEnvironment,
  formatError: formatEnvironmentQueryError,
  registry: appAtomRegistry,
  useAtomValue,
  useEffect,
});

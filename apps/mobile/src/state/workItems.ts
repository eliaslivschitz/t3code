import { useAtomValue } from "@effect/atom-react";
import {
  createMergedWorkItemListAtoms,
  createWorkItemEnvironmentAtoms,
  createUseWorkItemDetail,
  type MergedWorkItemList,
  type WorkItemListTarget,
  type WorkItemThreadRef,
} from "@t3tools/client-runtime/state/work-items";
import { useEffect } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "./atom-registry";
import { formatEnvironmentQueryError } from "./query";

export type { WorkItemListTarget, WorkItemThreadRef };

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

export const useWorkItemDetail = createUseWorkItemDetail({
  workItemEnvironment,
  formatError: formatEnvironmentQueryError,
  registry: appAtomRegistry,
  useAtomValue,
  useEffect,
});

import { useAtomValue } from "@effect/atom-react";
import {
  createMergedWorkItemListAtoms,
  createWorkItemEnvironmentAtoms,
  type MergedWorkItemList,
  type WorkItemListTarget,
} from "@t3tools/client-runtime/state/work-items";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { formatEnvironmentQueryError } from "./query";

export type { WorkItemListTarget };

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

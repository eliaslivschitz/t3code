import { useAtomValue } from "@effect/atom-react";
import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import { useMessages } from "gt-react-native";

import { useProjects } from "../../state/entities";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { homeListFilterEnvironments } from "../home/home-list-filter-menu";
import { useHomeListOptions } from "../home/home-list-options";
import {
  buildHomeProjectScopes,
  resolveHomeProjectFilterScope,
  sortHomeProjectScopes,
} from "../home/homeThreadList";

/**
 * The projects pane beside the thread list: the directory, or the project group it is drilled
 * into. The drilled group is the thread list's project filter, so the pane's bar, its body and the
 * list read one state, and clearing the filter anywhere returns the pane to the directory.
 */
export function useProjectPane() {
  const m = useMessages();
  const projects = useProjects();
  const environments = useWorkspaceEnvironments();
  const { machineByEnvironmentId } = useAtomValue(threadListEnvironmentsAtom);
  const environmentIds = new Set(
    homeListFilterEnvironments(environments, machineByEnvironmentId).map(
      (environment) => environment.environmentId,
    ),
  );
  const { options, setSelectedEnvironmentId, setSelectedProjectKey } =
    useHomeListOptions(environmentIds);
  const scopeInput = { projects, projectGroupingMode: options.projectGroupingMode };
  const groups = pickableProjectGroups(
    sortHomeProjectScopes({
      scopes: buildHomeProjectScopes({ ...scopeInput, environmentId: null }, m),
      threads: [],
      pendingTasks: [],
      projectSortOrder: options.projectSortOrder,
    }),
  );
  const selected = resolveHomeProjectFilterScope(
    buildHomeProjectScopes({ ...scopeInput, environmentId: options.selectedEnvironmentId }, m),
    projects,
    options,
  );
  const chosen = selected === null ? undefined : groups.find((group) => group.key === selected.key);
  return {
    projects,
    groups,
    // A lone group has no directory to return to, so the pane opens on it.
    drilled: chosen ?? (groups.length === 1 ? groups[0] : undefined),
    /** Back to the directory; unset there and when a lone group fills the pane. */
    exit: chosen !== undefined && groups.length > 1 ? () => setSelectedProjectKey(null) : undefined,
    enter: (group: (typeof groups)[number]) => {
      if (
        options.selectedEnvironmentId !== null &&
        !group.projects.some((member) => member.environmentId === options.selectedEnvironmentId)
      ) {
        setSelectedEnvironmentId(null);
      }
      setSelectedProjectKey(group.key);
    },
  };
}

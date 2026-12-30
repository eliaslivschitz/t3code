import {
  buildHomeProjectScopes,
  resolveHomeProjectFilterScope,
} from "@t3tools/client-runtime/state/home-project-scopes";
import {
  filterScopeForRow,
  isRowFiltered,
  type ProjectDirectoryFilterRow as FilterRow,
} from "@t3tools/client-runtime/state/project-directory";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useState } from "react";
import { useMessages } from "gt-react-native";

import { useProjects } from "../../state/entities";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { useHomeListOptions } from "../home/home-list-options";

export interface ProjectDirectoryThreadFilter {
  readonly activeTitle: string | null;
  readonly canRestore: boolean;
  readonly isSelected: (row: FilterRow) => boolean;
  /** Filters the thread list to the row, whether or not it already is. */
  readonly select: (row: FilterRow) => (() => void) | undefined;
  readonly clear: () => void;
  readonly restore: () => void;
}

/**
 * The mobile thread list's own project filter, driven from the Projects page.
 * The list holds one project at a time, so opening another replaces it.
 */
export function useProjectDirectoryThreadFilter(): ProjectDirectoryThreadFilter {
  const resolve = useMessages();
  const projects = useProjects();
  const environments = useWorkspaceEnvironments();
  const { options, setSelectedEnvironmentId, setSelectedProjectKey, selectDirectoryProject } =
    useHomeListOptions(
      new Set(
        environments.filter(({ isEnabled }) => isEnabled).map((entry) => entry.environmentId),
      ),
    );
  const [cleared, setCleared] = useState<{
    readonly environmentId: EnvironmentId | null;
    readonly projectKey: string | null;
  } | null>(null);
  const { selectedEnvironmentId } = options;
  const scopes = buildHomeProjectScopes(
    {
      projects,
      environmentId: null,
      projectGroupingMode: options.projectGroupingMode,
    },
    resolve,
  );
  const active = resolveHomeProjectFilterScope(scopes, projects, options);
  const isSelected = (row: FilterRow) => isRowFiltered(active, selectedEnvironmentId, row);
  return {
    activeTitle: active?.title ?? null,
    canRestore: active === null && cleared !== null,
    isSelected,
    select: (row) => {
      const scope = filterScopeForRow(scopes, row);
      if (scope === null) return;
      setCleared(null);
      if (selectDirectoryProject) return selectDirectoryProject(scope.key);
      // A machine filter left on would hide the project's threads on other machines.
      // Unconditional: a saved filter for a disabled machine reads as null here.
      setSelectedEnvironmentId(null);
      setSelectedProjectKey(scope.key);
    },
    clear: () => {
      if (active === null) return;
      setCleared({ environmentId: selectedEnvironmentId, projectKey: options.selectedProjectKey });
      setSelectedProjectKey(null);
    },
    restore: () => {
      if (cleared === null) return;
      setSelectedEnvironmentId(cleared.environmentId);
      setSelectedProjectKey(cleared.projectKey);
      setCleared(null);
    },
  };
}

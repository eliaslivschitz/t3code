import { useAtomValue } from "@effect/atom-react";
import {
  buildHomeProjectScopes,
  resolveHomeProjectFilterScope,
} from "@t3tools/client-runtime/state/home-project-scopes";
import {
  buildProjectDirectoryRows,
  filterScopeForRow,
  isRowFiltered,
  type ProjectDirectoryFilterRow as FilterRow,
  type ProjectDirectoryRow,
} from "@t3tools/client-runtime/state/project-directory";
import type { EnvironmentProject, EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { projectDirectoryActivity } from "@t3tools/client-runtime/state/thread-inbox";
import type { EnvironmentId } from "@t3tools/contracts";
import { useMemo, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { preferencesAtom, readPreferences, savePreferences } from "../../state/preferences.ts";
import { environmentProjects } from "../../state/threads.ts";

/** One row per logical project, grouped as Settings → General says. */
export function useProjectDirectoryRows(
  projects: ReadonlyArray<EnvironmentProject>,
  shells: ReadonlyArray<EnvironmentThreadShell>,
): ProjectDirectoryRow<EnvironmentProject>[] {
  const m = useMessages();
  const { projectGroupingMode } = useAtomValue(preferencesAtom);
  return useMemo(
    () =>
      buildProjectDirectoryRows(
        {
          projects,
          settings: {
            sidebarProjectGroupingMode: projectGroupingMode,
            sidebarProjectGroupingOverrides: {},
          },
          activity: projectDirectoryActivity(shells),
        },
        m,
      ),
    [projects, shells, projectGroupingMode, m],
  );
}

export interface ProjectDirectoryThreadFilter {
  readonly activeTitle: string | null;
  readonly canRestore: boolean;
  readonly isSelected: (row: FilterRow) => boolean;
  readonly toggle: (row: FilterRow) => void;
  /** Filters the thread list to the row, whether or not it already is. */
  readonly select: (row: FilterRow) => void;
  readonly clear: () => void;
  readonly restore: () => void;
}

const saveThreadListFilters = (
  patch: Partial<ReturnType<typeof readPreferences>["threadListFilters"]>,
) =>
  void savePreferences({
    threadListFilters: { ...readPreferences().threadListFilters, ...patch },
  });

/**
 * The Chats list's own project filter (`preferences.threadListFilters`), driven from the
 * Projects page: a ticked row is that filter, not a copy. The list filters one project at a
 * time, so choosing another replaces it.
 */
export function useProjectDirectoryThreadFilter(): ProjectDirectoryThreadFilter {
  const m = useMessages();
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const { projectGroupingMode, threadListFilters } = useAtomValue(preferencesAtom);
  const [cleared, setCleared] = useState<{
    readonly environmentId: EnvironmentId | null;
    readonly projectKey: string | null;
  } | null>(null);
  const selectedEnvironmentId = threadListFilters.environmentId;
  const scopes = useMemo(
    () => buildHomeProjectScopes({ projects, environmentId: null, projectGroupingMode }, m),
    [projects, projectGroupingMode, m],
  );
  const active = resolveHomeProjectFilterScope(scopes, projects, {
    selectedProjectKey: threadListFilters.projectKey,
    projectGroupingMode,
  });
  const isSelected = (row: FilterRow) => isRowFiltered(active, selectedEnvironmentId, row);
  const select = (row: FilterRow) => {
    const scope = filterScopeForRow(scopes, row);
    if (scope === null) return;
    setCleared(null);
    saveThreadListFilters({
      environmentId:
        selectedEnvironmentId !== null && !row.environmentIds.includes(selectedEnvironmentId)
          ? null
          : selectedEnvironmentId,
      projectKey: scope.key,
    });
  };
  return {
    activeTitle: active?.title ?? null,
    canRestore: active === null && cleared !== null,
    isSelected,
    select,
    toggle: (row) => {
      if (isSelected(row)) {
        setCleared(null);
        saveThreadListFilters({ projectKey: null });
        return;
      }
      select(row);
    },
    clear: () => {
      if (active === null) return;
      setCleared({ environmentId: selectedEnvironmentId, projectKey: threadListFilters.projectKey });
      saveThreadListFilters({ projectKey: null });
    },
    restore: () => {
      if (cleared === null) return;
      saveThreadListFilters(cleared);
      setCleared(null);
    },
  };
}

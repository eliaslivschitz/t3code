import { useAtomValue } from "@effect/atom-react";
import { scopedProjectKey } from "@t3tools/client-runtime/environment";
import {
  groupIconFallbacks,
  pickableProjectGroups,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { projectDirectoryActivity } from "@t3tools/client-runtime/state/thread-inbox";
import { ProjectDirectoryDom } from "@t3tools/project-dashboard-dom";
import "@t3tools/project-dashboard-dom/style.css";
import { projectCountLabels, projectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { T, useGT, useLocale, useMessages } from "gt-react";

import { isElectron } from "../../env";
import { useClientSettings } from "../../hooks/useSettings";
import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import {
  resolveSidebarProjectScopeKeys,
  type SidebarProjectSnapshot,
} from "../../sidebarProjectGrouping";
import { environmentProjects } from "../../state/projects";
import { useAllEnvironmentProjectSnapshotsReady, useQuietThreadShells } from "../../state/entities";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { useUiStateStore } from "../../uiStateStore";
import { ProjectFavicon } from "../ProjectFavicon";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Button } from "../ui/button";

function sameScope(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((key, index) => key === right[index]);
}

function directoryProject(
  group: SidebarProjectSnapshot,
  activity: ReturnType<typeof projectDirectoryActivity>,
  counts: ReturnType<typeof projectCountLabels>,
) {
  let threadCount = 0;
  let activeCount = 0;
  let waitingCount = 0;
  let lastActiveAt: string | null = null;
  for (const projectRef of group.memberProjectRefs) {
    const signals = activity.get(scopedProjectKey(projectRef));
    if (!signals) continue;
    threadCount += signals.threadCount;
    activeCount += signals.activeCount;
    waitingCount += signals.waitingCount;
    if (!lastActiveAt || signals.lastActiveAt > lastActiveAt) {
      lastActiveAt = signals.lastActiveAt;
    }
  }
  return {
    id: group.projectKey,
    title: group.displayName,
    workspaceRoot: group.workspaceRoot,
    createdAt: group.createdAt,
    lastActiveAt,
    threadCount,
    activeCount,
    waitingCount,
    activeLabel: counts.activeNow(activeCount),
    waitingLabel: counts.needsYou(waitingCount),
    group,
  };
}

/** The home pane when no thread is open: pick a project to filter the thread list. */
export function HomeProjectPicker() {
  const gt = useGT();
  const locale = useLocale();
  const resolve = useMessages();
  const labels = projectDashboardLabels(resolve);
  const counts = projectCountLabels(resolve);
  const groups = useSidebarProjectGroups();
  const pickable = pickableProjectGroups(groups);
  const settings = useClientSettings(selectProjectGroupingSettings);
  const scopeKeys = useUiStateStore((state) => state.sidebarProjectScopeKeys);
  const setScopeKeys = useUiStateStore((state) => state.setSidebarProjectScopeKeys);
  const clearSelection = useThreadSelectionStore((state) => state.clearSelection);
  const snapshotsReady = useAllEnvironmentProjectSnapshotsReady();
  const configsReady = useAtomValue(environmentProjects.projectConfigsReadyAtom);
  const threads = useQuietThreadShells();
  const activity = projectDirectoryActivity(threads);
  const archivedKeys = new Set(
    groups.filter((group) => group.archived).map((group) => group.projectKey),
  );
  const selected = new Set(
    resolveSidebarProjectScopeKeys({
      groups,
      keys: scopeKeys,
      settings,
      canClearMissingScope: snapshotsReady && configsReady,
    }).filter((key) => !archivedKeys.has(key)),
  );
  const projects = pickable.map((group) => directoryProject(group, activity, counts));

  const choose = (keys: readonly string[]) => {
    if (sameScope(keys, scopeKeys)) return;
    clearSelection();
    setScopeKeys(keys);
    // The sidebar list starts at the top when its project scope changes, same as its header filter.
    document
      .querySelector('[data-slot="sidebar"][data-side="left"] [data-slot="scroll-area-viewport"]')
      ?.scrollTo({ top: 0 });
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
      {isElectron ? <WorkspacePageHeader electron className="border-b border-border" /> : null}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <WorkspacePageContainer width="wide">
          <div className="flex">
            <Button
              size="sm"
              variant={selected.size === 0 ? "secondary" : "outline"}
              aria-pressed={selected.size === 0}
              onClick={() => choose([])}
            >
              <T>All projects</T>
            </Button>
          </div>
          <ProjectDirectoryDom
            sort="recent"
            locale={locale}
            labels={labels}
            emptyMessage={projects.length === 0 ? gt`No projects yet` : undefined}
            groups={projects.length === 0 ? [] : [{ environmentId: "home", label: "", projects }]}
            renderIcon={(_environmentId, project) => (
              <ProjectFavicon
                project={project.group}
                fallbackProjects={groupIconFallbacks(project.group.memberProjects, project.group)}
                className="size-8"
              />
            )}
            renderLink={(target, children, className) => (
              <button
                type="button"
                className={className}
                aria-pressed={selected.has(target.projectId)}
                onClick={() => choose([target.projectId])}
              >
                {children}
              </button>
            )}
          />
        </WorkspacePageContainer>
      </div>
    </div>
  );
}

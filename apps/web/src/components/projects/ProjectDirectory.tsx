import { Link } from "@tanstack/react-router";
import { buildProjectDirectoryRows } from "@t3tools/client-runtime/state/project-directory";
import { projectDirectoryActivity } from "@t3tools/client-runtime/state/thread-inbox";
import { ProjectDirectoryDom, type ProjectDirectorySort } from "@t3tools/project-dashboard-dom";
import "@t3tools/project-dashboard-dom/style.css";
import { projectCountLabels, projectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { useGT, useLocale, useMessages } from "gt-react";
import { Settings2Icon, XIcon } from "lucide-react";
import { useState } from "react";
import { useAtomValue } from "@effect/atom-react";

import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { isElectron } from "../../env";
import {
  useAllEnvironmentShellsBootstrapped,
  useProjects,
  useQuietThreadShells,
} from "../../state/entities";
import { useClientSettings } from "../../hooks/useSettings";
import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { useEnvironmentIdentities, usePrimaryEnvironmentId } from "../../state/environments";
import { environmentThreadShells } from "../../state/threads";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { useUiStateStore } from "../../uiStateStore";
import {
  resolveSidebarProjectScope,
  toggleSidebarProjectScopeKey,
} from "../../sidebarProjectGrouping";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { AllProjectsVisibilityList } from "./AllProjectsVisibility";
import { ProjectFavicon } from "../ProjectFavicon";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { ProjectDirectoryActions } from "./ProjectDirectoryActions";
import { ProjectsFleetStrip } from "./ProjectsFleetStrip";

/**
 * Every project once, however many machines have it: the Projects page, and home while no thread
 * is open. It lists every project whatever the sidebar filters; the projects ticked here are the
 * sidebar's project filter itself, and opening a project leaves it alone.
 */
export function ProjectDirectory() {
  const gt = useGT();
  const locale = useLocale();
  const resolve = useMessages();
  const [query, setQuery] = useState<string | null>(null);
  const [sort, setSort] = useState<ProjectDirectorySort>("recent");
  const [clearedScope, setClearedScope] = useState<readonly string[] | null>(null);
  const projects = useProjects();
  const projectGroups = useSidebarProjectGroups();
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const scopeKeys = useUiStateStore((state) => state.sidebarProjectScopeKeys);
  const density = useUiStateStore((state) => state.projectDirectoryDensity);
  const setDensity = useUiStateStore((state) => state.setProjectDirectoryDensity);
  const threads = useQuietThreadShells();
  const standing = useAtomValue(environmentThreadShells.standingThreadsAtom);
  const environments = useEnvironmentIdentities();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const labels = projectDashboardLabels(resolve);
  const counts = projectCountLabels(resolve);
  const activity = projectDirectoryActivity(threads, standing);
  const scoped = resolveSidebarProjectScope({
    groups: projectGroups,
    keys: scopeKeys,
    settings: groupingSettings,
  });
  const selected = new Set(scoped.projectScopeKeys);
  const setScope = (keys: readonly string[]) => {
    useThreadSelectionStore.getState().clearSelection();
    useUiStateStore.getState().setSidebarProjectScopeKeys(keys);
  };
  const toggleProject = ({ selectionKey }: { selectionKey: string }) =>
    setScope(
      toggleSidebarProjectScopeKey({
        groups: projectGroups,
        keys: scopeKeys,
        key: selectionKey,
        settings: groupingSettings,
      }),
    );
  const machineLabels = new Map(
    environments.map(({ environmentId, label }) => [environmentId, label] as const),
  );
  const rows = buildProjectDirectoryRows(
    {
      projects,
      settings: groupingSettings,
      preferredEnvironmentId: primaryEnvironmentId,
      activity,
    },
    resolve,
  );
  const directoryProjects = rows.map((row) => ({
    ...row.representative,
    environmentId: row.representative.environmentId,
    selectionKey: row.key,
    createdAt: row.createdAt,
    checkoutPaths: row.members.map((member) => member.workspaceRoot),
    title: row.title,
    threadCount: row.threadCount,
    activeCount: row.activeCount,
    waitingCount: row.waitingCount,
    standingCount: row.standingCount,
    lastActiveAt: row.lastActiveAt,
    activeLabel: counts.activeNow(row.activeCount),
    waitingLabel: counts.needsYou(row.waitingCount),
    standingLabel: counts.standing(row.standingCount),
    machines: row.environmentIds.map((id) => machineLabels.get(id) ?? id),
  }));
  return (
    <>
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <h1 className="truncate text-sm font-medium">{gt`Projects`}</h1>
        {scoped.projectGroups.length > 0 ? (
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              setClearedScope(scopeKeys);
              setScope([]);
            }}
          >
            <XIcon aria-hidden />
            {gt`Clear sidebar filter`}
          </Button>
        ) : clearedScope ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              setScope(clearedScope);
              setClearedScope(null);
            }}
          >
            {gt`Restore sidebar filter`}
          </Button>
        ) : null}
        <ProjectDirectoryActions
          labels={labels}
          query={query}
          onQueryChange={setQuery}
          sort={sort}
          onSortChange={setSort}
          density={density}
          onDensityChange={setDensity}
        />
        <Dialog>
          <DialogTrigger
            render={<Button size="icon-xs" variant="ghost" aria-label={gt`Projects settings`} />}
          >
            <Settings2Icon aria-hidden />
          </DialogTrigger>
          <DialogPopup className="max-w-md">
            <DialogHeader>
              <DialogTitle>{gt`Show in All projects`}</DialogTitle>
              <DialogDescription>{gt`Only checked projects list their threads.`}</DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <AllProjectsVisibilityList />
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      </WorkspacePageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <WorkspacePageContainer width="wide">
          <ProjectsFleetStrip />
          <ProjectDirectoryDom
            query={query ?? ""}
            sort={sort}
            density={density}
            onDensityChange={setDensity}
            locale={locale}
            projects={directoryProjects}
            emptyMessage={
              directoryProjects.length > 0
                ? undefined
                : bootstrapped
                  ? gt`No projects yet.`
                  : gt`Loading…`
            }
            labels={labels}
            selected={selected}
            onToggleSelect={toggleProject}
            selectLabel={gt`Filter sidebar threads to`}
            renderIcon={(_, project) => <ProjectFavicon project={project} className="size-full" />}
            renderLink={(target, children, className) => (
              <Link
                className={className}
                to="/projects"
                search={{ environment: target.environmentId, project: target.projectId }}
              >
                {children}
              </Link>
            )}
          />
        </WorkspacePageContainer>
      </div>
    </>
  );
}

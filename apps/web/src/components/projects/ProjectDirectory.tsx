import { Link } from "@tanstack/react-router";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { projectDirectoryActivity } from "@t3tools/client-runtime/state/thread-inbox";
import { ProjectDirectoryDom, type ProjectDirectorySort } from "@t3tools/project-dashboard-dom";
import "@t3tools/project-dashboard-dom/style.css";
import { projectCountLabels, projectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { useGT, useLocale, useMessages } from "gt-react";
import { useState } from "react";

import { isElectron } from "../../env";
import {
  useAllEnvironmentShellsBootstrapped,
  useProjects,
  useQuietThreadShells,
} from "../../state/entities";
import { useEnvironmentIdentities } from "../../state/environments";
import { ProjectFavicon } from "../ProjectFavicon";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { ProjectDirectoryActions } from "./ProjectDirectoryActions";
import { ProjectsFleetStrip } from "./ProjectsFleetStrip";

/**
 * Every machine and its projects: the Projects page, and home while no thread is open. It ignores
 * the sidebar's filters, and opening a project leaves them alone.
 */
export function ProjectDirectory() {
  const gt = useGT();
  const locale = useLocale();
  const resolve = useMessages();
  const [query, setQuery] = useState<string | null>(null);
  const [sort, setSort] = useState<ProjectDirectorySort>("recent");
  const projects = useProjects();
  const threads = useQuietThreadShells();
  const environments = useEnvironmentIdentities();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const labels = projectDashboardLabels(resolve);
  const counts = projectCountLabels(resolve);
  const activity = projectDirectoryActivity(threads);
  const groups = environments.flatMap(({ environmentId, label }) => {
    const members = projects.filter(
      (project) => project.environmentId === environmentId && project.archivedAt == null,
    );
    if (members.length === 0) return [];
    return {
      environmentId,
      label,
      projects: members.map((project) => {
        const signals = activity.get(scopedProjectKey(scopeProjectRef(environmentId, project.id)));
        return {
          ...project,
          ...signals,
          activeLabel: counts.activeNow(signals?.activeCount ?? 0),
          waitingLabel: counts.needsYou(signals?.waitingCount ?? 0),
        };
      }),
    };
  });
  return (
    <>
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <h1 className="truncate text-sm font-medium">{gt`Projects`}</h1>
        <ProjectDirectoryActions
          labels={labels}
          query={query}
          onQueryChange={setQuery}
          sort={sort}
          onSortChange={setSort}
        />
      </WorkspacePageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <WorkspacePageContainer width="wide">
          <ProjectsFleetStrip />
          <ProjectDirectoryDom
            query={query ?? ""}
            sort={sort}
            locale={locale}
            groups={groups}
            emptyMessage={
              groups.length > 0 ? undefined : bootstrapped ? gt`No projects yet.` : gt`Loading…`
            }
            labels={labels}
            renderIcon={(_, project) => <ProjectFavicon project={project} className="size-6" />}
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

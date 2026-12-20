import { Link, useSearch } from "@tanstack/react-router";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { projectDirectoryActivity } from "@t3tools/client-runtime/state/thread-inbox";
import { useState } from "react";
import { ProjectDirectoryDom, type ProjectDirectorySort } from "@t3tools/project-dashboard-dom";
import "@t3tools/project-dashboard-dom/style.css";
import { projectCountLabels, projectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { useGT, useLocale, useMessages } from "gt-react";

import { isElectron } from "../../env";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import {
  useAllEnvironmentShellsBootstrapped,
  useProjects,
  useQuietThreadShells,
} from "../../state/entities";
import { useEnvironmentIdentities } from "../../state/environments";
import { ProjectFavicon } from "../ProjectFavicon";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { SidebarInset } from "../ui/sidebar";
import { ProjectDirectoryActions } from "./ProjectDirectoryActions";
import { ProjectDashboardView } from "./ProjectDashboardView";

export function ProjectsPage() {
  const gt = useGT();
  const locale = useLocale();
  const resolve = useMessages();
  const labels = projectDashboardLabels(resolve);
  const counts = projectCountLabels(resolve);
  const [query, setQuery] = useState<string | null>(null);
  const [sort, setSort] = useState<ProjectDirectorySort>("recent");
  const search = useSearch({ from: "/_chat/projects" });
  const projects = useProjects();
  const activity = projectDirectoryActivity(useQuietThreadShells());
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const environments = useEnvironmentIdentities();
  const detail = search.environment !== undefined || search.project !== undefined;
  const selected = detail
    ? projects.find(
        (project) => project.environmentId === search.environment && project.id === search.project,
      )
    : null;
  const groups = new Map<string, EnvironmentProject[]>();
  if (!detail) {
    for (const project of projects) {
      const group = groups.get(project.environmentId);
      if (group) group.push(project);
      else groups.set(project.environmentId, [project]);
    }
  }
  const environmentLabels = new Map(
    environments.map((entry) => [String(entry.environmentId), entry.label]),
  );
  const breadcrumb = (
    <WorkspaceBreadcrumb ariaLabel={gt`Projects`}>
      <WorkspaceBreadcrumbItem current={!detail}>
        {detail ? (
          <Link
            to="/projects"
            className="rounded-sm hover:text-foreground focus-visible:outline-2"
          >{gt`Projects`}</Link>
        ) : (
          <h1>{gt`Projects`}</h1>
        )}
      </WorkspaceBreadcrumbItem>
      {detail && (
        <>
          <WorkspaceBreadcrumbSeparator />
          <WorkspaceBreadcrumbItem current>
            <span className="truncate">{selected?.title ?? gt`Project`}</span>
          </WorkspaceBreadcrumbItem>
        </>
      )}
    </WorkspaceBreadcrumb>
  );
  return (
    <SidebarInset {...workspaceAreaProps("projects", 1)} className="h-dvh min-h-0 overflow-hidden">
      {selected ? (
        <ProjectDashboardView
          key={scopedProjectKey(scopeProjectRef(selected.environmentId, selected.id))}
          project={selected}
          environmentLabel={environmentLabels.get(selected.environmentId) ?? selected.environmentId}
          breadcrumb={breadcrumb}
        />
      ) : (
        <>
          <WorkspacePageHeader electron={isElectron} className="border-b">
            {breadcrumb}
            {!detail && (
              <ProjectDirectoryActions
                labels={labels}
                query={query}
                onQueryChange={setQuery}
                sort={sort}
                onSortChange={setSort}
              />
            )}
          </WorkspacePageHeader>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <WorkspacePageContainer width="wide">
              {detail ? (
                <p role="status" className="text-sm text-muted-foreground">
                  {bootstrapped ? gt`This project is unavailable.` : gt`Loading…`}
                </p>
              ) : (
                <ProjectDirectoryDom
                  query={query ?? ""}
                  sort={sort}
                  locale={locale}
                  groups={Array.from(groups, ([environmentId, members]) => ({
                    environmentId,
                    label: environmentLabels.get(environmentId) ?? environmentId,
                    projects: members.map((project) => {
                      const signals = activity.get(
                        scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
                      ) ?? { threadCount: 0, activeCount: 0, waitingCount: 0, lastActiveAt: null };
                      return {
                        ...project,
                        ...signals,
                        activeLabel: counts.activeNow(signals.activeCount),
                        waitingLabel: counts.needsYou(signals.waitingCount),
                      };
                    }),
                  }))}
                  emptyMessage={
                    groups.size ? undefined : bootstrapped ? gt`No projects yet.` : gt`Loading…`
                  }
                  labels={labels}
                  renderIcon={(_, project) => (
                    <ProjectFavicon project={project} className="size-6" />
                  )}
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
              )}
            </WorkspacePageContainer>
          </div>
        </>
      )}
    </SidebarInset>
  );
}

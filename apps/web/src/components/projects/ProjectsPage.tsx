import { Link, useSearch } from "@tanstack/react-router";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { useGT } from "gt-react";
import { Activity } from "react";

import { isElectron } from "../../env";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useAllEnvironmentShellsBootstrapped, useProjects } from "../../state/entities";
import { useEnvironmentLabel } from "../../state/environments";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { SidebarInset } from "../ui/sidebar";
import { ProjectDashboardView } from "./ProjectDashboardView";
import { MachineDetail } from "./MachineDetail";
import { ProjectDirectory } from "./ProjectDirectory";

export function ProjectsPage() {
  const search = useSearch({ from: "/_chat/projects" });
  const projectOpen = search.environment !== undefined || search.project !== undefined;
  const machineOpen = !projectOpen && search.machine !== undefined;
  return (
    <SidebarInset {...workspaceAreaProps("projects", 1)} className="h-dvh min-h-0 overflow-hidden">
      {/* Kept while a project is open, so Back returns to the same search, order and place. */}
      <Activity mode={projectOpen || machineOpen ? "hidden" : "visible"}>
        <ProjectDirectory />
      </Activity>
      {machineOpen ? <MachineDetail environmentId={search.machine!} /> : null}
      {projectOpen ? (
        <ProjectDetail environment={search.environment} projectId={search.project} />
      ) : null}
    </SidebarInset>
  );
}

function ProjectDetail({
  environment,
  projectId,
}: {
  readonly environment: string | undefined;
  readonly projectId: string | undefined;
}) {
  const gt = useGT();
  const projects = useProjects();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const selected = projects.find(
    (project) => project.environmentId === environment && project.id === projectId,
  );
  const environmentLabel = useEnvironmentLabel(selected?.environmentId ?? null);
  const breadcrumb = (
    <WorkspaceBreadcrumb ariaLabel={gt`Projects`}>
      <WorkspaceBreadcrumbItem>
        <Link
          to="/projects"
          className="rounded-sm hover:text-foreground focus-visible:outline-2"
        >{gt`Projects`}</Link>
      </WorkspaceBreadcrumbItem>
      <WorkspaceBreadcrumbSeparator />
      <WorkspaceBreadcrumbItem current>
        <span dir="auto" className="truncate">
          {selected?.title ?? gt`Project`}
        </span>
      </WorkspaceBreadcrumbItem>
    </WorkspaceBreadcrumb>
  );
  if (selected) {
    return (
      <ProjectDashboardView
        key={scopedProjectKey(scopeProjectRef(selected.environmentId, selected.id))}
        project={selected}
        environmentLabel={environmentLabel ?? selected.environmentId}
        breadcrumb={breadcrumb}
      />
    );
  }
  return (
    <>
      <WorkspacePageHeader electron={isElectron} className="border-b">
        {breadcrumb}
      </WorkspacePageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <WorkspacePageContainer width="wide">
          <p role="status" className="text-sm text-muted-foreground">
            {bootstrapped ? gt`This project is unavailable.` : gt`Loading…`}
          </p>
        </WorkspacePageContainer>
      </div>
    </>
  );
}

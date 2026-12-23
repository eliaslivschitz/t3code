import { workspaceAreaProps } from "../lib/workspaceFocus";
import { createFileRoute } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { NoProjectsHero } from "../components/NoProjectsHero";
import { HostedEmptyState } from "../components/HostedEmptyState";
import { ProjectDirectory } from "../components/projects/ProjectDirectory";
import { SidebarInset } from "../components/ui/sidebar";
import { useAllEnvironmentShellsBootstrapped, useProjects } from "../state/entities";
import { useEnvironments } from "../state/environments";

function ChatIndexRouteView() {
  const { authGateState } = Route.useRouteContext();
  const { environments, isReady } = useEnvironments();

  if (authGateState.status === "hosted-static") {
    if (!isReady) return null;
    if (environments.length === 0) return <HostedEmptyState />;
  }

  return <IndexHome />;
}

function IndexHome() {
  const gt = useGT();
  const projects = useProjects();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const hasOpenProject = projects.some((project) => project.archivedAt == null);
  if (!hasOpenProject) {
    return bootstrapped ? <NoProjectsHero /> : null;
  }
  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, gt`Home`)}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <ProjectDirectory />
    </SidebarInset>
  );
}

export const Route = createFileRoute("/_chat/")({
  component: ChatIndexRouteView,
});

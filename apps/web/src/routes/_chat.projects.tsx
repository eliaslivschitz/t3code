import { createFileRoute } from "@tanstack/react-router";

import { ProjectsPage } from "../components/projects/ProjectsPage";

export const Route = createFileRoute("/_chat/projects")({
  validateSearch: (
    raw: Record<string, unknown>,
  ): {
    environment?: string;
    project?: string;
    machine?: string;
  } => ({
    ...(typeof raw.machine === "string" ? { machine: raw.machine } : {}),
    ...(typeof raw.environment === "string" ? { environment: raw.environment } : {}),
    ...(typeof raw.project === "string" ? { project: raw.project } : {}),
  }),
  component: ProjectsPage,
});

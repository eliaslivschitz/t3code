import { projectLiveThreads } from "@t3tools/client-runtime/state/thread-inbox";
import { useQuietThreadShells } from "../../state/entities";
import { Link } from "@tanstack/react-router";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { ScheduledTaskId, ThreadId } from "@t3tools/contracts";
import { ProjectDashboardDom } from "@t3tools/project-dashboard-dom";
import { projectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { useGT, useLocale, useMessages } from "gt-react";

import { useEnvironment } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentSessionState } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { ProjectFavicon } from "../ProjectFavicon";
import { ProjectPreview, ThreadPreviewLookup } from "./ProjectPreview";

export function ProjectDashboardView({
  project,
  environmentLabel,
}: {
  project: EnvironmentProject;
  environmentLabel: string;
}) {
  const gt = useGT();
  const shells = useQuietThreadShells();
  const resolve = useMessages();
  const locale = useLocale();
  const { environmentId } = project;
  const environment = useEnvironment(environmentId);
  const connected = environment?.connection.phase === "connected";
  const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const { data: session, hasError: sessionError } = useEnvironmentSessionState(environmentId);
  const result = useEnvironmentQuery(
    session || sessionError
      ? serverEnvironment.projectDashboard(
          {
            environmentId,
            input: { projectId: project.id, timeZone },
          },
          sessionError ? null : session,
        )
      : null,
    resolve,
  );
  const scheduled = useEnvironmentQuery(
    connected ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} }) : null,
    resolve,
  );
  const data = result.data;
  const status = connected ? gt`Loading…` : gt`Disconnected`;
  return (
    <ProjectDashboardDom
      title={project.title}
      workspaceRoot={project.workspaceRoot}
      environmentLabel={environmentLabel}
      data={data}
      liveThreads={connected ? projectLiveThreads(shells, environmentId, project.id) : []}
      tasks={scheduled.data?.tasks.filter((task) => task.projectId === project.id) ?? []}
      taskStatus={scheduled.error ?? (scheduled.data ? null : status)}
      status={result.error || (data && connected) ? null : status}
      error={result.error}
      locale={locale}
      labels={projectDashboardLabels(resolve)}
      refreshDisabled={!connected || result.isPending}
      onRefresh={result.refresh}
      icon={<ProjectFavicon project={project} className="mt-1 size-8" />}
      preview={data && <ProjectPreview environmentId={environmentId} threads={data.threads} />}
      renderThreadPreview={(threadId) => (
        <ThreadPreviewLookup threadRef={{ environmentId, threadId: ThreadId.make(threadId) }} />
      )}
      renderLink={(target, children, className) => {
        switch (target.kind) {
          case "thread":
            return (
              <Link
                className={className}
                to="/$environmentId/$threadId"
                params={{ environmentId, threadId: target.threadId }}
              >
                {children}
              </Link>
            );
          case "archive":
            return (
              <Link
                className={className}
                to="/settings/archived"
                search={{ machine: environmentId }}
              >
                {children}
              </Link>
            );
          case "task":
            return (
              <Link
                className={className}
                to="/settings/scheduled-tasks"
                search={{
                  environmentId,
                  machine: environmentId,
                  taskId: ScheduledTaskId.make(target.taskId),
                }}
              >
                {children}
              </Link>
            );
        }
      }}
    />
  );
}

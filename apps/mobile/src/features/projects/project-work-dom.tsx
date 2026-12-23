import { ProjectTasksDom, type ProjectDashboardDomProps } from "@t3tools/project-dashboard-dom";
import type { ProjectPageAction } from "./project-page-bridge";
import type { ProjectWorkPage } from "./project-tasks-bridge";

/** The page's Topics and Tasks switch and tasks view, sending what the owner does to the app. */
export function projectWorkProps(
  work: ProjectWorkPage | undefined,
  locale: string,
  send: (action: ProjectPageAction) => void,
): Pick<ProjectDashboardDomProps, "work"> {
  if (work === undefined) return {};
  return {
    work: {
      view: work.view,
      onView: (view) => send({ kind: "work-view", view }),
      labels: work.tasks.labels,
      tasks: (
        <ProjectTasksDom
          {...work.tasks}
          locale={locale}
          onRefresh={() => send({ kind: "tasks-refresh" })}
          onBranchAction={(request) => send({ kind: "branch-action", ...request })}
          onCloseTask={(issueId) => send({ kind: "task-close", issueId })}
          onKeepTask={(issueId) => send({ kind: "task-keep", issueId })}
        />
      ),
    },
  };
}

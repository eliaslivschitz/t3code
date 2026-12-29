import { BEADS_ABANDON_REASON_MAX_LENGTH, type BeadsProjectTasks } from "@t3tools/contracts/beads";
import type { BranchActionRequest, ProjectWorkView } from "@t3tools/project-dashboard-dom/tasks";
import type { ProjectTaskLabels } from "@t3tools/shared/projectTasksCopy";

/** The Topics and Tasks switch and, while Tasks shows, its data, as the app hands it to the page. */
export type ProjectWorkPage = {
  readonly view: ProjectWorkView;
  readonly tasks: {
    readonly data: BeadsProjectTasks | null;
    readonly pending: boolean;
    readonly error: string | null;
    readonly labels: ProjectTaskLabels;
    readonly canChange: boolean;
    readonly canRefresh: boolean;
  };
};

export type ProjectTasksAction =
  | { readonly kind: "work-view"; readonly view: ProjectWorkView }
  | { readonly kind: "tasks-refresh" }
  | ({ readonly kind: "branch-action" } & BranchActionRequest)
  | { readonly kind: "task-close" | "task-keep"; readonly issueId: string };

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/** The page's tasks actions; anything else is null. The server validates each change too. */
export function parseProjectTasksAction(
  message: object & { readonly kind: unknown },
): ProjectTasksAction | null {
  const field = (name: string): unknown =>
    name in message ? (message as Record<string, unknown>)[name] : undefined;
  switch (message.kind) {
    case "work-view": {
      const view = field("view");
      return view === "topics" || view === "tasks" ? { kind: "work-view", view } : null;
    }
    case "tasks-refresh":
      return { kind: "tasks-refresh" };
    case "task-close":
    case "task-keep": {
      const issueId = field("issueId");
      return isText(issueId) ? { kind: message.kind, issueId } : null;
    }
    case "branch-action": {
      const [action, issueId, branch, reason] = ["action", "issueId", "branch", "reason"].map(
        field,
      );
      if (!isText(issueId) || !isText(branch)) return null;
      if (action === "restore") return { kind: "branch-action", action, issueId, branch };
      return action === "abandon" &&
        isText(reason) &&
        reason.trim() !== "" &&
        reason.length <= BEADS_ABANDON_REASON_MAX_LENGTH &&
        !/\p{Cc}/u.test(reason)
        ? { kind: "branch-action", action, issueId, branch, reason }
        : null;
    }
    default:
      return null;
  }
}

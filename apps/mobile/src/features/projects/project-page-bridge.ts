import type { ComponentProps } from "react";
import {
  isProjectDirectoryDensity,
  type ProjectDirectoryDensity,
} from "@t3tools/client-runtime/semantic-zoom";
import type {
  ProjectDashboardDom,
  ProjectPulseFilter,
  ProjectDirectoryDom,
  ProjectDirectoryBoard,
  ProjectDashboardTarget,
} from "@t3tools/project-dashboard-dom";
import type { HtmlRenderTheme } from "@t3tools/shared/htmlRender";
import { isProjectLinkUrl } from "@t3tools/shared/projectDashboardCopy";
import {
  parseProjectTasksAction,
  type ProjectTasksAction,
  type ProjectWorkPage,
} from "./project-tasks-bridge";

type Directory = ComponentProps<typeof ProjectDirectoryDom>;
type Dashboard = ComponentProps<typeof ProjectDashboardDom>;

export const projectPageOrigin = "https://project-dashboard.invalid";
// Android's modern bridge supplies the origin; older implementations supply the document URL.
export function isProjectPageUrl(url: string) {
  return url === projectPageOrigin || url === projectPageOrigin + "/";
}

export type ProjectPage =
  | {
      readonly kind: "directory";
      readonly content: Pick<
        Directory,
        | "projects"
        | "labels"
        | "emptyMessage"
        | "query"
        | "sort"
        | "density"
        | "rail"
        | "selectLabel"
      > & {
        /** The selection keys ticked, as the thread list filter has them. Absent: no ticks. */
        readonly selected?: ReadonlyArray<string>;
        /** Enables in-document two-finger pinch and ctrl/cmd-wheel density zoom. */
        readonly zoomable?: boolean;
      };
    }
  | {
      readonly kind: "picker";
      readonly content: Pick<ComponentProps<typeof ProjectDirectoryBoard>, "rows" | "labels">;
      readonly disabled: boolean;
    }
  | {
      readonly kind: "dashboard";
      readonly content: Pick<
        Dashboard,
        | "environmentLabel"
        | "data"
        | "status"
        | "error"
        | "locale"
        | "labels"
        | "detailPending"
        | "marks"
        | "showUsage"
        | "hideThreads"
        | "links"
        | "scripts"
        | "projectFileInvalid"
        | "repo"
        | "openPullRequests"
        | "tasksSummary"
        | "scheduledTasks"
        | "sinceVisit"
        | "pulseFilter"
        | "openOnly"
        | "hideFooter"
      >;
      readonly work?: ProjectWorkPage;
    };

export type ProjectPageState = {
  readonly page: ProjectPage;
  readonly theme: HtmlRenderTheme;
  readonly fontSize: number;
  readonly locale: string;
  readonly bottomInset: number;
};

export type ProjectPageAction =
  | ProjectTasksAction
  | ProjectDashboardTarget
  | { readonly kind: "ready" | "settings" }
  | { readonly kind: "toggle-project"; readonly selectionKey: string }
  | { readonly kind: "density"; readonly density: ProjectDirectoryDensity }
  | { readonly kind: "open-only"; readonly openOnly: boolean }
  | { readonly kind: "pulse-filter"; readonly filter: ProjectPulseFilter }
  | { readonly kind: "open-scheduled-task"; readonly taskId: string }
  | { readonly kind: "height"; readonly height: number }
  | { readonly kind: "open-link"; readonly url: string };

function isPulseFilter(value: unknown): value is ProjectPulseFilter {
  return (
    value === null ||
    value === "needsYou" ||
    value === "running" ||
    value === "prs" ||
    value === "history"
  );
}

export function parseProjectPageAction(raw: string): ProjectPageAction | null {
  let message: unknown;
  try {
    message = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof message !== "object" || message === null || !("kind" in message)) return null;
  switch (message.kind) {
    case "ready":
    case "settings":
      return { kind: message.kind };
    case "height":
      return "height" in message &&
        typeof message.height === "number" &&
        Number.isFinite(message.height)
        ? { kind: "height", height: message.height }
        : null;
    case "project":
      return "environmentId" in message &&
        typeof message.environmentId === "string" &&
        "projectId" in message &&
        typeof message.projectId === "string"
        ? { kind: "project", environmentId: message.environmentId, projectId: message.projectId }
        : null;
    case "toggle-project":
      return "selectionKey" in message &&
        typeof message.selectionKey === "string" &&
        message.selectionKey !== ""
        ? { kind: "toggle-project", selectionKey: message.selectionKey }
        : null;
    case "density":
      return "density" in message && isProjectDirectoryDensity(message.density)
        ? { kind: "density", density: message.density }
        : null;
    case "thread":
      return "threadId" in message && typeof message.threadId === "string"
        ? { kind: "thread", threadId: message.threadId }
        : null;
    case "open-only":
      return "openOnly" in message && typeof message.openOnly === "boolean"
        ? { kind: "open-only", openOnly: message.openOnly }
        : null;
    case "pulse-filter":
      return "filter" in message && isPulseFilter(message.filter)
        ? { kind: "pulse-filter", filter: message.filter }
        : null;
    case "open-scheduled-task":
      return "taskId" in message && typeof message.taskId === "string" && message.taskId !== ""
        ? { kind: "open-scheduled-task", taskId: message.taskId }
        : null;
    case "open-link":
      return "url" in message && isProjectLinkUrl(message.url)
        ? { kind: "open-link", url: message.url }
        : null;
    default:
      return parseProjectTasksAction(message);
  }
}

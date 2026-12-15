import type { ComponentProps } from "react";
import type {
  ProjectDashboardDom,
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
      readonly content: Pick<Directory, "groups" | "labels" | "emptyMessage" | "query" | "sort">;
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
  | { readonly kind: "height"; readonly height: number }
  | { readonly kind: "open-link"; readonly url: string };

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
    case "thread":
      return "threadId" in message && typeof message.threadId === "string"
        ? { kind: "thread", threadId: message.threadId }
        : null;
    case "open-link":
      return "url" in message && isProjectLinkUrl(message.url)
        ? { kind: "open-link", url: message.url }
        : null;
    default:
      return parseProjectTasksAction(message);
  }
}

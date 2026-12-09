import type { ComponentProps } from "react";
import type {
  ProjectDashboardDom,
  ProjectDirectoryDom,
  ProjectDirectoryBoard,
  ProjectDashboardTarget,
} from "@t3tools/project-dashboard-dom";
import type { HtmlRenderTheme } from "@t3tools/shared/htmlRender";
import { threadTopicInput } from "@t3tools/shared/projectDashboardCopy";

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
      readonly iconDataUrl: string | null;
      readonly iconText: string | null;
      readonly content: Pick<
        Dashboard,
        | "title"
        | "workspaceRoot"
        | "environmentLabel"
        | "data"
        | "liveThreads"
        | "tasks"
        | "taskStatus"
        | "status"
        | "error"
        | "locale"
        | "labels"
        | "refreshDisabled"
        | "detailPending"
        | "marks"
        | "client"
        | "showWhatsApp"
        | "lastVisitedAt"
        | "organizingTopics"
      >;
      readonly topicActions?: {
        readonly organize?: boolean;
        readonly move?: boolean;
        readonly rename?: boolean;
      };
      readonly preview: {
        readonly threadId: string;
        readonly title: string;
        readonly action: string | null;
      } | null;
    };

export type ProjectPageState = {
  readonly page: ProjectPage;
  readonly theme: HtmlRenderTheme;
  readonly fontSize: number;
  readonly locale: string;
  readonly bottomInset: number;
};

export type ProjectPageAction =
  | ProjectDashboardTarget
  | { readonly kind: "ready" | "refresh" | "settings" }
  | { readonly kind: "expand"; readonly threadId: string | null }
  | { readonly kind: "preview"; readonly threadId: string }
  | { readonly kind: "organizeTopics" }
  | { readonly kind: "moveThread"; readonly threadId: string; readonly topic: string | null }
  | { readonly kind: "renameTopic"; readonly from: string; readonly to: string };

export function dispatchProjectTopicAction(
  action: ProjectPageAction,
  canEdit: boolean,
  commands: {
    readonly organize: () => void;
    readonly move: (threadId: string, topic: string | null) => void;
    readonly rename: (from: string, to: string) => void;
  },
) {
  if (!canEdit) return;
  switch (action.kind) {
    case "organizeTopics":
      commands.organize();
      return;
    case "moveThread":
      commands.move(action.threadId, action.topic);
      return;
    case "renameTopic":
      commands.rename(action.from, action.to);
      return;
    default:
      return;
  }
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
    case "refresh":
    case "archive":
    case "whatsapp":
    case "settings":
      return { kind: message.kind };
    case "project":
      return "environmentId" in message &&
        typeof message.environmentId === "string" &&
        "projectId" in message &&
        typeof message.projectId === "string"
        ? { kind: "project", environmentId: message.environmentId, projectId: message.projectId }
        : null;
    case "expand":
      return "threadId" in message &&
        (message.threadId === null || typeof message.threadId === "string")
        ? { kind: "expand", threadId: message.threadId }
        : null;
    case "thread":
    case "preview":
      return "threadId" in message && typeof message.threadId === "string"
        ? { kind: message.kind, threadId: message.threadId }
        : null;
    case "task":
      return "taskId" in message && typeof message.taskId === "string"
        ? { kind: "task", taskId: message.taskId }
        : null;
    case "organizeTopics":
      return { kind: "organizeTopics" };
    // The page is untrusted input: topic names must be ones the server would accept.
    case "moveThread": {
      if (!("threadId" in message) || typeof message.threadId !== "string" || !message.threadId)
        return null;
      if (!("topic" in message)) return null;
      if (message.topic === null)
        return { kind: "moveThread", threadId: message.threadId, topic: null };
      const topic = threadTopicInput(message.topic);
      return topic ? { kind: "moveThread", threadId: message.threadId, topic } : null;
    }
    case "renameTopic": {
      const from = "from" in message ? threadTopicInput(message.from) : null;
      const to = "to" in message ? threadTopicInput(message.to) : null;
      return from && to ? { kind: "renameTopic", from, to } : null;
    }
    default:
      return null;
  }
}

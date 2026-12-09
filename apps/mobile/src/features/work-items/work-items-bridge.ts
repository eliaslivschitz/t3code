import { ProjectId, ThreadId, type WorkItemHome, type WorkItemStatus } from "@t3tools/contracts";
import type { HtmlRenderTheme } from "@t3tools/shared/htmlRender";
import type {
  WorkItemsEnvironmentInput,
  WorkItemsRestoreDraft,
  WorkItemsUndoState,
} from "@t3tools/work-items-dom";

export const workItemsPageOrigin = "https://work-items.invalid";

// Android's modern bridge supplies the origin; older implementations supply the document URL.
export function isWorkItemsPageUrl(url: string): boolean {
  return url === workItemsPageOrigin || url === `${workItemsPageOrigin}/`;
}

export interface WorkItemsPagePayload {
  readonly environments: ReadonlyArray<WorkItemsEnvironmentInput>;
  readonly connectedWithoutReadAccess: boolean;
  readonly isPending: boolean;
  readonly error: string | null;
  readonly truncated: boolean;
  readonly totalCount: number;
  readonly actionError: string | null;
  readonly lastDeleted: WorkItemsUndoState | null;
  readonly restoreDraft: WorkItemsRestoreDraft | null;
}

export interface WorkItemsPageState {
  readonly page: WorkItemsPagePayload;
  readonly theme: HtmlRenderTheme;
  readonly fontSize: number;
  readonly locale: string;
  readonly bottomInset: number;
}

export type WorkItemsPageAction =
  | { readonly kind: "ready" }
  | { readonly kind: "retry" }
  | { readonly kind: "dismissUndo" }
  | { readonly kind: "dismissActionError" }
  | {
      readonly kind: "create";
      readonly environmentId: string;
      readonly title: string;
      readonly home: WorkItemHome;
    }
  | {
      readonly kind: "toggle";
      readonly environmentId: string;
      readonly id: string;
      readonly status: WorkItemStatus;
    }
  | { readonly kind: "delete"; readonly environmentId: string; readonly id: string }
  | { readonly kind: "restore"; readonly environmentId: string; readonly id: string };

const VALID_STATUSES: ReadonlySet<string> = new Set<WorkItemStatus>([
  "todo",
  "in_progress",
  "done",
  "canceled",
]);

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function parseWorkItemHome(value: unknown): WorkItemHome | null {
  if (typeof value !== "object" || value === null || !("_tag" in value)) return null;
  switch (value._tag) {
    case "environment":
      return { _tag: "environment" };
    case "project": {
      const candidate = value as { projectId?: unknown };
      if (!isNonEmptyString(candidate.projectId)) return null;
      return { _tag: "project", projectId: ProjectId.make(candidate.projectId) };
    }
    case "thread": {
      const candidate = value as { threadId?: unknown };
      if (!isNonEmptyString(candidate.threadId)) return null;
      return { _tag: "thread", threadId: ThreadId.make(candidate.threadId) };
    }
    default:
      return null;
  }
}

export function parseWorkItemsPageAction(raw: string): WorkItemsPageAction | null {
  let message: unknown;
  try {
    message = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof message !== "object" || message === null || !("kind" in message)) return null;
  const record = message as Record<string, unknown>;
  switch (record.kind) {
    case "ready":
    case "retry":
    case "dismissUndo":
    case "dismissActionError":
      return { kind: record.kind };
    case "create": {
      const home = parseWorkItemHome(record.home);
      if (
        !isNonEmptyString(record.environmentId) ||
        !isNonEmptyString(record.title) ||
        home === null
      ) {
        return null;
      }
      return {
        kind: "create",
        environmentId: record.environmentId,
        title: record.title,
        home,
      };
    }
    case "toggle":
      if (
        !isNonEmptyString(record.environmentId) ||
        !isNonEmptyString(record.id) ||
        typeof record.status !== "string" ||
        !VALID_STATUSES.has(record.status)
      ) {
        return null;
      }
      return {
        kind: "toggle",
        environmentId: record.environmentId,
        id: record.id,
        status: record.status as WorkItemStatus,
      };
    case "delete":
    case "restore":
      if (!isNonEmptyString(record.environmentId) || !isNonEmptyString(record.id)) {
        return null;
      }
      return {
        kind: record.kind,
        environmentId: record.environmentId,
        id: record.id,
      };
    default:
      return null;
  }
}

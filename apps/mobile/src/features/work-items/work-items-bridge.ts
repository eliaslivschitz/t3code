import type { WorkItemStatus } from "@t3tools/contracts";
import type { HtmlRenderTheme } from "@t3tools/shared/htmlRender";
import type {
  WorkItemsDetailState,
  WorkItemsEnvironmentInput,
  WorkItemsExpandedRef,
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
  readonly expanded: WorkItemsExpandedRef | null;
  readonly expandedDetail: WorkItemsDetailState | null;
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
      readonly kind: "toggle";
      readonly environmentId: string;
      readonly id: string;
      readonly status: WorkItemStatus;
    }
  | { readonly kind: "delete"; readonly environmentId: string; readonly id: string }
  | { readonly kind: "restore"; readonly environmentId: string; readonly id: string }
  | { readonly kind: "expand"; readonly environmentId: string; readonly id: string }
  | { readonly kind: "collapse" }
  | { readonly kind: "openThread"; readonly environmentId: string; readonly threadId: string };

const VALID_STATUSES: ReadonlySet<string> = new Set<WorkItemStatus>([
  "todo",
  "in_progress",
  "done",
  "canceled",
]);

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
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
    case "collapse":
      return { kind: record.kind };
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
    case "openThread":
      if (!isNonEmptyString(record.environmentId) || !isNonEmptyString(record.threadId)) {
        return null;
      }
      return {
        kind: "openThread",
        environmentId: record.environmentId,
        threadId: record.threadId,
      };
    case "delete":
    case "restore":
    case "expand":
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

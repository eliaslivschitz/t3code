import type { ThreadGraphEdgeKind, TopGitGraphSnapshot } from "@t3tools/contracts/topGitGraph";
import type { HtmlRenderTheme } from "@t3tools/shared/htmlRender";
import type { ThreadGraphDomStrings } from "@t3tools/thread-graph-dom";

export const threadGraphOrigin = "https://thread-graph.invalid";

export function isThreadGraphUrl(url: string): boolean {
  return url === threadGraphOrigin || url === threadGraphOrigin + "/";
}

export interface ThreadGraphBridgeMeta {
  readonly loading: boolean;
  readonly error: string | null;
  readonly titleMode: "original" | "concise";
  readonly theme: HtmlRenderTheme;
  readonly fontSize: number;
  readonly locale: string;
  readonly bottomInset: number;
  readonly strings?: Partial<ThreadGraphDomStrings>;
}

export interface ThreadGraphBridgeState extends ThreadGraphBridgeMeta {
  readonly snapshot: TopGitGraphSnapshot | null;
}

export type ThreadGraphBridgeAction =
  | { readonly kind: "ready" }
  | { readonly kind: "refresh" }
  | { readonly kind: "open-thread"; readonly threadId: string }
  | { readonly kind: "open-pr-url"; readonly url: string }
  | {
      readonly kind: "link-threads";
      readonly sourceThreadId: string;
      readonly targetThreadId: string;
      readonly edgeKind: ThreadGraphEdgeKind;
      readonly reason?: string;
    }
  | { readonly kind: "unlink-threads"; readonly edgeId: string };

const VALID_EDGE_KINDS = new Set<string>([
  "related_to",
  "split_from",
  "feeds_spec",
  "blocks",
  "supersedes",
]);

export function isSafeHttpsUrl(raw: string): boolean {
  try {
    return new URL(raw).protocol === "https:";
  } catch {
    return false;
  }
}

export function parseThreadGraphBridgeAction(raw: string): ThreadGraphBridgeAction | null {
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
      return { kind: "ready" };
    case "refresh":
      return { kind: "refresh" };
    case "open-thread":
      return typeof record.threadId === "string" && record.threadId.length > 0
        ? { kind: "open-thread", threadId: record.threadId }
        : null;
    case "open-pr-url":
      return typeof record.url === "string" && isSafeHttpsUrl(record.url)
        ? { kind: "open-pr-url", url: record.url }
        : null;
    case "link-threads":
      return typeof record.sourceThreadId === "string" &&
        typeof record.targetThreadId === "string" &&
        typeof record.edgeKind === "string" &&
        VALID_EDGE_KINDS.has(record.edgeKind)
        ? {
            kind: "link-threads",
            sourceThreadId: record.sourceThreadId,
            targetThreadId: record.targetThreadId,
            edgeKind: record.edgeKind as ThreadGraphEdgeKind,
            ...(typeof record.reason === "string" && record.reason.length > 0
              ? { reason: record.reason }
              : {}),
          }
        : null;
    case "unlink-threads":
      return typeof record.edgeId === "string" && record.edgeId.length > 0
        ? { kind: "unlink-threads", edgeId: record.edgeId }
        : null;
    default:
      return null;
  }
}

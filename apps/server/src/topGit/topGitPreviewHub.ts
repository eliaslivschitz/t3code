import type { TopGitIntakePreviewEvent, TopGitIntakeSplitTopic } from "@t3tools/contracts";

export interface PendingTopGitSplitEntry {
  readonly previewId: string;
  readonly threadId: string;
  readonly sourceEventId: string;
  readonly root: string;
  readonly projectLabel: string;
  readonly owner: string;
  readonly sourceMessageLink: string;
  readonly decisionId?: string;
  readonly originalText: string;
  readonly topics: readonly TopGitIntakeSplitTopic[];
  readonly createdAt: string;
}

interface TrackedPendingSplit {
  readonly entry: PendingTopGitSplitEntry;
  status: "pending" | "running";
}

export type ClaimPendingSplitResult =
  | { readonly status: "claimed"; readonly entry: PendingTopGitSplitEntry }
  | { readonly status: "missing" }
  | { readonly status: "busy" }
  | { readonly status: "thread-mismatch" };

const activePreviews = new Map<string, TopGitIntakePreviewEvent>();
const pendingSplits = new Map<string, TrackedPendingSplit>();
const listeners = new Set<(event: TopGitIntakePreviewEvent) => void>();

export function publishTopGitIntakePreview(event: TopGitIntakePreviewEvent): void {
  if (event.phase === "done" || event.phase === "dismissed") {
    activePreviews.delete(event.previewId);
    pendingSplits.delete(event.previewId);
  } else {
    activePreviews.set(event.previewId, event);
  }
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // Never let a single disconnected subscriber break preview delivery.
    }
  }
}

export function subscribeTopGitIntakePreviews(
  listener: (event: TopGitIntakePreviewEvent) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function listActiveTopGitIntakePreviews(
  threadId?: string,
): readonly TopGitIntakePreviewEvent[] {
  const results: TopGitIntakePreviewEvent[] = [];
  for (const event of activePreviews.values()) {
    if (threadId === undefined || event.threadId === threadId) {
      results.push(event);
    }
  }
  return results;
}

export function registerPendingTopGitSplit(entry: PendingTopGitSplitEntry): void {
  pendingSplits.set(entry.previewId, { entry, status: "pending" });
}

/**
 * Atomically claims a pending split (CAS `pending` -> `running`) and verifies `threadId` ownership
 * so concurrent confirm/dismiss calls or cross-thread callers cannot interfere.
 */
export function claimPendingTopGitSplit(
  previewId: string,
  threadId: string,
): ClaimPendingSplitResult {
  const tracked = pendingSplits.get(previewId);
  if (tracked === undefined) {
    return { status: "missing" };
  }
  if (tracked.entry.threadId !== threadId) {
    return { status: "thread-mismatch" };
  }
  if (tracked.status === "running") {
    return { status: "busy" };
  }
  tracked.status = "running";
  return { status: "claimed", entry: tracked.entry };
}

export function releasePendingTopGitSplit(previewId: string): void {
  pendingSplits.delete(previewId);
}

export function clearTopGitPreviewHubForTests(): void {
  activePreviews.clear();
  pendingSplits.clear();
  listeners.clear();
}

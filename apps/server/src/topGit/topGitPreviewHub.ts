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

const activePreviews = new Map<string, TopGitIntakePreviewEvent>();
const pendingSplits = new Map<string, PendingTopGitSplitEntry>();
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
  pendingSplits.set(entry.previewId, entry);
}

export function takePendingTopGitSplit(previewId: string): PendingTopGitSplitEntry | undefined {
  const entry = pendingSplits.get(previewId);
  if (entry !== undefined) {
    pendingSplits.delete(previewId);
  }
  return entry;
}

export function clearTopGitPreviewHubForTests(): void {
  activePreviews.clear();
  pendingSplits.clear();
  listeners.clear();
}

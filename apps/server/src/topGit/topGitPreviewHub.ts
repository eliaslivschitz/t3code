import type { TopGitIntakePreviewEvent, TopGitIntakeSplitTopic } from "@t3tools/contracts";

export interface PendingTopGitSplitEntry {
  readonly previewId: string;
  readonly commandKey?: string;
  readonly threadId: string;
  readonly sourceEventId: string;
  readonly root: string;
  readonly projectLabel: string;
  readonly owner: string;
  readonly sourceMessageLink: string;
  readonly decisionId?: string;
  readonly originalText: string;
  readonly topics: readonly TopGitIntakeSplitTopic[];
  readonly previewEvent?: TopGitIntakePreviewEvent;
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

export type CancelActivePreviewResult =
  | { readonly status: "cancelled"; readonly sourceEventId: string }
  | { readonly status: "missing" }
  | { readonly status: "thread-mismatch" };

const MAX_CANCELLED_PREVIEW_IDS = 500;
const MAX_COMPLETED_PREVIEWS_PER_THREAD = 3;
const MAX_COMPLETED_PREVIEWS_TOTAL = 40;
const activePreviews = new Map<string, TopGitIntakePreviewEvent>();
const activePreviewRoots = new Map<string, string>();
const pendingSplits = new Map<string, TrackedPendingSplit>();
const cancelledPreviews = new Set<string>();
const cancelWatchers = new Map<string, Set<(cancelled: boolean) => void>>();
const listeners = new Set<(event: TopGitIntakePreviewEvent) => void>();

export function watchTopGitIntakePreviewCancel(
  previewId: string,
  listener: (cancelled: boolean) => void,
): () => void {
  let set = cancelWatchers.get(previewId);
  if (set === undefined) {
    set = new Set();
    cancelWatchers.set(previewId, set);
  }
  set.add(listener);
  return () => {
    const current = cancelWatchers.get(previewId);
    if (current === undefined) return;
    current.delete(listener);
    if (current.size === 0) cancelWatchers.delete(previewId);
  };
}

function notifyCancelWatchers(previewId: string, cancelled: boolean): void {
  const watchers = cancelWatchers.get(previewId);
  if (watchers === undefined) return;
  for (const watcher of watchers) {
    try {
      watcher(cancelled);
    } catch {
      // Never let a single watcher failure block cancellation tracking.
    }
  }
}

export function markTopGitIntakePreviewCancelled(previewId: string): void {
  cancelledPreviews.add(previewId);
  if (cancelledPreviews.size > MAX_CANCELLED_PREVIEW_IDS) {
    const oldest = cancelledPreviews.values().next().value;
    if (oldest !== undefined) cancelledPreviews.delete(oldest);
  }
  notifyCancelWatchers(previewId, true);
}

export function unmarkTopGitIntakePreviewCancelled(previewId: string): void {
  cancelledPreviews.delete(previewId);
  notifyCancelWatchers(previewId, false);
}

export function isTopGitIntakePreviewCancelled(previewId: string): boolean {
  return cancelledPreviews.has(previewId);
}

export function hasActiveTopGitIntakePreview(previewId: string): boolean {
  return activePreviews.has(previewId);
}

function hasNavigableTopGitPreviewTarget(event: TopGitIntakePreviewEvent): boolean {
  return event.topics.some(
    (topic) => topic.targetThreadId !== undefined && topic.targetThreadId !== event.threadId,
  );
}

function pruneCompletedPreviews(threadId: string): void {
  const threadDoneIds: string[] = [];
  const allDoneIds: string[] = [];
  for (const [id, item] of activePreviews.entries()) {
    if (item.phase !== "done") continue;
    allDoneIds.push(id);
    if (item.threadId === threadId) {
      threadDoneIds.push(id);
    }
  }
  while (threadDoneIds.length > MAX_COMPLETED_PREVIEWS_PER_THREAD) {
    const oldest = threadDoneIds.shift();
    if (oldest !== undefined) activePreviews.delete(oldest);
  }
  while (allDoneIds.length > MAX_COMPLETED_PREVIEWS_TOTAL) {
    const oldest = allDoneIds.shift();
    if (oldest !== undefined) activePreviews.delete(oldest);
  }
}

export function publishTopGitIntakePreview(event: TopGitIntakePreviewEvent, root?: string): void {
  // Never let an in-flight triage resurrect a preview the user already dismissed.
  if (cancelledPreviews.has(event.previewId) && event.phase !== "dismissed") {
    return;
  }
  if (event.phase === "dismissed") {
    activePreviews.delete(event.previewId);
    activePreviewRoots.delete(event.previewId);
    pendingSplits.delete(event.previewId);
  } else if (event.phase === "done") {
    activePreviewRoots.delete(event.previewId);
    pendingSplits.delete(event.previewId);
    if (hasNavigableTopGitPreviewTarget(event)) {
      // Re-insert so Map iteration order tracks most-recently completed previews.
      activePreviews.delete(event.previewId);
      activePreviews.set(event.previewId, event);
      pruneCompletedPreviews(event.threadId);
    } else {
      activePreviews.delete(event.previewId);
    }
  } else {
    activePreviews.set(event.previewId, event);
    if (root !== undefined && root.trim().length > 0) {
      activePreviewRoots.set(event.previewId, root);
    }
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

/** Registers a pending split without overwriting an already-running claim or cancelled preview. */
export function registerPendingTopGitSplit(entry: PendingTopGitSplitEntry): boolean {
  if (cancelledPreviews.has(entry.previewId)) return false;
  const existing = pendingSplits.get(entry.previewId);
  if (existing !== undefined && existing.status === "running") {
    return false;
  }
  pendingSplits.set(entry.previewId, { entry, status: "pending" });
  return true;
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

/** Restores a running claim back to `pending` when confirm/keep fails so the user can retry. */
export function restorePendingTopGitSplit(previewId: string, now: string): void {
  const tracked = pendingSplits.get(previewId);
  if (tracked === undefined) return;
  tracked.status = "pending";
  if (tracked.entry.previewEvent !== undefined) {
    publishTopGitIntakePreview({
      ...tracked.entry.previewEvent,
      phase: "awaiting-confirm",
      requiresConfirm: true,
      updatedAt: now,
    });
  }
}

export function releasePendingTopGitSplit(previewId: string): void {
  pendingSplits.delete(previewId);
}

export function peekActiveTopGitIntakePreview(
  previewId: string,
  threadId: string,
):
  | {
      readonly status: "active";
      readonly sourceEventId: string;
      readonly root: string | null;
      readonly phase: TopGitIntakePreviewEvent["phase"];
    }
  | { readonly status: "missing" }
  | { readonly status: "thread-mismatch" } {
  const active = activePreviews.get(previewId);
  if (active === undefined) {
    return { status: "missing" };
  }
  if (active.threadId !== threadId) {
    return { status: "thread-mismatch" };
  }
  return {
    status: "active",
    sourceEventId: active.sourceEventId,
    root: activePreviewRoots.get(previewId) ?? null,
    phase: active.phase,
  };
}

/**
 * Cancels an active in-flight preview (`triaging` / `routing`) owned by `threadId` so Dismiss
 * works immediately and prevents later triage phases from resurrecting the card.
 */
export function cancelActiveTopGitIntakePreview(
  previewId: string,
  threadId: string,
  now: string,
): CancelActivePreviewResult {
  const active = activePreviews.get(previewId);
  if (active === undefined) {
    return { status: "missing" };
  }
  if (active.threadId !== threadId) {
    return { status: "thread-mismatch" };
  }
  markTopGitIntakePreviewCancelled(previewId);
  publishTopGitIntakePreview({
    previewId: active.previewId,
    threadId: active.threadId,
    sourceEventId: active.sourceEventId,
    phase: "dismissed",
    ...(active.decisionId ? { decisionId: active.decisionId } : {}),
    requiresConfirm: false,
    questions: [],
    topics: [],
    summary: null,
    updatedAt: now,
  });
  return { status: "cancelled", sourceEventId: active.sourceEventId };
}

export function clearTopGitPreviewHubForTests(): void {
  activePreviews.clear();
  activePreviewRoots.clear();
  pendingSplits.clear();
  cancelledPreviews.clear();
  cancelWatchers.clear();
  listeners.clear();
}

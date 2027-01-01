import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import {
  isQuickDictationThread,
  NOTIFICATION_DISMISSED_TAG,
  quickDictationRequestSnippet,
  threadTopicFromTags,
  threadTopicKey,
} from "@t3tools/contracts/threadTags";

import * as DateTime from "effect/DateTime";

import { scopedProjectKey } from "../environment/scoped.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { effectiveSnoozed } from "./threadSettled.ts";
import { toSortableTimestamp } from "./threadSort.ts";
import { hasUnseenCompletion, resolveThreadListRowStatus } from "./threadStatus.ts";

export type QuickDictationFeedSort = "created" | "updated" | "unread";

export type QuickDictationFeedStatus = "unseen-reply" | "attention" | "working" | "failed" | "read";

export type QuickDictationFeedCategory =
  | { readonly kind: "all"; readonly key: "all"; readonly count: number }
  | { readonly kind: "unread"; readonly key: "unread"; readonly count: number }
  | { readonly kind: "dismissed"; readonly key: "dismissed"; readonly count: number }
  | {
      readonly kind: "topic";
      readonly key: string;
      readonly topicKey: string;
      readonly label: string;
      readonly count: number;
    }
  | {
      readonly kind: "project";
      readonly key: string;
      readonly projectKey: string;
      readonly environmentId: EnvironmentId;
      readonly projectId: ProjectId;
      readonly label: string;
      readonly count: number;
    };

export interface QuickDictationFeedItem {
  readonly kind: "thread";
  readonly key: string;
  readonly thread: EnvironmentThreadShell;
  readonly status: QuickDictationFeedStatus;
  readonly isUnread: boolean;
  readonly summary: string;
  readonly topic: string | null;
  readonly topicKey: string | null;
  readonly projectKey: string;
  readonly projectLabel: string;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface PendingQuickDictationFeedItem {
  readonly kind: "pending";
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly threadId: EnvironmentThreadShell["id"];
  readonly projectKey: string;
  readonly projectLabel: string;
  readonly summary: string;
  readonly createdAt: string;
  readonly createdAtMs: number;
}

export type QuickDictationFeedEntry = QuickDictationFeedItem | PendingQuickDictationFeedItem;

function resolveQuickDictationFeedStatus(thread: EnvironmentThreadShell): QuickDictationFeedStatus {
  const rowStatus = resolveThreadListRowStatus(thread);
  if (
    rowStatus === "approval" ||
    rowStatus === "input" ||
    rowStatus === "action" ||
    rowStatus === "request"
  ) {
    return "attention";
  }
  if (rowStatus === "failed" || rowStatus === "limited") return "failed";
  if (rowStatus === "preparing" || rowStatus === "working" || rowStatus === "waiting") {
    return "working";
  }
  if (hasUnseenCompletion(thread)) return "unseen-reply";
  return "read";
}

function isUnreadStatus(status: QuickDictationFeedStatus): boolean {
  return status === "unseen-reply" || status === "attention" || status === "failed";
}

function threadTimestampMs(thread: EnvironmentThreadShell): {
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
} {
  const createdAtMs = toSortableTimestamp(thread.createdAt) ?? 0;
  const completedAtMs = toSortableTimestamp(thread.latestRun?.completedAt ?? undefined) ?? 0;
  const updatedAtMs = Math.max(
    createdAtMs,
    completedAtMs,
    toSortableTimestamp(thread.updatedAt) ?? 0,
  );
  return { createdAtMs, updatedAtMs };
}

export function buildQuickDictationFeed(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  /** The current time, for telling a snoozed thread from one that woke. */
  readonly nowMs: number;
  readonly projectLabels: ReadonlyMap<string, string>;
  readonly pending?: ReadonlyArray<{
    readonly key: string;
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly threadId: EnvironmentThreadShell["id"];
    readonly text: string;
    readonly createdAt: string;
  }>;
  readonly sort?: QuickDictationFeedSort;
  readonly categoryKey?: string;
  readonly selectedEnvironmentId?: EnvironmentId | null;
  readonly selectedProjectKeys?: ReadonlySet<string> | null;
}): {
  readonly items: ReadonlyArray<QuickDictationFeedEntry>;
  /** Every notification that was not dismissed. */
  readonly allItems: ReadonlyArray<QuickDictationFeedItem>;
  readonly categories: ReadonlyArray<QuickDictationFeedCategory>;
  readonly activeCategoryKey: string;
  readonly unreadCount: number;
} {
  const sort = input.sort ?? "created";
  const categoryKey = input.categoryKey ?? "all";
  const now = DateTime.formatIso(DateTime.makeUnsafe(input.nowMs));
  const threadKeys = new Set<string>();
  const allItems: QuickDictationFeedItem[] = [];
  const dismissedItems: QuickDictationFeedItem[] = [];

  for (const thread of input.threads) {
    if (thread.deletedAt || thread.archivedAt || !isListedThreadLineage(thread.lineage)) continue;
    const tags = thread.source.tags;
    if (!isQuickDictationThread(tags)) continue;
    const projectKey = scopedProjectKey(thread);
    const projectLabel = input.projectLabels.get(projectKey) ?? projectKey;
    const topic = threadTopicFromTags(tags);
    const topicKey = topic === null ? null : threadTopicKey(topic) || null;
    const status = resolveQuickDictationFeedStatus(thread);
    const { createdAtMs, updatedAtMs } = threadTimestampMs(thread);
    const serverSummary = thread.source.requestSummary?.trim();
    const summary = serverSummary ? serverSummary : thread.title;
    const key = `${thread.environmentId}:${thread.id}`;
    threadKeys.add(key);
    const dismissed = tags?.includes(NOTIFICATION_DISMISSED_TAG) === true;
    (dismissed ? dismissedItems : allItems).push({
      kind: "thread",
      key,
      thread,
      status,
      isUnread:
        isUnreadStatus(status) &&
        thread.settledOverride !== "settled" &&
        !effectiveSnoozed(thread, { now }),
      summary,
      topic,
      topicKey,
      projectKey,
      projectLabel,
      createdAtMs,
      updatedAtMs,
    });
  }

  const pendingItems: PendingQuickDictationFeedItem[] = [];
  for (const entry of input.pending ?? []) {
    const key = `${entry.environmentId}:${entry.threadId}`;
    if (threadKeys.has(key)) continue;
    const projectKey = scopedProjectKey(entry);
    pendingItems.push({
      kind: "pending",
      key,
      environmentId: entry.environmentId,
      projectId: entry.projectId,
      threadId: entry.threadId,
      projectKey,
      projectLabel: input.projectLabels.get(projectKey) ?? projectKey,
      summary: quickDictationRequestSnippet(entry.text),
      createdAt: entry.createdAt,
      createdAtMs: toSortableTimestamp(entry.createdAt) ?? 0,
    });
  }

  const unreadCount = allItems.reduce((sum, item) => sum + (item.isUnread ? 1 : 0), 0);
  const matchesScope = (entry: {
    readonly environmentId: EnvironmentId;
    readonly projectKey: string;
  }): boolean => {
    if (
      input.selectedEnvironmentId != null &&
      entry.environmentId !== input.selectedEnvironmentId
    ) {
      return false;
    }
    if (input.selectedProjectKeys != null && !input.selectedProjectKeys.has(entry.projectKey)) {
      return false;
    }
    return true;
  };
  const scopedItems = allItems.filter((item) =>
    matchesScope({ environmentId: item.thread.environmentId, projectKey: item.projectKey }),
  );
  const scopedPending = pendingItems.filter(matchesScope);
  const scopedDismissed = dismissedItems.filter((item) =>
    matchesScope({ environmentId: item.thread.environmentId, projectKey: item.projectKey }),
  );

  const topicCounts = new Map<string, { label: string; count: number }>();
  const projectCounts = new Map<
    string,
    { environmentId: EnvironmentId; projectId: ProjectId; label: string; count: number }
  >();
  for (const item of scopedItems) {
    if (item.topic !== null && item.topicKey !== null) {
      const existing = topicCounts.get(item.topicKey);
      if (existing) existing.count += 1;
      else topicCounts.set(item.topicKey, { label: item.topic, count: 1 });
    }
    const existingProject = projectCounts.get(item.projectKey);
    if (existingProject) existingProject.count += 1;
    else {
      projectCounts.set(item.projectKey, {
        environmentId: item.thread.environmentId,
        projectId: item.thread.projectId,
        label: item.projectLabel,
        count: 1,
      });
    }
  }
  for (const pending of scopedPending) {
    const existingProject = projectCounts.get(pending.projectKey);
    if (existingProject) existingProject.count += 1;
    else {
      projectCounts.set(pending.projectKey, {
        environmentId: pending.environmentId,
        projectId: pending.projectId,
        label: pending.projectLabel,
        count: 1,
      });
    }
  }

  const scopedUnreadCount = scopedItems.reduce((sum, item) => sum + (item.isUnread ? 1 : 0), 0);
  const totalCount = scopedItems.length + scopedPending.length;
  const categories: QuickDictationFeedCategory[] = [
    { kind: "all", key: "all", count: totalCount },
    ...(scopedUnreadCount > 0
      ? [{ kind: "unread" as const, key: "unread" as const, count: scopedUnreadCount }]
      : []),
    ...[...topicCounts.entries()]
      .sort((a, b) => b[1].count - a[1].count || a[1].label.localeCompare(b[1].label))
      .map(([topicKey, entry]) => ({
        kind: "topic" as const,
        key: `topic:${topicKey}`,
        topicKey,
        label: entry.label,
        count: entry.count,
      })),
    ...[...projectCounts.entries()]
      .sort((a, b) => b[1].count - a[1].count || a[1].label.localeCompare(b[1].label))
      .map(([projectKey, entry]) => ({
        kind: "project" as const,
        key: `project:${projectKey}`,
        projectKey,
        environmentId: entry.environmentId,
        projectId: entry.projectId,
        label: entry.label,
        count: entry.count,
      })),
    ...(scopedDismissed.length > 0
      ? [{ kind: "dismissed" as const, key: "dismissed" as const, count: scopedDismissed.length }]
      : []),
  ];

  const activeCategoryKey = categories.some((category) => category.key === categoryKey)
    ? categoryKey
    : "all";

  const matchesCategory = (entry: QuickDictationFeedEntry): boolean => {
    if (activeCategoryKey === "all") return true;
    if (activeCategoryKey === "unread") return entry.kind === "thread" && entry.isUnread;
    if (activeCategoryKey.startsWith("topic:")) {
      return entry.kind === "thread" && entry.topicKey === activeCategoryKey.slice("topic:".length);
    }
    if (activeCategoryKey.startsWith("project:")) {
      return entry.projectKey === activeCategoryKey.slice("project:".length);
    }
    return true;
  };

  const entryUpdatedMs = (entry: QuickDictationFeedEntry) =>
    entry.kind === "thread" ? entry.updatedAtMs : entry.createdAtMs;
  const entryUnreadRank = (entry: QuickDictationFeedEntry) =>
    entry.kind === "thread" ? (entry.isUnread ? 0 : 1) : 1;

  const visible =
    activeCategoryKey === "dismissed"
      ? scopedDismissed
      : [...scopedPending, ...scopedItems].filter(matchesCategory);
  const items = visible.sort((a, b) => {
    if (sort === "unread") {
      const rankDiff = entryUnreadRank(a) - entryUnreadRank(b);
      if (rankDiff !== 0) return rankDiff;
    }
    if (sort === "updated") {
      const diff = entryUpdatedMs(b) - entryUpdatedMs(a);
      if (diff !== 0) return diff;
    }
    const createdDiff = b.createdAtMs - a.createdAtMs;
    if (createdDiff !== 0) return createdDiff;
    return a.key.localeCompare(b.key);
  });

  return { items, allItems, categories, activeCategoryKey, unreadCount };
}

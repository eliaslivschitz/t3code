import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  QUICK_DICTATION_SOURCE_TAG,
  quickDictationRequestSnippet,
} from "@t3tools/contracts/threadTags";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "./models.ts";
import { buildQuickDictationFeed } from "./quickDictationFeed.ts";

const envId = EnvironmentId.make("env-1");
const projectA = ProjectId.make("proj-a");
const projectB = ProjectId.make("proj-b");

function makeThread(
  id: string,
  overrides: Partial<EnvironmentThreadShell> & {
    readonly tags?: ReadonlyArray<string>;
    readonly requestSummary?: string | null;
  } = {},
): EnvironmentThreadShell {
  const { tags, requestSummary, source: sourceOverride, ...rest } = overrides;
  return {
    environmentId: envId,
    id: ThreadId.make(id),
    projectId: projectA,
    title: `Title ${id}`,
    createdAt: "2026-12-29T08:00:00.000Z",
    updatedAt: "2026-12-29T08:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: "2026-12-29T08:00:00.000Z",
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ThreadId.make(id) },
    latestRun: {
      runId: `run-${id}` as never,
      status: "completed",
      assistantMessageId: null,
      requestedAt: "2026-12-29T08:00:00.000Z",
      startedAt: "2026-12-29T08:00:01.000Z",
      completedAt: "2026-12-29T08:00:10.000Z",
    },
    runtime: {
      status: "completed",
      activeRunId: null,
      providerInstanceId: "codex" as never,
      providerName: null,
      lastError: null,
      updatedAt: "2026-12-29T08:00:10.000Z",
    },
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    source: {
      ...(sourceOverride ?? ({} as EnvironmentThreadShell["source"])),
      ...(tags === undefined ? {} : { tags: [...tags] }),
      ...(requestSummary === undefined ? {} : { requestSummary }),
    } as EnvironmentThreadShell["source"],
    ...rest,
  } as EnvironmentThreadShell;
}

describe("quickDictationFeed", () => {
  const projectLabels = new Map([
    [`${envId}:${projectA}`, "T3 Code"],
    [`${envId}:${projectB}`, "Server"],
  ]);

  it("includes only quick-dictation threads, defaults to created desc, and prefers requestSummary", () => {
    const regular = makeThread("regular", { tags: ["topic:UI"] });
    const older = makeThread("older", {
      createdAt: "2026-12-29T07:00:00.000Z",
      updatedAt: "2026-12-29T09:00:00.000Z",
      lastVisitedAt: "2026-12-29T07:00:05.000Z",
      latestRun: {
        runId: "run-older" as never,
        status: "completed",
        assistantMessageId: null,
        requestedAt: "2026-12-29T07:00:00.000Z",
        startedAt: "2026-12-29T07:00:01.000Z",
        completedAt: "2026-12-29T09:00:00.000Z",
      },
      tags: [QUICK_DICTATION_SOURCE_TAG, "topic:UI"],
      requestSummary: "להוסיף כפתור התראות",
    });
    const newer = makeThread("newer", {
      projectId: projectB,
      createdAt: "2026-12-29T08:30:00.000Z",
      updatedAt: "2026-12-29T08:31:00.000Z",
      lastVisitedAt: "2026-12-29T08:35:00.000Z",
      tags: [QUICK_DICTATION_SOURCE_TAG, "topic:Server"],
    });

    const createdFeed = buildQuickDictationFeed({
      nowMs: Date.parse("2026-12-29T10:00:00.000Z"),
      threads: [regular, older, newer],
      projectLabels,
      sort: "created",
    });
    expect(createdFeed.items.map((item) => item.key)).toEqual([`${envId}:newer`, `${envId}:older`]);
    expect(createdFeed.unreadCount).toBe(1);
    const olderItem = createdFeed.items.find((item) => item.key === `${envId}:older`);
    expect(olderItem?.kind === "thread" ? olderItem.summary : null).toBe("להוסיף כפתור התראות");
    expect(olderItem?.kind === "thread" ? olderItem.status : null).toBe("unseen-reply");

    const updatedFeed = buildQuickDictationFeed({
      nowMs: Date.parse("2026-12-29T10:00:00.000Z"),
      threads: [regular, older, newer],
      projectLabels,
      sort: "updated",
    });
    expect(updatedFeed.items.map((item) => item.key)).toEqual([`${envId}:older`, `${envId}:newer`]);

    const topicFiltered = buildQuickDictationFeed({
      nowMs: Date.parse("2026-12-29T10:00:00.000Z"),
      threads: [regular, older, newer],
      projectLabels,
      categoryKey: "topic:ui",
    });
    expect(topicFiltered.items.map((item) => item.key)).toEqual([`${envId}:older`]);
  });

  it("shows pending outbox dictations until the thread shell arrives", () => {
    const snippet = quickDictationRequestSnippet("  בדוק   למה   הכפתור   לא   מופיע  ");
    expect(snippet).toBe("בדוק למה הכפתור לא מופיע");

    const feed = buildQuickDictationFeed({
      nowMs: Date.parse("2026-12-29T10:00:00.000Z"),
      threads: [],
      projectLabels,
      pending: [
        {
          key: "p1",
          environmentId: envId,
          projectId: projectA,
          threadId: ThreadId.make("pending-1"),
          text: "  שורה\nראשונה  מההכתבה ",
          createdAt: "2026-12-29T10:00:00.000Z",
        },
      ],
    });
    expect(feed.items).toHaveLength(1);
    expect(feed.items[0]?.kind).toBe("pending");
    expect(feed.items[0]?.summary).toBe("שורה ראשונה מההכתבה");
  });

  it("falls back to all items when the selected unread chip disappears", () => {
    const read = makeThread("read-only", {
      lastVisitedAt: "2026-12-29T09:00:00.000Z",
      tags: [QUICK_DICTATION_SOURCE_TAG],
    });
    const feed = buildQuickDictationFeed({
      nowMs: Date.parse("2026-12-29T10:00:00.000Z"),
      threads: [read],
      projectLabels,
      categoryKey: "unread",
    });
    expect(feed.unreadCount).toBe(0);
    expect(feed.activeCategoryKey).toBe("all");
    expect(feed.items.map((item) => item.key)).toEqual([`${envId}:read-only`]);
  });

  it("counts neither a settled thread nor one still snoozed as unread", () => {
    const unread = {
      lastVisitedAt: "2026-12-29T07:00:00.000Z",
      tags: [QUICK_DICTATION_SOURCE_TAG],
    };
    const snoozed = (until: string) => ({
      ...unread,
      snoozedAt: "2026-12-29T09:00:00.000Z",
      snoozedUntil: until,
    });
    const feed = buildQuickDictationFeed({
      nowMs: Date.parse("2026-12-29T10:00:00.000Z"),
      threads: [
        makeThread("open", unread),
        makeThread("settled", { ...unread, settledOverride: "settled" }),
        makeThread("snoozed", snoozed("2026-12-29T12:00:00.000Z")),
        makeThread("woke", snoozed("2026-12-29T09:30:00.000Z")),
      ],
      projectLabels,
    });
    expect(feed.allItems.filter((item) => item.isUnread).map((item) => item.thread.id)).toEqual([
      "open",
      "woke",
    ]);
    expect(feed.unreadCount).toBe(2);
    expect(feed.items).toHaveLength(4);
  });

  it("filters items and categories by selected project keys while keeping global unreadCount", () => {
    const unread = {
      lastVisitedAt: "2026-12-29T07:00:05.000Z",
      latestRun: {
        runId: "run-u" as never,
        status: "completed" as const,
        assistantMessageId: null,
        requestedAt: "2026-12-29T07:00:00.000Z",
        startedAt: "2026-12-29T07:00:01.000Z",
        completedAt: "2026-12-29T09:00:00.000Z",
      },
      tags: [QUICK_DICTATION_SOURCE_TAG],
    };
    const feed = buildQuickDictationFeed({
      nowMs: Date.parse("2026-12-29T10:00:00.000Z"),
      threads: [
        makeThread("a1", { ...unread, projectId: projectA }),
        makeThread("b1", { ...unread, projectId: projectB }),
      ],
      projectLabels,
      selectedProjectKeys: new Set([`${envId}:${projectA}`]),
    });
    expect(feed.items.map((item) => item.key)).toEqual([`${envId}:a1`]);
    expect(feed.categories.find((c) => c.key === "all")?.count).toBe(1);
    expect(feed.categories.find((c) => c.key === "unread")?.count).toBe(1);
    expect(feed.unreadCount).toBe(2);
  });
});

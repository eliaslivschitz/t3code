import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProjectDashboard } from "@t3tools/contracts/projectDashboard";
import { expect, it } from "vite-plus/test";

import {
  matchProjectWhatsAppChat,
  presentedProjectDashboard,
  type ProjectClientCard,
} from "./projectBoard.ts";

const shell = {
  environmentId: "local",
  projectId: "beingyou",
  deletedAt: null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  hasActionableProposedPlan: false,
  interactionMode: "default" as const,
  settledOverride: null,
  latestRun: null,
  runtime: null,
  pendingGuestMessageCount: 0,
  pullRequests: [],
  issues: [],
};

function row(
  id: string,
  title: string,
  extra: {
    updatedAt?: string;
    archivedAt?: string | null;
    deletedAt?: string | null;
    projectId?: string;
    hasPendingApprovals?: boolean;
    pendingGuestMessageCount?: number;
    settledOverride?: "settled" | "active" | null;
    source?: { tags: string[] };
    lineage?: {
      parentThreadId: null;
      relationshipToParent: "subagent" | null;
      rootThreadId: ThreadId;
    };
  } = {},
) {
  return {
    ...shell,
    id,
    title,
    updatedAt: "2026-04-02T00:00:00.000Z",
    archivedAt: null as string | null,
    deletedAt: null as string | null,
    ...extra,
  };
}

it("lists every project thread immediately and drops the imported rows an older server lists", () => {
  const remote = {
    usage: {
      totalTokens: 5,
      inputTokens: 5,
      outputTokens: null,
      cachedInputTokens: null,
      cacheCreationTokens: null,
      reasoningTokens: null,
      totalTurns: 1,
      measuredTurns: 1,
      completeTurns: 1,
      pricedTurns: 0,
      costUsd: null,
      reportedCostUsd: null,
      estimatedCostUsd: null,
    },
    hours: { dailySpanMs: 0, threadUnionMs: 0, sessionMs: 0, messageCount: 1 },
    threads: [
      {
        threadId: ThreadId.make("live"),
        source: "t3" as const,
        title: "Live from the server",
        topic: "Old topic",
        updatedAt: "2026-04-02T00:00:00.000Z",
        archivedAt: null,
        usage: {
          totalTokens: 5,
          inputTokens: 5,
          outputTokens: null,
          cachedInputTokens: null,
          cacheCreationTokens: null,
          reasoningTokens: null,
          totalTurns: 1,
          measuredTurns: 1,
          completeTurns: 1,
          pricedTurns: 0,
          costUsd: null,
          reportedCostUsd: null,
          estimatedCostUsd: null,
        },
        hours: { dailySpanMs: 0, threadUnionMs: 0, sessionMs: 0, messageCount: 1 },
      },
      {
        threadId: ThreadId.make("bb:old"),
        source: "bb" as const,
        title: "Old client note",
        updatedAt: "2025-01-01T00:00:00.000Z",
        archivedAt: null,
        usage: {
          totalTokens: 0,
          inputTokens: null,
          outputTokens: null,
          cachedInputTokens: null,
          cacheCreationTokens: null,
          reasoningTokens: null,
          totalTurns: 0,
          measuredTurns: 0,
          completeTurns: 0,
          pricedTurns: 0,
          costUsd: null,
          reportedCostUsd: null,
          estimatedCostUsd: null,
        },
        hours: { dailySpanMs: 0, threadUnionMs: 0, sessionMs: 0, messageCount: 0 },
      },
    ],
  } satisfies ProjectDashboard;
  const waiting = presentedProjectDashboard(
    [
      row("live", "Homepage", { hasPendingApprovals: true }),
      row("settled", "Footer", {
        settledOverride: "settled",
        updatedAt: "2026-03-01T00:00:00.000Z",
      }),
      row("other-project", "Elsewhere", { projectId: "other" }),
      row("gone", "Deleted", { deletedAt: "2026-01-01T00:00:00.000Z" }),
      row("helper", "Subagent", {
        lineage: {
          parentThreadId: null,
          relationshipToParent: "subagent",
          rootThreadId: ThreadId.make("live"),
        },
      }),
      row("guest", "Logo", { pendingGuestMessageCount: 2, updatedAt: "2026-04-01T00:00:00.000Z" }),
    ],
    "local",
    "beingyou",
    null,
  );
  expect(waiting.detailPending).toBe(true);
  expect(waiting.data.threads.map((thread) => thread.title)).toEqual([
    "Homepage",
    "Logo",
    "Footer",
  ]);
  expect(waiting.board.counts).toEqual({ needsYou: 2, working: 0, open: 0, done: 1 });
  expect(waiting.marks.live).toMatchObject({ state: "approval" });
  expect(waiting.marks.guest).toMatchObject({ note: "guest" });

  const ready = presentedProjectDashboard(
    [
      row("live", "Homepage", {
        source: { tags: ["private", "topic:Web"] },
        updatedAt: "2026-04-03T00:00:00.000Z",
        archivedAt: "2026-04-03T00:00:00.000Z",
      }),
      row("only-local", "Unsynced", { source: { tags: ["private"] } }),
    ],
    "local",
    "beingyou",
    remote,
  );
  expect(ready.detailPending).toBe(false);
  // A moved, renamed or archived thread's streamed shell wins over the dashboard snapshot.
  expect(ready.data.threads.map((thread) => [thread.threadId, thread.topic])).toEqual([
    ["live", "Web"],
    ["only-local", null],
  ]);
  expect(ready.data.threads[0]).toMatchObject({
    title: "Homepage",
    updatedAt: "2026-04-03T00:00:00.000Z",
    archivedAt: "2026-04-03T00:00:00.000Z",
    usage: { totalTokens: 5 },
  });
  expect(
    presentedProjectDashboard([row("live", "Homepage")], "local", "beingyou", remote).data
      .threads[0]?.topic,
  ).toBe("Old topic");
  expect(ready.data.usage.totalTokens).toBe(5);
});

it("marks a settled thread the shell snapshot left out, lets a loaded shell win, and drops a deleted or moved one", () => {
  const thread = (threadId: string) => ({
    threadId: ThreadId.make(threadId),
    source: "t3" as const,
    title: threadId,
    updatedAt: "2026-04-02T00:00:00.000Z",
    archivedAt: null,
    settled: true,
    usage: {
      totalTokens: 0,
      inputTokens: null,
      outputTokens: null,
      cachedInputTokens: null,
      cacheCreationTokens: null,
      reasoningTokens: null,
      totalTurns: 0,
      measuredTurns: 0,
      completeTurns: 0,
      pricedTurns: 0,
      costUsd: null,
      reportedCostUsd: null,
      estimatedCostUsd: null,
    },
    hours: { dailySpanMs: 0, threadUnionMs: 0, sessionMs: 0, messageCount: 0 },
  });
  const remote = {
    usage: thread("x").usage,
    hours: thread("x").hours,
    threads: [
      thread("reopened"),
      thread("older"),
      thread("deleted"),
      thread("moved"),
      thread("elsewhere"),
      thread("standing"),
    ],
  } satisfies ProjectDashboard;
  const { marks, data } = presentedProjectDashboard(
    [
      row("reopened", "Reopened", { settledOverride: "active" }),
      row("deleted", "Deleted", { deletedAt: "2026-04-03T00:00:00.000Z" }),
      row("moved", "Moved", { projectId: "other" }),
      row("elsewhere", "Elsewhere", {
        deletedAt: "2026-04-03T00:00:00.000Z",
        projectId: "other",
      }),
    ],
    "local",
    "beingyou",
    remote,
    [row("standing", "Standing")],
  );
  expect(marks.older).toEqual({ state: "settled", note: null });
  expect(marks.reopened).toMatchObject({ state: "open" });
  // A shell the snapshot left out keeps its row; a deleted, moved or standing one drops it.
  expect(data.threads.map((thread) => thread.threadId)).toEqual(["reopened", "older", "elsewhere"]);
  expect(marks.deleted).toBeUndefined();
});

it("matches a WhatsApp chat by the project name and ignores an ambiguous list", () => {
  const chats = [
    { name: "Beingyou", unreadCount: 3, lastMessage: "  The   footer is still wrong.  " },
    { name: "Other", unreadCount: 0, lastMessage: "hi" },
  ];
  expect(matchProjectWhatsAppChat("beingyou", chats)).toEqual({
    name: "Beingyou",
    unread: 3,
    lastMessage: "The footer is still wrong.",
  } satisfies ProjectClientCard);
  expect(
    matchProjectWhatsAppChat("Studio", [
      { name: "Studio website", unreadCount: 1 },
      { name: "Studio billing", unreadCount: 0 },
    ]),
  ).toBeNull();
  expect(
    matchProjectWhatsAppChat("Beingyou", [
      { name: "Beingyou design", unreadCount: 1, lastMessage: "ok" },
    ]),
  ).toEqual({ name: "Beingyou design", unread: 1, lastMessage: "ok" });
});

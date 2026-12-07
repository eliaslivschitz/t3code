// @effect-diagnostics nodeBuiltinImport:off - test exercises local Top Git thread graph store.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ThreadId } from "@t3tools/contracts";
import { afterEach, describe, expect, it } from "@effect/vitest";

import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import {
  buildTopGitThreadGraph,
  linkTopGitThreads,
  readTopGitThreadEdges,
  unlinkTopGitThreads,
  type TopGitGraphThreadInput,
} from "./topGitGraph.ts";
import { confirmTopGitIntakeSplit } from "./topGitGraphService.ts";
import {
  clearTopGitPreviewHubForTests,
  listActiveTopGitIntakePreviews,
  publishTopGitIntakePreview,
  registerPendingTopGitSplit,
  subscribeTopGitIntakePreviews,
} from "./topGitPreviewHub.ts";
import { createTopGitTask, deriveConciseTopGitTitle } from "./topGitTasks.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

describe("topGitGraph", () => {
  it("persists, reads, and unlinks typed edges atomically (including the real test case threads)", () => {
    const root = makeTempDir("t3-topgit-graph-");
    const autoSplitId = "aeb8d054-24d1-4db0-82df-09e9bf084c89";
    const reviewChangesId = "061e3f5d-b287-433b-8358-b21a55234576";

    const edge = linkTopGitThreads({
      root,
      sourceThreadId: autoSplitId,
      targetThreadId: reviewChangesId,
      kind: "split_from",
      reason: "Split into 5-stage workflow extraction and cross-verification engine",
      decisionId: "dec-4a-1",
      confidence: 0.94,
      now: "2026-12-07T10:00:00.000Z",
    });

    expect(edge.kind).toBe("split_from");
    expect(edge.layer).toBe("semantic");
    expect(edge.explicit).toBe(true);
    expect(edge.decisionId).toBe("dec-4a-1");

    // Idempotent re-link keeps a single stored edge.
    linkTopGitThreads({
      root,
      sourceThreadId: autoSplitId,
      targetThreadId: reviewChangesId,
      kind: "split_from",
      reason: "Updated reason",
      now: "2026-12-07T10:01:00.000Z",
    });
    expect(readTopGitThreadEdges(root)).toHaveLength(1);
    expect(readTopGitThreadEdges(root)[0]?.reason).toBe("Updated reason");

    const removed = unlinkTopGitThreads({
      root,
      edgeId: edge.id,
      now: "2026-12-07T10:02:00.000Z",
    });
    expect(removed.removed).toBe(true);
    expect(readTopGitThreadEdges(root)).toHaveLength(0);
  });

  it("joins threads, Top Git tasks, subagent lineage, git overlaps, and hidden-link suggestions", () => {
    const root = makeTempDir("t3-topgit-graph-build-");
    const now = "2026-12-07T10:05:00.000Z";

    createTopGitTask({
      root,
      title: "אני רוצה להוסיף מתג שימור ניסוח הדרישות המקורי בעברית ובאנגלית",
      conciseTitle: "Original vs concise wording toggle",
      requestText: "Preserve user wording in original language with toggle to concise intent.",
      projectLabel: "t3code",
      kind: "product-decision",
      owner: "elias",
      sourceMessageLink: "t3-thread://thread-a#msg-1",
      sourceThreadId: "thread-a",
      decisionId: "dec-1",
      executingThreadIds: ["thread-a"],
      touchedPaths: ["apps/web/src/components/pullRequest/PullRequestsPage.tsx"],
      now,
    });

    createTopGitTask({
      root,
      title: "Update pull request row wording renderer",
      requestText: "Wire concise title toggle in PR row.",
      projectLabel: "t3code",
      kind: "technical",
      owner: "elias",
      sourceMessageLink: "t3-thread://thread-b#msg-1",
      sourceThreadId: "thread-b",
      executingThreadIds: ["thread-b"],
      touchedPaths: ["apps/web/src/components/pullRequest/PullRequestsPage.tsx"],
      now,
    });

    linkTopGitThreads({
      root,
      sourceThreadId: "thread-a",
      targetThreadId: "thread-c",
      kind: "feeds_spec",
      reason: "Wording spec feeds the graph inspector",
      now,
    });

    const threads: TopGitGraphThreadInput[] = [
      {
        id: "thread-a",
        projectId: "proj-1",
        projectTitle: "t3code",
        title: "שימור ניסוח הדרישות המקורי",
        summary: "Preserve user wording by default",
        status: "idle",
        model: "gemini-4-neon",
        tags: ["topgit"],
        archived: false,
        parentThreadId: null,
        branch: "100x/topgit-v2",
        worktreePath: "C:/work/t3tg",
        prUrl: null,
        updatedAt: now,
      },
      {
        id: "thread-b",
        projectId: "proj-1",
        projectTitle: "t3code",
        title: "PR Row Toggle",
        summary: "Add toggle in PullRequestsPage",
        status: "running",
        model: "grok-4.7",
        tags: ["topgit"],
        archived: false,
        parentThreadId: null,
        branch: "feature/pr-row",
        worktreePath: "C:/work/other",
        prUrl: null,
        updatedAt: now,
      },
      {
        id: "thread-c",
        projectId: "proj-1",
        projectTitle: "t3code",
        title: "Thread Graph UI",
        summary: "WebGL graph view",
        status: "idle",
        model: "gemini-4-neon",
        tags: ["graph"],
        archived: false,
        parentThreadId: "thread-a",
        branch: null,
        worktreePath: null,
        prUrl: null,
        updatedAt: now,
      },
    ];

    const snapshot = buildTopGitThreadGraph({ root, threads, now });
    expect(snapshot.nodes).toHaveLength(3);
    expect(snapshot.tasks).toHaveLength(2);
    expect(snapshot.tasks[0]?.title).toContain("אני רוצה להוסיף מתג");
    expect(snapshot.tasks[0]?.conciseTitle).toBe("Original vs concise wording toggle");

    expect(snapshot.edges.some((e) => e.layer === "semantic" && e.kind === "feeds_spec")).toBe(
      true,
    );
    expect(
      snapshot.edges.some((e) => e.layer === "subagents" && e.sourceThreadId === "thread-c"),
    ).toBe(true);
    expect(
      snapshot.edges.some(
        (e) =>
          e.layer === "git" &&
          ((e.sourceThreadId === "thread-a" && e.targetThreadId === "thread-b") ||
            (e.sourceThreadId === "thread-b" && e.targetThreadId === "thread-a")),
      ),
    ).toBe(true);

    // Hidden link suggestion detects unlinked thread-a <-> thread-b touching the same file.
    const suggestion = snapshot.suggestions.find(
      (s) =>
        (s.sourceThreadId === "thread-a" && s.targetThreadId === "thread-b") ||
        (s.sourceThreadId === "thread-b" && s.targetThreadId === "thread-a"),
    );
    expect(suggestion).toBeDefined();
    expect(suggestion?.sharedPaths).toContain(
      "apps/web/src/components/pullRequest/PullRequestsPage.tsx",
    );
  });

  it("derives concise titles from verbose Hebrew and English prompts while preserving originals", () => {
    expect(
      deriveConciseTopGitTitle(
        "אני רוצה שנוסיף מתג להחלפה בין הניסוח המקורי לניסוח תמציתי יותר במסך",
      ),
    ).toBeDefined();
    expect(deriveConciseTopGitTitle("Please fix the mobile pull request header")).toBe(
      "fix the mobile pull request header",
    );
    expect(deriveConciseTopGitTitle("Short title")).toBeUndefined();
  });

  it.effect(
    "enforces atomic CAS claim, thread ownership, empty selection guard, and no fake dismiss on confirmSplit",
    () =>
      Effect.gen(function* () {
        clearTopGitPreviewHubForTests();
        const root = makeTempDir("t3-topgit-confirm-");
        const mockLayer = Layer.mergeAll(
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getShellSnapshot: () =>
              Effect.succeed({
                schemaVersion: 1,
                snapshotSequence: 1,
                threads: [],
                archivedThreads: [],
              }),
          }),
          Layer.mock(ThreadLaunch.ThreadLaunchService)({}),
        );
        const seen: string[] = [];
        const unsubscribe = subscribeTopGitIntakePreviews((ev) => {
          seen.push(`${ev.previewId}:${ev.phase}`);
        });
        return yield* Effect.gen(function* () {
          // Missing preview (e.g. already handled on another device) clears the stale card cleanly.
          const missingRes = yield* confirmTopGitIntakeSplit({
            previewId: "preview-nonexistent",
            threadId: ThreadId.make("thread-1"),
            action: "dismiss",
          }).pipe(Effect.provide(mockLayer));
          expect(missingRes.createdTaskIds).toEqual([]);
          expect(seen).toEqual(["preview-nonexistent:dismissed"]);
          seen.length = 0;

          registerPendingTopGitSplit({
            previewId: "preview-1",
            threadId: "thread-owner",
            sourceEventId: "evt-1",
            root,
            projectLabel: "t3code",
            owner: "elias",
            sourceMessageLink: "t3-thread://thread-owner#1",
            decisionId: "dec-1",
            originalText: "Topic A and Topic B",
            topics: [
              {
                id: "topic-1",
                title: "Topic A",
                excerpt: "Topic A details",
                kind: "technical",
                targetAction: "stay",
                confidence: 0.78,
              },
              {
                id: "topic-2",
                title: "Topic B",
                excerpt: "Topic B details",
                kind: "technical",
                targetAction: "new-thread",
                confidence: 0.78,
              },
            ],
            createdAt: "2026-12-07T10:00:00.000Z",
          });

          // Empty selectedTopicIds is rejected cleanly.
          const emptySelected = yield* confirmTopGitIntakeSplit({
            previewId: "preview-1",
            threadId: ThreadId.make("thread-owner"),
            action: "confirm",
            selectedTopicIds: [],
          }).pipe(Effect.provide(mockLayer), Effect.result);
          expect(emptySelected._tag).toBe("Failure");

          // Wrong threadId is rejected cleanly.
          const wrongThread = yield* confirmTopGitIntakeSplit({
            previewId: "preview-1",
            threadId: ThreadId.make("thread-other"),
            action: "dismiss",
          }).pipe(Effect.provide(mockLayer), Effect.result);
          expect(wrongThread._tag).toBe("Failure");

          // Confirm when source thread / launch fails MUST fail and restore awaiting-confirm for retry.
          const failedConfirm = yield* confirmTopGitIntakeSplit({
            previewId: "preview-1",
            threadId: ThreadId.make("thread-owner"),
            action: "confirm",
            selectedTopicIds: ["topic-2"],
          }).pipe(Effect.provide(mockLayer), Effect.result);
          expect(failedConfirm._tag).toBe("Failure");

          // Owner dismiss still works after failed confirm restored the pending claim.
          const dismissed = yield* confirmTopGitIntakeSplit({
            previewId: "preview-1",
            threadId: ThreadId.make("thread-owner"),
            action: "dismiss",
          }).pipe(Effect.provide(mockLayer));
          expect(dismissed.action).toBe("dismiss");
          expect(seen.at(-1)).toBe("preview-1:dismissed");

          // Dismissing an active triaging preview cancels it immediately (without a pending split).
          publishTopGitIntakePreview({
            previewId: "preview-triaging",
            threadId: ThreadId.make("thread-triaging"),
            sourceEventId: "evt-triaging",
            phase: "triaging",
            requiresConfirm: false,
            questions: [],
            topics: [],
            summary: "Analyzing...",
            updatedAt: "2026-12-07T10:00:00.000Z",
          });
          const dismissedTriaging = yield* confirmTopGitIntakeSplit({
            previewId: "preview-triaging",
            threadId: ThreadId.make("thread-triaging"),
            action: "dismiss",
          }).pipe(Effect.provide(mockLayer));
          expect(dismissedTriaging.action).toBe("dismiss");
          expect(listActiveTopGitIntakePreviews("thread-triaging")).toHaveLength(0);
          expect(seen.at(-1)).toBe("preview-triaging:dismissed");
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              unsubscribe();
              clearTopGitPreviewHubForTests();
            }),
          ),
        );
      }),
  );
});

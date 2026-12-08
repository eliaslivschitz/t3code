// @effect-diagnostics nodeBuiltinImport:off - test exercises local Top Git thread graph store.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import { ProjectId, ThreadId, type OrchestrationV2ThreadShell } from "@t3tools/contracts";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import { afterEach, describe, expect, it } from "@effect/vitest";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  buildTopGitThreadGraph,
  linkTopGitThreads,
  readTopGitThreadEdges,
  unlinkTopGitThreads,
  type TopGitGraphThreadInput,
} from "./topGitGraph.ts";
import {
  confirmTopGitIntakeSplit,
  getTopGitGraph,
  linkTopGitGraphThreads,
  unlinkTopGitGraphThreads,
} from "./topGitGraphService.ts";
import {
  clearTopGitPreviewHubForTests,
  isTopGitIntakePreviewCancelled,
  listActiveTopGitIntakePreviews,
  publishTopGitIntakePreview,
  registerPendingTopGitSplit,
  subscribeTopGitIntakePreviews,
} from "./topGitPreviewHub.ts";
import { markTopGitIntakeEventDone } from "./topGitIntake.ts";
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
            previewId: `preview-${"a".repeat(64)}-evt-stale-1`,
            threadId: ThreadId.make("thread-1"),
            action: "dismiss",
          }).pipe(Effect.provide(mockLayer));
          expect(missingRes.createdTaskIds).toEqual([]);
          expect(seen).toEqual([`preview-${"a".repeat(64)}-evt-stale-1:dismissed`]);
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

          // Keep-in-thread preserves full combined original wording even beyond 400 characters.
          const longFirst = `1. Fix dock layout ${"details ".repeat(60).trim()}`;
          const longCombined = `${longFirst}\n2. Add Gemini Live settings`;
          registerPendingTopGitSplit({
            previewId: "preview-keep-full",
            threadId: "thread-keep",
            sourceEventId: "evt-keep-full",
            root,
            projectLabel: "t3code",
            owner: "elias",
            sourceMessageLink: "t3-thread://v1/thread-keep",
            decisionId: "dec-keep-full",
            originalText: longCombined,
            topics: [
              {
                id: "topic-1",
                title: "Fix dock layout",
                excerpt: "Fix dock layout",
                kind: "product-decision",
                targetAction: "stay",
                confidence: 0.78,
              },
              {
                id: "topic-2",
                title: "Add Gemini Live settings",
                excerpt: "Add Gemini Live settings",
                kind: "product-decision",
                targetAction: "new-thread",
                confidence: 0.78,
              },
            ],
            createdAt: "2026-12-07T10:05:00.000Z",
          });
          const kept = yield* confirmTopGitIntakeSplit({
            previewId: "preview-keep-full",
            threadId: ThreadId.make("thread-keep"),
            action: "keep-in-thread",
          }).pipe(Effect.provide(mockLayer));
          expect(kept.createdTaskIds).toHaveLength(1);
          const graphAfterKeep = buildTopGitThreadGraph({
            root,
            threads: [
              {
                id: "thread-keep",
                projectId: "proj-a",
                projectTitle: "Proj A",
                title: "Keep thread",
                summary: null,
                status: "idle",
                model: null,
                tags: [],
                archived: false,
                parentThreadId: null,
                forkedFromThreadId: null,
                branch: "main",
                worktreePath: null,
                prUrl: null,
                updatedAt: "2026-12-07T10:06:00.000Z",
              },
            ],
            excludedThreadIds: new Set(["thread-archived"]),
            projectFilterActive: true,
            knownOnly: true,
            now: "2026-12-07T10:06:00.000Z",
          });
          const keptTask = graphAfterKeep.tasks.find((t) => t.id === kept.createdTaskIds[0]);
          expect(keptTask?.title).toContain("Fix dock layout");
          expect(keptTask?.title).toContain("Add Gemini Live settings");

          // Project & archive filters never resurrect excluded or deleted endpoints as active stubs.
          linkTopGitThreads({
            root,
            sourceThreadId: "thread-keep",
            targetThreadId: "thread-archived",
            kind: "related_to",
            now: "2026-12-07T10:06:05.000Z",
          });
          const filteredGraph = buildTopGitThreadGraph({
            root,
            threads: [
              {
                id: "thread-keep",
                projectId: "proj-a",
                projectTitle: "Proj A",
                title: "Keep thread",
                summary: null,
                status: "idle",
                model: null,
                tags: [],
                archived: false,
                parentThreadId: null,
                forkedFromThreadId: null,
                branch: "main",
                worktreePath: null,
                prUrl: null,
                updatedAt: "2026-12-07T10:06:00.000Z",
              },
            ],
            excludedThreadIds: new Set(["thread-archived"]),
            projectFilterActive: true,
            knownOnly: true,
            now: "2026-12-07T10:06:10.000Z",
          });
          expect(filteredGraph.nodes.map((n) => n.id)).toEqual([ThreadId.make("thread-keep")]);
          expect(filteredGraph.edges).toHaveLength(0);

          // Confirmed split launches child in isolated worktree and delivers scope update with mode "auto".
          const launchedInputs: Array<{ readonly workspaceStrategy: unknown }> = [];
          const sentSteers: Array<{ readonly mode: string; readonly text: string }> = [];
          const splitLayer = Layer.mergeAll(
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getShellSnapshot: () =>
                Effect.succeed({
                  schemaVersion: 1,
                  snapshotSequence: 1,
                  threads: [
                    {
                      id: ThreadId.make("thread-split-src"),
                      projectId: ProjectId.make("proj-a"),
                      title: "Parent thread",
                      status: "idle",
                      modelSelection: { provider: "codex", model: "gpt-6" },
                      runtimeMode: "full-access",
                      interactionMode: "default",
                      branch: "main",
                      worktreePath: null,
                      archivedAt: null,
                      deletedAt: null,
                    } as unknown as OrchestrationV2ThreadShell,
                  ],
                  archivedThreads: [],
                }),
              sendToThread: (sendInput) => {
                sentSteers.push({ mode: sendInput.mode, text: sendInput.text });
                return Effect.succeed({} as never);
              },
            }),
            Layer.mock(ThreadLaunch.ThreadLaunchService)({
              launch: (launchInput) => {
                launchedInputs.push({ workspaceStrategy: launchInput.workspaceStrategy });
                return Effect.succeed({
                  threadId: ThreadId.make("thread-split-child"),
                } as never);
              },
            }),
          );
          registerPendingTopGitSplit({
            previewId: "preview-split-ok",
            threadId: "thread-split-src",
            sourceEventId: "evt-split-ok",
            root,
            projectLabel: "Proj A",
            owner: "elias",
            sourceMessageLink: "t3-thread://v1/thread-split-src",
            decisionId: "dec-split-ok",
            originalText: "1. Stay task\n2. Child task",
            topics: [
              {
                id: "topic-1",
                title: "Stay task",
                excerpt: "Stay task",
                kind: "technical",
                targetAction: "stay",
                confidence: 0.78,
              },
              {
                id: "topic-2",
                title: "Child task",
                excerpt: "Child task",
                kind: "technical",
                targetAction: "new-thread",
                confidence: 0.78,
              },
            ],
            createdAt: "2026-12-07T10:07:00.000Z",
          });
          const splitOk = yield* confirmTopGitIntakeSplit({
            previewId: "preview-split-ok",
            threadId: ThreadId.make("thread-split-src"),
            action: "confirm",
            selectedTopicIds: ["topic-1", "topic-2"],
          }).pipe(Effect.provide(splitLayer));
          expect(splitOk.createdThreadIds).toEqual([ThreadId.make("thread-split-child")]);
          expect(launchedInputs).toEqual([
            { workspaceStrategy: { type: "worktree", baseRef: "main" } },
          ]);
          expect(sentSteers).toHaveLength(1);
          expect(sentSteers[0]?.mode).toBe("auto");
          expect(sentSteers[0]?.text).toContain("Child task");

          // Completed confirmed split stays active with targetThreadId so clients can render "Take me to thread",
          // and dismissing that informational done card clears it without cancelling or touching the durable queue.
          const completedSplitCards = listActiveTopGitIntakePreviews("thread-split-src");
          expect(completedSplitCards).toHaveLength(1);
          expect(completedSplitCards[0]?.phase).toBe("done");
          expect(
            completedSplitCards[0]?.topics.find((t) => t.id === "topic-2")?.targetThreadId,
          ).toBe(ThreadId.make("thread-split-child"));
          const dismissedDoneCard = yield* confirmTopGitIntakeSplit({
            previewId: "preview-split-ok",
            threadId: ThreadId.make("thread-split-src"),
            action: "dismiss",
          }).pipe(Effect.provide(splitLayer));
          expect(dismissedDoneCard.action).toBe("dismiss");
          expect(listActiveTopGitIntakePreviews("thread-split-src")).toHaveLength(0);
          expect(isTopGitIntakePreviewCancelled("preview-split-ok")).toBe(false);

          // Dismissing an active routing preview cancels in-memory without writing terminal chat-only to the queue.
          publishTopGitIntakePreview(
            {
              previewId: "preview-routing-cancel",
              threadId: ThreadId.make("thread-routing"),
              sourceEventId: "evt-routing-cancel",
              phase: "routing",
              requiresConfirm: false,
              questions: [],
              topics: [],
              summary: "Routing...",
              updatedAt: "2026-12-07T10:08:00.000Z",
            },
            root,
          );
          const dismissedRouting = yield* confirmTopGitIntakeSplit({
            previewId: "preview-routing-cancel",
            threadId: ThreadId.make("thread-routing"),
            action: "dismiss",
          }).pipe(Effect.provide(mockLayer));
          expect(dismissedRouting.action).toBe("dismiss");
          expect(isTopGitIntakePreviewCancelled("preview-routing-cancel")).toBe(true);
          const queuePath = NodePath.join(root, ".git", "top-git-intake-queue.json");
          const queueAfterRoutingDismiss = NodeFS.existsSync(queuePath)
            ? (JSON.parse(NodeFS.readFileSync(queuePath, "utf8")) as Record<string, unknown>)
            : {};
          expect(queueAfterRoutingDismiss["evt-routing-cancel"]).toBeUndefined();
          // Ensure markTopGitIntakeEventDone still works when triage reconciles later.
          yield* Effect.promise(() =>
            markTopGitIntakeEventDone({
              root,
              sourceEventId: "evt-routing-cancel",
              outcome: {
                action: "split",
                decisionId: "dec-routing-cancel",
                confidence: 0.92,
                createdThreadIds: ["child-1"],
                createdTaskIds: ["T-99"],
                createdEdgeIds: [],
              },
              now: "2026-12-07T10:08:05.000Z",
            }),
          );
          const queueAfterReconcile = JSON.parse(NodeFS.readFileSync(queuePath, "utf8")) as Record<
            string,
            { readonly outcome?: { readonly action?: string } }
          >;
          expect(queueAfterReconcile["evt-routing-cancel"]?.outcome?.action).toBe("split");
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

  it.effect("disables graph service RPCs by default and enables them with threadGraph flag", () =>
    Effect.gen(function* () {
      const root = makeTempDir("t3-topgit-graph-flag-");
      const baseLayer = Layer.mergeAll(
        ServerSettings.layerTest({ topGit: { path: root } }),
        Layer.succeed(ProjectStore.ProjectStoreV2, {
          listShells: () => Effect.succeed([]),
        } as never),
        Layer.succeed(ThreadManagement.ThreadManagementService, {
          getShellSnapshot: () => Effect.succeed({ threads: [], archivedThreads: [] }),
        } as never),
      );
      const disabledLayer = Layer.mergeAll(baseLayer, FeatureFlags.layerTest());
      const enabledLayer = Layer.mergeAll(baseLayer, FeatureFlags.layerTest({ threadGraph: true }));

      const disabledGraph = yield* Effect.exit(
        getTopGitGraph({}).pipe(Effect.provide(disabledLayer)),
      );
      expect(Exit.isFailure(disabledGraph)).toBe(true);

      const disabledLink = yield* Effect.exit(
        linkTopGitGraphThreads({
          sourceThreadId: ThreadId.make("thread-a"),
          targetThreadId: ThreadId.make("thread-b"),
          kind: "related_to",
        }).pipe(Effect.provide(disabledLayer)),
      );
      expect(Exit.isFailure(disabledLink)).toBe(true);

      const disabledUnlink = yield* Effect.exit(
        unlinkTopGitGraphThreads({ edgeId: "edge-1" }).pipe(Effect.provide(disabledLayer)),
      );
      expect(Exit.isFailure(disabledUnlink)).toBe(true);

      const enabledGraph = yield* getTopGitGraph({}).pipe(Effect.provide(enabledLayer));
      expect(enabledGraph.nodes).toEqual([]);

      const createdEdge = yield* linkTopGitGraphThreads({
        sourceThreadId: ThreadId.make("thread-a"),
        targetThreadId: ThreadId.make("thread-b"),
        kind: "related_to",
      }).pipe(Effect.provide(enabledLayer));
      expect(createdEdge.kind).toBe("related_to");

      const removed = yield* unlinkTopGitGraphThreads({ edgeId: createdEdge.id }).pipe(
        Effect.provide(enabledLayer),
      );
      expect(removed).toEqual({ removed: true });
    }),
  );
});

// oxlint-disable effecttsgo/node-builtin-import -- test exercises local Top Git thread graph store.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import { afterEach, describe, expect, it } from "@effect/vitest";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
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
  getTopGitGraph,
  linkTopGitGraphThreads,
  unlinkTopGitGraphThreads,
} from "./topGitGraphService.ts";
import type { TopGitTaskRecord } from "./records.ts";
import { commitTopGitFiles } from "./topGitRepository.ts";
import { deriveConciseTopGitTitle } from "./topGitTasks.ts";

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

/** Writes a task branch the way Top Git stored it. */
function storeTask(
  root: string,
  task: Pick<TopGitTaskRecord, "number" | "title" | "kind"> & Partial<TopGitTaskRecord>,
  now: string,
) {
  const id = `T-${task.number}`;
  const record: TopGitTaskRecord = {
    id,
    projectLabel: "t3code",
    state: "open",
    branch: `task/${id}`,
    baseBranch: "master",
    sourceThreadId: null,
    executingThreadIds: [],
    touchedPaths: [],
    updatedAt: now,
    ...task,
  };
  commitTopGitFiles({
    root,
    ref: `refs/heads/task/${id}`,
    expectedOldSha: null,
    files: [{ path: `tasks/${id}/task.json`, content: JSON.stringify(record) }],
    message: task.title,
    date: now,
  });
}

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

    storeTask(
      root,
      {
        number: 1,
        title: "אני רוצה להוסיף מתג שימור ניסוח הדרישות המקורי בעברית ובאנגלית",
        conciseTitle: "Original vs concise wording toggle",
        kind: "product-decision",
        sourceThreadId: "thread-a",
        decisionId: "dec-1",
        executingThreadIds: ["thread-a"],
        touchedPaths: ["apps/web/src/components/pullRequest/PullRequestsPage.tsx"],
      },
      now,
    );
    storeTask(
      root,
      {
        number: 2,
        title: "Update pull request row wording renderer",
        kind: "technical",
        sourceThreadId: "thread-b",
        executingThreadIds: ["thread-b"],
        touchedPaths: ["apps/web/src/components/pullRequest/PullRequestsPage.tsx"],
      },
      now,
    );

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

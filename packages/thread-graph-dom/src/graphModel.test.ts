import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { TopGitGraphSnapshot } from "@t3tools/contracts/topGitGraph";
import { describe, expect, it } from "vite-plus/test";

import {
  buildNodeInspectorData,
  buildThreadGraphModel,
  computeMatchedNodeIds,
  resolveGraphNodeLabel,
} from "./graphModel.ts";

const sampleSnapshot: TopGitGraphSnapshot = {
  nodes: [
    {
      id: ThreadId.make("aeb8d054-24d1-4db0-82df-09e9bf084c89"),
      projectId: ProjectId.make("proj-1"),
      projectTitle: "t3code",
      title: "Automatic Thread Splitting",
      summary: "WebGL graph and composer auto-split",
      status: "idle",
      model: "gemini-4-neon",
      tags: ["graph", "composer"],
      archived: false,
      parentThreadId: null,
      branch: "100x/topgit-v2",
      worktreePath: "C:/work/t3tg",
      baseRef: "master",
      commitSha: "1a9bc37eaa",
      prUrl: null,
      taskIds: ["T-8"],
      touchedPaths: ["apps/server/src/topGit/topGitGraph.ts"],
      updatedAt: "2026-12-07T10:00:00.000Z",
    },
    {
      id: ThreadId.make("061e3f5d-b287-433b-8358-b21a55234576"),
      projectId: ProjectId.make("proj-1"),
      projectTitle: "t3code",
      title: "Review and Improve Recent App Changes",
      summary: "5-stage workflow extraction and cross-verification",
      status: "idle",
      model: "grok-4.7",
      tags: ["verification"],
      archived: false,
      parentThreadId: null,
      branch: "100x/topgit-v2",
      worktreePath: "C:/work/t3tg",
      baseRef: "master",
      commitSha: null,
      prUrl: null,
      taskIds: ["T-9"],
      touchedPaths: ["apps/server/src/topGit/topGitGraph.ts"],
      updatedAt: "2026-12-07T10:01:00.000Z",
    },
    {
      id: ThreadId.make("subagent-1"),
      projectId: ProjectId.make("proj-1"),
      projectTitle: "t3code",
      title: "Grok Judge Subagent",
      summary: "Judge pass",
      status: "idle",
      model: "grok-4.7",
      tags: [],
      archived: false,
      parentThreadId: ThreadId.make("aeb8d054-24d1-4db0-82df-09e9bf084c89"),
      branch: null,
      worktreePath: null,
      baseRef: null,
      commitSha: null,
      prUrl: null,
      taskIds: [],
      touchedPaths: [],
      updatedAt: "2026-12-07T10:02:00.000Z",
    },
  ],
  tasks: [
    {
      id: "T-8",
      number: 8,
      title: "אני רוצה גרף ת'רדים ב-WebGL כמו אובסידיאן",
      conciseTitle: "WebGL thread graph view",
      projectLabel: "t3code",
      kind: "product-decision",
      state: "open",
      branch: "task/T-8",
      baseBranch: "master",
      decisionId: "dec-4b",
      sourceThreadId: ThreadId.make("aeb8d054-24d1-4db0-82df-09e9bf084c89"),
      executingThreadIds: [ThreadId.make("aeb8d054-24d1-4db0-82df-09e9bf084c89")],
      touchedPaths: ["apps/server/src/topGit/topGitGraph.ts"],
      updatedAt: "2026-12-07T10:00:00.000Z",
    },
  ],
  edges: [
    {
      id: "edge-1",
      sourceThreadId: ThreadId.make("aeb8d054-24d1-4db0-82df-09e9bf084c89"),
      targetThreadId: ThreadId.make("061e3f5d-b287-433b-8358-b21a55234576"),
      kind: "split_from",
      layer: "semantic",
      reason: "Split into two independent tracks",
      decisionId: "dec-4a",
      confidence: 0.94,
      explicit: true,
      createdAt: "2026-12-07T10:00:00.000Z",
    },
    {
      id: "subagent:1",
      sourceThreadId: ThreadId.make("subagent-1"),
      targetThreadId: ThreadId.make("aeb8d054-24d1-4db0-82df-09e9bf084c89"),
      kind: "related_to",
      layer: "subagents",
      reason: "Delegated subagent thread",
      explicit: false,
      createdAt: "2026-12-07T10:02:00.000Z",
    },
  ],
  suggestions: [
    {
      sourceThreadId: ThreadId.make("061e3f5d-b287-433b-8358-b21a55234576"),
      targetThreadId: ThreadId.make("subagent-1"),
      suggestedKind: "related_to",
      reason: "Similar topic in t3code",
      score: 0.72,
      sharedPaths: [],
    },
  ],
  generatedAt: "2026-12-07T10:03:00.000Z",
};

describe("thread-graph-dom graphModel", () => {
  it("builds a bounded ForceAtlas2 layout with Louvain communities, decoupled search, and wording labels", () => {
    const built = buildThreadGraphModel({
      snapshot: sampleSnapshot,
      enabledLayers: new Set(["semantic", "subagents", "git"]),
      iterations: 60,
    });
    const matchedNodeIds = computeMatchedNodeIds(sampleSnapshot, "אובסידיאן");
    const tasksById = new Map(sampleSnapshot.tasks.map((task) => [task.id, task]));

    expect(built.graph.order).toBe(3);
    expect(built.graph.size).toBe(2);
    expect(built.clusters.length).toBeGreaterThanOrEqual(1);
    expect(matchedNodeIds.has("aeb8d054-24d1-4db0-82df-09e9bf084c89")).toBe(true);
    expect(matchedNodeIds.has("subagent-1")).toBe(false);
    expect(resolveGraphNodeLabel(sampleSnapshot.nodes[0]!, tasksById, "original")).toBe(
      "Automatic Thread Splitting",
    );
    expect(resolveGraphNodeLabel(sampleSnapshot.nodes[0]!, tasksById, "concise")).toBe(
      "WebGL thread graph view",
    );

    built.graph.forEachNode((_id, attrs) => {
      expect(Number.isFinite(attrs.x)).toBe(true);
      expect(Number.isFinite(attrs.y)).toBe(true);
      expect(attrs.size).toBeGreaterThan(0);
    });

    const semanticOnly = buildThreadGraphModel({
      snapshot: sampleSnapshot,
      enabledLayers: new Set(["semantic"]),
      iterations: 20,
    });
    expect(semanticOnly.graph.size).toBe(1);
  });

  it("returns complete inspector data including Git pointers, tasks, edges, and suggestions", () => {
    const inspector = buildNodeInspectorData(
      sampleSnapshot,
      "aeb8d054-24d1-4db0-82df-09e9bf084c89",
    );
    expect(inspector).not.toBeNull();
    expect(inspector?.node.branch).toBe("100x/topgit-v2");
    expect(inspector?.tasks).toHaveLength(1);
    expect(inspector?.tasks[0]?.title).toContain("אובסידיאן");
    expect(inspector?.edges).toHaveLength(2);
  });

  it("preserves directed arrow edges even when a symmetric related_to edge follows on the same pair", () => {
    const withBothEdges: TopGitGraphSnapshot = {
      ...sampleSnapshot,
      edges: [
        {
          id: "edge-blocks",
          sourceThreadId: ThreadId.make("aeb8d054-24d1-4db0-82df-09e9bf084c89"),
          targetThreadId: ThreadId.make("061e3f5d-b287-433b-8358-b21a55234576"),
          kind: "blocks",
          layer: "semantic",
          reason: "Blocks follow-up",
          explicit: true,
          createdAt: "2026-12-07T10:00:00.000Z",
        },
        {
          id: "edge-related",
          sourceThreadId: ThreadId.make("aeb8d054-24d1-4db0-82df-09e9bf084c89"),
          targetThreadId: ThreadId.make("061e3f5d-b287-433b-8358-b21a55234576"),
          kind: "related_to",
          layer: "semantic",
          reason: "Also related",
          explicit: true,
          createdAt: "2026-12-07T10:01:00.000Z",
        },
      ],
    };
    const built = buildThreadGraphModel({
      snapshot: withBothEdges,
      enabledLayers: new Set(["semantic"]),
      iterations: 10,
    });
    const edgeKey = built.graph.edge(
      "aeb8d054-24d1-4db0-82df-09e9bf084c89",
      "061e3f5d-b287-433b-8358-b21a55234576",
    );
    expect(edgeKey).toBeDefined();
    expect(built.graph.getEdgeAttribute(edgeKey!, "kind")).toBe("blocks");
    expect(built.graph.getEdgeAttribute(edgeKey!, "type")).toBe("arrow");
  });
});

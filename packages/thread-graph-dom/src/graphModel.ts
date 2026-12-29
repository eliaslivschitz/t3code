import type {
  ThreadGraphEdgeKind,
  ThreadGraphEdgeLayer,
  TopGitGraphSnapshot,
  TopGitGraphTaskNode,
  TopGitHiddenLinkSuggestion,
  TopGitThreadEdge,
  TopGitThreadNode,
} from "@t3tools/contracts/topGitGraph";
import { DirectedGraph, UndirectedGraph } from "graphology";
import louvainModule from "graphology-communities-louvain";
import forceAtlas2Module from "graphology-layout-forceatlas2";

type LouvainApi = {
  readonly assign: (
    graph: UndirectedGraph,
    options?: { readonly nodeCommunityAttribute?: string },
  ) => void;
};

type ForceAtlas2Api = {
  readonly inferSettings: (graph: DirectedGraph) => Record<string, unknown>;
  readonly assign: (
    graph: DirectedGraph,
    params: { readonly iterations: number; readonly settings?: Record<string, unknown> },
  ) => void;
};

function unwrapCjsDefault<T>(mod: unknown): T {
  if (typeof mod === "object" && mod !== null && "default" in mod) {
    return (mod as { readonly default: T }).default;
  }
  return mod as T;
}

const louvain = unwrapCjsDefault<LouvainApi>(louvainModule);
const forceAtlas2 = unwrapCjsDefault<ForceAtlas2Api>(forceAtlas2Module);

export const CLUSTER_PALETTE = [
  "#38bdf8",
  "#a78bfa",
  "#34d399",
  "#fbbf24",
  "#fb7185",
  "#2dd4bf",
  "#fb923c",
  "#818cf8",
] as const;

export const EDGE_COLORS: Record<ThreadGraphEdgeLayer, string> = {
  semantic: "#a78bfa",
  subagents: "#38bdf8",
  git: "#34d399",
};

export const EDGE_KIND_LABELS: Record<ThreadGraphEdgeKind, string> = {
  related_to: "Related",
  split_from: "Split from",
  feeds_spec: "Feeds spec",
  blocks: "Blocks",
  supersedes: "Supersedes",
};

export function isDirectedEdgeKind(kind: ThreadGraphEdgeKind): boolean {
  return kind !== "related_to";
}

export interface BuiltGraphCluster {
  readonly id: number;
  readonly color: string;
  readonly count: number;
  readonly label: string;
}

export interface BuiltThreadGraph {
  readonly graph: DirectedGraph;
  readonly clusters: readonly BuiltGraphCluster[];
}

export function resolveGraphNodeLabel(
  node: TopGitThreadNode,
  tasksById: ReadonlyMap<string, TopGitGraphTaskNode>,
  titleMode: "original" | "concise",
): string {
  if (titleMode === "concise") {
    for (const taskId of node.taskIds) {
      const concise = tasksById.get(taskId)?.conciseTitle?.trim();
      if (concise && concise.length > 0) {
        return concise;
      }
    }
  }
  return node.title;
}

export function computeMatchedNodeIds(
  snapshot: TopGitGraphSnapshot | null,
  query: string,
): ReadonlySet<string> {
  if (!snapshot) return new Set<string>();
  const tasksById = new Map(snapshot.tasks.map((task) => [task.id, task]));
  const matched = new Set<string>();
  for (const node of snapshot.nodes) {
    if (nodeMatchesQuery(node, tasksById, query)) {
      matched.add(node.id);
    }
  }
  return matched;
}

export interface NodeInspectorData {
  readonly node: TopGitThreadNode;
  readonly tasks: readonly TopGitGraphTaskNode[];
  readonly edges: readonly {
    readonly edge: TopGitThreadEdge;
    readonly direction: "outgoing" | "incoming";
    readonly otherNode: TopGitThreadNode | null;
  }[];
  readonly suggestions: readonly {
    readonly suggestion: TopGitHiddenLinkSuggestion;
    readonly otherNode: TopGitThreadNode | null;
  }[];
}

export function nodeMatchesQuery(
  node: TopGitThreadNode,
  tasksById: ReadonlyMap<string, TopGitGraphTaskNode>,
  query: string,
): boolean {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return true;
  if (node.title.toLowerCase().includes(needle)) return true;
  if (node.projectTitle.toLowerCase().includes(needle)) return true;
  if (node.summary?.toLowerCase().includes(needle)) return true;
  if (node.branch?.toLowerCase().includes(needle)) return true;
  if (node.tags.some((tag) => tag.toLowerCase().includes(needle))) return true;
  if (node.touchedPaths.some((p) => p.toLowerCase().includes(needle))) return true;
  for (const taskId of node.taskIds) {
    const task = tasksById.get(taskId);
    if (
      task &&
      (task.title.toLowerCase().includes(needle) ||
        task.conciseTitle?.toLowerCase().includes(needle) ||
        task.id.toLowerCase().includes(needle))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Builds a Graphology graph from a Top Git snapshot with:
 * - Deterministic spiral seed positions
 * - Louvain community detection (falling back to project buckets when sparse)
 * - Bounded synchronous ForceAtlas2 layout (converges and stops, zero continuous GPU loop)
 */
export function buildThreadGraphModel(input: {
  readonly snapshot: TopGitGraphSnapshot;
  readonly enabledLayers: ReadonlySet<ThreadGraphEdgeLayer>;
  readonly iterations?: number;
}): BuiltThreadGraph {
  const graph = new DirectedGraph();
  const undirectedForLouvain = new UndirectedGraph();

  const projectBucket = new Map<string, number>();
  let nextBucket = 0;
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));

  input.snapshot.nodes.forEach((node, index) => {
    let bucket = projectBucket.get(node.projectId);
    if (bucket === undefined) {
      bucket = nextBucket;
      projectBucket.set(node.projectId, bucket);
      nextBucket += 1;
    }
    const radius = 10 + Math.sqrt(index + 1) * 14;
    const angle = index * goldenAngle;
    const x = Math.cos(angle) * radius;
    const y = Math.sin(angle) * radius;

    graph.addNode(node.id, {
      label: node.title,
      x,
      y,
      size: 6,
      color: CLUSTER_PALETTE[bucket % CLUSTER_PALETTE.length],
      community: bucket,
      projectTitle: node.projectTitle,
      status: node.status,
      branch: node.branch,
      taskCount: node.taskIds.length,
    });
    undirectedForLouvain.addNode(node.id, { community: bucket });
  });

  for (const edge of input.snapshot.edges) {
    if (!input.enabledLayers.has(edge.layer)) continue;
    if (!graph.hasNode(edge.sourceThreadId) || !graph.hasNode(edge.targetThreadId)) continue;
    if (edge.sourceThreadId === edge.targetThreadId) continue;
    const edgeType = isDirectedEdgeKind(edge.kind) ? "arrow" : "line";
    if (!undirectedForLouvain.hasEdge(edge.sourceThreadId, edge.targetThreadId)) {
      undirectedForLouvain.addEdge(edge.sourceThreadId, edge.targetThreadId);
    }
    if (graph.hasDirectedEdge(edge.sourceThreadId, edge.targetThreadId)) {
      if (edge.explicit) {
        const existingKey = graph.edge(edge.sourceThreadId, edge.targetThreadId);
        if (existingKey !== undefined) {
          const existingKind = graph.getEdgeAttribute(existingKey, "kind") as
            | ThreadGraphEdgeKind
            | undefined;
          const keepDirected =
            existingKind !== undefined &&
            isDirectedEdgeKind(existingKind) &&
            !isDirectedEdgeKind(edge.kind);
          graph.setEdgeAttribute(existingKey, "color", EDGE_COLORS.semantic);
          graph.setEdgeAttribute(existingKey, "size", 2.2);
          graph.setEdgeAttribute(existingKey, "layer", "semantic");
          if (!keepDirected) {
            graph.setEdgeAttribute(existingKey, "kind", edge.kind);
            graph.setEdgeAttribute(existingKey, "type", edgeType);
            graph.setEdgeAttribute(existingKey, "label", EDGE_KIND_LABELS[edge.kind]);
            graph.setEdgeAttribute(existingKey, "edgeId", edge.id);
          }
        }
      }
      continue;
    }
    graph.addDirectedEdge(edge.sourceThreadId, edge.targetThreadId, {
      edgeId: edge.id,
      layer: edge.layer,
      kind: edge.kind,
      type: edgeType,
      label: edge.explicit ? EDGE_KIND_LABELS[edge.kind] : "",
      color: EDGE_COLORS[edge.layer],
      size: edge.explicit ? 2.2 : edge.layer === "git" ? 1.5 : 1.2,
    });
  }

  // Size nodes by degree + linked Top Git tasks so hubs stand out cleanly.
  graph.forEachNode((nodeId, attrs) => {
    const degree = graph.degree(nodeId);
    const taskCount = typeof attrs.taskCount === "number" ? attrs.taskCount : 0;
    const size = Math.min(18, 5.5 + Math.sqrt(degree) * 2.8 + taskCount * 1.1);
    graph.setNodeAttribute(nodeId, "size", Number(size.toFixed(2)));
  });

  // Run Louvain community detection on the undirected projection so directed edges partition cleanly.
  if (undirectedForLouvain.order >= 2 && undirectedForLouvain.size > 0) {
    try {
      louvain.assign(undirectedForLouvain, { nodeCommunityAttribute: "community" });
      undirectedForLouvain.forEachNode((nodeId, attrs) => {
        if (typeof attrs.community === "number") {
          graph.setNodeAttribute(nodeId, "community", attrs.community);
        }
      });
    } catch {
      // Keep project-bucket fallback when Louvain cannot partition.
    }
  }

  // Map communities to colors and human-readable cluster summaries.
  const clusterStats = new Map<number, { count: number; topProject: Map<string, number> }>();
  graph.forEachNode((nodeId, attrs) => {
    const community = typeof attrs.community === "number" ? attrs.community : 0;
    const color = CLUSTER_PALETTE[Math.abs(community) % CLUSTER_PALETTE.length]!;
    graph.setNodeAttribute(nodeId, "color", color);
    const stat = clusterStats.get(community) ?? { count: 0, topProject: new Map() };
    stat.count += 1;
    const project = typeof attrs.projectTitle === "string" ? attrs.projectTitle : "Workspace";
    stat.topProject.set(project, (stat.topProject.get(project) ?? 0) + 1);
    clusterStats.set(community, stat);
  });

  // Bounded synchronous ForceAtlas2 pass: converges cleanly and stops.
  if (graph.order >= 2) {
    const inferred = forceAtlas2.inferSettings(graph);
    forceAtlas2.assign(graph, {
      iterations: input.iterations ?? 120,
      settings: {
        ...inferred,
        gravity: 0.8,
        scalingRatio: 4,
        strongGravityMode: true,
        barnesHutOptimize: graph.order >= 40,
      },
    });
  }

  const clusters: BuiltGraphCluster[] = [...clusterStats.entries()]
    .map(([id, stat]) => {
      let bestProject = "Cluster";
      let bestCount = -1;
      for (const [proj, cnt] of stat.topProject) {
        if (cnt > bestCount) {
          bestProject = proj;
          bestCount = cnt;
        }
      }
      return {
        id,
        color: CLUSTER_PALETTE[Math.abs(id) % CLUSTER_PALETTE.length]!,
        count: stat.count,
        label: bestProject,
      };
    })
    .toSorted((a, b) => b.count - a.count);

  return { graph, clusters };
}

export function buildNodeInspectorData(
  snapshot: TopGitGraphSnapshot,
  nodeId: string,
): NodeInspectorData | null {
  const nodeMap = new Map<string, TopGitThreadNode>(snapshot.nodes.map((node) => [node.id, node]));
  const node = nodeMap.get(nodeId);
  if (!node) return null;

  const taskMap = new Map(snapshot.tasks.map((task) => [task.id, task]));
  const tasks = node.taskIds
    .map((taskId) => taskMap.get(taskId))
    .filter((task): task is TopGitGraphTaskNode => task !== undefined);

  const edges = snapshot.edges
    .filter((edge) => edge.sourceThreadId === nodeId || edge.targetThreadId === nodeId)
    .map((edge) => {
      const outgoing = edge.sourceThreadId === nodeId;
      const otherId = outgoing ? edge.targetThreadId : edge.sourceThreadId;
      return {
        edge,
        direction: outgoing ? ("outgoing" as const) : ("incoming" as const),
        otherNode: nodeMap.get(otherId) ?? null,
      };
    });

  const suggestions = snapshot.suggestions
    .filter((item) => item.sourceThreadId === nodeId || item.targetThreadId === nodeId)
    .map((suggestion) => {
      const otherId =
        suggestion.sourceThreadId === nodeId
          ? suggestion.targetThreadId
          : suggestion.sourceThreadId;
      return {
        suggestion,
        otherNode: nodeMap.get(otherId) ?? null,
      };
    });

  return { node, tasks, edges, suggestions };
}

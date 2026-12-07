import type {
  ThreadGraphEdgeKind,
  ThreadGraphEdgeLayer,
  TopGitGraphSnapshot,
} from "@t3tools/contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import Sigma from "sigma";

import {
  buildNodeInspectorData,
  buildThreadGraphModel,
  computeMatchedNodeIds,
  EDGE_COLORS,
  EDGE_KIND_LABELS,
  resolveGraphNodeLabel,
} from "./graphModel.ts";

export interface ThreadGraphDomProps {
  readonly snapshot: TopGitGraphSnapshot | null;
  readonly loading?: boolean;
  readonly error?: string | null;
  readonly selectedThreadId?: string | null;
  readonly titleMode?: "original" | "concise";
  readonly onOpenThread?: (threadId: string) => void;
  readonly onOpenPrUrl?: (url: string) => void;
  readonly onRefresh?: () => void;
  readonly onLinkThreads?: (input: {
    readonly sourceThreadId: string;
    readonly targetThreadId: string;
    readonly kind: ThreadGraphEdgeKind;
    readonly reason?: string;
  }) => void | Promise<void>;
  readonly onUnlinkThreads?: (edgeId: string) => void | Promise<void>;
}

const ALL_LAYERS: readonly {
  readonly id: ThreadGraphEdgeLayer;
  readonly label: string;
}[] = [
  { id: "semantic", label: "Semantic & Splits" },
  { id: "subagents", label: "Subagents" },
  { id: "git", label: "Git Links" },
];

const EDGE_KINDS: readonly ThreadGraphEdgeKind[] = [
  "related_to",
  "split_from",
  "feeds_spec",
  "blocks",
  "supersedes",
];

function formatTaskTitle(
  task: { readonly title: string; readonly conciseTitle?: string | undefined },
  mode: "original" | "concise",
): string {
  return mode === "concise" && task.conciseTitle ? task.conciseTitle : task.title;
}

export function ThreadGraphDom({
  snapshot,
  loading = false,
  error = null,
  selectedThreadId = null,
  titleMode = "original",
  onOpenThread,
  onOpenPrUrl,
  onRefresh,
  onLinkThreads,
  onUnlinkThreads,
}: ThreadGraphDomProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sigmaRef = useRef<Sigma | null>(null);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [enabledLayers, setEnabledLayers] = useState<ReadonlySet<ThreadGraphEdgeLayer>>(
    () => new Set<ThreadGraphEdgeLayer>(["semantic", "subagents", "git"]),
  );
  const [activeCluster, setActiveCluster] = useState<number | null>(null);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(selectedThreadId);
  const [showSuggestions, setShowSuggestions] = useState(false);

  // Manual link form state inside the inspector.
  const [linkTargetId, setLinkTargetId] = useState("");
  const [linkKind, setLinkKind] = useState<ThreadGraphEdgeKind>("related_to");
  const [linkReason, setLinkReason] = useState("");
  const [linkingBusy, setLinkingBusy] = useState(false);

  // Topology & ForceAtlas2 depend ONLY on snapshot + enabledLayers so typing in Search or toggling
  // titleMode never tears down the WebGL context or resets the camera.
  const built = useMemo(() => {
    if (!snapshot || snapshot.nodes.length === 0) return null;
    return buildThreadGraphModel({
      snapshot,
      enabledLayers,
    });
  }, [snapshot, enabledLayers]);

  const matchedNodeIds = useMemo(
    () => computeMatchedNodeIds(snapshot, searchQuery),
    [snapshot, searchQuery],
  );

  const labelByNodeId = useMemo(() => {
    const labels = new Map<string, string>();
    if (!snapshot) return labels;
    const tasksById = new Map(snapshot.tasks.map((task) => [task.id, task]));
    for (const node of snapshot.nodes) {
      labels.set(node.id, resolveGraphNodeLabel(node, tasksById, titleMode));
    }
    return labels;
  }, [snapshot, titleMode]);

  // Keep hover/search/cluster/label reducers in refs updated inside the effect so React Compiler stays happy.
  const filterStateRef = useRef({
    hoveredNodeId,
    focusedNodeId,
    activeCluster,
    searchQuery,
    matchedNodeIds,
    labelByNodeId,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts and tears down the WebGL Sigma renderer when the graph topology changes
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !built) {
      sigmaRef.current?.kill();
      sigmaRef.current = null;
      return;
    }

    let renderer: Sigma | null = null;
    try {
      renderer = new Sigma(built.graph, container, {
        renderEdgeLabels: false,
        allowInvalidContainer: true,
        labelDensity: 0.14,
        labelGridCellSize: 80,
        labelRenderedSizeThreshold: 6,
        labelColor: { color: "#e5e7eb" },
        defaultEdgeColor: "#475569",
        nodeReducer: (node, data) => {
          const state = filterStateRef.current;
          const highlightAnchor = state.hoveredNodeId ?? state.focusedNodeId;
          const next: Record<string, unknown> = {
            ...data,
            label: state.labelByNodeId.get(node) ?? data.label,
          };
          const hasQuery = state.searchQuery.trim().length > 0;
          const matchesQuery = !hasQuery || state.matchedNodeIds.has(node);
          const matchesCluster =
            state.activeCluster === null || data.community === state.activeCluster;

          if (!matchesQuery || !matchesCluster) {
            next.color = "#262b36";
            next.label = "";
            next.zIndex = 0;
            return next;
          }

          if (highlightAnchor !== null && built.graph.hasNode(highlightAnchor)) {
            const isAnchor = node === highlightAnchor;
            const isNeighbor = isAnchor || built.graph.areNeighbors(highlightAnchor, node);
            if (!isNeighbor) {
              next.color = "#262b36";
              next.label = "";
              next.zIndex = 0;
            } else {
              next.highlighted = isAnchor;
              next.zIndex = isAnchor ? 2 : 1;
            }
          }
          return next;
        },
        edgeReducer: (edge, data) => {
          const state = filterStateRef.current;
          const highlightAnchor = state.hoveredNodeId ?? state.focusedNodeId;
          const next = { ...data };
          const [source, target] = built.graph.extremities(edge);
          if (state.activeCluster !== null) {
            const sComm = built.graph.getNodeAttribute(source, "community");
            const tComm = built.graph.getNodeAttribute(target, "community");
            if (sComm !== state.activeCluster && tComm !== state.activeCluster) {
              next.hidden = true;
              return next;
            }
          }
          if (highlightAnchor !== null && built.graph.hasNode(highlightAnchor)) {
            if (source !== highlightAnchor && target !== highlightAnchor) {
              next.color = "rgba(100,116,139,0.12)";
              next.size = 0.6;
            } else {
              next.size = Math.max(2, Number(data.size ?? 1.5));
            }
          }
          return next;
        },
      });

      renderer.on("enterNode", ({ node }) => {
        setHoveredNodeId(node);
      });
      renderer.on("leaveNode", () => {
        setHoveredNodeId(null);
      });
      renderer.on("clickNode", ({ node }) => {
        setFocusedNodeId(node);
        setShowSuggestions(false);
      });
      renderer.on("clickStage", () => {
        setFocusedNodeId(null);
      });
      sigmaRef.current = renderer;
    } catch (err) {
      queueMicrotask(() => {
        setWebglError(err instanceof Error ? err.message : "WebGL renderer unavailable");
      });
    }

    return () => {
      renderer?.kill();
      if (sigmaRef.current === renderer) {
        sigmaRef.current = null;
      }
    };
  }, [built]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs filter/label ref and notifies the live Sigma WebGL instance to redraw
  useEffect(() => {
    filterStateRef.current = {
      hoveredNodeId,
      focusedNodeId,
      activeCluster,
      searchQuery,
      matchedNodeIds,
      labelByNodeId,
    };
    sigmaRef.current?.refresh({ skipIndexation: true });
  }, [hoveredNodeId, focusedNodeId, activeCluster, searchQuery, matchedNodeIds, labelByNodeId]);

  const toggleLayer = (layer: ThreadGraphEdgeLayer) => {
    setEnabledLayers((prev) => {
      const next = new Set(prev);
      if (next.has(layer)) {
        next.delete(layer);
      } else {
        next.add(layer);
      }
      return next;
    });
  };

  const inspector = useMemo(() => {
    if (!snapshot || !focusedNodeId) return null;
    return buildNodeInspectorData(snapshot, focusedNodeId);
  }, [snapshot, focusedNodeId]);

  const otherThreads = useMemo(() => {
    if (!snapshot || !focusedNodeId) return [];
    return snapshot.nodes.filter((n) => n.id !== focusedNodeId);
  }, [snapshot, focusedNodeId]);

  const handleLink = async (input: {
    readonly sourceThreadId: string;
    readonly targetThreadId: string;
    readonly kind: ThreadGraphEdgeKind;
    readonly reason?: string;
  }) => {
    if (!onLinkThreads || linkingBusy) return;
    setLinkingBusy(true);
    try {
      await onLinkThreads(input);
      setLinkReason("");
    } finally {
      setLinkingBusy(false);
    }
  };

  const nodeMap = useMemo(() => new Map((snapshot?.nodes ?? []).map((n) => [n.id, n])), [snapshot]);

  const zoom = (ratio: number) => {
    const camera = sigmaRef.current?.getCamera();
    if (!camera) return;
    const state = camera.getState();
    camera.setState({ ...state, ratio: Math.max(0.1, Math.min(5, state.ratio * ratio)) });
  };

  const resetCamera = () => {
    sigmaRef.current?.getCamera().setState({ x: 0.5, y: 0.5, ratio: 1, angle: 0 });
  };

  const suggestionsCount = snapshot?.suggestions.length ?? 0;

  return (
    <div className="tg-root">
      <div className="tg-toolbar">
        <input
          type="search"
          className="tg-search"
          value={searchQuery}
          onChange={(event) => setSearchQuery(event.target.value)}
          placeholder="Search threads, branches, tasks..."
          aria-label="Search thread graph"
        />
        <div className="tg-pill-group">
          {ALL_LAYERS.map((layer) => (
            <button
              key={layer.id}
              type="button"
              className="tg-pill"
              data-active={enabledLayers.has(layer.id)}
              onClick={() => toggleLayer(layer.id)}
            >
              <span className="tg-dot" style={{ background: EDGE_COLORS[layer.id] }} />
              {layer.label}
            </button>
          ))}
        </div>
        <div className="tg-spacer" />
        <button
          type="button"
          className="tg-pill"
          data-active={showSuggestions}
          onClick={() => {
            setShowSuggestions((prev) => !prev);
            if (!showSuggestions) setFocusedNodeId(null);
          }}
        >
          Suggested Links ({suggestionsCount})
        </button>
        {onRefresh ? (
          <button
            type="button"
            className="tg-icon-btn"
            onClick={onRefresh}
            aria-label="Refresh graph"
          >
            Refresh
          </button>
        ) : null}
      </div>

      <div className="tg-stage-wrap">
        <div className="tg-canvas-host">
          {error ? (
            <div className="tg-empty">
              <strong>Could not load thread graph</strong>
              <span>{error}</span>
            </div>
          ) : loading && !snapshot ? (
            <div className="tg-empty">Loading thread graph...</div>
          ) : !snapshot || snapshot.nodes.length === 0 ? (
            <div className="tg-empty">
              <strong>No threads in graph yet</strong>
              <span>Create threads or link work in Top Git to visualize connections.</span>
            </div>
          ) : webglError ? (
            <div className="tg-empty">
              <strong>WebGL unavailable ({webglError})</strong>
              <div className="tg-pill-group" style={{ maxWidth: 520, justifyContent: "center" }}>
                {snapshot.nodes.map((node) => (
                  <button
                    key={node.id}
                    type="button"
                    className="tg-pill"
                    data-active={focusedNodeId === node.id}
                    onClick={() => setFocusedNodeId(node.id)}
                  >
                    {node.title}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div ref={containerRef} className="tg-sigma-container" />
          )}

          {built && built.clusters.length > 0 ? (
            <div className="tg-clusters-bar">
              {built.clusters.slice(0, 8).map((cluster) => (
                <button
                  key={cluster.id}
                  type="button"
                  className="tg-pill"
                  data-active={activeCluster === cluster.id}
                  onClick={() =>
                    setActiveCluster((prev) => (prev === cluster.id ? null : cluster.id))
                  }
                >
                  <span className="tg-dot" style={{ background: cluster.color }} />
                  {cluster.label} ({cluster.count})
                </button>
              ))}
            </div>
          ) : null}

          {built && !webglError ? (
            <div className="tg-zoom-controls">
              <button
                type="button"
                className="tg-icon-btn"
                onClick={() => zoom(0.75)}
                aria-label="Zoom in"
              >
                +
              </button>
              <button
                type="button"
                className="tg-icon-btn"
                onClick={() => zoom(1.33)}
                aria-label="Zoom out"
              >
                -
              </button>
              <button
                type="button"
                className="tg-icon-btn"
                onClick={resetCamera}
                aria-label="Fit graph"
              >
                Fit
              </button>
            </div>
          ) : null}
        </div>

        {inspector ? (
          <aside className="tg-drawer" aria-label="Thread inspector">
            <div className="tg-drawer-header">
              <div>
                <h2 className="tg-drawer-title">
                  {labelByNodeId.get(inspector.node.id) ?? inspector.node.title}
                </h2>
                <div className="tg-drawer-sub">
                  {inspector.node.projectTitle} · {inspector.node.status}
                  {inspector.node.model ? ` · ${inspector.node.model}` : ""}
                </div>
              </div>
              <button
                type="button"
                className="tg-secondary-btn"
                onClick={() => setFocusedNodeId(null)}
              >
                Close
              </button>
            </div>

            <div className="tg-section">
              {inspector.node.summary ? (
                <div className="tg-muted">{inspector.node.summary}</div>
              ) : null}
              <div className="tg-row">
                {onOpenThread ? (
                  <button
                    type="button"
                    className="tg-primary-btn"
                    onClick={() => onOpenThread(inspector.node.id)}
                  >
                    Open Thread
                  </button>
                ) : null}
                {inspector.node.prUrl && onOpenPrUrl ? (
                  <button
                    type="button"
                    className="tg-secondary-btn"
                    onClick={() => onOpenPrUrl(inspector.node.prUrl!)}
                  >
                    Open PR
                  </button>
                ) : null}
              </div>
            </div>

            <div className="tg-section">
              <h3 className="tg-section-title">Git Pointers</h3>
              <div className="tg-kv">
                <span className="tg-kv-label">Branch</span>
                <span className="tg-kv-val">{inspector.node.branch ?? "none"}</span>
                <span className="tg-kv-label">Base Ref</span>
                <span className="tg-kv-val">{inspector.node.baseRef ?? "none"}</span>
                <span className="tg-kv-label">Worktree</span>
                <span className="tg-kv-val">{inspector.node.worktreePath ?? "root"}</span>
                {inspector.node.commitSha ? (
                  <>
                    <span className="tg-kv-label">Commit</span>
                    <span className="tg-kv-val">{inspector.node.commitSha.slice(0, 10)}</span>
                  </>
                ) : null}
              </div>
              {inspector.tasks.length > 0 ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 4 }}>
                  {inspector.tasks.map((task) => (
                    <div key={task.id} className="tg-card">
                      <div className="tg-row">
                        <strong style={{ fontSize: 12 }}>
                          #{task.number} {task.id}
                        </strong>
                        <span className="tg-badge">{task.kind}</span>
                      </div>
                      <div style={{ fontSize: 12 }}>{formatTaskTitle(task, titleMode)}</div>
                      <div className="tg-muted" style={{ fontSize: 11 }}>
                        {task.branch} ({task.state}){task.decisionId ? ` · ${task.decisionId}` : ""}
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>

            <div className="tg-section">
              <h3 className="tg-section-title">Connections ({inspector.edges.length})</h3>
              {inspector.edges.length === 0 ? (
                <div className="tg-muted">No links yet.</div>
              ) : (
                inspector.edges.map(({ edge, otherNode }) => (
                  <div key={edge.id} className="tg-card">
                    <div className="tg-row">
                      <button
                        type="button"
                        className="tg-link-btn"
                        onClick={() => {
                          if (otherNode) setFocusedNodeId(otherNode.id);
                        }}
                      >
                        {otherNode?.title ??
                          (edge.sourceThreadId === inspector.node.id
                            ? edge.targetThreadId
                            : edge.sourceThreadId)}
                      </button>
                      <span className="tg-badge">{EDGE_KIND_LABELS[edge.kind]}</span>
                    </div>
                    {edge.reason ? (
                      <div className="tg-muted" style={{ fontSize: 11 }}>
                        {edge.reason}
                      </div>
                    ) : null}
                    <div className="tg-row">
                      <span className="tg-muted" style={{ fontSize: 10 }}>
                        {edge.layer}
                        {edge.explicit ? " · explicit" : " · derived"}
                      </span>
                      {edge.explicit && onUnlinkThreads ? (
                        <button
                          type="button"
                          className="tg-secondary-btn"
                          onClick={() => void onUnlinkThreads(edge.id)}
                        >
                          Unlink
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))
              )}
            </div>

            {onLinkThreads && otherThreads.length > 0 ? (
              <div className="tg-section">
                <h3 className="tg-section-title">Add Thread Link</h3>
                <select
                  className="tg-select"
                  value={linkTargetId}
                  onChange={(event) => setLinkTargetId(event.target.value)}
                  aria-label="Target thread"
                >
                  <option value="">Select target thread...</option>
                  {otherThreads.map((candidate) => (
                    <option key={candidate.id} value={candidate.id}>
                      {candidate.title} ({candidate.projectTitle})
                    </option>
                  ))}
                </select>
                <select
                  className="tg-select"
                  value={linkKind}
                  onChange={(event) => setLinkKind(event.target.value as ThreadGraphEdgeKind)}
                  aria-label="Relationship kind"
                >
                  {EDGE_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {EDGE_KIND_LABELS[kind]} ({kind})
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  className="tg-input"
                  value={linkReason}
                  onChange={(event) => setLinkReason(event.target.value)}
                  placeholder="Optional reason..."
                />
                <button
                  type="button"
                  className="tg-primary-btn"
                  disabled={linkingBusy || linkTargetId.length === 0}
                  onClick={() =>
                    void handleLink({
                      sourceThreadId: inspector.node.id,
                      targetThreadId: linkTargetId,
                      kind: linkKind,
                      ...(linkReason.trim().length > 0 ? { reason: linkReason.trim() } : {}),
                    })
                  }
                >
                  Link Threads
                </button>
              </div>
            ) : null}
          </aside>
        ) : showSuggestions && snapshot ? (
          <aside className="tg-drawer" aria-label="Suggested hidden links">
            <div className="tg-drawer-header">
              <div>
                <h2 className="tg-drawer-title">Suggested Hidden Links</h2>
                <div className="tg-drawer-sub">
                  Threads sharing files, branches, or topics without an explicit link yet
                </div>
              </div>
              <button
                type="button"
                className="tg-secondary-btn"
                onClick={() => setShowSuggestions(false)}
              >
                Close
              </button>
            </div>
            <div className="tg-section">
              {snapshot.suggestions.length === 0 ? (
                <div className="tg-muted">No unlinked overlaps discovered right now.</div>
              ) : (
                snapshot.suggestions.map((suggestion) => {
                  const source = nodeMap.get(suggestion.sourceThreadId);
                  const target = nodeMap.get(suggestion.targetThreadId);
                  return (
                    <div
                      key={`${suggestion.sourceThreadId}:${suggestion.targetThreadId}`}
                      className="tg-card"
                    >
                      <div style={{ fontSize: 12, fontWeight: 500 }}>
                        {source?.title ?? suggestion.sourceThreadId}
                      </div>
                      <div style={{ fontSize: 12, fontWeight: 500 }}>
                        {target?.title ?? suggestion.targetThreadId}
                      </div>
                      <div className="tg-muted" style={{ fontSize: 11 }}>
                        {suggestion.reason} ({Math.round(suggestion.score * 100)}%)
                      </div>
                      {onLinkThreads ? (
                        <div className="tg-row" style={{ marginTop: 4 }}>
                          <button
                            type="button"
                            className="tg-primary-btn"
                            disabled={linkingBusy}
                            onClick={() =>
                              void handleLink({
                                sourceThreadId: suggestion.sourceThreadId,
                                targetThreadId: suggestion.targetThreadId,
                                kind: suggestion.suggestedKind,
                                reason: suggestion.reason,
                              })
                            }
                          >
                            Link as {suggestion.suggestedKind}
                          </button>
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>
          </aside>
        ) : null}
      </div>
    </div>
  );
}

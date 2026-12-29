import type {
  ThreadGraphEdgeKind,
  ThreadGraphEdgeLayer,
  TopGitGraphSnapshot,
} from "@t3tools/contracts/topGitGraph";
import { useEffect, useMemo, useRef, useState } from "react";
import Sigma from "sigma";

import {
  buildNodeInspectorData,
  buildThreadGraphModel,
  computeMatchedNodeIds,
  EDGE_COLORS,
  resolveGraphNodeLabel,
} from "./graphModel.ts";

export interface ThreadGraphDomStrings {
  readonly searchPlaceholder: string;
  readonly searchAriaLabel: string;
  readonly layerSemantic: string;
  readonly layerSubagents: string;
  readonly layerGit: string;
  readonly suggestedLinks: string;
  readonly refresh: string;
  readonly refreshAriaLabel: string;
  readonly loadErrorTitle: string;
  readonly loading: string;
  readonly emptyTitle: string;
  readonly emptyDescription: string;
  readonly webglUnavailable: string;
  readonly zoomInAriaLabel: string;
  readonly zoomOutAriaLabel: string;
  readonly fitGraphAriaLabel: string;
  readonly fit: string;
  readonly inspectorAriaLabel: string;
  readonly close: string;
  readonly openThread: string;
  readonly openPr: string;
  readonly gitPointers: string;
  readonly branch: string;
  readonly baseRef: string;
  readonly worktree: string;
  readonly commit: string;
  readonly none: string;
  readonly root: string;
  readonly connections: string;
  readonly noLinksYet: string;
  readonly explicitLabel: string;
  readonly derivedLabel: string;
  readonly unlink: string;
  readonly addThreadLink: string;
  readonly targetThreadAriaLabel: string;
  readonly selectTargetThread: string;
  readonly relationshipKindAriaLabel: string;
  readonly optionalReasonPlaceholder: string;
  readonly linkThreads: string;
  readonly suggestedHiddenLinksAriaLabel: string;
  readonly suggestedHiddenLinksTitle: string;
  readonly suggestedHiddenLinksSubtitle: string;
  readonly noSuggestions: string;
  readonly linkAsPrefix: string;
  readonly edgeRelatedTo: string;
  readonly edgeSplitFromOut: string;
  readonly edgeSplitFromIn: string;
  readonly edgeFeedsSpecOut: string;
  readonly edgeFeedsSpecIn: string;
  readonly edgeBlocksOut: string;
  readonly edgeBlocksIn: string;
  readonly edgeSupersedesOut: string;
  readonly edgeSupersedesIn: string;
  readonly taskKindTechnical: string;
  readonly taskKindProductDecision: string;
  readonly taskKindRelease: string;
  readonly taskStateOpen: string;
  readonly taskStateClosed: string;
  readonly taskStateMerged: string;
  readonly suggestionBothTouchPrefix: string;
  readonly suggestionActiveSameBranchPrefix: string;
  readonly suggestionSameBranchPrefix: string;
  readonly suggestionSameWorktree: string;
  readonly suggestionSimilarTopicPrefix: string;
  readonly suggestionOverlappingKeywords: string;
  readonly reasonTouchesPrefix: string;
  readonly reasonSharedTaskPrefix: string;
  readonly reasonForkedFromParent: string;
  readonly reasonDelegatedSubagent: string;
  readonly reasonAutoSplitPrefix: string;
  readonly reasonComposerSplitPrefix: string;
  readonly reasonCoSplit: string;
}

export const DEFAULT_THREAD_GRAPH_STRINGS: ThreadGraphDomStrings = {
  searchPlaceholder: "Search threads, branches, tasks...",
  searchAriaLabel: "Search thread graph",
  layerSemantic: "Semantic & Splits",
  layerSubagents: "Subagents",
  layerGit: "Git Links",
  suggestedLinks: "Suggested Links",
  refresh: "Refresh",
  refreshAriaLabel: "Refresh graph",
  loadErrorTitle: "Could not load thread graph",
  loading: "Loading thread graph...",
  emptyTitle: "No threads in graph yet",
  emptyDescription: "Create threads or link work in Top Git to visualize connections.",
  webglUnavailable: "WebGL unavailable",
  zoomInAriaLabel: "Zoom in",
  zoomOutAriaLabel: "Zoom out",
  fitGraphAriaLabel: "Fit graph",
  fit: "Fit",
  inspectorAriaLabel: "Thread inspector",
  close: "Close",
  openThread: "Open Thread",
  openPr: "Open PR",
  gitPointers: "Git Pointers",
  branch: "Branch",
  baseRef: "Base Ref",
  worktree: "Worktree",
  commit: "Commit",
  none: "none",
  root: "root",
  connections: "Connections",
  noLinksYet: "No links yet.",
  explicitLabel: "explicit",
  derivedLabel: "derived",
  unlink: "Unlink",
  addThreadLink: "Add Thread Link",
  targetThreadAriaLabel: "Target thread",
  selectTargetThread: "Select target thread...",
  relationshipKindAriaLabel: "Relationship kind",
  optionalReasonPlaceholder: "Optional reason...",
  linkThreads: "Link Threads",
  suggestedHiddenLinksAriaLabel: "Suggested hidden links",
  suggestedHiddenLinksTitle: "Suggested Hidden Links",
  suggestedHiddenLinksSubtitle:
    "Threads sharing files, branches, or topics without an explicit link yet",
  noSuggestions: "No unlinked overlaps discovered right now.",
  linkAsPrefix: "Link as",
  edgeRelatedTo: "Related",
  edgeSplitFromOut: "Split from",
  edgeSplitFromIn: "Split into",
  edgeFeedsSpecOut: "Feeds spec to",
  edgeFeedsSpecIn: "Spec from",
  edgeBlocksOut: "Blocks",
  edgeBlocksIn: "Blocked by",
  edgeSupersedesOut: "Supersedes",
  edgeSupersedesIn: "Superseded by",
  taskKindTechnical: "Technical",
  taskKindProductDecision: "Owner decision",
  taskKindRelease: "Release",
  taskStateOpen: "Open",
  taskStateClosed: "Closed",
  taskStateMerged: "Merged",
  suggestionBothTouchPrefix: "Both touch",
  suggestionActiveSameBranchPrefix: "Active on the same branch:",
  suggestionSameBranchPrefix: "Same branch:",
  suggestionSameWorktree: "Sharing the same worktree",
  suggestionSimilarTopicPrefix: "Similar topic in",
  suggestionOverlappingKeywords: "Overlapping topic keywords",
  reasonTouchesPrefix: "Touches",
  reasonSharedTaskPrefix: "Shared Top Git task",
  reasonForkedFromParent: "Forked from parent thread",
  reasonDelegatedSubagent: "Delegated subagent thread",
  reasonAutoSplitPrefix: "Auto-split topic:",
  reasonComposerSplitPrefix: "Split from composer prompt:",
  reasonCoSplit: "Co-split from the same prompt",
};

export interface ThreadGraphDomProps {
  readonly snapshot: TopGitGraphSnapshot | null;
  readonly loading?: boolean;
  readonly error?: string | null;
  readonly selectedThreadId?: string | null;
  readonly titleMode?: "original" | "concise";
  readonly strings?: Partial<ThreadGraphDomStrings>;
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

const EDGE_KINDS: readonly ThreadGraphEdgeKind[] = [
  "related_to",
  "split_from",
  "feeds_spec",
  "blocks",
  "supersedes",
];

function formatDirectionalEdgeLabel(
  kind: ThreadGraphEdgeKind,
  direction: "outgoing" | "incoming",
  s: ThreadGraphDomStrings,
): string {
  switch (kind) {
    case "related_to":
      return `↔ ${s.edgeRelatedTo}`;
    case "split_from":
      return direction === "outgoing" ? `→ ${s.edgeSplitFromOut}` : `← ${s.edgeSplitFromIn}`;
    case "feeds_spec":
      return direction === "outgoing" ? `→ ${s.edgeFeedsSpecOut}` : `← ${s.edgeFeedsSpecIn}`;
    case "blocks":
      return direction === "outgoing" ? `→ ${s.edgeBlocksOut}` : `← ${s.edgeBlocksIn}`;
    case "supersedes":
      return direction === "outgoing" ? `→ ${s.edgeSupersedesOut}` : `← ${s.edgeSupersedesIn}`;
  }
}

function formatEdgeKindOptionLabel(kind: ThreadGraphEdgeKind, s: ThreadGraphDomStrings): string {
  switch (kind) {
    case "related_to":
      return s.edgeRelatedTo;
    case "split_from":
      return s.edgeSplitFromOut;
    case "feeds_spec":
      return s.edgeFeedsSpecOut;
    case "blocks":
      return s.edgeBlocksOut;
    case "supersedes":
      return s.edgeSupersedesOut;
  }
}

function formatTaskTitle(
  task: { readonly title: string; readonly conciseTitle?: string | undefined },
  mode: "original" | "concise",
): string {
  return mode === "concise" && task.conciseTitle ? task.conciseTitle : task.title;
}

function formatTaskKind(kind: string, s: ThreadGraphDomStrings): string {
  if (kind === "technical") return s.taskKindTechnical;
  if (kind === "product-decision") return s.taskKindProductDecision;
  if (kind === "release") return s.taskKindRelease;
  return kind;
}

function formatTaskState(state: string, s: ThreadGraphDomStrings): string {
  if (state === "open") return s.taskStateOpen;
  if (state === "closed") return s.taskStateClosed;
  if (state === "merged") return s.taskStateMerged;
  return state;
}

function formatEdgeLayer(layer: ThreadGraphEdgeLayer, s: ThreadGraphDomStrings): string {
  if (layer === "semantic") return s.layerSemantic;
  if (layer === "subagents") return s.layerSubagents;
  return s.layerGit;
}

function formatSuggestionReason(reason: string, s: ThreadGraphDomStrings): string {
  if (reason.startsWith("Both touch ")) {
    return `${s.suggestionBothTouchPrefix} ${reason.slice("Both touch ".length)}`;
  }
  if (reason.startsWith("Touches ")) {
    return `${s.reasonTouchesPrefix} ${reason.slice("Touches ".length)}`;
  }
  const activeBranchMatch = /^Active on the same branch \((.+)\)$/.exec(reason);
  if (activeBranchMatch?.[1]) {
    return `${s.suggestionActiveSameBranchPrefix} ${activeBranchMatch[1]}`;
  }
  const sameBranchMatch = /^Same branch \((.+)\)$/.exec(reason);
  if (sameBranchMatch?.[1]) {
    return `${s.suggestionSameBranchPrefix} ${sameBranchMatch[1]}`;
  }
  if (reason.startsWith("Shared Top Git task ")) {
    return `${s.reasonSharedTaskPrefix} ${reason.slice("Shared Top Git task ".length)}`;
  }
  if (reason === "Sharing the same worktree") {
    return s.suggestionSameWorktree;
  }
  if (reason.startsWith("Similar topic in ")) {
    return `${s.suggestionSimilarTopicPrefix} ${reason.slice("Similar topic in ".length)}`;
  }
  if (reason === "Overlapping topic keywords") {
    return s.suggestionOverlappingKeywords;
  }
  if (reason === "Forked from parent thread") {
    return s.reasonForkedFromParent;
  }
  if (reason === "Delegated subagent thread") {
    return s.reasonDelegatedSubagent;
  }
  const autoSplitMatch = /^Auto-split topic \((.+)\)$/.exec(reason);
  if (autoSplitMatch?.[1]) {
    return `${s.reasonAutoSplitPrefix} ${autoSplitMatch[1]}`;
  }
  const composerSplitMatch = /^Split from composer prompt \((.+)\)$/.exec(reason);
  if (composerSplitMatch?.[1]) {
    return `${s.reasonComposerSplitPrefix} ${composerSplitMatch[1]}`;
  }
  if (reason === "Co-split from the same prompt") {
    return s.reasonCoSplit;
  }
  return reason;
}

export function ThreadGraphDom({
  snapshot,
  loading = false,
  error = null,
  selectedThreadId = null,
  titleMode = "original",
  strings,
  onOpenThread,
  onOpenPrUrl,
  onRefresh,
  onLinkThreads,
  onUnlinkThreads,
}: ThreadGraphDomProps) {
  const s: ThreadGraphDomStrings = { ...DEFAULT_THREAD_GRAPH_STRINGS, ...strings };
  const layers: readonly { readonly id: ThreadGraphEdgeLayer; readonly label: string }[] = [
    { id: "semantic", label: s.layerSemantic },
    { id: "subagents", label: s.layerSubagents },
    { id: "git", label: s.layerGit },
  ];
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
          placeholder={s.searchPlaceholder}
          aria-label={s.searchAriaLabel}
        />
        <div className="tg-pill-group">
          {layers.map((layer) => (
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
          {s.suggestedLinks} ({suggestionsCount})
        </button>
        {onRefresh ? (
          <button
            type="button"
            className="tg-icon-btn"
            onClick={onRefresh}
            aria-label={s.refreshAriaLabel}
          >
            {s.refresh}
          </button>
        ) : null}
      </div>

      <div className="tg-stage-wrap">
        <div className="tg-canvas-host">
          {error ? (
            <div className="tg-empty">
              <strong>{s.loadErrorTitle}</strong>
              <span>{error}</span>
            </div>
          ) : loading && !snapshot ? (
            <div className="tg-empty">{s.loading}</div>
          ) : !snapshot || snapshot.nodes.length === 0 ? (
            <div className="tg-empty">
              <strong>{s.emptyTitle}</strong>
              <span>{s.emptyDescription}</span>
            </div>
          ) : webglError ? (
            <div className="tg-empty">
              <strong>
                {s.webglUnavailable} ({webglError})
              </strong>
              <div className="tg-pill-group" style={{ maxWidth: 520, justifyContent: "center" }}>
                {snapshot.nodes.map((node) => (
                  <button
                    key={node.id}
                    type="button"
                    className="tg-pill"
                    data-active={focusedNodeId === node.id}
                    onClick={() => setFocusedNodeId(node.id)}
                  >
                    {labelByNodeId.get(node.id) ?? node.title}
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
                aria-label={s.zoomInAriaLabel}
              >
                +
              </button>
              <button
                type="button"
                className="tg-icon-btn"
                onClick={() => zoom(1.33)}
                aria-label={s.zoomOutAriaLabel}
              >
                -
              </button>
              <button
                type="button"
                className="tg-icon-btn"
                onClick={resetCamera}
                aria-label={s.fitGraphAriaLabel}
              >
                {s.fit}
              </button>
            </div>
          ) : null}
        </div>

        {inspector ? (
          <aside className="tg-drawer" aria-label={s.inspectorAriaLabel}>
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
                {s.close}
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
                    {s.openThread}
                  </button>
                ) : null}
                {inspector.node.prUrl && onOpenPrUrl ? (
                  <button
                    type="button"
                    className="tg-secondary-btn"
                    onClick={() => onOpenPrUrl(inspector.node.prUrl!)}
                  >
                    {s.openPr}
                  </button>
                ) : null}
              </div>
            </div>

            <div className="tg-section">
              <h3 className="tg-section-title">{s.gitPointers}</h3>
              <div className="tg-kv">
                <span className="tg-kv-label">{s.branch}</span>
                <span className="tg-kv-val">{inspector.node.branch ?? s.none}</span>
                <span className="tg-kv-label">{s.baseRef}</span>
                <span className="tg-kv-val">{inspector.node.baseRef ?? s.none}</span>
                <span className="tg-kv-label">{s.worktree}</span>
                <span className="tg-kv-val">{inspector.node.worktreePath ?? s.root}</span>
                {inspector.node.commitSha ? (
                  <>
                    <span className="tg-kv-label">{s.commit}</span>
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
                        <span className="tg-badge">{formatTaskKind(task.kind, s)}</span>
                      </div>
                      <div style={{ fontSize: 12 }}>{formatTaskTitle(task, titleMode)}</div>
                      <div className="tg-muted" style={{ fontSize: 11 }}>
                        {task.branch} ({formatTaskState(task.state, s)})
                        {task.decisionId ? ` · ${task.decisionId}` : ""}
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>

            <div className="tg-section">
              <h3 className="tg-section-title">
                {s.connections} ({inspector.edges.length})
              </h3>
              {inspector.edges.length === 0 ? (
                <div className="tg-muted">{s.noLinksYet}</div>
              ) : (
                inspector.edges.map(({ edge, direction, otherNode }) => (
                  <div key={edge.id} className="tg-card">
                    <div className="tg-row">
                      <button
                        type="button"
                        className="tg-link-btn"
                        onClick={() => {
                          if (otherNode) setFocusedNodeId(otherNode.id);
                        }}
                      >
                        {otherNode
                          ? (labelByNodeId.get(otherNode.id) ?? otherNode.title)
                          : edge.sourceThreadId === inspector.node.id
                            ? edge.targetThreadId
                            : edge.sourceThreadId}
                      </button>
                      <span className="tg-badge">
                        {formatDirectionalEdgeLabel(edge.kind, direction, s)}
                      </span>
                    </div>
                    {edge.reason ? (
                      <div className="tg-muted" style={{ fontSize: 11 }}>
                        {formatSuggestionReason(edge.reason, s)}
                      </div>
                    ) : null}
                    <div className="tg-row">
                      <span className="tg-muted" style={{ fontSize: 10 }}>
                        {formatEdgeLayer(edge.layer, s)} ·{" "}
                        {edge.explicit ? s.explicitLabel : s.derivedLabel}
                      </span>
                      {edge.explicit && onUnlinkThreads ? (
                        <button
                          type="button"
                          className="tg-secondary-btn"
                          onClick={() => void onUnlinkThreads(edge.id)}
                        >
                          {s.unlink}
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))
              )}
            </div>

            {onLinkThreads && otherThreads.length > 0 ? (
              <div className="tg-section">
                <h3 className="tg-section-title">{s.addThreadLink}</h3>
                <select
                  className="tg-select"
                  value={linkTargetId}
                  onChange={(event) => setLinkTargetId(event.target.value)}
                  aria-label={s.targetThreadAriaLabel}
                >
                  <option value="">{s.selectTargetThread}</option>
                  {otherThreads.map((candidate) => (
                    <option key={candidate.id} value={candidate.id}>
                      {labelByNodeId.get(candidate.id) ?? candidate.title} ({candidate.projectTitle}
                      )
                    </option>
                  ))}
                </select>
                <select
                  className="tg-select"
                  value={linkKind}
                  onChange={(event) => setLinkKind(event.target.value as ThreadGraphEdgeKind)}
                  aria-label={s.relationshipKindAriaLabel}
                >
                  {EDGE_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {formatEdgeKindOptionLabel(kind, s)} ({kind})
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  className="tg-input"
                  value={linkReason}
                  onChange={(event) => setLinkReason(event.target.value)}
                  placeholder={s.optionalReasonPlaceholder}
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
                  {s.linkThreads}
                </button>
              </div>
            ) : null}
          </aside>
        ) : showSuggestions && snapshot ? (
          <aside className="tg-drawer" aria-label={s.suggestedHiddenLinksAriaLabel}>
            <div className="tg-drawer-header">
              <div>
                <h2 className="tg-drawer-title">{s.suggestedHiddenLinksTitle}</h2>
                <div className="tg-drawer-sub">{s.suggestedHiddenLinksSubtitle}</div>
              </div>
              <button
                type="button"
                className="tg-secondary-btn"
                onClick={() => setShowSuggestions(false)}
              >
                {s.close}
              </button>
            </div>
            <div className="tg-section">
              {snapshot.suggestions.length === 0 ? (
                <div className="tg-muted">{s.noSuggestions}</div>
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
                        {source
                          ? (labelByNodeId.get(source.id) ?? source.title)
                          : suggestion.sourceThreadId}
                      </div>
                      <div style={{ fontSize: 12, fontWeight: 500 }}>
                        {target
                          ? (labelByNodeId.get(target.id) ?? target.title)
                          : suggestion.targetThreadId}
                      </div>
                      <div className="tg-muted" style={{ fontSize: 11 }}>
                        {formatSuggestionReason(suggestion.reason, s)} (
                        {Math.round(suggestion.score * 100)}%)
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
                            {s.linkAsPrefix}{" "}
                            {formatEdgeKindOptionLabel(suggestion.suggestedKind, s)}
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

import { type EnvironmentId, type ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGraphEdgeKind } from "@t3tools/contracts/topGitGraph";
import { ThreadGraphDom, type ThreadGraphDomStrings } from "@t3tools/thread-graph-dom";
import "@t3tools/thread-graph-dom/style.css";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";

import { Button } from "../ui/button";
import { useEnvironmentQuery } from "~/state/query";
import { topGitEnvironment, useTopGitTitleMode } from "~/state/topGit";
import { useAtomCommand } from "~/state/use-atom-command";

export function TopGitThreadGraphPanel({
  environmentId,
  projectId,
  onBackToList,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly projectId?: ProjectId | undefined;
  readonly onBackToList?: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const navigate = useNavigate();
  const { mode: titleMode, toggle: toggleTitleMode } = useTopGitTitleMode();

  const graphStrings: ThreadGraphDomStrings = {
    searchPlaceholder: gt`Search threads, branches, tasks...`,
    searchAriaLabel: gt`Search thread graph`,
    layerSemantic: gt`Semantic & Splits`,
    layerSubagents: gt`Subagents`,
    layerGit: gt`Git Links`,
    suggestedLinks: gt`Suggested Links`,
    refresh: gt`Refresh`,
    refreshAriaLabel: gt`Refresh graph`,
    loadErrorTitle: gt`Could not load thread graph`,
    loading: gt`Loading thread graph...`,
    emptyTitle: gt`No threads in graph yet`,
    emptyDescription: gt`Create threads or link work in Top Git to visualize connections.`,
    webglUnavailable: gt`WebGL unavailable`,
    zoomInAriaLabel: gt`Zoom in`,
    zoomOutAriaLabel: gt`Zoom out`,
    fitGraphAriaLabel: gt`Fit graph`,
    fit: gt`Fit`,
    inspectorAriaLabel: gt`Thread inspector`,
    close: gt`Close`,
    openThread: gt`Open Thread`,
    openPr: gt`Open PR`,
    gitPointers: gt`Git Pointers`,
    branch: gt`Branch`,
    baseRef: gt`Base Ref`,
    worktree: gt`Worktree`,
    commit: gt`Commit`,
    none: gt`none`,
    root: gt`root`,
    connections: gt`Connections`,
    noLinksYet: gt`No links yet.`,
    explicitLabel: gt`explicit`,
    derivedLabel: gt`derived`,
    unlink: gt`Unlink`,
    addThreadLink: gt`Add Thread Link`,
    targetThreadAriaLabel: gt`Target thread`,
    selectTargetThread: gt`Select target thread...`,
    relationshipKindAriaLabel: gt`Relationship kind`,
    optionalReasonPlaceholder: gt`Optional reason...`,
    linkThreads: gt`Link Threads`,
    suggestedHiddenLinksAriaLabel: gt`Suggested hidden links`,
    suggestedHiddenLinksTitle: gt`Suggested Hidden Links`,
    suggestedHiddenLinksSubtitle: gt`Threads sharing files, branches, or topics without an explicit link yet`,
    noSuggestions: gt`No unlinked overlaps discovered right now.`,
    linkAsPrefix: gt`Link as`,
    edgeRelatedTo: gt`Related`,
    edgeSplitFromOut: gt`Split from`,
    edgeSplitFromIn: gt`Split into`,
    edgeFeedsSpecOut: gt`Feeds spec to`,
    edgeFeedsSpecIn: gt`Spec from`,
    edgeBlocksOut: gt`Blocks`,
    edgeBlocksIn: gt`Blocked by`,
    edgeSupersedesOut: gt`Supersedes`,
    edgeSupersedesIn: gt`Superseded by`,
    taskKindTechnical: gt`Technical`,
    taskKindProductDecision: gt`Owner decision`,
    taskKindRelease: gt`Release`,
    taskStateOpen: gt`Open`,
    taskStateClosed: gt`Closed`,
    taskStateMerged: gt`Merged`,
    suggestionBothTouchPrefix: gt`Both touch`,
    suggestionActiveSameBranchPrefix: gt`Active on the same branch:`,
    suggestionSameBranchPrefix: gt`Same branch:`,
    suggestionSameWorktree: gt`Sharing the same worktree`,
    suggestionSimilarTopicPrefix: gt`Similar topic in`,
    suggestionOverlappingKeywords: gt`Overlapping topic keywords`,
    reasonTouchesPrefix: gt`Touches`,
    reasonSharedTaskPrefix: gt`Shared Top Git task`,
    reasonForkedFromParent: gt`Forked from parent thread`,
    reasonDelegatedSubagent: gt`Delegated subagent thread`,
    reasonAutoSplitPrefix: gt`Auto-split topic:`,
    reasonComposerSplitPrefix: gt`Split from composer prompt:`,
    reasonCoSplit: gt`Co-split from the same prompt`,
  };

  const graphAtom =
    environmentId === null
      ? null
      : topGitEnvironment.graph({
          environmentId,
          input: projectId === undefined ? {} : { projectId },
        });
  const query = useEnvironmentQuery(graphAtom, resolve);
  const linkThreads = useAtomCommand(topGitEnvironment.linkThreads);
  const unlinkThreads = useAtomCommand(topGitEnvironment.unlinkThreads);

  const handleLinkThreads = async (input: {
    readonly sourceThreadId: string;
    readonly targetThreadId: string;
    readonly kind: ThreadGraphEdgeKind;
    readonly reason?: string;
  }) => {
    if (environmentId === null) return;
    await linkThreads({
      environmentId,
      input: {
        sourceThreadId: ThreadId.make(input.sourceThreadId),
        targetThreadId: ThreadId.make(input.targetThreadId),
        kind: input.kind,
        ...(input.reason ? { reason: input.reason } : {}),
      },
    });
    query.refresh();
  };

  const handleUnlinkThreads = async (edgeId: string) => {
    if (environmentId === null) return;
    await unlinkThreads({ environmentId, input: { edgeId } });
    query.refresh();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div className="flex items-center gap-2">
          {onBackToList ? (
            <Button size="sm" variant="ghost" onClick={onBackToList}>
              <ArrowLeftIcon className="size-3.5" />
              <T>Pull requests</T>
            </Button>
          ) : null}
          <h1 className="text-sm font-semibold">
            <T>Thread Graph</T>
          </h1>
        </div>
        <Button
          size="sm"
          variant="outline"
          aria-pressed={titleMode === "concise"}
          aria-label={
            titleMode === "original"
              ? gt`Showing original request wording`
              : gt`Showing concise intent`
          }
          onClick={toggleTitleMode}
        >
          {titleMode === "original" ? <T>Original wording</T> : <T>Concise intent</T>}
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        <ThreadGraphDom
          snapshot={query.data}
          loading={query.isPending}
          error={query.error}
          titleMode={titleMode}
          strings={graphStrings}
          onRefresh={query.refresh}
          onLinkThreads={handleLinkThreads}
          onUnlinkThreads={handleUnlinkThreads}
          onOpenThread={(threadId) => {
            if (environmentId === null) return;
            void navigate({
              to: "/$environmentId/$threadId",
              params: { environmentId, threadId },
            });
          }}
          onOpenPrUrl={(url) => {
            try {
              const parsed = new URL(url);
              if (parsed.protocol === "https:") {
                window.open(parsed.href, "_blank", "noopener,noreferrer");
              }
            } catch {
              // Ignore malformed or non-HTTPS URLs.
            }
          }}
        />
      </div>
    </div>
  );
}

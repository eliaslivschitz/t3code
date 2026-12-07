import {
  type EnvironmentId,
  type ProjectId,
  ThreadId,
  type ThreadGraphEdgeKind,
} from "@t3tools/contracts";
import { ThreadGraphDom } from "@t3tools/thread-graph-dom";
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

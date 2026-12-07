import { useAtomValue } from "@effect/atom-react";
import {
  isActiveTopGitIntakePreview,
  resolveTopGitTitle,
} from "@t3tools/client-runtime/state/top-git";
import {
  type EnvironmentId,
  type ThreadId,
  type TopGitConfirmSplitAction,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { GitBranchIcon, SplitIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { topGitEnvironment, useTopGitTitleMode } from "~/state/topGit";
import { useAtomCommand } from "~/state/use-atom-command";

export function TopGitIntakePreviewCard({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const { mode: titleMode } = useTopGitTitleMode();
  const subscription = useAtomValue(
    topGitEnvironment.intakePreview({ environmentId, input: { threadId } }),
  );
  const confirmSplit = useAtomCommand(topGitEnvironment.confirmSplit);
  const [busy, setBusy] = useState(false);
  const [deselectedByPreview, setDeselectedByPreview] = useState<{
    readonly previewId: string;
    readonly ids: ReadonlySet<string>;
  } | null>(null);

  const event = AsyncResult.getOrElse(subscription, () => null);
  if (!isActiveTopGitIntakePreview(event)) {
    return null;
  }

  const deselected =
    deselectedByPreview?.previewId === event.previewId
      ? deselectedByPreview.ids
      : new Set<string>();
  const selectedTopicIds = event.topics
    .filter((topic) => !deselected.has(topic.id))
    .map((topic) => topic.id);

  const toggleTopic = (topicId: string) => {
    const next = new Set(deselected);
    if (next.has(topicId)) {
      next.delete(topicId);
    } else {
      next.add(topicId);
    }
    setDeselectedByPreview({ previewId: event.previewId, ids: next });
  };

  const runAction = async (action: TopGitConfirmSplitAction) => {
    if (busy) return;
    if (action === "confirm" && selectedTopicIds.length === 0) return;
    setBusy(true);
    try {
      await confirmSplit({
        environmentId,
        input: {
          previewId: event.previewId,
          threadId,
          action,
          ...(action === "confirm" ? { selectedTopicIds } : {}),
        },
      });
    } finally {
      setBusy(false);
    }
  };

  const phaseLabel =
    event.phase === "triaging"
      ? gt`Analyzing`
      : event.phase === "awaiting-confirm"
        ? gt`Quick confirm`
        : gt`Routing`;

  return (
    <div
      data-topgit-intake-preview="true"
      className="mb-2 rounded-xl border border-border/80 bg-card/95 px-3 py-2.5 text-xs shadow-sm backdrop-blur-sm"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
          <SplitIcon className="size-3.5 shrink-0 text-primary" />
          <span className="truncate">
            <T>Temporary routing preview</T>
          </span>
          <span className="rounded-full border border-border px-1.5 py-0.5 text-3xs font-normal text-muted-foreground">
            {phaseLabel}
            {event.confidence !== undefined ? ` · ${Math.round(event.confidence * 100)}%` : ""}
          </span>
        </div>
        <Button
          size="icon-xs"
          variant="ghost"
          disabled={busy}
          aria-label={gt`Dismiss routing preview`}
          onClick={() => void runAction("dismiss")}
        >
          <XIcon className="size-3.5" />
        </Button>
      </div>

      {event.summary ? (
        <p className="mt-1 text-2xs text-muted-foreground">{event.summary}</p>
      ) : null}

      {event.questions.length > 0 ? (
        <div className="mt-2 space-y-1 border-t border-border/60 pt-2">
          {event.questions.map((item) => (
            <div key={item.id} className="flex items-baseline justify-between gap-2 text-2xs">
              <span className="min-w-0 truncate text-muted-foreground">{item.question}</span>
              <span className="shrink-0 font-mono text-3xs text-foreground">
                {item.answer ?? "..."}
                {item.confidence !== undefined ? ` (${Math.round(item.confidence * 100)}%)` : ""}
              </span>
            </div>
          ))}
        </div>
      ) : null}

      {event.topics.length >= 2 ? (
        <div className="mt-2 space-y-1 border-t border-border/60 pt-2">
          {event.topics.map((topic) => {
            const checked = !deselected.has(topic.id);
            return (
              <label
                key={topic.id}
                className="flex cursor-pointer items-center justify-between gap-2 rounded-md px-1.5 py-1 hover:bg-accent/40"
              >
                <span className="flex min-w-0 items-center gap-2">
                  {event.requiresConfirm ? (
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={busy}
                      onChange={() => toggleTopic(topic.id)}
                    />
                  ) : (
                    <GitBranchIcon className="size-3 shrink-0 text-muted-foreground" />
                  )}
                  <span className="truncate font-medium text-foreground">
                    {resolveTopGitTitle(topic, titleMode)}
                  </span>
                </span>
                <span className="shrink-0 text-3xs text-muted-foreground">
                  {topic.targetAction === "new-thread"
                    ? gt`New thread`
                    : topic.targetAction === "attach-task"
                      ? gt`Attach task`
                      : gt`This thread`}
                </span>
              </label>
            );
          })}
        </div>
      ) : null}

      {event.requiresConfirm ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2">
          <Button
            size="xs"
            disabled={busy || selectedTopicIds.length === 0}
            onClick={() => void runAction("confirm")}
          >
            <T>Split topics</T>
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => void runAction("keep-in-thread")}
          >
            <T>Keep in thread</T>
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => void runAction("dismiss")}
          >
            <T>Dismiss</T>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

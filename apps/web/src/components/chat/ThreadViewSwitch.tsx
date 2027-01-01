import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { isStudioThread } from "@t3tools/contracts/studioCanvases";
import { part, plural, useGT } from "gt-react";
import { AudioLinesIcon, LayoutTemplateIcon, MessagesSquareIcon, NetworkIcon } from "lucide-react";

import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle } from "../ui/toggle";
import { ToggleGroup } from "../ui/toggle-group";

interface ThreadPageToggleProps {
  readonly open: boolean;
  /** The page changed since the reader last had it open. */
  readonly updated: boolean;
  /** Questions on the page that wait for the reader. */
  readonly questions: number;
  readonly onToggle: () => void;
}

export function ThreadPageToggle({ open, updated, questions, onToggle }: ThreadPageToggleProps) {
  const gt = useGT();
  const label =
    questions > 0
      ? gt`Thread page, ${plural(
          { count: questions },
          {
            one: part`${{ count: questions }} question waits for you`,
            other: part`${{ count: questions }} questions wait for you`,
          },
        )}`
      : updated
        ? gt`Thread page (updated)`
        : gt`Thread page`;
  return (
    <SharedTooltipTrigger
      label={label}
      side="bottom"
      render={
        <Toggle
          value="page"
          pressed={open}
          onPressedChange={onToggle}
          aria-label={label}
          variant="ghost"
          size="sm"
        />
      }
    >
      <span className="relative flex">
        <LayoutTemplateIcon className="size-4" />
        {/* desktop-only: the phone's page button opens the page fresh each visit, so it does not say what changed */}
        {updated ? (
          <span
            className="absolute -top-px -right-0.75 size-1.5 rounded-full bg-info"
            aria-hidden
          />
        ) : null}
      </span>
      {questions > 0 ? <span className="font-mono text-xs tabular-nums">{questions}</span> : null}
    </SharedTooltipTrigger>
  );
}

/**
 * The thread's three views. One of them is always in the main column; where there is room, the
 * page opens beside the other two instead.
 */
export function ThreadViewSwitch({
  threadId,
  shown,
  onShowCanvas,
  onShowChat,
  page,
}: {
  readonly threadId: ThreadId;
  /** The view in the main column. */
  readonly shown: "canvas" | "page" | "chat";
  /** Omitted while find in thread is open, which needs the chat. */
  readonly onShowCanvas: (() => void) | undefined;
  readonly onShowChat: () => void;
  readonly page: ThreadPageToggleProps;
}) {
  const gt = useGT();
  const studio = isStudioThread(threadId);
  const canvasLabel = studio ? gt`Studio` : gt`Canvas`;
  const chatLabel = gt`Chat`;
  return (
    <ToggleGroup
      multiple
      variant="default"
      value={[shown, ...(page.open && shown !== "page" ? ["page"] : [])]}
      aria-label={gt`Thread views`}
      className="shrink-0"
      data-panel-layout-controls
    >
      {onShowCanvas ? (
        <SharedTooltipTrigger
          label={canvasLabel}
          side="bottom"
          render={
            <Toggle
              value="canvas"
              onPressedChange={onShowCanvas}
              aria-label={canvasLabel}
              variant="ghost"
              size="sm"
            />
          }
        >
          {studio ? <AudioLinesIcon className="size-4" /> : <NetworkIcon className="size-4" />}
        </SharedTooltipTrigger>
      ) : null}
      <ThreadPageToggle {...page} />
      <SharedTooltipTrigger
        label={chatLabel}
        side="bottom"
        render={
          <Toggle
            value="chat"
            onPressedChange={onShowChat}
            aria-label={chatLabel}
            variant="ghost"
            size="sm"
          />
        }
      >
        <MessagesSquareIcon className="size-4" />
      </SharedTooltipTrigger>
    </ToggleGroup>
  );
}

import { diffFromDraftEdits, type DraftDiffSegment } from "@t3tools/client-runtime/voice-input";
import { useGT } from "gt-react";
import { AlertCircleIcon, RotateCcwIcon, Wand2Icon, XIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import type { DictationCorrectionPreview } from "~/speech/useEnvironmentSpeechInput";
import { Button } from "../ui/button";
import { ComposerBanner } from "./ComposerBanner";

type CorrectionViewMode = "diff" | "after" | "before";

function keySegments(segments: readonly DraftDiffSegment[]) {
  let offset = 0;
  return segments.map((segment) => {
    const key = `${segment.kind}:${offset}:${segment.before.length}:${segment.after.length}`;
    offset += segment.before.length;
    return { key, segment };
  });
}

export function DictationCorrectionBar(props: {
  readonly preview: DictationCorrectionPreview;
  readonly onUndo: () => boolean;
  readonly onDismiss: () => void;
}) {
  const { preview, onUndo, onDismiss } = props;
  const gt = useGT();
  const [mode, setMode] = useState<CorrectionViewMode>("diff");

  const isApplied = preview.state === "applied" && preview.after !== null;
  const isError = preview.state === "failed" || preview.state === "cancelled";
  const diff =
    isApplied && preview.after !== null ? diffFromDraftEdits(preview.before, preview.edits) : null;

  const statusLabel =
    preview.state === "correcting"
      ? gt`Refining dictation…`
      : preview.state === "applied"
        ? diff?.mode === "rewritten"
          ? gt`Phrase refined`
          : gt`Dictation updated`
        : preview.state === "failed"
          ? gt`Dictation correction failed. Your draft is unchanged.`
          : gt`Dictation correction cancelled. Your draft is unchanged.`;

  const modes: readonly { readonly id: CorrectionViewMode; readonly label: string }[] = [
    { id: "diff", label: gt`Changes` },
    { id: "after", label: gt`After` },
    { id: "before", label: gt`Before` },
  ];

  return (
    <ComposerBanner.Attachment className="dictation-correction-enter">
      <ComposerBanner.Root
        role="status"
        aria-live="polite"
        variant={isError ? "warning" : "info"}
        className="px-1.5"
      >
        <ComposerBanner.Row>
          <ComposerBanner.Icon
            className={cn(
              preview.state === "applied" && "text-primary",
              preview.state === "correcting" && "text-muted-foreground",
              isError && "text-warning-foreground",
            )}
          >
            {isError ? <AlertCircleIcon /> : <Wand2Icon />}
          </ComposerBanner.Icon>
          <ComposerBanner.Content className="gap-1.5">
            <span className="truncate font-medium">{statusLabel}</span>
            {diff && diff.changedCount > 0 ? (
              <span className="rounded-full border border-border/60 bg-muted/60 px-1.5 py-0.5 text-3xs font-medium text-muted-foreground tabular-nums">
                {diff.changedCount}
              </span>
            ) : null}
          </ComposerBanner.Content>
          <ComposerBanner.Actions className="flex-nowrap gap-1">
            {isApplied ? (
              <div
                role="tablist"
                aria-label={gt`Correction view`}
                className="flex items-center rounded-md border border-border/60 bg-muted/50 p-0.5"
              >
                {modes.map((entry) => {
                  const selected = mode === entry.id;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() => setMode(entry.id)}
                      className={cn(
                        "cursor-pointer rounded px-1.5 py-0.5 text-3xs leading-tight font-medium transition-colors",
                        selected
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {entry.label}
                    </button>
                  );
                })}
              </div>
            ) : null}
            {isApplied ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => {
                  onUndo();
                }}
              >
                <RotateCcwIcon className="size-3" />
                {gt`Undo`}
              </Button>
            ) : null}
            <ComposerBanner.Dismiss aria-label={gt`Dismiss`} onClick={onDismiss}>
              <XIcon className="size-3.5" />
            </ComposerBanner.Dismiss>
          </ComposerBanner.Actions>
        </ComposerBanner.Row>

        {isApplied && diff ? (
          <div
            dir="auto"
            className="max-h-28 overflow-y-auto px-2 pt-0.5 pb-1.5 text-xs/5 break-words whitespace-pre-wrap [unicode-bidi:plaintext] sm:ps-6"
          >
            {mode === "after" ? (
              <bdi>{diff.after}</bdi>
            ) : mode === "before" ? (
              <bdi className="text-muted-foreground">{diff.before}</bdi>
            ) : (
              keySegments(diff.segments).map(({ key, segment }) => {
                if (segment.kind === "equal") {
                  return <span key={key}>{segment.after}</span>;
                }
                if (segment.kind === "deleted") {
                  return (
                    <del
                      key={key}
                      className="dictation-diff-deleted rounded-sm px-0.5 decoration-1"
                    >
                      <bdi>{segment.before}</bdi>
                    </del>
                  );
                }
                if (segment.kind === "inserted") {
                  return (
                    <ins
                      key={key}
                      className="dictation-diff-inserted rounded-sm px-0.5 no-underline font-medium"
                    >
                      <bdi>{segment.after}</bdi>
                    </ins>
                  );
                }
                if (segment.kind === "merged") {
                  return (
                    <span key={key} className="inline">
                      <del className="rounded-sm px-0.5 text-muted-foreground/75 line-through decoration-1">
                        <bdi>{segment.before}</bdi>
                      </del>
                      <span aria-hidden className="mx-0.5 text-muted-foreground/60">
                        {segment.direction === "join" ? "→" : "↔"}
                      </span>
                      <ins className="dictation-diff-merged rounded-sm px-0.5 no-underline font-medium">
                        <bdi>{segment.after}</bdi>
                      </ins>
                    </span>
                  );
                }
                if (segment.kind === "rewritten") {
                  return (
                    <ins
                      key={key}
                      className="dictation-diff-rewritten rounded-sm px-1 no-underline font-medium"
                    >
                      <bdi>{segment.after}</bdi>
                    </ins>
                  );
                }
                return (
                  <span key={key} className="inline">
                    <del className="rounded-sm px-0.5 text-muted-foreground/70 line-through decoration-1">
                      <bdi>{segment.before}</bdi>
                    </del>{" "}
                    <ins className="dictation-diff-inserted rounded-sm px-0.5 no-underline font-medium">
                      <bdi>{segment.after}</bdi>
                    </ins>
                  </span>
                );
              })
            )}
          </div>
        ) : null}
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}

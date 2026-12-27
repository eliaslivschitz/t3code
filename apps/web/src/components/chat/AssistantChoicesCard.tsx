import {
  formatAssistantChoiceReply,
  type AssistantChoiceBlock,
  type AssistantChoiceOption,
} from "@t3tools/shared/assistantChoices";
import { canSubmitAssistantChoice } from "@t3tools/client-runtime/state/pending-user-input";
import { textDirection } from "@t3tools/shared/textDirection";
import { useGT } from "gt-react";
import { CheckIcon, Loader2Icon } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "../ui/button";
import { cn } from "~/lib/utils";

export function AssistantChoicesCard({
  block,
  isLatestAssistantMessage,
  canOperate,
  onSubmitChoice,
}: {
  readonly block: AssistantChoiceBlock;
  readonly isLatestAssistantMessage: boolean;
  readonly canOperate: boolean;
  /** Resolves true once the choice message is accepted; false keeps the card retryable. */
  readonly onSubmitChoice: (replyText: string, choiceId: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const inFlightRef = useRef(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlyArray<string>>([]);
  const [sendingOptionId, setSendingOptionId] = useState<string | null>(null);
  const [submittedIds, setSubmittedIds] = useState<ReadonlyArray<string> | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isAnswered = submittedIds !== null;
  const isSending = sendingOptionId !== null;
  const interactive = canSubmitAssistantChoice({
    isLatestAssistantMessage,
    isAnswered,
    isSending,
    canOperate,
  });
  const stale = !isLatestAssistantMessage && !isAnswered;
  const cardDir = textDirection(
    block.prompt ?? block.options.map((option) => option.label).join(" "),
  );

  const sendOptions = async (options: ReadonlyArray<AssistantChoiceOption>, activeId: string) => {
    if (!interactive || inFlightRef.current || options.length === 0) return;
    inFlightRef.current = true;
    setError(null);
    setSendingOptionId(activeId);
    try {
      const ok = await onSubmitChoice(formatAssistantChoiceReply(block, options), block.id);
      if (ok) {
        setSubmittedIds(options.map((option) => option.id));
      } else {
        setError(gt`Could not send choice. Try again.`);
      }
    } catch {
      setError(gt`Could not send choice. Try again.`);
    } finally {
      inFlightRef.current = false;
      setSendingOptionId(null);
    }
  };

  const handleOptionClick = (option: AssistantChoiceOption) => {
    if (!interactive) return;
    if (block.multiSelect) {
      setSelectedIds((prev) =>
        prev.includes(option.id) ? prev.filter((id) => id !== option.id) : [...prev, option.id],
      );
      return;
    }
    void sendOptions([option], option.id);
  };

  const submitMulti = () => {
    const chosen = block.options.filter((option) => selectedIds.includes(option.id));
    void sendOptions(chosen, "__multi__");
  };

  return (
    <div
      dir={cardDir}
      data-assistant-choices-card={block.id}
      data-assistant-choices-state={
        isAnswered ? "answered" : isSending ? "sending" : stale ? "stale" : "open"
      }
      className={cn(
        "my-2 flex flex-col gap-2 rounded-xl border border-border bg-card/80 p-3",
        stale && "opacity-65",
      )}
    >
      {block.prompt ? (
        <div className="flex items-start justify-between gap-2">
          <p className="text-sm font-medium text-foreground">{block.prompt}</p>
          {stale ? (
            <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-2xs text-muted-foreground">
              {gt`Previous options`}
            </span>
          ) : isAnswered ? (
            <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-2xs text-muted-foreground">
              {gt`Sent`}
            </span>
          ) : null}
        </div>
      ) : stale || isAnswered ? (
        <span className="self-start rounded-full bg-muted px-2 py-0.5 text-2xs text-muted-foreground">
          {isAnswered ? gt`Sent` : gt`Previous options`}
        </span>
      ) : null}

      <div className="flex flex-col gap-1.5" role="group">
        {block.options.map((option, index) => {
          const isChosen =
            submittedIds?.includes(option.id) === true ||
            (block.multiSelect && selectedIds.includes(option.id));
          const isOptionSending = sendingOptionId === option.id;
          return (
            <button
              key={option.id}
              type="button"
              disabled={!interactive}
              aria-pressed={block.multiSelect ? isChosen : undefined}
              onClick={() => handleOptionClick(option)}
              className={cn(
                "flex min-h-11 w-full items-start gap-2.5 rounded-lg border px-3 py-2 text-start text-sm transition-colors",
                isChosen
                  ? "border-primary/50 bg-primary/8 text-foreground"
                  : "border-border/70 bg-background/70 text-foreground hover:bg-muted/60",
                !interactive && "cursor-not-allowed",
                interactive && "cursor-pointer",
              )}
            >
              <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-muted/60 text-xs font-semibold tabular-nums text-muted-foreground">
                {isOptionSending ? (
                  <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
                ) : isChosen ? (
                  <CheckIcon className="size-3.5 text-primary" aria-hidden="true" />
                ) : (
                  index + 1
                )}
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="font-medium leading-snug">{option.label}</span>
                {option.description ? (
                  <span className="text-xs leading-snug text-muted-foreground">
                    {option.description}
                  </span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>

      {block.multiSelect ? (
        <div className="flex items-center justify-end gap-2 pt-0.5">
          <Button
            type="button"
            size="sm"
            disabled={!interactive || selectedIds.length === 0}
            onClick={submitMulti}
          >
            {sendingOptionId === "__multi__" ? (
              <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
            ) : null}
            {gt`Send selection`}
          </Button>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

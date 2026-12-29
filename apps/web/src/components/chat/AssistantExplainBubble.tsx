import {
  latestSideChatExplainReply,
  type AssistantExplainTarget,
} from "@t3tools/client-runtime/assistant-explain";
import { CommandId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { textDirection } from "@t3tools/shared/textDirection";
import { useGT } from "gt-react";
import { ExternalLinkIcon, Loader2Icon, SendIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { useThreadProjection, useThreadVisibleTurnItems } from "~/state/entities";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { newMessageId, randomUUID } from "~/lib/utils";
import { Button } from "../ui/button";

export function AssistantExplainBubble({
  target,
  onClose,
  onRetry,
  onOpenSideChat,
  runtimeMode,
  modelSelection,
}: {
  readonly target: AssistantExplainTarget;
  readonly onClose: () => void;
  readonly onRetry: () => void;
  readonly onOpenSideChat: (sideChatRef: ScopedThreadRef) => void;
  readonly runtimeMode: RuntimeMode;
  readonly modelSelection: ModelSelection | undefined;
}) {
  const gt = useGT();
  const [followUp, setFollowUp] = useState("");
  const [sendingFollowUp, setSendingFollowUp] = useState(false);
  const [followUpError, setFollowUpError] = useState<string | null>(null);
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });

  useThreadProjection(target.sideChatRef);
  const visibleItems = useThreadVisibleTurnItems(target.sideChatRef);
  const reply = latestSideChatExplainReply(visibleItems);
  const termDir = textDirection(target.term);
  const replyDir = reply ? textDirection(reply.text) : termDir;

  const sendFollowUp = async () => {
    const trimmed = followUp.trim();
    const sideChatRef = target.sideChatRef;
    if (!trimmed || !sideChatRef || sendingFollowUp) return;
    setSendingFollowUp(true);
    setFollowUpError(null);
    const result = await startThreadTurn({
      environmentId: sideChatRef.environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        threadId: sideChatRef.threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: trimmed,
          attachments: [],
        },
        ...(modelSelection === undefined ? {} : { modelSelection }),
        titleSeed: target.term.slice(0, 60),
        runtimeMode,
        interactionMode: "default",
        createdAt: new Date().toISOString(),
        resendAfterSocketLoss: false,
      },
    });
    setSendingFollowUp(false);
    if (result._tag === "Failure") {
      setFollowUpError(gt`Could not send follow-up.`);
      return;
    }
    setFollowUp("");
  };

  return (
    <div
      role="region"
      aria-label={gt`Explanation`}
      data-assistant-explain-bubble=""
      className="my-2 flex flex-col gap-2 rounded-xl border border-border bg-popover/95 p-3 text-popover-foreground shadow-sm"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-2xs font-medium text-muted-foreground">{gt`Side chat explanation`}</p>
          <p dir={termDir} className="truncate text-sm font-semibold text-foreground">
            {target.term}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {target.sideChatRef ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => onOpenSideChat(target.sideChatRef!)}
            >
              <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
              {gt`Open side chat`}
            </Button>
          ) : null}
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Close explanation`}
            onClick={onClose}
          >
            <XIcon className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>

      <div className="min-h-6 text-sm leading-relaxed">
        {target.status === "error" ? (
          <div className="flex items-center justify-between gap-2 text-xs text-destructive">
            <span>{target.error ?? gt`Could not load explanation.`}</span>
            <Button type="button" size="xs" variant="outline" onClick={onRetry}>
              {gt`Retry`}
            </Button>
          </div>
        ) : reply ? (
          <div dir={replyDir} className="whitespace-pre-wrap break-words text-foreground/90">
            {reply.text}
            {reply.streaming ? (
              <Loader2Icon
                className="ms-1.5 inline-block size-3 animate-spin text-muted-foreground"
                aria-hidden="true"
              />
            ) : null}
          </div>
        ) : (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
            <span>{gt`Explaining in a side chat…`}</span>
          </div>
        )}
      </div>

      {target.sideChatRef ? (
        <form
          className="flex items-center gap-1.5 border-t border-border/60 pt-2"
          onSubmit={(event) => {
            event.preventDefault();
            void sendFollowUp();
          }}
        >
          <input
            type="text"
            value={followUp}
            disabled={sendingFollowUp}
            onChange={(event) => setFollowUp(event.target.value)}
            placeholder={gt`Ask a follow-up…`}
            className="min-w-0 flex-1 rounded-md border border-border bg-background px-2.5 py-1 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
          />
          <Button
            type="submit"
            size="icon-xs"
            variant="secondary"
            disabled={sendingFollowUp || !followUp.trim()}
            aria-label={gt`Send follow-up`}
          >
            {sendingFollowUp ? (
              <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <SendIcon className="size-3.5" aria-hidden="true" />
            )}
          </Button>
        </form>
      ) : null}

      {followUpError ? <p className="text-xs text-destructive">{followUpError}</p> : null}
    </div>
  );
}

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { requestAssistant, type AssistantSourceThread } from "@t3tools/client-runtime/voice-input";
import { useRouter } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { AudioLinesIcon } from "lucide-react";
import { useState } from "react";

import { useHoldToDictate } from "~/hooks/useHoldToDictate";
import { ensureProjectDevAssistantThread } from "~/speech/projectAssistant";
import { useLiveCall } from "~/speech/liveCall";
import { useStartQuickDictation } from "~/speech/useQuickDictation";
import { readProjects, readVisibleThreadShells } from "~/state/entities";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";

/**
 * Floating assistant button inside an open thread. Behaves like the home-screen Assistant button,
 * except it routes to the project's Development Assistant thread with source-thread context.
 */
export function ThreadAssistantButton(props: { readonly sourceThread: AssistantSourceThread }) {
  const gt = useGT();
  const m = useMessages();
  const router = useRouter();
  const currentCall = useLiveCall();
  const startDictation = useStartQuickDictation();
  const [opening, setOpening] = useState(false);

  const holdProps = useHoldToDictate(() =>
    startDictation({ kind: "assistant", sourceThread: props.sourceThread }),
  );

  if (currentCall !== null) return null;

  const holdHint = gt`Hold to dictate`;
  const label = gt`Development Assistant`;

  const handleClick = () => {
    if (opening) return;
    setOpening(true);
    void ensureProjectDevAssistantThread({
      environmentId: props.sourceThread.environmentId,
      projectId: props.sourceThread.projectId,
      sourceThread: props.sourceThread,
    })
      .then((target) => {
        requestAssistant(
          { environmentId: target.environmentId, id: target.threadId },
          () => ({
            screen: router.state.matches.at(-1)?.routeId ?? "/",
            projects: readProjects(),
            threads: readVisibleThreadShells(),
          }),
          target.kind === "project"
            ? {
                projectTitle: target.projectTitle,
                sourceThread: props.sourceThread,
              }
            : undefined,
        );
        void router.navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(scopeThreadRef(target.environmentId, target.threadId)),
        });
      })
      .catch((error: unknown) => {
        toastManager.add({
          type: "info",
          title:
            thrownErrorMessage(error, m) ??
            gt`The assistant thread is unavailable. Check your connection and try again.`,
        });
      })
      .finally(() => {
        setOpening(false);
      });
  };

  return (
    // The row ends at the conversation's lane; the button keeps to the canvas edge beyond it.
    <div className="me-[calc(1rem-var(--chat-lane-inset-end,0px))] mb-0.5">
      <SharedTooltipTrigger
        render={
          <Button
            data-thread-assistant-button="true"
            type="button"
            variant="glass"
            size={opening ? "xl" : "icon-xl"}
            className="pointer-events-auto"
            disabled={opening}
            aria-busy={opening}
            aria-label={opening ? gt`Connecting to ${{ name: label }}...` : label}
            aria-description={holdHint}
            onClick={handleClick}
            {...holdProps}
          />
        }
        label={
          <span className="flex flex-col gap-0.5">
            <span>{label}</span>
            <span className="text-muted-foreground">{holdHint}</span>
          </span>
        }
      >
        <AudioLinesIcon />
        {opening ? <span className="text-sm">{gt`Connecting...`}</span> : null}
      </SharedTooltipTrigger>
    </div>
  );
}

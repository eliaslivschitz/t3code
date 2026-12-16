import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef, ThreadPageSpeech, ThreadPageState } from "@t3tools/contracts";
import type { ThreadPageRequest } from "@t3tools/shared/threadPage";
import { useEffect, useEffectEvent, useState } from "react";

import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";

import { useThreadShell } from "../../state/entities";

const REFRESH_MS = 5_000;
const quiet = { reportFailure: false, reportDefect: false } as const;

/**
 * Relays what the thread page asks for to the server and holds the state to post back into it.
 * The page only names items; this supplies the thread. A viewer that may not operate the thread
 * never answers the page, so its reaction bars stay hidden.
 */
export function useThreadPageInteractions(
  threadRef: ScopedThreadRef,
  options: {
    readonly visible: boolean;
    /** What was heard for this interaction; taking it marks that speech as used. */
    readonly takeSpeech?: (heldMs: number | undefined) => Promise<ThreadPageSpeech | undefined>;
  },
) {
  const { environmentId, threadId } = threadRef;
  const threadKey = scopedThreadKey(threadRef);
  const canOperate = useAtomValue(
    serverEnvironment.threadPageInteract.permissionAtom(environmentId),
  );
  const readState = useAtomCommand(serverEnvironment.threadPageState, quiet);
  const interact = useAtomCommand(serverEnvironment.threadPageInteract, quiet);
  const flush = useAtomCommand(serverEnvironment.threadPageFlush, quiet);
  const [held, setHeld] = useState<{
    readonly threadKey: string;
    readonly state: ThreadPageState;
  } | null>(null);
  const state = held?.threadKey === threadKey ? held.state : null;

  // `_reason` is what made the caller ask, so an effect can name it as its dependency.
  const refresh = useEffectEvent((_reason?: string) => {
    if (!canOperate) return;
    void readState({ environmentId, input: { threadId } }).then((result) => {
      if (result._tag === "Success") setHeld({ threadKey, state: result.value });
    });
  });
  const onRequest = (request: ThreadPageRequest) => {
    if (!canOperate) return;
    if (request.type === "ready") {
      refresh();
      return;
    }
    const sent =
      request.type === "flush"
        ? flush({ environmentId, input: { threadId } })
        : // A touch is the reader's turn: it takes what they said with it, never the reverse.
          (options.takeSpeech?.(request.heldMs) ?? Promise.resolve(undefined))
            .catch(() => undefined)
            .then((speech) =>
              interact({
                environmentId,
                input: {
                  threadId,
                  interaction: request.interaction,
                  ...(speech === undefined ? {} : { speech }),
                },
              }),
            );
    void sent.then((result) => {
      if (result._tag === "Success") setHeld({ threadKey, state: result.value });
      // The page drew the reaction before asking; the stored state puts it right.
      else refresh();
    });
  };

  const { visible } = options;
  const polling = state?.awaiting === true && visible ? threadKey : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server again while the concierge or the agent still owes the page an answer
  useEffect(() => {
    if (polling === null) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") refresh(polling);
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [polling]);

  const latestRun = useThreadShell(threadRef)?.latestRun ?? null;
  const runMark =
    state !== null && visible ? `${latestRun?.runId ?? ""}:${latestRun?.completedAt ?? ""}` : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an agent's acknowledgements land while its turn runs, so a turn starting or ending is when the page's state moved
  useEffect(() => {
    if (runMark !== null) refresh(runMark);
  }, [runMark]);

  return { state, onRequest, canOperate };
}

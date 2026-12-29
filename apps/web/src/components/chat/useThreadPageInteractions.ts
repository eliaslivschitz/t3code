import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { openThreadPageRelay } from "@t3tools/client-runtime/thread-page-relay";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadPageRequest } from "@t3tools/shared/threadPage";
import { useEffect, useState, useSyncExternalStore, type RefObject } from "react";

import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";

import { useThreadShell } from "../../state/entities";
import type { ThreadPageVoiceHandle } from "./ThreadPageVoice";

const REFRESH_MS = 5_000;
const quiet = { reportFailure: false, reportDefect: false } as const;

/**
 * Carries what the reader does on the thread page to the server, and holds the state to post back
 * into it. A viewer that may not operate the thread never answers the page, which then says that
 * it is read-only here.
 */
export function useThreadPageInteractions(
  threadRef: ScopedThreadRef,
  options: {
    readonly visible: boolean;
    readonly voice: RefObject<ThreadPageVoiceHandle | null>;
  },
) {
  const { environmentId, threadId } = threadRef;
  const { visible, voice } = options;
  const threadKey = scopedThreadKey(threadRef);
  const canOperate = useAtomValue(
    serverEnvironment.threadPageInteract.permissionAtom(environmentId),
  );
  const read = useAtomCommand(serverEnvironment.threadPageState, quiet);
  const interact = useAtomCommand(serverEnvironment.threadPageInteract, quiet);
  const flush = useAtomCommand(serverEnvironment.threadPageFlush, quiet);
  const open = () => ({
    threadKey,
    relay: openThreadPageRelay({
      key: threadKey,
      read: () => read({ environmentId, input: { threadId } }),
      interact: (interaction, speech) =>
        interact({
          environmentId,
          input: { threadId, interaction, ...(speech === undefined ? {} : { speech }) },
        }),
      flush: () => flush({ environmentId, input: { threadId } }),
      speech: {
        take: (heldMs) => voice.current?.take(heldMs) ?? Promise.resolve(undefined),
        restore: (said) => voice.current?.restore(said),
      },
    }),
  });
  // The panel stays mounted as the reader moves between threads; each has its own requests.
  const [held, setHeld] = useState(open);
  if (held.threadKey !== threadKey) setHeld(open());
  const { relay } = held;
  const state = useSyncExternalStore(relay.subscribe, relay.shown);
  const editing = useSyncExternalStore(relay.subscribe, relay.editing);

  const live = canOperate && visible;
  const latestRun = useThreadShell(threadRef)?.latestRun ?? null;
  const moment = live ? `${latestRun?.runId ?? ""}:${latestRun?.completedAt ?? ""}` : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an agent's acknowledgements land while its turn runs, so the page coming on screen and a turn starting or ending are when its state moved
  useEffect(() => {
    if (moment !== null) void relay.refresh();
  }, [moment, relay]);

  const polling = live && state?.awaiting === true;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server again while the concierge or the agent still owes the page an answer
  useEffect(() => {
    if (!polling) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void relay.refresh();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [polling, relay]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the page closing, or giving way to another thread's, is what sends the reader's choices without a wait
  useEffect(() => (visible ? () => relay.leave() : undefined), [visible, relay]);

  return {
    state,
    editing,
    canOperate,
    onRequest: (request: ThreadPageRequest) => {
      if (canOperate) void relay.request(request);
    },
  };
}

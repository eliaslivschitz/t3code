import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { openThreadPageRelay } from "@t3tools/client-runtime/thread-page-relay";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadPageState } from "@t3tools/contracts/threadPage";
import type { ThreadPageRequest } from "@t3tools/shared/threadPage";
import { useEffect, useState, useSyncExternalStore, type RefObject } from "react";

import { useThreadShell } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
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
    /** The page is the screen the reader is on; leaving it is what sends their choices. */
    readonly focused: boolean;
    /** The app is in front too; nothing is asked of the server behind another app. */
    readonly active: boolean;
    readonly voice: RefObject<ThreadPageVoiceHandle | null>;
    /** Cached state shown immediately before the server answers. */
    readonly initialState?: ThreadPageState | null;
    /** Persists new state revisions received from the server. */
    readonly onState?: (state: ThreadPageState) => void;
  },
) {
  const { environmentId, threadId } = threadRef;
  const { focused, active, voice, initialState, onState } = options;
  const canOperate = useAtomValue(
    serverEnvironment.threadPageInteract.permissionAtom(environmentId),
  );
  const read = useAtomCommand(serverEnvironment.threadPageState, quiet);
  const interact = useAtomCommand(serverEnvironment.threadPageInteract, quiet);
  const flush = useAtomCommand(serverEnvironment.threadPageFlush, quiet);
  // The screen shows one thread for its whole life.
  const [relay] = useState(() =>
    openThreadPageRelay({
      key: scopedThreadKey(threadRef),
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
      initialState: initialState ?? null,
      ...(onState === undefined ? {} : { onState }),
    }),
  );
  const state = useSyncExternalStore(relay.subscribe, relay.shown);
  const editing = useSyncExternalStore(relay.subscribe, relay.editing);

  const live = canOperate && active;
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
    const timer = setInterval(() => void relay.refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [polling, relay]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the reader going back, or on to another screen, is what sends their choices without a wait
  useEffect(() => (focused ? () => relay.leave() : undefined), [focused, relay]);

  return {
    state,
    editing,
    canOperate,
    onRequest: (request: ThreadPageRequest) => {
      if (canOperate) void relay.request(request);
    },
  };
}

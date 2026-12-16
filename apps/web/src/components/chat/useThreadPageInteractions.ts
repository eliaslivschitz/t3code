import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  createThreadPageOutbox,
  threadPageRejection,
  type ThreadPageSendResult,
} from "@t3tools/client-runtime/voice-input";
import type { ScopedThreadRef, ThreadPageSpeech, ThreadPageState } from "@t3tools/contracts";
import type { ThreadPageRequest, ThreadPageShown } from "@t3tools/shared/threadPage";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";

import { useThreadShell } from "../../state/entities";

const REFRESH_MS = 5_000;
const quiet = { reportFailure: false, reportDefect: false } as const;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const newId = () => `h${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;

export interface ThreadPageSpeechSource {
  /** What was heard for this interaction; taking it marks that speech as used. */
  readonly take: (heldMs: number | undefined) => Promise<ThreadPageSpeech | undefined>;
  /** Gives back speech whose interaction the server refused. */
  readonly restore: (speech: ThreadPageSpeech) => void;
}

/**
 * Relays what the thread page asks for to the server and holds the state to post back into it.
 * The page only names items; this supplies the thread. A viewer that may not operate the thread
 * never answers the page, so its reaction bars stay hidden.
 */
export function useThreadPageInteractions(
  threadRef: ScopedThreadRef,
  options: { readonly visible: boolean; readonly speech?: ThreadPageSpeechSource },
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
  // Items whose last interaction never reached the server, so the page can say so on them.
  const [lost, setLost] = useState<{
    readonly threadKey: string;
    readonly itemIds: ReadonlyArray<string>;
  } | null>(null);
  const unsent = lost?.threadKey === threadKey ? lost.itemIds : [];
  // Items with an interaction still on its way: speech being transcribed, a send being retried.
  const [flying, setFlying] = useState<{
    readonly threadKey: string;
    readonly itemIds: ReadonlyArray<string>;
  } | null>(null);
  const inFlight = flying?.threadKey === threadKey ? flying.itemIds : [];
  const setInFlight = useStableCallback((key: string, itemId: string, going: boolean) =>
    setFlying((current) => {
      const before = current?.threadKey === key ? current.itemIds : [];
      const at = before.indexOf(itemId);
      // One entry per interaction, so two on one item end separately.
      if (going) return { threadKey: key, itemIds: [...before, itemId] };
      return at < 0 ? current : { threadKey: key, itemIds: before.toSpliced(at, 1) };
    }),
  );
  const served = held?.threadKey === threadKey ? held.state : null;
  const state: ThreadPageShown | null =
    served !== null && (unsent.length > 0 || inFlight.length > 0)
      ? { ...served, unsent, inFlight: [...new Set(inFlight)] }
      : served;
  const setUnsent = useStableCallback((key: string, itemId: string, missing: boolean) =>
    setLost((current) => {
      const before = current?.threadKey === key ? current.itemIds : [];
      if (before.includes(itemId) === missing) return current;
      return {
        threadKey: key,
        itemIds: missing ? [...before, itemId] : before.filter((id) => id !== itemId),
      };
    }),
  );

  // Replies can land out of order, and after the panel moved to another thread.
  const shown = useRef({ threadKey, asked: 0, applied: 0 });
  const accept = useStableCallback((key: string, asked: number, next: ThreadPageState) => {
    if (key !== threadKey || asked < shown.current.applied) return;
    shown.current.applied = asked;
    setHeld((current) =>
      current?.threadKey === key && current.state.revision === next.revision
        ? current
        : { threadKey: key, state: next },
    );
  });
  const ask = () => {
    if (shown.current.threadKey !== threadKey) shown.current = { threadKey, asked: 0, applied: 0 };
    shown.current.asked += 1;
    return shown.current.asked;
  };

  // `_reason` is what made the caller ask, so an effect can name it as its dependency.
  const refresh = useEffectEvent((_reason?: string) => {
    if (!canOperate) return;
    const asked = ask();
    void readState({ environmentId, input: { threadId } }).then((result) => {
      if (result._tag === "Success") accept(threadKey, asked, result.value);
    });
  });

  const send = useStableCallback(
    async (key: string, run: () => ReturnType<typeof flush>): Promise<ThreadPageSendResult> => {
      const asked = ask();
      const result = await run();
      if (result._tag !== "Success") return threadPageRejection(squashAtomCommandFailure(result));
      accept(key, asked, result.value);
      return { _tag: "Accepted", state: result.value };
    },
  );
  const speech = useStableCallback(() => options.speech);
  const outboxes = useRef(new Map<string, ReturnType<typeof createThreadPageOutbox>>());
  const outbox = () => {
    const existing = outboxes.current.get(threadKey);
    if (existing !== undefined) return existing;
    const created = createThreadPageOutbox({
      take: (heldMs) => speech()?.take(heldMs) ?? Promise.resolve(undefined),
      restore: (said) => speech()?.restore(said),
      interact: (interaction, said) =>
        send(threadKey, () =>
          interact({
            environmentId,
            input: { threadId, interaction, ...(said === undefined ? {} : { speech: said }) },
          }),
        ),
      flush: () => send(threadKey, () => flush({ environmentId, input: { threadId } })),
      // Each send already showed the state it got back.
      onState: () => {},
      onRejected: (interaction) => {
        if (interaction !== undefined) setUnsent(threadKey, interaction.itemId, true);
        refresh();
      },
      newId,
      wait,
    });
    outboxes.current.set(threadKey, created);
    return created;
  };
  const onRequest = (request: ThreadPageRequest) => {
    if (!canOperate || request.type === "gesture") return;
    if (request.type === "ready") refresh();
    else if (request.type === "flush") void outbox().flush();
    else {
      const { itemId } = request.interaction;
      setUnsent(threadKey, itemId, false);
      setInFlight(threadKey, itemId, true);
      void outbox()
        .interact(request.interaction, request.heldMs)
        .finally(() => setInFlight(threadKey, itemId, false));
    }
  };

  const { visible } = options;
  const polling = served?.awaiting === true && visible ? threadKey : null;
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
    served !== null && visible ? `${latestRun?.runId ?? ""}:${latestRun?.completedAt ?? ""}` : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an agent's acknowledgements land while its turn runs, so a turn starting or ending is when the page's state moved
  useEffect(() => {
    if (runMark !== null) refresh(runMark);
  }, [runMark]);

  return { state, onRequest, canOperate };
}

import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  createThreadPageOutbox,
  threadPageRejection,
  type ThreadPageSendResult,
} from "@t3tools/client-runtime/voice-input";
import type {
  EnvironmentId,
  ThreadId,
  ThreadPageSpeech,
  ThreadPageState,
} from "@t3tools/contracts";
import type { ThreadPageRequest, ThreadPageShown } from "@t3tools/shared/threadPage";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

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
  environmentId: EnvironmentId,
  threadId: ThreadId,
  options: {
    /** The screen is in front; nothing is asked of the server behind another screen or app. */
    readonly active: boolean;
    readonly speech?: ThreadPageSpeechSource;
  },
) {
  const canOperate = useAtomValue(
    serverEnvironment.threadPageInteract.permissionAtom(environmentId),
  );
  const readState = useAtomCommand(serverEnvironment.threadPageState, quiet);
  const interact = useAtomCommand(serverEnvironment.threadPageInteract, quiet);
  const flush = useAtomCommand(serverEnvironment.threadPageFlush, quiet);
  // The screen shows one thread for its whole life, so replies only need ordering.
  const [served, setState] = useState<ThreadPageState | null>(null);
  // Items whose last interaction never reached the server, so the page can say so on them.
  const [unsent, setLost] = useState<ReadonlyArray<string>>([]);
  const state: ThreadPageShown | null =
    served !== null && unsent.length > 0 ? { ...served, unsent } : served;
  const setUnsent = (itemId: string, missing: boolean) =>
    setLost((current) =>
      current.includes(itemId) === missing
        ? current
        : missing
          ? [...current, itemId]
          : current.filter((id) => id !== itemId),
    );
  const order = useRef({ asked: 0, applied: 0 });
  const accept = (asked: number, next: ThreadPageState) => {
    if (asked < order.current.applied) return;
    order.current.applied = asked;
    setState((current) => (current?.revision === next.revision ? current : next));
  };

  // `_reason` is what made the caller ask, so an effect can name it as its dependency.
  const refresh = useEffectEvent((_reason?: string | boolean) => {
    if (!canOperate) return;
    const asked = (order.current.asked += 1);
    void readState({ environmentId, input: { threadId } }).then((result) => {
      if (result._tag === "Success") accept(asked, result.value);
    });
  });

  const send = async (run: () => ReturnType<typeof flush>): Promise<ThreadPageSendResult> => {
    const asked = (order.current.asked += 1);
    const result = await run();
    if (result._tag !== "Success") return threadPageRejection(squashAtomCommandFailure(result));
    accept(asked, result.value);
    return { _tag: "Accepted", state: result.value };
  };
  // Made on the first request and kept, so what is queued survives a render.
  const made = useRef<ReturnType<typeof createThreadPageOutbox> | null>(null);
  const outbox = () => {
    if (!made.current) {
      made.current = createThreadPageOutbox({
        take: (heldMs) => options.speech?.take(heldMs) ?? Promise.resolve(undefined),
        restore: (said) => options.speech?.restore(said),
        interact: (interaction, said) =>
          send(() =>
            interact({
              environmentId,
              input: { threadId, interaction, ...(said === undefined ? {} : { speech: said }) },
            }),
          ),
        flush: () => send(() => flush({ environmentId, input: { threadId } })),
        // Each send already showed the state it got back.
        onState: () => {},
        onRejected: (interaction) => {
          if (interaction !== undefined) setUnsent(interaction.itemId, true);
          refresh();
        },
        newId,
        wait,
      });
    }
    return made.current;
  };
  const onRequest = (request: ThreadPageRequest) => {
    if (!canOperate || request.type === "gesture") return;
    if (request.type === "ready") refresh();
    else if (request.type === "flush") void outbox().flush();
    else {
      setUnsent(request.interaction.itemId, false);
      void outbox().interact(request.interaction, request.heldMs);
    }
  };

  const { active } = options;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the agent may have answered while the screen was covered or the app was in the background
  useEffect(() => {
    if (active) refresh(active);
  }, [active]);
  const polling = served?.awaiting === true && active;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server again while the concierge or the agent still owes the page an answer
  useEffect(() => {
    if (!polling) return;
    const timer = setInterval(() => refresh(polling), REFRESH_MS);
    return () => clearInterval(timer);
  }, [polling]);

  return { state, onRequest, canOperate };
}

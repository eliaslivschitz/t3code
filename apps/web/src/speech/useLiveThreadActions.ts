import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type * as Cause from "effect/Cause";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { INDEFINITE_SNOOZE_UNTIL } from "@t3tools/contracts/settings";
import { threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";

export type LiveAction = {
  id: string;
  description: string;
  value?: string;
  run: (value: string | undefined) => Promise<string | void>;
};

/** The thread-management actions of the thread a call began in, each the command its menu item sends. */
export function useLiveThreadActions() {
  const options = { reportFailure: false } as const;
  const archive = useAtomCommand(threadEnvironment.archive, options);
  const unarchive = useAtomCommand(threadEnvironment.unarchive, options);
  const settle = useAtomCommand(threadEnvironment.settle, options);
  const unsettle = useAtomCommand(threadEnvironment.unsettle, options);
  const snooze = useAtomCommand(threadEnvironment.snooze, options);
  const unsnooze = useAtomCommand(threadEnvironment.unsnooze, options);
  const markUnread = useAtomCommand(threadEnvironment.markUnread, options);
  const resumeQueue = useAtomCommand(threadEnvironment.resumeThreadQueue, options);
  return (environmentId: EnvironmentId, threadId: ThreadId): ReadonlyArray<LiveAction> => {
    const act = (
      id: string,
      description: string,
      send: () => Promise<
        | { readonly _tag: "Success" }
        | { readonly _tag: "Failure"; readonly cause: Cause.Cause<unknown> }
      >,
      done: string,
    ): LiveAction => ({
      id,
      description,
      run: async () => {
        const result = await send();
        if (result._tag === "Failure") throw squashAtomCommandFailure(result);
        return done;
      },
    });
    return [
      act(
        "archive_thread",
        "Archive this thread",
        () => archive({ environmentId, input: { threadId } }),
        "Archived.",
      ),
      act(
        "unarchive_thread",
        "Bring this thread back from the archive",
        () => unarchive({ environmentId, input: { threadId } }),
        "Unarchived.",
      ),
      act(
        "settle_thread",
        "Mark this thread settled",
        () => settle({ environmentId, input: { threadId } }),
        "Settled.",
      ),
      act(
        "unsettle_thread",
        "Reopen this settled thread",
        () => unsettle({ environmentId, input: { threadId, reason: "user" } }),
        "Reopened.",
      ),
      act(
        "snooze_thread",
        "Snooze this thread until the caller brings it back",
        () => snooze({ environmentId, input: { threadId, snoozedUntil: INDEFINITE_SNOOZE_UNTIL } }),
        "Snoozed.",
      ),
      act(
        "unsnooze_thread",
        "Wake this snoozed thread",
        () => unsnooze({ environmentId, input: { threadId, reason: "user" } }),
        "Woken.",
      ),
      act(
        "mark_thread_unread",
        "Mark this thread unread",
        () => markUnread({ environmentId, input: { threadId } }),
        "Marked unread.",
      ),
      act(
        "resume_queue",
        "Resume this thread's held queue",
        () => resumeQueue({ environmentId, input: { threadId } }),
        "Queue resumed.",
      ),
    ];
  };
}

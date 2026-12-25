import { getUserQueuedThreadRuns } from "../state/threadWorkflows.ts";
import type { LiveThreadProjection } from "./liveThreadFeed.ts";

export type LiveQueueEntry = { id: string; text: string };

/** What the model reads: the queue in delivery order, each message with its 1-based place. */
export type LiveQueueListing = LiveQueueEntry & { position: number };

/** The thread's waiting messages, which a live call reads and changes through the same commands as the queue on screen. */
export type LiveQueueControl = {
  list: () => readonly LiveQueueEntry[];
  remove: (id: string) => Promise<void>;
  edit: (id: string, text: string) => Promise<void>;
  /** Moves a queued message before another one, or to the end when `beforeId` is null. */
  reorder?: ((id: string, beforeId: string | null) => Promise<void>) | undefined;
  /** Delivers a queued message to the current run as steering. */
  promote?: ((id: string) => Promise<void>) | undefined;
  /** Resumes a paused queue, or starts one queued message when an id is given. */
  resume?: ((id?: string) => Promise<void>) | undefined;
};

export function liveQueueListing(entries: readonly LiveQueueEntry[]): LiveQueueListing[] {
  return entries.map((entry, index) => ({ position: index + 1, ...entry }));
}

export type LiveUiActionInfo = {
  id: string;
  description: string;
  /** What the action takes as its value, when it takes one. */
  value?: string | undefined;
};

/** What a live call may do on the screen: the actions the UI itself offers right now. */
export type LiveUiControl = {
  list: () => readonly LiveUiActionInfo[];
  /** Resolves a short note for the model; rejects when the action could not be carried out. */
  run: (id: string, value: string | undefined) => Promise<string | void>;
};

export function liveQueueEntries(
  projection: Pick<LiveThreadProjection, "runs" | "messages"> | null | undefined,
): readonly LiveQueueEntry[] {
  if (!projection) return [];
  return [...getUserQueuedThreadRuns(projection)]
    .sort(
      (left, right) =>
        (left.queuePosition ?? left.ordinal) - (right.queuePosition ?? right.ordinal) ||
        left.ordinal - right.ordinal,
    )
    .map((run) => {
      const message = projection.messages.find((candidate) => candidate.id === run.userMessageId);
      return {
        id: run.id,
        text: (message?.context?.guest?.text ?? message?.text ?? "").slice(0, 500),
      };
    });
}

export function liveQueueControl(input: {
  list: LiveQueueControl["list"];
  cancel: (runId: string) => Promise<void>;
  edit: (runId: string, text: string) => Promise<void>;
  reorder?: LiveQueueControl["reorder"];
  promote?: LiveQueueControl["promote"];
  resume?: LiveQueueControl["resume"];
}): LiveQueueControl {
  // Ids come from an earlier list; a message that has since run or been removed must fail, never be replaced.
  const owned = (id: string) => {
    if (!input.list().some((entry) => entry.id === id))
      throw new Error("That message is no longer queued.");
  };
  const { reorder, promote, resume } = input;
  return {
    list: input.list,
    remove: async (id) => {
      owned(id);
      await input.cancel(id);
    },
    edit: async (id, text) => {
      owned(id);
      await input.edit(id, text);
    },
    reorder:
      reorder &&
      (async (id, beforeId) => {
        owned(id);
        if (beforeId !== null) owned(beforeId);
        await reorder(id, beforeId);
      }),
    promote:
      promote &&
      (async (id) => {
        owned(id);
        await promote(id);
      }),
    resume:
      resume &&
      (async (id) => {
        if (id) owned(id);
        await resume(id);
      }),
  };
}

/** The one thread a spoken title names, `"many"` when it fits several, null when it fits none. */
export function matchLiveThread<T extends { title: string }>(
  threads: ReadonlyArray<T>,
  spoken: string,
): T | "many" | null {
  const folded = spoken.trim().toLowerCase();
  if (!folded) return null;
  const exact = threads.filter((thread) => thread.title.toLowerCase() === folded);
  const found =
    exact.length > 0
      ? exact
      : threads.filter((thread) => thread.title.toLowerCase().includes(folded));
  return found.length === 1 ? found[0]! : found.length > 1 ? "many" : null;
}

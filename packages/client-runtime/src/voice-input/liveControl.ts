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

/** The one thread a spoken title or exact id names, `"many"` when it fits several, null when it fits none. */
export function matchLiveThread<T extends { title: string; id?: string }>(
  threads: ReadonlyArray<T>,
  spoken: string,
): T | "many" | null {
  const trimmed = spoken.trim();
  if (!trimmed) return null;
  const byId = threads.find((thread) => thread.id !== undefined && String(thread.id) === trimmed);
  if (byId) return byId;
  const folded = trimmed.toLowerCase();
  const exact = threads.filter((thread) => thread.title.toLowerCase() === folded);
  const found =
    exact.length > 0
      ? exact
      : threads.filter((thread) => thread.title.toLowerCase().includes(folded));
  return found.length === 1 ? found[0]! : found.length > 1 ? "many" : null;
}

export type LiveThreadSearchResult = {
  readonly id: string;
  readonly title: string;
  readonly project?: string | undefined;
  readonly group?: string | undefined;
  readonly settled?: true | undefined;
};

/** Finds candidate threads by title, project, or group across environments, newest first. */
export function searchLiveThreads<
  TThread extends {
    readonly environmentId: string;
    readonly id: string;
    readonly projectId: string;
    readonly title: string;
    readonly archivedAt?: string | null | undefined;
    readonly settledAt?: string | null | undefined;
    readonly updatedAt: string;
    readonly group?: { readonly name: string } | null | undefined;
  },
  TProject extends {
    readonly environmentId: string;
    readonly id: string;
    readonly title: string;
    readonly archivedAt?: string | null | undefined;
  },
>(
  threads: ReadonlyArray<TThread>,
  projects: ReadonlyArray<TProject>,
  query: string,
  options?: { readonly excludeThreadId?: string | undefined; readonly limit?: number | undefined },
): LiveThreadSearchResult[] {
  const limit = options?.limit ?? 12;
  const projectTitles = new Map<string, string>();
  for (const project of projects) {
    if (!project.archivedAt) {
      projectTitles.set(`${project.environmentId}:${project.id}`, project.title);
    }
  }
  const candidates = threads.filter(
    (thread) =>
      !thread.archivedAt &&
      (options?.excludeThreadId === undefined || thread.id !== options.excludeThreadId),
  );
  const terms = query
    .trim()
    .toLowerCase()
    .split(/\s+/u)
    .filter((term) => term.length > 0);
  const toResult = (thread: TThread): LiveThreadSearchResult => {
    const project = projectTitles.get(`${thread.environmentId}:${thread.projectId}`);
    const group = thread.group?.name.trim();
    return {
      id: String(thread.id),
      title: thread.title.slice(0, 120),
      ...(project ? { project: project.slice(0, 80) } : {}),
      ...(group ? { group: group.slice(0, 80) } : {}),
      ...(thread.settledAt ? { settled: true as const } : {}),
    };
  };
  if (terms.length === 0) {
    return candidates
      .slice()
      .sort((a, b) => {
        const aSettled = a.settledAt ? 1 : 0;
        const bSettled = b.settledAt ? 1 : 0;
        return aSettled - bSettled || b.updatedAt.localeCompare(a.updatedAt);
      })
      .slice(0, limit)
      .map(toResult);
  }
  const scored = candidates
    .map((thread) => {
      const project = projectTitles.get(`${thread.environmentId}:${thread.projectId}`) ?? "";
      const group = thread.group?.name ?? "";
      const haystack = `${thread.title} ${project} ${group}`.toLowerCase();
      let matched = 0;
      for (const term of terms) {
        if (haystack.includes(term)) matched += 1;
      }
      return { thread, matched };
    })
    .filter((entry) => entry.matched > 0);
  const fullMatches = scored.filter((entry) => entry.matched === terms.length);
  const pool = fullMatches.length > 0 ? fullMatches : scored;
  return pool
    .sort((a, b) => b.matched - a.matched || b.thread.updatedAt.localeCompare(a.thread.updatedAt))
    .slice(0, limit)
    .map((entry) => toResult(entry.thread));
}

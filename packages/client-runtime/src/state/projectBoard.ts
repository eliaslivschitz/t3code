import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import type { ProjectDashboard } from "@t3tools/contracts/projectDashboard";
import { threadTopicFromTags } from "@t3tools/contracts/threadTags";
import { projectThreadLane, type ProjectThreadMark } from "@t3tools/shared/projectThreadLane";

import { isThreadWorking } from "./threadInbox.ts";
import type { EnvironmentProject, EnvironmentThreadShell } from "./models.ts";

type ProjectBoardShell = Pick<
  EnvironmentThreadShell,
  | "settingsThread"
  | "title"
  | "updatedAt"
  | "archivedAt"
  | "deletedAt"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "hasActionableProposedPlan"
  | "interactionMode"
  | "settledOverride"
  | "latestRun"
  | "runtime"
> &
  Partial<
    Pick<
      EnvironmentThreadShell,
      | "pendingGuestMessageCount"
      | "pendingSubagentRequest"
      | "remoteWork"
      | "pullRequests"
      | "issues"
      | "lineage"
    >
  > & {
    readonly environmentId: string;
    readonly id: string;
    readonly projectId: string;
    readonly source?: { readonly tags?: ReadonlyArray<string> | undefined };
  };

export interface ProjectBoardThread {
  readonly id: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  /** Undefined when the shell does not carry its tags. */
  readonly topic: string | null | undefined;
  readonly mark: ProjectThreadMark;
}

export interface ProjectBoard {
  readonly threads: readonly ProjectBoardThread[];
  readonly counts: Record<"needsYou" | "working" | "open" | "done", number>;
  /** Threads an older dashboard snapshot may still list: deleted, or moved to another project. */
  readonly gone: ReadonlySet<string>;
}

function openPullRequest(thread: ProjectBoardShell) {
  return (
    thread.pullRequests?.some(
      (pullRequest) => pullRequest.snapshot === null || pullRequest.snapshot.state === "open",
    ) ?? false
  );
}

function markOf(thread: ProjectBoardShell): ProjectThreadMark {
  const note =
    (thread.pendingGuestMessageCount ?? 0) > 0
      ? "guest"
      : thread.interactionMode === "plan" && thread.hasActionableProposedPlan
        ? "plan"
        : openPullRequest(thread)
          ? "pullRequest"
          : (thread.issues?.length ?? 0) > 0
            ? "issue"
            : null;
  const state = thread.archivedAt
    ? "archived"
    : thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval"
      ? "approval"
      : thread.hasPendingUserInput || thread.pendingSubagentRequest === "user_input"
        ? "input"
        : thread.settledOverride === "settled"
          ? "settled"
          : isThreadWorking(thread)
            ? "working"
            : "open";
  return { state, note };
}

function projectBoard(
  threads: readonly ProjectBoardShell[],
  environmentId: string,
  projectId: string,
): ProjectBoard {
  const rows: ProjectBoardThread[] = [];
  const gone = new Set<string>();
  for (const thread of threads) {
    if (thread.environmentId !== environmentId) continue;
    if (thread.projectId !== projectId) {
      if (!thread.deletedAt) gone.add(thread.id);
      continue;
    }
    if (thread.lineage && !isListedThreadLineage(thread.lineage)) continue;
    if (thread.deletedAt) {
      gone.add(thread.id);
      continue;
    }
    rows.push({
      id: thread.id,
      title: thread.title,
      updatedAt: thread.updatedAt,
      archivedAt: thread.archivedAt,
      topic: thread.source && threadTopicFromTags(thread.source.tags),
      mark: markOf(thread),
    });
  }
  rows.sort(
    (left, right) =>
      right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id),
  );
  const counts = { needsYou: 0, working: 0, open: 0, done: 0 };
  for (const row of rows) counts[projectThreadLane(row, row.mark)] += 1;
  return { threads: rows, counts, gone };
}

function projectBoardMarks(board: ProjectBoard): Record<string, ProjectThreadMark> {
  return Object.fromEntries(board.threads.map((thread) => [thread.id, thread.mark]));
}

const emptyUsage = (): ProjectDashboard["usage"] => ({
  totalTokens: 0,
  inputTokens: null,
  outputTokens: null,
  cachedInputTokens: null,
  cacheCreationTokens: null,
  reasoningTokens: null,
  totalTurns: 0,
  measuredTurns: 0,
  completeTurns: 0,
  pricedTurns: 0,
  costUsd: null,
  reportedCostUsd: null,
  estimatedCostUsd: null,
});

const emptyHours = (): ProjectDashboard["hours"] => ({
  dailySpanMs: 0,
  threadUnionMs: 0,
  sessionMs: 0,
  messageCount: 0,
});

function localProjectDashboard(board: ProjectBoard): ProjectDashboard {
  const usage = emptyUsage();
  const hours = emptyHours();
  return {
    usage,
    hours,
    threads: board.threads.map((thread) => ({
      threadId: ThreadId.make(thread.id),
      title: thread.title,
      topic: thread.topic,
      updatedAt: thread.updatedAt,
      archivedAt: thread.archivedAt,
      usage,
      hours,
    })),
  };
}

// A loaded shell follows every rename, archive, topic change and delete as it streams in; the
// snapshot may be older. A shell missing from the list may just be unloaded, so its row stays.
function mergeProjectDashboard(
  local: ProjectDashboard,
  remote: ProjectDashboard | null,
  gone: ReadonlySet<string>,
): ProjectDashboard {
  if (!remote) return local;
  const live = new Map(local.threads.map((thread) => [thread.threadId, thread]));
  const seen = new Set(remote.threads.map((thread) => thread.threadId));
  const threads: ProjectDashboard["threads"][number][] = [];
  for (const thread of remote.threads) {
    // Older servers still list the imported history. Those rows are totals only, with no thread to open.
    if (thread.source === "bb" || gone.has(thread.threadId)) continue;
    const shell = live.get(thread.threadId);
    if (!shell) {
      threads.push(thread);
      continue;
    }
    const topic =
      shell.topic === undefined || shell.topic === (thread.topic ?? null)
        ? thread.topic
        : shell.topic;
    // A streaming thread's quiet shell holds its `updatedAt` back.
    const updatedAt =
      Date.parse(shell.updatedAt) > Date.parse(thread.updatedAt)
        ? shell.updatedAt
        : thread.updatedAt;
    const same =
      topic === thread.topic &&
      updatedAt === thread.updatedAt &&
      shell.title === thread.title &&
      shell.archivedAt === thread.archivedAt;
    threads.push(
      same
        ? thread
        : { ...thread, title: shell.title, updatedAt, archivedAt: shell.archivedAt, topic },
    );
  }
  for (const thread of local.threads) if (!seen.has(thread.threadId)) threads.push(thread);
  return { ...remote, threads };
}

/**
 * The project's standing threads, each with the scheduled task that runs it next: the enabled one
 * due soonest, else any enabled one, else a paused one. Scheduled tasks post to their `threadId`.
 */
export function projectStandingThreads<
  Thread extends ProjectBoardShell,
  Task extends {
    readonly threadId: string | null;
    readonly enabled: boolean;
    readonly nextRunAt: string | null;
  },
>(threads: readonly Thread[], tasks: readonly Task[], environmentId: string, projectId: string) {
  const rank = (task: Task) =>
    !task.enabled
      ? Infinity
      : task.nextRunAt === null
        ? Number.MAX_VALUE
        : Date.parse(task.nextRunAt);
  return threads
    .filter(
      (thread) =>
        thread.environmentId === environmentId &&
        thread.projectId === projectId &&
        !thread.settingsThread?.machine &&
        isListedStandingThread(thread),
    )
    .map((thread) => {
      const own = tasks
        .filter((task) => task.threadId === thread.id)
        .sort((left, right) => rank(left) - rank(right) || 0);
      return { thread, mark: markOf(thread), task: own[0] ?? null };
    });
}

const isListedStandingThread = (thread: ProjectBoardShell) =>
  !thread.deletedAt &&
  !thread.archivedAt &&
  (!thread.lineage || isListedThreadLineage(thread.lineage));

/** The standing threads that look after one machine, whichever server and project holds them. */
export function machineStandingThreads<Thread extends ProjectBoardShell>(
  threads: readonly Thread[],
  machine: string,
) {
  return threads.filter(
    (thread) => thread.settingsThread?.machine === machine && isListedStandingThread(thread),
  );
}

/**
 * The project's other checkouts that have standing threads. A project card counts every checkout,
 * so the page of one says where the rest are. `path` tells copies on one machine apart.
 */
export function projectStandingElsewhere<
  Checkout extends Pick<EnvironmentProject, "environmentId" | "id" | "workspaceRoot">,
>(
  threads: readonly ProjectBoardShell[],
  checkouts: readonly Checkout[],
  environmentId: string,
  projectId: string,
) {
  return checkouts.flatMap((checkout) => {
    if (checkout.environmentId === environmentId && checkout.id === projectId) return [];
    const count = projectStandingThreads(threads, [], checkout.environmentId, checkout.id).length;
    if (count === 0) return [];
    const shared =
      checkouts.filter((other) => other.environmentId === checkout.environmentId).length > 1;
    return [{ checkout, count, path: shared ? checkout.workspaceRoot : null }];
  });
}

export function presentedProjectDashboard(
  threads: readonly ProjectBoardShell[],
  environmentId: string,
  projectId: string,
  remote: ProjectDashboard | null,
  marked: readonly ProjectBoardShell[] = [],
) {
  const board = projectBoard(threads, environmentId, projectId);
  const marks = projectBoardMarks(board);
  // Standing and Settings threads are listed apart, so an older snapshot must not keep them here.
  const listedApart = marked
    .filter((thread) => thread.environmentId === environmentId)
    .map((thread) => thread.id);
  const data = mergeProjectDashboard(
    localProjectDashboard(board),
    remote,
    listedApart.length > 0 ? new Set([...board.gone, ...listedApart]) : board.gone,
  );
  // Shell snapshots omit older settled threads; a loaded shell's live mark still wins.
  for (const thread of data.threads) {
    if (thread.settled && !(thread.threadId in marks)) {
      marks[thread.threadId] = { state: "settled", note: null };
    }
  }
  return { board, marks, data, detailPending: remote === null };
}

export interface ProjectClientCard {
  readonly name: string;
  readonly unread: number;
  readonly lastMessage: string | null;
}

export function matchProjectWhatsAppChat(
  projectTitle: string,
  chats: readonly {
    readonly name: string;
    readonly unreadCount: number;
    readonly lastMessage?: string | undefined;
  }[],
): ProjectClientCard | null {
  const needle = projectTitle.trim().toLocaleLowerCase();
  if (!needle) return null;
  const nameOf = (chat: (typeof chats)[number]) => chat.name.trim().toLocaleLowerCase();
  const exact = chats.find((chat) => nameOf(chat) === needle);
  const included = needle.length >= 4 ? chats.filter((chat) => nameOf(chat).includes(needle)) : [];
  const chat = exact ?? (included.length === 1 ? included[0] : undefined);
  if (!chat) return null;
  const text = chat.lastMessage?.replace(/\s+/g, " ").trim();
  return {
    name: chat.name.trim(),
    unread: chat.unreadCount,
    lastMessage: text ? (text.length > 180 ? `${text.slice(0, 179)}…` : text) : null,
  };
}

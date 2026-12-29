import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";

import { EMPTY_THREAD_HISTORY_META, type ThreadHistoryMeta } from "./threadHistoryMerge.ts";
import { shellThreadHasActiveRun } from "./threadKeepAlive.ts";

export const THREAD_SYNC_ERROR = msg("Could not synchronize the thread.");

/** The thread stream failed; `detail` is the server's own message when it gave one. */
export class ThreadSyncError extends Schema.TaggedError<ThreadSyncError>()("ThreadSyncError", {
  detail: Schema.optionalKey(Schema.String),
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail ?? THREAD_SYNC_ERROR;
  }
}

export type EnvironmentThreadStatus = "empty" | "cached" | "synchronizing" | "live" | "deleted";

/** What the end of a thread's timeline says while its messages load or sync. */
export type ThreadSyncPhase = "loading" | "failed";

export function resolveThreadSyncPhase(input: {
  readonly detailExists: boolean;
  readonly shellExists: boolean;
  readonly status: EnvironmentThreadStatus;
  readonly hasError: boolean;
  readonly warmRefresh?: boolean;
  /** See outcomeMissingAtom. */
  readonly outcomeMissing?: boolean;
}): ThreadSyncPhase | null {
  if (!input.shellExists) {
    return null;
  }

  switch (input.status) {
    case "empty":
    case "cached":
    case "synchronizing":
      if (input.hasError) return "failed";
      if (!input.detailExists) return input.warmRefresh ? null : "loading";
      return input.outcomeMissing ? "loading" : null;

    case "deleted":
    case "live":
      return null;
  }
}

export interface EnvironmentThreadState {
  readonly data: Option.Option<OrchestrationV2ThreadProjection>;
  readonly status: EnvironmentThreadStatus;
  readonly error: Option.Option<ThreadSyncError>;
  /**
   * Errors here are thread/history-local and must not be promoted into the environment
   * disconnect path.
   */
  readonly history: ThreadHistoryMeta;
  /** The last server sequence `data` reflects, so readers can tell a write has landed without searching paged-out history. */
  readonly sequence: number;
  /** The local lookup finished, even when no messages were saved. */
  readonly cacheRead?: boolean;
  /** True while a known-stale cached projection is withheld awaiting live catch-up. */
  readonly warmRefresh?: boolean;
  /** False only during bounded retries of a cold 404 that may still be an in-flight thread creation. */
  readonly deletedConfirmed?: boolean;
}

export const EMPTY_ENVIRONMENT_THREAD_STATE: EnvironmentThreadState = {
  data: Option.none(),
  status: "empty",
  error: Option.none(),
  history: EMPTY_THREAD_HISTORY_META,
  sequence: 0,
};

/** Whether the thread's turn ended or it asks for something, so what comes next is up to the reader. */
export const awaitsReader = (row: OrchestrationV2ThreadShell) =>
  !shellThreadHasActiveRun(row) || row.pendingRuntimeRequest !== null;

/**
 * Whether the detail shows what its row reports: how the latest run stands, and the request it
 * waits on. Until it does, a finished thread can open with no reply in it.
 */
export function showsRowOutcome(
  projection: OrchestrationV2ThreadProjection,
  row: OrchestrationV2ThreadShell,
): boolean {
  const requestId: string | undefined = row.pendingRuntimeRequest?.id;
  if (requestId !== undefined) {
    const request =
      projection.runtimeRequests.find(({ id }) => id === requestId) ??
      // A secret or link card has no runtime request, so its row carries the card's own id.
      projection.turnItems.find(({ id }) => id === requestId);
    if (request === undefined) return false;
    // Answered since: the detail is newer than this row, which can be an old copy itself.
    if (request.status !== "pending" && request.status !== "waiting") return true;
  }
  if (row.latestRunId === null) return true;
  const run = projection.runs.find((candidate) => candidate.id === row.latestRunId);
  return run?.status === (row.status === "idle" ? "completed" : row.status);
}

type ThreadCatchUpTurnItem =
  | {
      readonly type: "user_message";
      readonly messageId: string;
      readonly inputIntent?: string | undefined;
      readonly status?: string | undefined;
    }
  | { readonly type: string };

export const SEQUENCE_LESS_ACK_TTL_MS = 10 * 60 * 1000;

export interface ThreadCatchUpProjection {
  readonly sequence: number;
  readonly status?: EnvironmentThreadStatus | undefined;
  readonly deletedConfirmed?: boolean | undefined;
  readonly visibleTurnItems?: ReadonlyArray<{ readonly item: ThreadCatchUpTurnItem }> | undefined;
  readonly runs?:
    | ReadonlyArray<{ readonly status: string; readonly userMessageId: string }>
    | undefined;
  readonly messages?: ReadonlyArray<{ readonly id: string }> | undefined;
}

export interface ThreadCatchUpWrite {
  readonly messageId: string;
  readonly sequence?: number | undefined;
  /**
   * Wall-clock time (epoch ms) when a sequence-less receipt settled (older servers),
   * bounding ghost retention only after the thread is live and the message stays absent.
   */
  readonly acknowledgedAtMs?: number | undefined;
}

const SETTLED_OR_QUEUED_RUN_STATUSES: ReadonlySet<string> = new Set([
  "queued",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "rolled_back",
]);

export function threadStateCatchUpProjection(
  state: EnvironmentThreadState,
): ThreadCatchUpProjection {
  const projection = Option.getOrUndefined(state.data);
  return {
    sequence: state.sequence,
    status: state.status,
    deletedConfirmed: state.deletedConfirmed,
    visibleTurnItems: projection?.visibleTurnItems,
    runs: projection?.runs,
    messages: projection?.messages,
  };
}

/**
 * A thread holds a write once it has applied the write's commit sequence, or once confirmed
 * deleted. For older servers that omit the commit sequence, retirement requires positive evidence
 * (visible user_message item or queued/terminal run) or a bounded TTL fallback on a live thread.
 */
export function threadHasCaughtUpTo(
  write: ThreadCatchUpWrite,
  thread: ThreadCatchUpProjection,
  nowMs?: number,
): boolean {
  if (thread.status === "deleted" && thread.deletedConfirmed !== false) return true;
  if (write.sequence !== undefined) return thread.sequence >= write.sequence;
  if (
    thread.visibleTurnItems?.some(
      ({ item }) =>
        item.type === "user_message" &&
        "messageId" in item &&
        item.messageId === write.messageId &&
        !(item.inputIntent === "queued_turn" && item.status === "pending"),
    )
  ) {
    return true;
  }
  if (
    thread.runs?.some(
      (run) =>
        run.userMessageId === write.messageId && SETTLED_OR_QUEUED_RUN_STATUSES.has(run.status),
    )
  ) {
    return true;
  }
  if (
    write.acknowledgedAtMs !== undefined &&
    nowMs !== undefined &&
    nowMs - write.acknowledgedAtMs >= SEQUENCE_LESS_ACK_TTL_MS &&
    thread.status === "live" &&
    thread.visibleTurnItems !== undefined &&
    !(thread.messages?.some((message) => message.id === write.messageId) ?? false) &&
    !(thread.runs?.some((run) => run.userMessageId === write.messageId) ?? false)
  ) {
    return true;
  }
  return false;
}

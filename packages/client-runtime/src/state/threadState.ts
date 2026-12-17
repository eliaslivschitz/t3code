import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts";
import * as Option from "effect/Option";

import { EMPTY_THREAD_HISTORY_META, type ThreadHistoryMeta } from "./threadHistoryMerge.ts";

export type EnvironmentThreadStatus = "empty" | "cached" | "synchronizing" | "live" | "deleted";

export interface EnvironmentThreadState {
  readonly data: Option.Option<OrchestrationV2ThreadProjection>;
  readonly status: EnvironmentThreadStatus;
  readonly error: Option.Option<string>;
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

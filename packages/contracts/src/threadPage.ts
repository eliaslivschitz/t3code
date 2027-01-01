import * as Schema from "effect/Schema";

import { NonNegativeInt, ThreadId } from "./baseSchemas.ts";

export const THREAD_PAGE_COMMENT_MAX_CHARS = 2000;

/** The target of an interaction with no marked item around it, and of page-level comments. */
export const THREAD_PAGE_WHOLE_PAGE_ITEM_ID = "page";

/** Message ids of the batches that carry a page's interactions to the thread's agent. */
export const THREAD_PAGE_MESSAGE_ID_PREFIX = "thread-page:";
/** Starts the id of a question in the chat that the thread's page asks too. */
export const THREAD_PAGE_REQUEST_ID_PREFIX = "thread-page:";
/** Where such a message turns from what its reader did to the record only the agent needs. */
export const THREAD_PAGE_MESSAGE_RECORD = "\n\n[Thread page · batch ";

/** A `data-t3-item` value. The server only accepts ids the current page source declares. */
export const ThreadPageItemId = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.isPattern(/^[A-Za-z0-9_.:-]+$/),
);
export type ThreadPageItemId = typeof ThreadPageItemId.Type;

/**
 * `clear` takes back an emoji, or an unsent comment or answer by its interaction id. `tap` and
 * `hold` come from older apps with their page microphone open. They record nothing, but one the
 * server cannot decode holds up every choice queued behind it.
 */
export const ThreadPageInteractionKind = Schema.Literals([
  "tap",
  "hold",
  "emoji",
  "comment",
  "answer",
  "clear",
]);
export type ThreadPageInteractionKind = typeof ThreadPageInteractionKind.Type;

/** One physical thing the reader did on the page. The page mints `id`, so a retry records once. */
export const ThreadPageInteraction = Schema.Struct({
  id: Schema.String.check(
    Schema.isMinLength(8),
    Schema.isMaxLength(64),
    Schema.isPattern(/^[A-Za-z0-9_-]+$/),
  ),
  itemId: ThreadPageItemId,
  kind: ThreadPageInteractionKind,
  value: Schema.String.check(Schema.isMaxLength(THREAD_PAGE_COMMENT_MAX_CHARS)),
});
export type ThreadPageInteraction = typeof ThreadPageInteraction.Type;

export const ThreadPageAckStatus = Schema.Literals(["handling", "done", "blocked", "declined"]);
export type ThreadPageAckStatus = typeof ThreadPageAckStatus.Type;

export const ThreadPageItemStatus = Schema.Literals([
  "sent",
  "handling",
  "done",
  "blocked",
  "declined",
]);
export type ThreadPageItemStatus = typeof ThreadPageItemStatus.Type;

export const ThreadPageItemState = Schema.Struct({
  itemId: ThreadPageItemId,
  emoji: Schema.Array(Schema.String),
  answer: Schema.optional(Schema.String),
  /** The interaction that gave `answer`, while the agent has not been sent it. */
  unsentAnswerId: Schema.optional(Schema.String),
  comments: Schema.Array(
    Schema.Struct({ id: Schema.String, text: Schema.String, sent: Schema.Boolean }),
  ),
  /** Where the item stands with the thread's agent; absent until something was sent. */
  status: Schema.optional(ThreadPageItemStatus),
  /** The agent's own word on the item, from `thread_page_ack`. */
  note: Schema.optional(Schema.String),
  /** The batch that last carried this item to the agent, and when. */
  batchId: Schema.optional(Schema.String),
  sentAt: Schema.optional(Schema.Number),
  /** Always false; older apps cannot read a page without these two. */
  thinking: Schema.Boolean,
  failed: Schema.Boolean,
  /** Something here has not been sent to the agent yet. */
  pending: Schema.Boolean,
});
export type ThreadPageItemState = typeof ThreadPageItemState.Type;

export const ThreadPageState = Schema.Struct({
  items: Schema.Array(ThreadPageItemState),
  /** Always empty; older apps cannot read a page without it. */
  patches: Schema.Array(Schema.Unknown),
  /** Items with something not sent yet. */
  pending: NonNegativeInt,
  /** Questions of the page that wait for the reader's choice. An older server does not count them. */
  openQuestions: Schema.optional(NonNegativeInt),
  /** Time left until the pending items send themselves; absent when nothing is pending. */
  autoSendInMs: Schema.optional(NonNegativeInt),
  /** The last send did not reach the thread; sending again retries the same batch. */
  sendFailed: Schema.Boolean,
  /** The agent still owes an answer, so a viewer should ask again soon. */
  awaiting: Schema.Boolean,
  /** Changes when anything a viewer draws does, so an unchanged answer redraws nothing. */
  revision: Schema.String,
});
export type ThreadPageState = typeof ThreadPageState.Type;

export const ThreadPageStateInput = Schema.Struct({ threadId: ThreadId });
export type ThreadPageStateInput = typeof ThreadPageStateInput.Type;

export const ThreadPageInteractInput = Schema.Struct({
  threadId: ThreadId,
  interaction: ThreadPageInteraction,
});
export type ThreadPageInteractInput = typeof ThreadPageInteractInput.Type;

export class ThreadPageInteractionError extends Schema.TaggedError<ThreadPageInteractionError>()(
  "ThreadPageInteractionError",
  {
    reason: Schema.Literals(["no-page", "unknown-item", "rate-limited", "send-failed", "storage"]),
    message: Schema.String,
  },
) {}

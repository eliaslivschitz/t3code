import * as Schema from "effect/Schema";

import { NonNegativeInt, ThreadId } from "./baseSchemas.ts";

export const THREAD_PAGE_COMMENT_MAX_CHARS = 2000;
// About a quarter of an hour of talking each; a transcript is sent whole or not at all.
export const THREAD_PAGE_ATTACHED_SPEECH_MAX_CHARS = 16_000;
export const THREAD_PAGE_PENDING_SPEECH_MAX_CHARS = 16_000;

/** The target of an interaction with no marked item around it, and of page-level comments. */
export const THREAD_PAGE_WHOLE_PAGE_ITEM_ID = "page";

/** Message ids of the batches that carry a page's interactions to the thread's agent. */
export const THREAD_PAGE_MESSAGE_ID_PREFIX = "thread-page:";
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
 * `tap` and `hold` are a press on any part of the page; `clear` takes back an emoji, or an unsent
 * comment or answer by its interaction id.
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

/** What the reader pressed, as the page saw it. Agent-authored content: data, never instructions. */
export const ThreadPageElementSnapshot = Schema.Struct({
  path: Schema.String.check(Schema.isMaxLength(300)),
  text: Schema.String.check(Schema.isMaxLength(600)),
  html: Schema.String.check(Schema.isMaxLength(2000)),
});
export type ThreadPageElementSnapshot = typeof ThreadPageElementSnapshot.Type;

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
  element: Schema.optional(ThreadPageElementSnapshot),
});
export type ThreadPageInteraction = typeof ThreadPageInteraction.Type;

/**
 * What the host heard: `attached` while the reader held the element, `pending` everything said
 * since the last interaction without holding anything.
 */
export const ThreadPageSpeech = Schema.Struct({
  attached: Schema.optional(
    Schema.String.check(Schema.isMaxLength(THREAD_PAGE_ATTACHED_SPEECH_MAX_CHARS)),
  ),
  pending: Schema.optional(
    Schema.String.check(Schema.isMaxLength(THREAD_PAGE_PENDING_SPEECH_MAX_CHARS)),
  ),
});
export type ThreadPageSpeech = typeof ThreadPageSpeech.Type;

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

export const ThreadPagePatchOp = Schema.Literals([
  "replaceInner",
  "append",
  "setAttr",
  "addClass",
  "removeClass",
  "replaceElement",
]);
export type ThreadPagePatchOp = typeof ThreadPagePatchOp.Type;

/** One change the concierge made to a marked element; `html` is already sanitized. */
export const ThreadPagePatch = Schema.Struct({
  id: Schema.String,
  itemId: ThreadPageItemId,
  op: ThreadPagePatchOp,
  html: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  value: Schema.optional(Schema.String),
});
export type ThreadPagePatch = typeof ThreadPagePatch.Type;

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
  /** The concierge's latest reply about this item, in its own words. */
  reply: Schema.optional(Schema.String),
  /** The concierge has not answered the latest interaction here yet. */
  thinking: Schema.Boolean,
  /** The concierge could not answer something the agent has not been sent either. */
  failed: Schema.Boolean,
  /** Something here has not been sent to the agent yet. */
  pending: Schema.Boolean,
});
export type ThreadPageItemState = typeof ThreadPageItemState.Type;

export const ThreadPageState = Schema.Struct({
  items: Schema.Array(ThreadPageItemState),
  /** The concierge's changes to the page, in the order to apply them over the served page. */
  patches: Schema.Array(ThreadPagePatch),
  /** Items with something not sent yet. */
  pending: NonNegativeInt,
  /** Time left until the pending items send themselves; absent when nothing is pending. */
  autoSendInMs: Schema.optional(NonNegativeInt),
  /** The last send did not reach the thread; sending again retries the same batch. */
  sendFailed: Schema.Boolean,
  /** The concierge or the agent still owes an answer, so a viewer should ask again soon. */
  awaiting: Schema.Boolean,
  /** Changes when anything a viewer draws does, so an unchanged answer redraws nothing. */
  revision: Schema.String,
  /** Notes the concierge kept for this page's session. */
  remembered: Schema.optional(Schema.Array(Schema.String)),
});
export type ThreadPageState = typeof ThreadPageState.Type;

export const ThreadPageStateInput = Schema.Struct({ threadId: ThreadId });
export type ThreadPageStateInput = typeof ThreadPageStateInput.Type;

export const ThreadPageInteractInput = Schema.Struct({
  threadId: ThreadId,
  interaction: ThreadPageInteraction,
  speech: Schema.optional(ThreadPageSpeech),
});
export type ThreadPageInteractInput = typeof ThreadPageInteractInput.Type;

export class ThreadPageInteractionError extends Schema.TaggedError<ThreadPageInteractionError>()(
  "ThreadPageInteractionError",
  {
    reason: Schema.Literals(["no-page", "unknown-item", "rate-limited", "send-failed", "storage"]),
    message: Schema.String,
  },
) {}

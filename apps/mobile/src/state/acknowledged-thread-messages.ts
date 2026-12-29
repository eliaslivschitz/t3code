import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  createAcknowledgedThreadMessagesStore,
  type EnvironmentThreadState,
  type ThreadCatchUpProjection,
} from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { appAtomRegistry } from "./atom-registry";
import type { AcknowledgedThreadMessage, QueuedThreadMessage } from "./thread-outbox-model";
import { environmentThreads } from "./threads";

// Peeks the raw mounted thread state atom (which the keep-alive pool mounts) rather than
// zero-TTL derived detail atoms so offscreen threads still see catch-up.
const store = createAcknowledgedThreadMessagesStore<AcknowledgedThreadMessage, unknown>({
  rawStateAtom: (environmentId, threadId) => environmentThreads.stateAtom(environmentId, threadId),
  label: "mobile-acknowledged-thread-messages",
});

// Keep acknowledged rows until the thread catches up; command receipts can precede messages.
export const acknowledgedThreadMessagesAtom = store.messagesAtom;
export const acknowledgedThreadMessagesForThreadAtom = store.messagesForThreadAtom;

export function retainAcknowledgedThreadMessage(message: AcknowledgedThreadMessage) {
  const stamped =
    message.sequence !== undefined || message.acknowledgedAtMs !== undefined
      ? message
      : {
          ...message,
          acknowledgedAtMs: Date.now(),
        };
  store.retain(appAtomRegistry, stamped);
}

// A bounded window later pages the message out and a remount restarts at sequence 0, so
// rows must leave as soon as their thread has caught up, not at the next write.
export function pruneCaughtUpAcknowledgedThreadMessages(
  threadKey: string,
  thread: ThreadCatchUpProjection,
) {
  const ref = parseScopedThreadKey(threadKey);
  if (ref === null) return;
  store.pruneForThread(appAtomRegistry, ref, thread);
}

export function pruneCaughtUpAcknowledgedThreadMessagesFromState(
  ref: ScopedThreadRef,
  state: EnvironmentThreadState,
) {
  store.pruneFromState(appAtomRegistry, ref, state);
}

export function forgetAcknowledgedThreadMessage(message: QueuedThreadMessage) {
  store.forget(appAtomRegistry, message.messageId);
}

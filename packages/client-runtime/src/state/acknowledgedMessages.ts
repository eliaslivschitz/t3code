import type { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { arrayElementsEqual, parseThreadKey, threadKey } from "./entities.ts";
import {
  type EnvironmentThreadState,
  type ThreadCatchUpProjection,
  threadHasCaughtUpTo,
  threadStateCatchUpProjection,
} from "./threadState.ts";

export interface AcknowledgedThreadMessageEntry {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  /** Commit sequence from startTurn receipt; undefined while in flight or on older servers. */
  readonly sequence?: number | undefined;
  /** Wall-clock epoch ms when a sequence-less receipt settled. */
  readonly acknowledgedAtMs?: number | undefined;
}

const EMPTY_ACKNOWLEDGED_MESSAGES: ReadonlyArray<never> = Object.freeze([]);

/**
 * Tracks sent messages across thread switches until the thread projection catches up.
 * Peeks only already-mounted raw thread state atoms so checking catch-up never opens a
 * snapshot fetch or live subscription of its own.
 */
export function createAcknowledgedThreadMessagesStore<
  T extends AcknowledgedThreadMessageEntry,
  E = unknown,
>(input: {
  readonly rawStateAtom: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentThreadState, E>>;
  readonly now?: () => number;
  readonly label?: string;
}) {
  const now =
    input.now ??
    (() => {
      // oxlint-disable-next-line effecttsgo/global-date -- Wall-clock TTL bounds sequence-less receipts outside Effect runtimes.
      return Date.now();
    });
  const label = input.label ?? "acknowledged-thread-messages";
  const messagesAtom = Atom.make<ReadonlyArray<T>>([]).pipe(Atom.keepAlive, Atom.withLabel(label));

  const messagesForThreadAtomFamily = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    let previous: ReadonlyArray<T> = EMPTY_ACKNOWLEDGED_MESSAGES;
    return Atom.make((get): ReadonlyArray<T> => {
      const all = get(messagesAtom);
      const matching =
        all.length === 0
          ? EMPTY_ACKNOWLEDGED_MESSAGES
          : all.filter(
              (entry) =>
                entry.environmentId === ref.environmentId && entry.threadId === ref.threadId,
            );
      const next = matching.length === 0 ? EMPTY_ACKNOWLEDGED_MESSAGES : matching;
      if (arrayElementsEqual(previous, next)) return previous;
      previous = next;
      return next;
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`${label}:thread:${key}`));
  });

  const peekMountedState = (
    registry: AtomRegistry.AtomRegistry,
    ref: ScopedThreadRef,
  ): Option.Option<EnvironmentThreadState> => {
    const rawAtom = input.rawStateAtom(ref.environmentId, ref.threadId);
    const node = registry.getNodes().get(rawAtom);
    if (node === undefined) return Option.none();
    const loaded: Option.Option<Atom.Type<typeof rawAtom>> = node.valueOption();
    return Option.flatMap(loaded, (result) =>
      AsyncResult.isSuccess(result) ? Option.some(result.value) : Option.none(),
    );
  };

  const isCaughtUpInMountedThread = (
    registry: AtomRegistry.AtomRegistry,
    entry: T,
    nowMs: number,
  ): boolean =>
    Option.match(peekMountedState(registry, entry), {
      onNone: () => false,
      onSome: (state) => threadHasCaughtUpTo(entry, threadStateCatchUpProjection(state), nowMs),
    });

  const write = (
    registry: AtomRegistry.AtomRegistry,
    update: (current: ReadonlyArray<T>) => ReadonlyArray<T>,
  ) => {
    const current = registry.get(messagesAtom);
    const nowMs = now();
    const next = update(current).filter(
      (entry) => !isCaughtUpInMountedThread(registry, entry, nowMs),
    );
    if (next.length === current.length && next.every((entry, index) => entry === current[index])) {
      return;
    }
    registry.set(messagesAtom, next);
  };

  const retain = (registry: AtomRegistry.AtomRegistry, message: T) => {
    write(registry, (current) => {
      const existing = current.find((entry) => entry.messageId === message.messageId);
      if (existing === undefined) return [...current, message];
      if (
        (existing.sequence !== undefined || message.sequence === undefined) &&
        (existing.acknowledgedAtMs !== undefined || message.acknowledgedAtMs === undefined)
      ) {
        return current;
      }
      return current.map((entry) =>
        entry.messageId === message.messageId
          ? {
              ...entry,
              ...message,
              ...(existing.sequence !== undefined
                ? { sequence: existing.sequence }
                : message.sequence !== undefined
                  ? { sequence: message.sequence }
                  : {}),
              ...(existing.acknowledgedAtMs !== undefined
                ? { acknowledgedAtMs: existing.acknowledgedAtMs }
                : message.acknowledgedAtMs !== undefined
                  ? { acknowledgedAtMs: message.acknowledgedAtMs }
                  : {}),
            }
          : entry,
      );
    });
  };

  const acknowledge = (
    registry: AtomRegistry.AtomRegistry,
    messageId: MessageId,
    sequence?: number,
  ) => {
    write(registry, (current) => {
      let changed = false;
      const nowMs = sequence === undefined ? now() : undefined;
      const next = current.map((entry) => {
        if (entry.messageId !== messageId) return entry;
        if (sequence !== undefined) {
          if (entry.sequence === sequence) return entry;
          changed = true;
          return { ...entry, sequence };
        }
        if (entry.sequence !== undefined || entry.acknowledgedAtMs !== undefined) return entry;
        changed = true;
        return { ...entry, acknowledgedAtMs: nowMs };
      });
      return changed ? next : current;
    });
  };

  const pruneForThread = (
    registry: AtomRegistry.AtomRegistry,
    ref: ScopedThreadRef,
    thread: ThreadCatchUpProjection,
  ) => {
    const nowMs = now();
    write(registry, (current) =>
      current.filter(
        (entry) =>
          entry.environmentId !== ref.environmentId ||
          entry.threadId !== ref.threadId ||
          !threadHasCaughtUpTo(entry, thread, nowMs),
      ),
    );
  };

  const pruneFromState = (
    registry: AtomRegistry.AtomRegistry,
    ref: ScopedThreadRef,
    state: EnvironmentThreadState,
  ) => {
    pruneForThread(registry, ref, threadStateCatchUpProjection(state));
  };

  const forget = (registry: AtomRegistry.AtomRegistry, messageId: MessageId) => {
    write(registry, (current) => current.filter((entry) => entry.messageId !== messageId));
  };

  return {
    messagesAtom,
    messagesForThreadAtom: (ref: ScopedThreadRef) => messagesForThreadAtomFamily(threadKey(ref)),
    retain,
    acknowledge,
    pruneForThread,
    pruneFromState,
    forget,
  };
}

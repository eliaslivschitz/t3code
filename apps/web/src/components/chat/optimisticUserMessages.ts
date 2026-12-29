import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import type { EnvironmentShellState } from "@t3tools/client-runtime/state/shell";
import {
  type EnvironmentThreadState,
  SEQUENCE_LESS_ACK_TTL_MS,
  type ThreadCatchUpProjection,
  threadHasCaughtUpTo,
} from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { parseUrl } from "@t3tools/shared/url";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type { SetStateAction } from "react";
import { type ChatMessage, isImageAttachment } from "../../types";
import { collectUserMessageBlobPreviewUrls } from "../ChatView.logic";

export interface OptimisticUserMessageEntry {
  readonly message: ChatMessage;
  /** Commit sequence from startTurn receipt; undefined while RPC is in flight or on older servers. */
  readonly sequence?: number | undefined;
  /** Wall-clock ms when a sequence-less receipt settled; bounds fallback TTL on live threads. */
  readonly acknowledgedAtMs?: number | undefined;
}

/**
 * Messages shown before the thread projection catches up to them. An acknowledged message
 * leaves `entries` in the render the thread catches up, so it never reappears even if the
 * server later drops its row. Its blob previews stay in `handoff` until the server's copies load
 * (see useAttachmentPreviewHandoff).
 */
export interface ThreadOptimisticUserMessages {
  readonly entries: ReadonlyArray<OptimisticUserMessageEntry>;
  /** One slot per image attachment, in order; `null` where the image has no blob preview. */
  readonly handoff: Readonly<Record<string, ReadonlyArray<string | null>>>;
}

export type OptimisticUserMessagesStore = Readonly<Record<string, ThreadOptimisticUserMessages>>;

const EMPTY_THREAD_OPTIMISTIC_USER_MESSAGES: ThreadOptimisticUserMessages = {
  entries: [],
  handoff: {},
};

export const optimisticUserMessagesStoreAtom = Atom.make<OptimisticUserMessagesStore>({}).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-optimistic-user-messages"),
);

export const threadOptimisticUserMessagesAtom = Atom.family((threadKey: string) =>
  Atom.make((get) =>
    readThreadOptimisticUserMessages(get(optimisticUserMessagesStoreAtom), threadKey),
  ).pipe(Atom.withLabel(`web-optimistic-user-messages:${threadKey}`)),
);

const mountedOptimisticThreads = new Map<string, number>();

export const mountedOptimisticThreadsVersionAtom = Atom.make(0).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-optimistic-mounted-threads-version"),
);

export function mountOptimisticThread(threadKey: string): () => void {
  mountedOptimisticThreads.set(threadKey, (mountedOptimisticThreads.get(threadKey) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = (mountedOptimisticThreads.get(threadKey) ?? 1) - 1;
    if (next <= 0) mountedOptimisticThreads.delete(threadKey);
    else mountedOptimisticThreads.set(threadKey, next);
  };
}

function isOptimisticThreadMounted(threadKey: string): boolean {
  return (mountedOptimisticThreads.get(threadKey) ?? 0) > 0;
}

export function readThreadOptimisticUserMessages(
  store: OptimisticUserMessagesStore,
  threadKey: string,
): ThreadOptimisticUserMessages {
  return store[threadKey] ?? EMPTY_THREAD_OPTIMISTIC_USER_MESSAGES;
}

function isEntryCaughtUp(
  entry: OptimisticUserMessageEntry,
  thread: ThreadCatchUpProjection,
  nowMs?: number,
): boolean {
  return threadHasCaughtUpTo(
    {
      messageId: entry.message.id,
      sequence: entry.sequence,
      acknowledgedAtMs: entry.acknowledgedAtMs,
    },
    thread,
    nowMs,
  );
}

function setThreadBucket(
  store: OptimisticUserMessagesStore,
  threadKey: string,
  bucket: ThreadOptimisticUserMessages,
): OptimisticUserMessagesStore {
  const isEmpty = bucket.entries.length === 0 && Object.keys(bucket.handoff).length === 0;
  if (isEmpty) {
    if (!(threadKey in store)) return store;
    const { [threadKey]: _removed, ...rest } = store;
    return rest;
  }
  if (store[threadKey] === bucket) return store;
  return { ...store, [threadKey]: bucket };
}

/**
 * Reconciles one thread's optimistic messages against the thread's catch-up projection.
 * Returns `bucket` unchanged when nothing has caught up.
 */
export function reconcileThreadOptimisticUserMessages(
  bucket: ThreadOptimisticUserMessages,
  thread: ThreadCatchUpProjection,
  options?: { readonly keepHandoff?: boolean; readonly nowMs?: number },
): ThreadOptimisticUserMessages {
  const nowMs = options?.nowMs;
  if (!bucket.entries.some((entry) => isEntryCaughtUp(entry, thread, nowMs))) return bucket;
  const keepHandoff =
    options?.keepHandoff !== false &&
    !(thread.status === "deleted" && thread.deletedConfirmed !== false);
  const entries: OptimisticUserMessageEntry[] = [];
  const handoff: Record<string, ReadonlyArray<string | null>> = keepHandoff
    ? { ...bucket.handoff }
    : {};
  for (const entry of bucket.entries) {
    if (!isEntryCaughtUp(entry, thread, nowMs)) {
      entries.push(entry);
      continue;
    }
    if (!keepHandoff) continue;
    const previewUrls = (entry.message.attachments ?? []).flatMap((attachment) =>
      attachment.type === "image" && isImageAttachment(attachment)
        ? [attachment.previewUrl?.startsWith("blob:") ? attachment.previewUrl : null]
        : [],
    );
    if (previewUrls.some((url) => url !== null)) handoff[entry.message.id] = previewUrls;
  }
  return { entries, handoff };
}

/**
 * Reconciles `threadKey` inside the multi-thread store. Other threads keep their pending
 * optimistic messages across thread switches (A -> B -> A) until each thread catches up.
 */
export function reconcileOptimisticUserMessages(
  store: OptimisticUserMessagesStore,
  threadKey: string,
  thread: ThreadCatchUpProjection,
  options?: { readonly keepHandoff?: boolean; readonly nowMs?: number },
): OptimisticUserMessagesStore {
  const current = store[threadKey];
  if (current === undefined) return store;
  const next = reconcileThreadOptimisticUserMessages(current, thread, options);
  return next === current ? store : setThreadBucket(store, threadKey, next);
}

function removeOptimisticThread(
  store: OptimisticUserMessagesStore,
  threadKey: string,
): OptimisticUserMessagesStore {
  if (!(threadKey in store)) return store;
  const { [threadKey]: _removed, ...rest } = store;
  return rest;
}

/** Applies a send-path update to `threadKey`, even if the view has switched to another thread. */
export function applyOptimisticUserMessagesAction(
  store: OptimisticUserMessagesStore,
  threadKey: string,
  action: SetStateAction<ChatMessage[]>,
): OptimisticUserMessagesStore {
  const current = readThreadOptimisticUserMessages(store, threadKey);
  const currentMessages = current.entries.map((entry) => entry.message);
  const nextMessages = typeof action === "function" ? action(currentMessages) : action;
  const unchanged =
    nextMessages.length === currentMessages.length &&
    nextMessages.every((message, index) => message === currentMessages[index]);
  if (unchanged) return store;
  const existingById = new Map(current.entries.map((entry) => [entry.message.id, entry] as const));
  const nextEntries: OptimisticUserMessageEntry[] = nextMessages.map((message) => {
    const existing = existingById.get(message.id);
    return existing === undefined ? { message } : { ...existing, message };
  });
  return setThreadBucket(store, threadKey, { ...current, entries: nextEntries });
}

/** Stamps a settled startTurn receipt onto an optimistic entry so retirement follows sequence or TTL. */
export function acknowledgeOptimisticUserMessage(
  store: OptimisticUserMessagesStore,
  threadKey: string,
  messageId: MessageId,
  receipt: {
    readonly sequence?: number | undefined;
    readonly acknowledgedAtMs?: number | undefined;
  },
): OptimisticUserMessagesStore {
  const current = store[threadKey];
  if (current === undefined) return store;
  let changed = false;
  const entries = current.entries.map((entry) => {
    if (entry.message.id !== messageId) return entry;
    if (receipt.sequence !== undefined) {
      if (entry.sequence === receipt.sequence) return entry;
      changed = true;
      return { ...entry, sequence: receipt.sequence };
    }
    if (entry.sequence !== undefined || entry.acknowledgedAtMs !== undefined) {
      return entry;
    }
    changed = true;
    return { ...entry, acknowledgedAtMs: receipt.acknowledgedAtMs ?? Date.now() };
  });
  return changed ? setThreadBucket(store, threadKey, { ...current, entries }) : store;
}

export function dropOptimisticHandoff(
  store: OptimisticUserMessagesStore,
  threadKey: string,
  messageId: MessageId,
): OptimisticUserMessagesStore {
  const current = store[threadKey];
  if (current === undefined || !(messageId in current.handoff)) return store;
  const { [messageId]: _released, ...handoff } = current.handoff;
  return setThreadBucket(store, threadKey, { ...current, handoff });
}

export function clearOptimisticHandoffsForThread(
  store: OptimisticUserMessagesStore,
  threadKey: string,
): OptimisticUserMessagesStore {
  const current = store[threadKey];
  if (current === undefined || Object.keys(current.handoff).length === 0) return store;
  return setThreadBucket(store, threadKey, { ...current, handoff: {} });
}

/**
 * Blob previews owned per thread key. Revocation cannot run in a state updater, so handlers
 * revoke here and leaving the thread revokes any blobs no longer held by pending messages.
 */
export interface OptimisticBlobPreviews {
  readonly track: (threadKey: string, message: ChatMessage) => void;
  readonly handOff: (handoff: ThreadOptimisticUserMessages["handoff"]) => void;
  readonly revoke: (threadKey: string, previewUrls: ReadonlyArray<string>) => void;
  readonly release: (threadKey: string, message: ChatMessage) => void;
  readonly revokeThread: (threadKey: string) => void;
  readonly revokeThreadExcept: (
    threadKey: string,
    keptMessages: ReadonlyArray<ChatMessage>,
  ) => void;
}

export function createOptimisticBlobPreviews(): OptimisticBlobPreviews {
  const ownedByThread = new Map<string, Set<string>>();
  const handedOff = new Set<string>();
  const revoke = (threadKey: string, previewUrls: ReadonlyArray<string>) => {
    const owned = ownedByThread.get(threadKey);
    for (const previewUrl of previewUrls) {
      owned?.delete(previewUrl);
      handedOff.delete(previewUrl);
      if (typeof URL !== "undefined") URL.revokeObjectURL(previewUrl);
    }
    if (owned !== undefined && owned.size === 0) ownedByThread.delete(threadKey);
  };
  return {
    track: (threadKey, message) => {
      const previewUrls = collectUserMessageBlobPreviewUrls(message);
      if (previewUrls.length === 0) return;
      const owned = ownedByThread.get(threadKey) ?? new Set<string>();
      for (const previewUrl of previewUrls) owned.add(previewUrl);
      ownedByThread.set(threadKey, owned);
    },
    handOff: (handoff) => {
      for (const previewUrls of Object.values(handoff)) {
        for (const previewUrl of previewUrls) if (previewUrl) handedOff.add(previewUrl);
      }
    },
    revoke,
    release: (threadKey, message) =>
      revoke(
        threadKey,
        collectUserMessageBlobPreviewUrls(message).filter((url) => !handedOff.has(url)),
      ),
    revokeThread: (threadKey) => {
      revoke(threadKey, [...(ownedByThread.get(threadKey) ?? [])]);
      ownedByThread.delete(threadKey);
    },
    revokeThreadExcept: (threadKey, keptMessages) => {
      const owned = ownedByThread.get(threadKey);
      if (owned === undefined || owned.size === 0) return;
      const keptUrls = new Set(keptMessages.flatMap(collectUserMessageBlobPreviewUrls));
      const stale = [...owned].filter((url) => !keptUrls.has(url));
      if (stale.length > 0) revoke(threadKey, stale);
    },
  };
}

export const sharedOptimisticBlobPreviews = createOptimisticBlobPreviews();

function threadStateCatchUpProjection(state: EnvironmentThreadState): ThreadCatchUpProjection {
  const projection = Option.getOrNull(state.data);
  return {
    sequence: state.sequence,
    status: state.status,
    ...(state.deletedConfirmed === undefined ? {} : { deletedConfirmed: state.deletedConfirmed }),
    visibleTurnItems: projection?.visibleTurnItems,
    runs: projection?.runs,
    messages: projection?.messages,
  };
}

/**
 * Reconciles offscreen optimistic messages, revokes their blobs once retired, cleans up removed
 * threads/environments, and expires sequence-less acknowledgments past their live TTL.
 */
export function createOptimisticUserMessagesCleanupAtom<E>(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly shellStateValueAtom: (environmentId: EnvironmentId) => Atom.Atom<EnvironmentShellState>;
  readonly threadStateAtom: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => Atom.Atom<AsyncResult.AsyncResult<EnvironmentThreadState, E>>;
  readonly storeAtom: Atom.Writable<OptimisticUserMessagesStore>;
  readonly mountedVersionAtom?: Atom.Atom<number>;
  readonly blobPreviews: OptimisticBlobPreviews;
  readonly isThreadMounted?: (threadKey: string) => boolean;
  readonly onForgetThread?: (threadKey: string) => void;
  readonly now?: () => number;
}) {
  const isMounted = input.isThreadMounted ?? isOptimisticThreadMounted;
  const now = input.now ?? Date.now;

  const reconcileBucketFromResult = (
    store: OptimisticUserMessagesStore,
    threadKey: string,
    result: AsyncResult.AsyncResult<EnvironmentThreadState, E>,
    mounted: boolean,
    nowMs: number,
  ): OptimisticUserMessagesStore => {
    if (!AsyncResult.isSuccess(result)) return store;
    const state = result.value;
    if (state.status === "deleted" && state.deletedConfirmed !== false) {
      input.blobPreviews.revokeThread(threadKey);
      input.onForgetThread?.(threadKey);
      return removeOptimisticThread(store, threadKey);
    }
    const next = reconcileOptimisticUserMessages(
      store,
      threadKey,
      threadStateCatchUpProjection(state),
      { keepHandoff: mounted, nowMs },
    );
    if (next !== store && !mounted) {
      const kept = readThreadOptimisticUserMessages(next, threadKey).entries.map(
        (entry) => entry.message,
      );
      input.blobPreviews.revokeThreadExcept(threadKey, kept);
    }
    return next;
  };

  return Atom.make((get) => {
    const store = get(input.storeAtom);
    const entries = Object.entries(store);
    if (entries.length === 0) return;

    if (input.mountedVersionAtom !== undefined) {
      get(input.mountedVersionAtom);
    }
    const catalog = get(input.catalogValueAtom);
    const nowMs = now();
    let active = true;
    get.addFinalizer(() => {
      active = false;
    });

    let nextStore = store;
    const offscreenToWatch: Array<{
      readonly threadKey: string;
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
    }> = [];
    let nextTtlDeadlineMs: number | undefined;

    for (const [threadKey, bucket] of entries) {
      const ref = parseScopedThreadKey(threadKey);
      if (ref === null) continue;

      if (catalog.isReady && !catalog.entries.has(ref.environmentId)) {
        nextStore = removeOptimisticThread(nextStore, threadKey);
        input.blobPreviews.revokeThread(threadKey);
        input.onForgetThread?.(threadKey);
        continue;
      }

      const shellState = get(input.shellStateValueAtom(ref.environmentId));
      const shellSnapshot = Option.getOrNull(shellState.snapshot);
      const shellRow =
        shellSnapshot?.threads.find((thread) => thread.id === ref.threadId) ??
        shellSnapshot?.archivedThreads.find((thread) => thread.id === ref.threadId);
      if (shellState.removedAt.has(ref.threadId) || shellRow?.deletedAt != null) {
        nextStore = removeOptimisticThread(nextStore, threadKey);
        input.blobPreviews.revokeThread(threadKey);
        input.onForgetThread?.(threadKey);
        continue;
      }

      const mounted = isMounted(threadKey);
      if (bucket.entries.length === 0) {
        if (!mounted) {
          nextStore = clearOptimisticHandoffsForThread(nextStore, threadKey);
          input.blobPreviews.revokeThread(threadKey);
        }
        continue;
      }

      const hasServerPresence =
        shellRow !== undefined ||
        bucket.entries.some(
          (entry) => entry.sequence !== undefined || entry.acknowledgedAtMs !== undefined,
        );
      if (!hasServerPresence) continue;

      const detailAtom = input.threadStateAtom(ref.environmentId, ref.threadId);
      if (!mounted) {
        get.mount(detailAtom);
      }
      nextStore = reconcileBucketFromResult(
        nextStore,
        threadKey,
        get.once(detailAtom),
        mounted,
        nowMs,
      );
      const remaining = readThreadOptimisticUserMessages(nextStore, threadKey);
      if (remaining.entries.length === 0) continue;

      if (!mounted) {
        offscreenToWatch.push({
          threadKey,
          environmentId: ref.environmentId,
          threadId: ref.threadId,
        });
      }
      for (const entry of remaining.entries) {
        if (entry.sequence === undefined && entry.acknowledgedAtMs !== undefined) {
          const deadline = entry.acknowledgedAtMs + SEQUENCE_LESS_ACK_TTL_MS;
          nextTtlDeadlineMs =
            nextTtlDeadlineMs === undefined ? deadline : Math.min(nextTtlDeadlineMs, deadline);
        }
      }
    }

    if (nextStore !== store) {
      get.set(input.storeAtom, nextStore);
      return;
    }

    for (const target of offscreenToWatch) {
      const detailAtom = input.threadStateAtom(target.environmentId, target.threadId);
      get.subscribe(detailAtom, (result) => {
        if (!active) return;
        const currentStore = get.once(input.storeAtom);
        if (!(target.threadKey in currentStore)) return;
        const updated = reconcileBucketFromResult(
          currentStore,
          target.threadKey,
          result,
          isMounted(target.threadKey),
          now(),
        );
        if (updated !== currentStore) {
          get.set(input.storeAtom, updated);
        }
      });
    }

    if (nextTtlDeadlineMs !== undefined) {
      const delayMs = Math.max(0, nextTtlDeadlineMs - nowMs);
      const timer = setTimeout(() => {
        if (active) get.refreshSelf();
      }, delayMs);
      get.addFinalizer(() => clearTimeout(timer));
    }
  }).pipe(Atom.withLabel("web-optimistic-user-messages-cleanup"));
}

// Server asset URLs carry a signed token, so the error keeps only where the image was loaded from.
class ImagePreloadError extends Schema.TaggedError<ImagePreloadError>()("ImagePreloadError", {
  protocol: Schema.String,
  host: Schema.String,
}) {
  static fromUrl(url: string) {
    const parsed = parseUrl(url, globalThis.location?.href);
    return new ImagePreloadError({ protocol: parsed?.protocol ?? "", host: parsed?.host ?? "" });
  }
}

const preloadImage = Effect.fn("optimisticUserMessages.preloadImage")(function* (url: string) {
  yield* Effect.callback<void, ImagePreloadError>((resume) => {
    const image = new Image();
    image.addEventListener("load", () => resume(Effect.void), { once: true });
    image.addEventListener("error", () => resume(Effect.fail(ImagePreloadError.fromUrl(url))), {
      once: true,
    });
    image.src = url;
    return Effect.sync(() => {
      image.src = "";
    });
  });
});

/**
 * Loads one handoff's server previews, keyed by `[serverUrls, blobUrls]`. Once they have all
 * loaded the blobs are no longer shown, so they are revoked here, once per load. A failed load
 * keeps the handoff, and its blobs, until the thread is left.
 */
const handoffPreloadAtom = Atom.family((key: string) => {
  const [serverUrls, blobUrls] = JSON.parse(key) as [string[], string[]];
  return Atom.make(
    typeof Image === "undefined"
      ? Effect.never
      : Effect.forEach(serverUrls, preloadImage, { concurrency: "unbounded", discard: true }).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              for (const blobUrl of blobUrls) URL.revokeObjectURL(blobUrl);
            }),
          ),
        ),
  );
});

/**
 * The message ids, among `[messageId, serverUrls, blobUrls]` entries, whose server previews have
 * loaded. Each handoff preloads in its own atom, so a change to the set does not restart the rest.
 */
export const loadedHandoffMessageIdsAtom = Atom.family((key: string) => {
  const preloads = JSON.parse(key) as Array<[MessageId, string[], string[]]>;
  return Atom.make((get) =>
    preloads.flatMap(([messageId, serverUrls, blobUrls]) =>
      AsyncResult.isSuccess(get(handoffPreloadAtom(JSON.stringify([serverUrls, blobUrls]))))
        ? [messageId]
        : [],
    ),
  );
});

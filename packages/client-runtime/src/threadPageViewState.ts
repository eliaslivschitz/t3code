// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- Runs in the client beside the page, outside an Effect runtime.
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  readThreadPageStoredView,
  threadPageViewRestoreMessage,
  type ThreadPageStoredView,
  type ThreadPageViewMessage,
  type ThreadPageViewSnapshot,
} from "@t3tools/shared/threadPage";

import { scopedThreadKey } from "./environment/scoped.ts";

/** How many threads a device remembers the view of. */
export const MAX_THREAD_PAGE_VIEWS = 200;
const WRITE_PAUSE_MS = 300;

/** Where a device keeps the views. It may fail or forget: then a page opens at its top. */
export interface ThreadPageViewStorage {
  readonly load: (ref: ScopedThreadRef) => string | null | Promise<string | null>;
  readonly save: (ref: ScopedThreadRef, payload: string) => void;
}

/** One place that shows a thread's page, through every time it loads there. */
export interface ThreadPageViewSession {
  /** `reply` posts into the page. A page that is still waiting for the storage gets it later. */
  readonly receive: (
    message: ThreadPageViewMessage,
    reply: (message: ReturnType<typeof threadPageViewRestoreMessage>) => void,
  ) => void;
}

const isPersisted = ({ key }: { readonly key: string }) => key.startsWith("p:");

/**
 * What still holds for the page file on screen. In a rewritten one a position or an id may name
 * something else, so there only what its author marked as lasting comes back beside the scroll. A
 * file without a revision may be any file.
 */
export function threadPageViewFor(
  view: ThreadPageStoredView,
  fileRevision: string | undefined,
): ThreadPageViewSnapshot {
  const { snapshot } = view;
  const { scroll, page } = snapshot;
  if (fileRevision === undefined || view.fileRevision === undefined) {
    return { scroll, containers: [], details: [], controls: [] };
  }
  if (view.fileRevision === fileRevision) return snapshot;
  return {
    scroll,
    containers: snapshot.containers.filter(isPersisted),
    details: snapshot.details.filter(isPersisted),
    controls: snapshot.controls.filter(isPersisted),
    // The page compares the version with its own.
    ...(page?.version === undefined ? {} : { page }),
  };
}

export interface ThreadPageViewStore {
  readonly open: (ref: ScopedThreadRef, fileRevision: string | undefined) => ThreadPageViewSession;
  /** Writes what is waiting, for when the app may stop running. */
  readonly flush: () => void;
  /** The thread is deleted: also what a page still on screen says of it is dropped. */
  readonly remove: (ref: ScopedThreadRef) => void;
  /** As `remove`, for an environment, or for all of them. The storage is the caller's to clear. */
  readonly clear: (environmentId?: EnvironmentId) => void;
}

/** Keeps where the reader left each thread page, on this device only. */
export function createThreadPageViewStore(storage: ThreadPageViewStorage): ThreadPageViewStore {
  /** Least recently used first. */
  const views = new Map<string, ThreadPageStoredView>();
  const unwritten = new Map<string, ScopedThreadRef>();
  /** When a thread, an environment or everything was removed, on a clock of its own. */
  const removals = new Map<string, number>();
  let clock = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const remember = (key: string, view: ThreadPageStoredView) => {
    views.delete(key);
    views.set(key, view);
    for (const oldest of views.keys()) {
      if (views.size <= MAX_THREAD_PAGE_VIEWS) break;
      write(oldest);
      views.delete(oldest);
    }
  };

  const write = (key: string) => {
    const ref = unwritten.get(key);
    const view = views.get(key);
    unwritten.delete(key);
    if (ref !== undefined && view !== undefined) storage.save(ref, JSON.stringify(view));
  };

  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    for (const key of unwritten.keys()) write(key);
  };

  const open = (ref: ScopedThreadRef, fileRevision: string | undefined): ThreadPageViewSession => {
    const key = scopedThreadKey(ref);
    const openedAt = (clock += 1);
    const isRemoved = () =>
      [key, ref.environmentId, ""].some((name) => (removals.get(name) ?? 0) > openedAt);
    let load: string | null = null;
    let seq = 0;

    const held = () => {
      const view = isRemoved() ? undefined : views.get(key);
      if (view !== undefined) remember(key, view);
      return view === undefined ? null : threadPageViewFor(view, fileRevision);
    };
    const accept = (payload: string | null) => {
      // The reader may have moved on while the storage was read, and that is newer.
      if (payload === null || views.has(key) || isRemoved()) return;
      const view = readThreadPageStoredView(payload);
      if (view !== null) remember(key, view);
    };

    return {
      receive: (message, reply) => {
        if (message.type === "save") {
          if (message.load !== load || message.seq <= seq || isRemoved()) return;
          seq = message.seq;
          remember(key, {
            version: 1,
            ...(fileRevision === undefined ? {} : { fileRevision }),
            savedAt: Date.now(),
            snapshot: message.snapshot,
          });
          unwritten.set(key, ref);
          if (message.final) write(key);
          else timer ??= setTimeout(flush, WRITE_PAUSE_MS);
          return;
        }
        // A page asks again until it is answered; only another load starts counting anew.
        if (message.load !== load) seq = 0;
        load = message.load;
        const answer = () => {
          if (load === message.load) reply(threadPageViewRestoreMessage(message.load, held()));
        };
        if (views.has(key)) {
          answer();
          return;
        }
        const stored = storage.load(ref);
        if (typeof stored === "object" && stored !== null) {
          void stored.then(accept, () => undefined).then(answer);
          return;
        }
        accept(stored);
        answer();
      },
    };
  };

  return {
    open,
    flush,
    remove: (ref) => {
      const key = scopedThreadKey(ref);
      removals.set(key, (clock += 1));
      views.delete(key);
      unwritten.delete(key);
    },
    clear: (environmentId) => {
      removals.set(environmentId ?? "", (clock += 1));
      const prefix = environmentId === undefined ? "" : `${environmentId}:`;
      for (const key of views.keys()) {
        if (!key.startsWith(prefix)) continue;
        views.delete(key);
        unwritten.delete(key);
      }
    },
  };
}

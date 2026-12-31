// oxlint-disable effecttsgo/global-timers -- Pure scheduler used outside an Effect runtime.
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ProjectScript } from "@t3tools/contracts/project";
import type { ThreadPageState } from "@t3tools/contracts/threadPage";

import { scopedThreadKey } from "./environment/scoped.ts";
import { threadPageRetryDelayMs } from "./state/threadSnapshotHttp.ts";

export const MAX_THREAD_PAGE_CACHE_BYTES = 25 * 1024 * 1024;
const MAX_THREAD_PAGE_CACHE_TOTAL_BYTES = 200 * 1024 * 1024;
const MAX_THREAD_PAGE_CACHE_ENTRIES = 500;

const DEFAULT_CONCURRENCY = 2;
const DEFAULT_WORKING_INTERVAL_MS = 15_000;

export interface ThreadPageCacheMeta {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly fileRevision: string;
  readonly threadStamp: string;
  readonly sizeBytes: number;
  readonly missing: boolean;
  readonly scripts: ReadonlyArray<ProjectScript>;
  readonly state?: ThreadPageState | undefined;
  readonly checkedAt: number;
  readonly updatedAt: number;
}

export interface ThreadPageCacheEntry {
  readonly meta: ThreadPageCacheMeta;
  /** Full HTML document; `null` when `meta.missing` is true or the file could not be read. */
  readonly html: string | null;
}

export interface ThreadPageSyncThread {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly updatedAtMs: number;
  readonly status: string;
  readonly latestRunId: string | null;
  readonly latestRunCompletedAt: string | null;
  readonly pendingBackgroundTasks: number;
  readonly runningSubagentCount: number;
  readonly hasPendingRequest: boolean;
  readonly opensOnPage: boolean;
  readonly archived: boolean;
  readonly deleted: boolean;
}

export type ThreadPageSyncOutcome = "synced" | "unchanged" | "missing" | "retry";

export function threadPageSyncStamp(
  thread: Pick<
    ThreadPageSyncThread,
    | "latestRunId"
    | "latestRunCompletedAt"
    | "status"
    | "pendingBackgroundTasks"
    | "runningSubagentCount"
    | "hasPendingRequest"
    | "updatedAtMs"
  >,
): string {
  return [
    thread.latestRunId ?? "",
    thread.latestRunCompletedAt ?? "",
    thread.status,
    thread.pendingBackgroundTasks,
    thread.runningSubagentCount,
    thread.hasPendingRequest,
    thread.updatedAtMs,
  ].join(":");
}

const withoutChangeTime = (stamp: string) => stamp.slice(0, stamp.lastIndexOf(":"));

/**
 * Whether the thread's work moved between two stamps. What the reader and the agent say about a
 * page moves it too, so only then can the page's state differ while its file is the same.
 */
export const threadPageWorkMoved = (before: string, after: string) =>
  withoutChangeTime(before) !== withoutChangeTime(after);

function isThreadPageSyncWorking(
  thread: Pick<ThreadPageSyncThread, "status" | "pendingBackgroundTasks" | "runningSubagentCount">,
): boolean {
  return (
    thread.status === "preparing" ||
    thread.status === "starting" ||
    thread.status === "running" ||
    thread.status === "waiting" ||
    thread.pendingBackgroundTasks > 0 ||
    thread.runningSubagentCount > 0
  );
}

/** Deterministic ASCII filename stem safe on Android, iOS, macOS, Linux, and Windows. */
export function threadPageCacheFileStem(value: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + ((i + 1) << 1);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const part2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `${part1}${part2}-${value.length.toString(16)}`;
}

/** Picks oldest cached thread pages to drop once count or total size exceeds budget. */
export function selectEvictedThreadPages(
  entries: ReadonlyArray<
    Pick<ThreadPageCacheMeta, "environmentId" | "threadId" | "sizeBytes" | "checkedAt" | "missing">
  >,
  limits?: { readonly maxEntries?: number; readonly maxTotalBytes?: number },
): ReadonlyArray<ScopedThreadRef> {
  const maxEntries = limits?.maxEntries ?? MAX_THREAD_PAGE_CACHE_ENTRIES;
  const maxTotalBytes = limits?.maxTotalBytes ?? MAX_THREAD_PAGE_CACHE_TOTAL_BYTES;
  const sorted = [...entries].sort((left, right) => right.checkedAt - left.checkedAt);
  const evicted: ScopedThreadRef[] = [];
  let kept = 0;
  let totalBytes = 0;
  let budgetExhausted = false;
  for (const entry of sorted) {
    const size = entry.missing ? 0 : Math.max(0, entry.sizeBytes);
    const overCount = kept >= maxEntries;
    const overBytes = !entry.missing && totalBytes + size > maxTotalBytes && kept > 0;
    if (budgetExhausted || overCount || overBytes) {
      if (overCount || overBytes) budgetExhausted = true;
      evicted.push({ environmentId: entry.environmentId, threadId: entry.threadId });
      continue;
    }
    kept += 1;
    totalBytes += size;
  }
  return evicted;
}

interface SyncJob {
  readonly key: string;
  readonly ref: ScopedThreadRef;
  stamp: string;
  updatedAtMs: number;
  working: boolean;
  priority: boolean;
  requested: boolean;
  force: boolean;
  checkedStamp: string | null;
  checkedAt: number;
  inFlight: boolean;
  retryFailures: number;
  retryAt: number;
  /** Re-run right after the current attempt finishes if new news or a force request arrived. */
  dirty: boolean;
}

export interface ThreadPageSyncSchedulerOptions {
  readonly syncOne: (
    ref: ScopedThreadRef,
    stamp: string,
    options: { readonly force: boolean },
  ) => Promise<ThreadPageSyncOutcome>;
  readonly onDeleted?: (ref: ScopedThreadRef) => void;
  readonly concurrency?: number;
  readonly workingIntervalMs?: number;
  readonly now?: () => number;
  readonly schedule?: (fn: () => void, delayMs: number) => () => void;
}

export interface ThreadPageSyncScheduler {
  readonly setThreads: (
    environmentId: EnvironmentId,
    threads: ReadonlyArray<ThreadPageSyncThread>,
    options: { readonly live: boolean },
  ) => void;
  readonly setPaused: (paused: boolean) => void;
  readonly setInitialStamp: (ref: ScopedThreadRef, stamp: string) => void;
  readonly request: (
    ref: ScopedThreadRef,
    options?: { readonly force?: boolean; readonly stamp?: string },
  ) => void;
  readonly removeEnvironment: (environmentId: EnvironmentId) => void;
  readonly clear: () => void;
  readonly dispose: () => void;
}

function compareJobs(left: SyncJob, right: SyncJob): number {
  if (left.requested !== right.requested) return left.requested ? -1 : 1;
  if (left.priority !== right.priority) return left.priority ? -1 : 1;
  if (left.working !== right.working) return left.working ? -1 : 1;
  return right.updatedAtMs - left.updatedAtMs;
}

/**
 * Coordinates background and on-demand syncing of thread pages across environments.
 * Checks each thread when its run/status changes, periodically while working, on reconnect,
 * and immediately when opened.
 */
export function createThreadPageSyncScheduler(
  options: ThreadPageSyncSchedulerOptions,
): ThreadPageSyncScheduler {
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  const workingIntervalMs = options.workingIntervalMs ?? DEFAULT_WORKING_INTERVAL_MS;
  const now = options.now ?? Date.now;
  const schedule =
    options.schedule ??
    ((fn: () => void, delayMs: number) => {
      const id = setTimeout(fn, delayMs);
      return () => clearTimeout(id);
    });

  const jobs = new Map<string, SyncJob>();
  const envLive = new Map<EnvironmentId, boolean>();
  const initialStamps = new Map<string, string>();
  let paused = false;
  let disposed = false;
  let inFlightCount = 0;
  let cancelWake: (() => void) | null = null;
  let scheduledAt = Infinity;

  const clearTimer = () => {
    if (cancelWake !== null) {
      cancelWake();
      cancelWake = null;
    }
    scheduledAt = Infinity;
  };

  const ensureTimer = (targetTime: number) => {
    if (disposed || !Number.isFinite(targetTime)) {
      clearTimer();
      return;
    }
    if (cancelWake !== null && scheduledAt <= targetTime) return;
    clearTimer();
    scheduledAt = targetTime;
    const delay = Math.max(0, targetTime - now());
    cancelWake = schedule(() => {
      cancelWake = null;
      scheduledAt = Infinity;
      pump();
    }, delay);
  };

  const isJobDue = (job: SyncJob): number => {
    if (job.inFlight) return Infinity;
    if (job.force || job.checkedStamp !== job.stamp) return job.retryAt;
    if (job.working) return Math.max(job.retryAt, job.checkedAt + workingIntervalMs);
    return Infinity;
  };

  const startJob = (job: SyncJob) => {
    const attemptForce = job.force;
    const attemptStamp = job.stamp;
    job.inFlight = true;
    job.force = false;
    job.dirty = false;
    inFlightCount += 1;

    void options
      .syncOne(job.ref, attemptStamp, { force: attemptForce })
      .catch((): ThreadPageSyncOutcome => "retry")
      .then((outcome) => {
        if (disposed) return;
        const currentTime = now();
        job.inFlight = false;
        inFlightCount -= 1;
        if (outcome === "retry") {
          job.retryAt = currentTime + threadPageRetryDelayMs(job.retryFailures);
          job.retryFailures += 1;
          if (attemptForce && !job.dirty) job.force = true;
        } else {
          job.retryFailures = 0;
          job.retryAt = 0;
          job.checkedAt = currentTime;
          job.checkedStamp = attemptStamp;
          if (job.dirty) job.retryAt = 0;
        }
        job.requested = job.force || job.dirty;
        pump();
      });
  };

  const pump = () => {
    if (disposed) return;
    if (paused) {
      clearTimer();
      return;
    }
    const currentTime = now();
    while (inFlightCount < concurrency) {
      let next: SyncJob | undefined;
      let earliestWake = Infinity;
      for (const job of jobs.values()) {
        if (job.inFlight) continue;
        // Skip environments that aren't live unless explicitly requested by an open page.
        if (!job.requested && envLive.get(job.ref.environmentId) !== true) continue;
        const due = isJobDue(job);
        if (due > currentTime) {
          earliestWake = Math.min(earliestWake, due);
        } else if (next === undefined || compareJobs(job, next) < 0) {
          next = job;
        }
      }
      if (next === undefined) {
        ensureTimer(earliestWake);
        return;
      }
      startJob(next);
    }
  };

  return {
    setThreads(environmentId, threads, { live }) {
      if (disposed) return;
      const reconnected = live && envLive.get(environmentId) !== true;
      envLive.set(environmentId, live);
      for (const thread of threads) {
        const ref: ScopedThreadRef = { environmentId, threadId: thread.threadId };
        const key = scopedThreadKey(ref);
        if (thread.deleted) {
          jobs.delete(key);
          initialStamps.delete(key);
          options.onDeleted?.(ref);
          continue;
        }
        if (thread.archived) {
          const existing = jobs.get(key);
          if (existing && !existing.requested && !existing.inFlight) jobs.delete(key);
          continue;
        }
        const stamp = threadPageSyncStamp(thread);
        const working = isThreadPageSyncWorking(thread);
        const priority = thread.opensOnPage || thread.hasPendingRequest;
        const existing = jobs.get(key);
        if (existing === undefined) {
          jobs.set(key, {
            key,
            ref,
            stamp,
            updatedAtMs: thread.updatedAtMs,
            working,
            priority,
            requested: false,
            force: false,
            checkedStamp: reconnected ? null : (initialStamps.get(key) ?? null),
            checkedAt: 0,
            inFlight: false,
            retryFailures: 0,
            retryAt: 0,
            dirty: false,
          });
          continue;
        }
        const stampChanged = existing.stamp !== stamp;
        existing.stamp = stamp;
        existing.updatedAtMs = thread.updatedAtMs;
        existing.working = working;
        existing.priority = priority;
        if (reconnected) {
          existing.retryFailures = 0;
          existing.retryAt = 0;
          existing.checkedStamp = null;
        } else if (stampChanged) {
          existing.retryFailures = 0;
          existing.retryAt = 0;
          if (existing.inFlight) existing.dirty = true;
        }
      }
      pump();
    },

    setPaused(nextPaused) {
      if (paused === nextPaused) return;
      paused = nextPaused;
      pump();
    },

    setInitialStamp(ref, stamp) {
      const key = scopedThreadKey(ref);
      initialStamps.set(key, stamp);
      const job = jobs.get(key);
      if (job !== undefined && job.checkedStamp === null) {
        job.checkedStamp = stamp;
      }
    },

    request(ref, requestOptions) {
      if (disposed) return;
      const key = scopedThreadKey(ref);
      const force = requestOptions?.force ?? false;
      const existing = jobs.get(key);
      if (existing === undefined) {
        jobs.set(key, {
          key,
          ref,
          stamp: requestOptions?.stamp ?? initialStamps.get(key) ?? "",
          updatedAtMs: now(),
          working: false,
          priority: true,
          requested: true,
          force,
          checkedStamp: force ? null : (initialStamps.get(key) ?? null),
          checkedAt: 0,
          inFlight: false,
          retryFailures: 0,
          retryAt: 0,
          dirty: false,
        });
      } else {
        existing.requested = true;
        existing.retryFailures = 0;
        existing.retryAt = 0;
        if (requestOptions?.stamp !== undefined) existing.stamp = requestOptions.stamp;
        if (force) {
          existing.force = true;
          if (existing.inFlight) existing.dirty = true;
        }
      }
      pump();
    },

    removeEnvironment(environmentId) {
      envLive.delete(environmentId);
      for (const [key, job] of jobs) {
        if (job.ref.environmentId === environmentId) jobs.delete(key);
      }
      pump();
    },

    clear() {
      jobs.clear();
      initialStamps.clear();
      clearTimer();
    },

    dispose() {
      disposed = true;
      jobs.clear();
      envLive.clear();
      initialStamps.clear();
      clearTimer();
    },
  };
}

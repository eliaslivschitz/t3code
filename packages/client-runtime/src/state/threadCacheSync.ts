import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { safeErrorLogAttributes } from "../errors/safeLog.ts";
import type { EnvironmentShellState } from "./shell.ts";
import { shellThreadHasActiveRun } from "./threadKeepAlive.ts";
import { threadPageRetryDelayMs } from "./threadSnapshotHttp.ts";
import { awaitsReader } from "./threadState.ts";

interface Target {
  readonly thread: OrchestrationV2ThreadShell;
  readonly knownSequence: number | undefined;
}

interface Job {
  /** The thread's newest row; a changed row is a new target. */
  target: Target;
  synced: { readonly target: Target; readonly at: number } | undefined;
  syncing: boolean;
  /** Replaced when there is news worth a prompt try, so a try from before cannot delay that one. */
  retry: { failures: number; at: number };
}

const CONCURRENT_SYNCS = 2;
const IDLE_THREAD_INTERVAL_MS = 5_000;
// The server reads the whole page for each refresh, and other clients wait while it does. Opening
// a working thread catches it up, so a longer wait only ages what it shows offline.
const WORKING_THREAD_INTERVAL_MS = 60_000;

const newlyAwaitsReader = (before: OrchestrationV2ThreadShell, after: OrchestrationV2ThreadShell) =>
  awaitsReader(after) &&
  (before.latestRunId !== after.latestRunId ||
    before.status !== after.status ||
    before.pendingRuntimeRequest?.id !== after.pendingRuntimeRequest?.id);

function dueAt({ target, synced, retry }: Job): number {
  if (synced === undefined || newlyAwaitsReader(synced.target.thread, target.thread)) {
    return retry.at;
  }
  const interval = shellThreadHasActiveRun(target.thread)
    ? WORKING_THREAD_INTERVAL_MS
    : IDLE_THREAD_INTERVAL_MS;
  return Math.max(retry.at, synced.at + interval);
}

function comesBefore(left: OrchestrationV2ThreadShell, right: OrchestrationV2ThreadShell): boolean {
  const leftAwaits = awaitsReader(left);
  return leftAwaits === awaitsReader(right)
    ? DateTime.toEpochMillis(left.updatedAt) > DateTime.toEpochMillis(right.updatedAt)
    : leftAwaits;
}

/**
 * Runs `refresh` for every listed thread whose row changed since it last succeeded. Threads that
 * await the reader go first, and working ones always leave them a place.
 */
export const syncThreadCache = Effect.fn("syncThreadCache")(function* (
  shells: Stream.Stream<EnvironmentShellState>,
  refresh: (target: Target, failures: number) => Effect.Effect<boolean>,
) {
  const jobs = new Map<ThreadId, Job>();
  const wake = yield* Queue.sliding<void>(1);
  let live = false;
  let paused = true;
  let syncing = 0;

  const reconcile = (state: EnvironmentShellState) => {
    const reconnected = state.status === "live" && !live;
    live = state.status === "live";
    // Until the server answers, the rows are this device's own and can be older than its copies.
    paused = state.generation === 0 || !(live || state.status === "synchronizing");
    const listed = new Set<ThreadId>();
    for (const thread of Option.getOrUndefined(state.snapshot)?.threads ?? []) {
      if (thread.deletedAt !== null) continue;
      listed.add(thread.id);
      const knownSequence = state.threadSequences?.get(thread.id);
      const job = jobs.get(thread.id);
      if (job === undefined) {
        jobs.set(thread.id, {
          target: { thread, knownSequence },
          synced: undefined,
          syncing: false,
          retry: { failures: 0, at: 0 },
        });
        continue;
      }
      if (reconnected || newlyAwaitsReader(job.target.thread, thread)) {
        job.retry = { failures: 0, at: 0 };
      }
      if (job.target.thread !== thread || job.target.knownSequence !== knownSequence) {
        job.target = { thread, knownSequence };
      }
    }
    for (const id of jobs.keys()) if (!listed.has(id)) jobs.delete(id);
  };
  yield* shells.pipe(
    Stream.runForEach((state) =>
      Effect.suspend(() => {
        reconcile(state);
        return Queue.offer(wake, undefined);
      }),
    ),
    Effect.forkScoped,
  );

  const sync = Effect.fnUntraced(function* (job: Job) {
    const { target, retry } = job;
    const done = yield* refresh(target, retry.failures).pipe(
      Effect.catchDefect((defect) =>
        Effect.logWarning("Could not refresh a thread's saved copy.").pipe(
          Effect.annotateLogs({ threadId: target.thread.id, ...safeErrorLogAttributes(defect) }),
          Effect.as(false),
        ),
      ),
    );
    const now = yield* Clock.currentTimeMillis;
    if (done) {
      job.synced = { target, at: now };
      job.retry = { failures: 0, at: 0 };
    } else {
      retry.at = now + threadPageRetryDelayMs(retry.failures);
      retry.failures += 1;
    }
    job.syncing = false;
    syncing -= 1;
    yield* Queue.offer(wake, undefined);
  });

  while (true) {
    const now = yield* Clock.currentTimeMillis;
    let next: Job | undefined;
    let wakeAt = Infinity;
    if (!paused && syncing < CONCURRENT_SYNCS) {
      for (const job of jobs.values()) {
        if (job.syncing || job.synced?.target === job.target) continue;
        // A busy server can take a minute per page, and a finished thread must not wait that out.
        if (syncing > 0 && !awaitsReader(job.target.thread)) continue;
        const due = dueAt(job);
        if (due > now) wakeAt = Math.min(wakeAt, due);
        else if (next === undefined || comesBefore(job.target.thread, next.target.thread)) {
          next = job;
        }
      }
    }
    if (next !== undefined) {
      next.syncing = true;
      syncing += 1;
      yield* Effect.forkScoped(sync(next));
      continue;
    }
    const woken = Queue.take(wake);
    yield* Number.isFinite(wakeAt) ? Effect.timeoutOption(woken, wakeAt - now) : woken;
  }
});

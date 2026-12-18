import type { OrchestrationV2ThreadShell, ThreadId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import type { EnvironmentShellState } from "./shell.ts";
import { shellThreadHasActiveRun } from "./threadKeepAlive.ts";

interface Target {
  readonly thread: OrchestrationV2ThreadShell;
  readonly knownSequence: number | undefined;
}

// Only the newest shell matters. Keep one job per row, even when a streaming
// thread changes faster than the phone can fetch and encode a snapshot.
export const syncThreadCache = Effect.fn("syncThreadCache")(function* (
  shells: Stream.Stream<EnvironmentShellState>,
  refresh: (target: Target) => Effect.Effect<boolean>,
) {
  const changes = yield* Queue.sliding<EnvironmentShellState>(1);
  yield* shells.pipe(
    Stream.runForEach((state) => Queue.offer(changes, state)),
    Effect.forkScoped,
  );
  let rows = new Map<ThreadId, Target>();
  const changed = new Set<ThreadId>();
  const initial = new Set<ThreadId>();
  const after = new Map<ThreadId, number>();
  const reconcile = (state: EnvironmentShellState) => {
    if (state.status !== "live" || Option.isNone(state.snapshot)) {
      rows.clear();
      changed.clear();
      initial.clear();
      after.clear();
      return;
    }
    const next = new Map<ThreadId, Target>();
    const added: OrchestrationV2ThreadShell[] = [];
    for (const thread of state.snapshot.value.threads) {
      if (thread.deletedAt !== null) continue;
      const knownSequence = state.threadSequences?.get(thread.id);
      const previous = rows.get(thread.id);
      next.set(thread.id, { thread, knownSequence });
      if (previous === undefined && rows.size === 0) {
        added.push(thread);
      } else if (previous?.thread !== thread || previous.knownSequence !== knownSequence) {
        initial.delete(thread.id);
        changed.add(thread.id);
        if (!shellThreadHasActiveRun(thread)) after.delete(thread.id);
      }
    }
    for (const id of rows.keys()) {
      if (next.has(id)) continue;
      changed.delete(id);
      initial.delete(id);
      after.delete(id);
    }
    added.sort((a, b) => DateTime.toEpochMillis(b.updatedAt) - DateTime.toEpochMillis(a.updatedAt));
    for (const thread of added) initial.add(thread.id);
    rows = next;
  };

  while (true) {
    const update = yield* Queue.poll(changes);
    if (Option.isSome(update)) reconcile(update.value);
    const now = yield* Clock.currentTimeMillis;
    let wake = Infinity;
    const batch: Target[] = [];
    for (const jobs of [changed, initial]) {
      for (const id of jobs) {
        if (batch.length === 2) break;
        const due = after.get(id) ?? 0;
        if (due > now) {
          wake = Math.min(wake, due);
          continue;
        }
        jobs.delete(id);
        batch.push(rows.get(id)!);
      }
    }
    if (batch.length === 0) {
      const state = Number.isFinite(wake)
        ? yield* Queue.take(changes).pipe(Effect.timeoutOption(wake - now))
        : Option.some(yield* Queue.take(changes));
      if (Option.isSome(state)) reconcile(state.value);
      continue;
    }
    yield* Effect.forEach(
      batch,
      (target) =>
        Effect.gen(function* () {
          const ok = yield* refresh(target);
          const id = target.thread.id;
          if (!ok) {
            changed.add(id);
            after.set(id, (yield* Clock.currentTimeMillis) + 30_000);
          } else if (shellThreadHasActiveRun(target.thread)) {
            after.set(id, now + 5_000);
          } else {
            after.delete(id);
          }
        }),
      { concurrency: 2, discard: true },
    );
  }
});

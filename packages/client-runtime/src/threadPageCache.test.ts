import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  createThreadPageSyncScheduler,
  selectEvictedThreadPages,
  threadPageCacheFileStem,
  threadPageSyncStamp,
  type ThreadPageSyncOutcome,
  type ThreadPageSyncThread,
} from "./threadPageCache.ts";

const env = EnvironmentId.make("env-1");

function thread(id: string, overrides: Partial<ThreadPageSyncThread> = {}): ThreadPageSyncThread {
  return {
    environmentId: env,
    threadId: ThreadId.make(id),
    updatedAtMs: 1_000,
    status: "completed",
    latestRunId: "run-1",
    latestRunCompletedAt: "2026-12-25T00:00:00.000Z",
    pendingBackgroundTasks: 0,
    runningSubagentCount: 0,
    hasPendingRequest: false,
    opensOnPage: false,
    archived: false,
    deleted: false,
    ...overrides,
  };
}

const flush = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

describe("threadPageCache", () => {
  it("produces safe deterministic file stems for special ids", () => {
    const a = threadPageCacheFileStem("mcp:launch:abc/def?1=2");
    const b = threadPageCacheFileStem("mcp:launch:abc/def?1=2");
    const c = threadPageCacheFileStem("mcp:launch:abc/def?1=3");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^[a-f0-9]+-[a-f0-9]+$/);
  });

  it("evicts oldest pages when count or total bytes exceed budget", () => {
    const evicted = selectEvictedThreadPages(
      [
        {
          environmentId: env,
          threadId: ThreadId.make("t1"),
          sizeBytes: 60,
          checkedAt: 30,
          missing: false,
        },
        {
          environmentId: env,
          threadId: ThreadId.make("t2"),
          sizeBytes: 60,
          checkedAt: 20,
          missing: false,
        },
        {
          environmentId: env,
          threadId: ThreadId.make("t3"),
          sizeBytes: 10,
          checkedAt: 10,
          missing: false,
        },
      ],
      { maxEntries: 5, maxTotalBytes: 100 },
    );
    expect(evicted.map((ref) => ref.threadId)).toEqual(["t2", "t3"]);
  });

  it("prioritizes requested and opensOnPage threads and skips unchanged idle threads", async () => {
    const calls: Array<{ id: string; force: boolean }> = [];
    const scheduler = createThreadPageSyncScheduler({
      concurrency: 1,
      syncOne: async (ref, _stamp, { force }): Promise<ThreadPageSyncOutcome> => {
        calls.push({ id: ref.threadId, force });
        return "synced";
      },
    });
    const oldIdle = thread("old-idle", { updatedAtMs: 100 });
    scheduler.setInitialStamp(
      { environmentId: env, threadId: oldIdle.threadId },
      threadPageSyncStamp(oldIdle),
    );
    scheduler.setThreads(
      env,
      [
        oldIdle,
        thread("normal-new", { updatedAtMs: 5_000 }),
        thread("page-first", { updatedAtMs: 2_000, opensOnPage: true }),
      ],
      { live: false },
    );
    // Offline: only explicitly requested thread runs.
    scheduler.request({ environmentId: env, threadId: ThreadId.make("open-now") }, { force: true });
    await flush();
    expect(calls).toEqual([{ id: "open-now", force: true }]);

    calls.length = 0;
    scheduler.setThreads(
      env,
      [
        oldIdle,
        thread("normal-new", { updatedAtMs: 5_000 }),
        thread("page-first", { updatedAtMs: 2_000, opensOnPage: true }),
      ],
      { live: true },
    );
    await flush();
    await flush();
    expect(calls.map((c) => c.id)).toEqual(["page-first", "normal-new", "old-idle"]);
    scheduler.dispose();
  });

  it("backs off after an explicitly opened page fails offline", async () => {
    let attempts = 0;
    let delay = 0;
    const scheduler = createThreadPageSyncScheduler({
      now: () => 10_000,
      schedule: (_, ms) => {
        delay = ms;
        return () => {};
      },
      syncOne: async () => (++attempts === 1 ? "retry" : "synced"),
    });
    scheduler.request({ environmentId: env, threadId: ThreadId.make("offline") }, { force: true });
    await flush();
    expect(attempts).toBe(1);
    expect(delay).toBe(5_000);
    scheduler.dispose();
  });

  it("re-syncs working threads on schedule and deletes removed threads", async () => {
    let time = 0;
    const timers: Array<() => void> = [];
    const synced: Array<string> = [];
    const deleted: Array<string> = [];
    const scheduler = createThreadPageSyncScheduler({
      concurrency: 1,
      workingIntervalMs: 15_000,
      now: () => time,
      schedule: (fn) => {
        timers.push(fn);
        return () => {
          const index = timers.indexOf(fn);
          if (index !== -1) timers.splice(index, 1);
        };
      },
      onDeleted: (ref) => deleted.push(ref.threadId),
      syncOne: async (ref) => {
        synced.push(ref.threadId);
        return "unchanged";
      },
    });
    scheduler.setThreads(env, [thread("active", { status: "running" })], { live: true });
    await flush();
    expect(synced).toEqual(["active"]);
    expect(timers).toHaveLength(1);

    time = 15_000;
    timers.shift()?.();
    await flush();
    expect(synced).toEqual(["active", "active"]);

    scheduler.setThreads(env, [thread("active", { deleted: true })], { live: true });
    expect(deleted).toEqual(["active"]);
    scheduler.dispose();
  });
});

/**
 * Heavy jobs on one PC take turns: two at once run it out of memory and slow down every agent.
 * On only where the folder `~/.t3/heavy-queue` exists. Without it, or if the queue fails, a job
 * runs at once. The queue never stops a job.
 */
import type * as NodeSqlite from "node:sqlite";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

const MINUTE = 60_000;

export const HEAVY_KINDS = ["android", "check", "blender"] as const;
export type HeavyKind = (typeof HEAVY_KINDS)[number];

/** An Android build goes first, except before a job that already waited this long. */
const HEAD_START = { android: 20 * MINUTE, check: 0, blender: 0 };
/** A job that runs longer goes on, but no longer holds up the others. */
const HOLDS_TURN = { android: 100 * MINUTE, check: 20 * MINUTE, blender: 20 * MINUTE };
/** A process that is still there reports every few seconds, also on a PC that hangs now and then. */
const GONE_AFTER = 90_000;
/**
 * A command that was killed and started again within this time gets its place back. When a newer
 * release replaces one, it asks for Lite only after it has built Plus.
 */
const KEEPS_PLACE = { android: 120 * MINUTE, check: 15 * MINUTE, blender: 15 * MINUTE };
const FREE_MEMORY = 6 * 1024 ** 3;
/** Other programs may never free that much, so a job does not wait longer for it. */
const MEMORY_WAIT = 5 * MINUTE;

/** Set for the commands inside a job, which must not wait for the turn it already has. */
export const HEAVY_TURN_ENV = { T3_HEAVY_TURN: "1" };

export interface HeavyTurnRunningJob {
  readonly kind: HeavyKind;
  readonly label: string;
  readonly minutes: number;
}

export interface HeavyTurnStatus {
  readonly state: "waiting" | "running";
  readonly since: number;
  readonly waitingForMemory?: boolean;
  readonly aheadCount?: number;
  readonly running?: ReadonlyArray<HeavyTurnRunningJob>;
}

export interface HeavyJob {
  readonly id: number;
  readonly kind: HeavyKind;
  readonly label: string;
  readonly thread: string;
  readonly cwd: string;
  readonly askedAt: number;
}

export interface HeavyJobRow extends HeavyJob {
  readonly seenAt: number;
  readonly startedAt: number | null;
}

export class HeavyQueueError extends Schema.TaggedError<HeavyQueueError>()("HeavyQueueError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `The queue for heavy jobs failed: ${String(this.cause)}`;
  }
}

const transaction = <A>(folder: string, use: (db: NodeSqlite.DatabaseSync) => A): A => {
  // Loaded only where the queue is on: older versions of Node print a warning for it.
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const db = new DatabaseSync(`${folder}/queue.sqlite`);
  try {
    db.exec("PRAGMA busy_timeout = 15000; PRAGMA journal_mode = TRUNCATE;");
    db.exec(
      `CREATE TABLE IF NOT EXISTS jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, label TEXT NOT NULL,
        thread TEXT NOT NULL, cwd TEXT NOT NULL, askedAt INTEGER NOT NULL,
        seenAt INTEGER NOT NULL, startedAt INTEGER
      ) STRICT`,
    );
    db.exec("BEGIN IMMEDIATE");
    const result = use(db);
    db.exec("COMMIT");
    return result;
  } finally {
    db.close();
  }
};

/** One short transaction. No process keeps the file open, so its folder can be deleted any time. */
export const inQueue = <A>(
  folder: string,
  use: (db: NodeSqlite.DatabaseSync, now: number) => A,
): Effect.Effect<A, HeavyQueueError> =>
  Effect.flatMap(Clock.currentTimeMillis, (now) =>
    Effect.try({
      try: () => transaction(folder, (db) => use(db, now)),
      catch: (cause) => new HeavyQueueError({ cause }),
    }),
  );

/** The jobs that hold a turn, and the waiting ones in the order in which they get it. */
export const readQueue = (db: NodeSqlite.DatabaseSync, now: number) => {
  const rows = db
    .prepare("SELECT * FROM jobs WHERE seenAt >= ? ORDER BY askedAt, id")
    .all(now - GONE_AFTER) as unknown as ReadonlyArray<HeavyJobRow>;
  const place = (row: HeavyJobRow) => row.askedAt - HEAD_START[row.kind];
  return {
    running: rows.filter(
      (row) => row.startedAt !== null && now - row.startedAt < HOLDS_TURN[row.kind],
    ),
    waiting: rows
      .filter((row) => row.startedAt === null)
      .toSorted((left, right) => place(left) - place(right)),
  };
};

const enterQueue = (
  db: NodeSqlite.DatabaseSync,
  job: Omit<HeavyJob, "id" | "askedAt">,
  now: number,
): HeavyJob => {
  db.prepare("DELETE FROM jobs WHERE kind = ? AND seenAt < ?").run(
    job.kind,
    now - KEEPS_PLACE[job.kind],
  );
  const what = [job.kind, job.label, job.thread, job.cwd] as const;
  // The same command hands on its place, unless it runs right now. If it still waits after all, its
  // next claim puts its row back.
  const before = db
    .prepare(
      `DELETE FROM jobs WHERE kind = ? AND label = ? AND thread = ? AND cwd = ?
        AND (startedAt IS NULL OR seenAt < ?) RETURNING askedAt`,
    )
    .all(...what, now - GONE_AFTER) as unknown as ReadonlyArray<Pick<HeavyJob, "askedAt">>;
  const askedAt = Math.min(now, ...before.map((row) => row.askedAt));
  const { id } = db
    .prepare(
      "INSERT INTO jobs (kind, label, thread, cwd, askedAt, seenAt) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
    )
    .get(...what, askedAt, now) as { id: number };
  return { ...job, id, askedAt };
};

/** Reports that the job still waits, and starts it if nothing runs and no other job goes first. */
const claimTurn = (
  db: NodeSqlite.DatabaseSync,
  job: HeavyJob,
  now: number,
  enoughMemory: boolean,
) => {
  db.prepare(
    "INSERT OR REPLACE INTO jobs (id, kind, label, thread, cwd, askedAt, seenAt) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(job.id, job.kind, job.label, job.thread, job.cwd, job.askedAt, now);
  const { running, waiting } = readQueue(db, now);
  const ahead = waiting.slice(
    0,
    waiting.findIndex((row) => row.id === job.id),
  );
  const isNext = running.length === 0 && ahead.length === 0;
  const started = isNext && enoughMemory;
  if (started) db.prepare("UPDATE jobs SET startedAt = ? WHERE id = ?").run(now, job.id);
  return { started, isNext, running, ahead };
};

export const queueFolder = Effect.gen(function* () {
  const path = yield* Path.Path;
  const override = (yield* HostProcess.Environment).T3_HEAVY_QUEUE_DIR;
  return override || path.join(yield* HostProcess.HomeDirectory, ".t3", "heavy-queue");
});

export const describeJob = (job: HeavyJobRow, now: number) => {
  const minutes = Math.round((now - (job.startedAt ?? job.askedAt)) / MINUTE);
  const label = job.label.length > 160 ? `${job.label.slice(0, 160)}…` : job.label;
  return `${job.kind} "${label}", ${minutes} min${job.thread ? `, thread ${job.thread}` : ""}`;
};

const waitForTurn = Effect.fn("heavyQueue.waitForTurn")(function* (
  kind: HeavyKind,
  label: string,
  onStatus?: (status: HeavyTurnStatus) => void,
) {
  const environment = yield* HostProcess.Environment;
  if (environment.T3_HEAVY_TURN) return;
  const fs = yield* FileSystem.FileSystem;
  const folder = yield* queueFolder;
  const isOn = fs.exists(folder).pipe(Effect.mapError((cause) => new HeavyQueueError({ cause })));
  if (!(yield* isOn)) return;

  const availableMemory = yield* HostProcess.AvailableMemoryBytes;
  const cwd = yield* HostProcess.WorkingDirectory;
  const thread = environment.T3CODE_THREAD_ID ?? "";
  const job = yield* inQueue(folder, (db, now) =>
    enterQueue(db, { kind, label, thread, cwd }, now),
  );
  yield* Effect.addFinalizer(() =>
    inQueue(folder, (db) => db.prepare("DELETE FROM jobs WHERE id = ?").run(job.id)).pipe(
      Effect.ignore,
    ),
  );

  const notifyStatus = (status: HeavyTurnStatus) => {
    if (!onStatus) return;
    try {
      onStatus(status);
    } catch {
      // Reporting queue progress must never block or fail the heavy job.
    }
  };

  const began = yield* Clock.currentTimeMillis;
  let nextSince: number | undefined;
  let toldAt: number | undefined;
  let lastStatusKey: string | undefined;
  let lastStatusAt = 0;
  while (yield* isOn) {
    const now = yield* Clock.currentTimeMillis;
    const enoughMemory =
      availableMemory() >= FREE_MEMORY ||
      (nextSince !== undefined && now - nextSince >= MEMORY_WAIT);
    const turn = yield* inQueue(folder, (db) => claimTurn(db, job, now, enoughMemory));
    if (turn.started) break;
    nextSince = turn.isNext ? (nextSince ?? now) : undefined;
    const running = turn.running.map((row) => ({
      kind: row.kind,
      label: row.label.length > 80 ? `${row.label.slice(0, 80)}…` : row.label,
      minutes: Math.max(0, Math.round((now - (row.startedAt ?? row.askedAt)) / MINUTE)),
    }));
    const statusKey = `${turn.isNext ? "mem" : "q"}:${turn.ahead.length}:${running.map((row) => `${row.kind}:${row.label}:${row.minutes}`).join("|")}`;
    if (statusKey !== lastStatusKey || now - lastStatusAt >= 30_000) {
      lastStatusKey = statusKey;
      lastStatusAt = now;
      notifyStatus({
        state: "waiting",
        since: began,
        waitingForMemory: turn.isNext,
        aheadCount: turn.ahead.length,
        running,
      });
    }
    if (toldAt === undefined || now - toldAt >= 5 * MINUTE) {
      toldAt = now;
      const reason = turn.isNext
        ? "it is next, but the PC is short of memory"
        : [
            ...turn.running.map((row) => `running: ${describeJob(row, now)}`),
            ...turn.ahead.map((row) => `before it: ${describeJob(row, now)}`),
          ].join("; ");
      yield* Console.error(
        `Heavy jobs on this PC take turns, and this one waits (${reason}). It starts by itself. Leave it running, in the background if your tool has a time limit, and do not run it another way.`,
      );
    }
    yield* Effect.sleep("3 seconds");
  }
  if (lastStatusKey !== undefined) {
    notifyStatus({ state: "running", since: yield* Clock.currentTimeMillis });
  }
  if (toldAt !== undefined) {
    const waited = (yield* Clock.currentTimeMillis) - began;
    yield* Console.error(`It starts now, after ${Math.round(waited / MINUTE)} min.`);
  }
  yield* inQueue(folder, (db, now) =>
    db.prepare("UPDATE jobs SET seenAt = ? WHERE id = ?").run(now, job.id),
  ).pipe(Effect.ignore, Effect.repeat(Schedule.spaced("10 seconds")), Effect.forkScoped);
});

/** Runs the effect when it is this job's turn, and at once where the queue is off. */
export const withHeavyTurn =
  (kind: HeavyKind, label: string, onStatus?: (status: HeavyTurnStatus) => void) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.scoped(
      waitForTurn(kind, label, onStatus).pipe(
        Effect.catch((error) => Console.error(`${error.message}. This job runs now.`)),
        Effect.andThen(effect),
      ),
    );

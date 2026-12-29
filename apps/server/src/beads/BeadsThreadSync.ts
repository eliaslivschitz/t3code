import type { CommandId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  BEADS_THREAD_KEY,
  BEADS_WAITING_OWNER_LABEL,
  type BeadsSettings,
  beadsThreadEnds,
} from "@t3tools/contracts/beads";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2StoredEvent,
} from "@t3tools/contracts/orchestrationV2";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BeadsService from "./BeadsService.ts";

const SYNC_ACTOR = "t3:thread-sync";
const SYNC_EVENT_TYPES = [
  "thread.settled",
  "thread.unsettled",
  "thread.pinned",
  "thread.archived",
  "thread.unarchived",
  "thread.deleted",
  "thread.guest-share-updated",
] as const satisfies ReadonlyArray<OrchestrationV2DomainEvent["type"]>;
const THREAD_STATUSES = ["open", "in_progress", "blocked", "deferred", "closed"];
const THREAD_BEADS_LIMIT = 500;
/** A failed bd call is tried this many times in all before the event is skipped. */
const ATTEMPTS = 3;
/** Longer than BeadsService's wait before it starts a failed `bd serve` again. */
const RETRY_SPACING = "10 seconds";
const RESTART_AFTER_FAILURE = "1 minute";

const CLIENT_COMMAND_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The owner acts from a client, whose commands carry a bare UUID. Agents (`mcp:`), server
 * reactors (`server:`), scheduled tasks, cascades (`<id>:cascade:<thread>`) and provider events
 * (no command) are not the owner.
 */
export const isOwnerCommand = (commandId: CommandId | null): boolean =>
  commandId !== null && CLIENT_COMMAND_ID.test(commandId);

/**
 * settled, archived and deleted do what the owner chose for that end. reopen: the owner took the
 * thread back. note-wake: it woke without the owner. unarchived: it is as it was before.
 */
type SyncStep = "settled" | "archived" | "deleted" | "reopen" | "note-wake" | "unarchived";

type SyncEvent = OrchestrationV2DomainEvent & {
  readonly type: (typeof SYNC_EVENT_TYPES)[number];
};

const isSyncEvent = (event: OrchestrationV2DomainEvent): event is SyncEvent =>
  (SYNC_EVENT_TYPES as ReadonlyArray<string>).includes(event.type);

const syncStepOf = (event: SyncEvent, commandId: CommandId | null): SyncStep | null => {
  switch (event.type) {
    case "thread.settled":
      return "settled";
    case "thread.unsettled": {
      if (!isOwnerCommand(commandId)) return "note-wake";
      // A message to a thread an agent already woke repeats the event without a new
      // `unsettledAt`; only the owner actually taking it back reopens.
      const unsettledAt = event.payload.unsettledAt;
      return unsettledAt != null &&
        DateTime.toEpochMillis(unsettledAt) === DateTime.toEpochMillis(event.occurredAt)
        ? "reopen"
        : null;
    }
    case "thread.pinned": {
      // Pinning a settled thread makes it active and stamps `unsettledAt` with the event's time.
      const unsettledAt = event.payload.unsettledAt;
      const unsettles =
        unsettledAt != null &&
        DateTime.toEpochMillis(unsettledAt) === DateTime.toEpochMillis(event.occurredAt);
      if (!unsettles) return null;
      return isOwnerCommand(commandId) ? "reopen" : "note-wake";
    }
    case "thread.archived":
      return "archived";
    case "thread.deleted":
      return "deleted";
    case "thread.guest-share-updated": {
      // A guest's message brings a settled thread back inside this event, with no unsettle event.
      const unsettledAt = event.payload.unsettledAt;
      return unsettledAt != null &&
        DateTime.toEpochMillis(unsettledAt) === DateTime.toEpochMillis(event.occurredAt)
        ? "note-wake"
        : null;
    }
    case "thread.unarchived":
      return "unarchived";
  }
};

interface ThreadBead {
  readonly id: string;
  readonly status: string;
  readonly ownerCloses: boolean;
  readonly assignee: string | null;
  /** `waiting-owner` as this bead spells it; bd removes a label only by its exact spelling. */
  readonly waitingLabels: ReadonlyArray<string>;
  readonly closeReason: string | null;
}

const CLOSE_REASONS = {
  settled: "Its thread settled:",
  archived: "Its thread was archived:",
  deleted: "Its thread was deleted:",
} as const;
type End = keyof typeof CLOSE_REASONS;
const isEnd = (step: SyncStep): step is End => Object.hasOwn(CLOSE_REASONS, step);

/** Claimed by another thread (a claim assigns `t3:<threadId>`) and still being worked on there. */
const workedOnElsewhere = (bead: ThreadBead, threadId: ThreadId) =>
  bead.assignee !== null && bead.assignee !== "" && bead.assignee !== `t3:${threadId}`;

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;

const isLabel = (expected: string) => (label: unknown) =>
  typeof label === "string" && label.trim().toLowerCase() === expected;

/** The page's beads stamped with this thread; bd's metadata filter is checked again here. */
const threadBeadsOf = (
  page: unknown,
  threadId: ThreadId,
  ownerLabel: string,
): ReadonlyArray<ThreadBead> => {
  const items = asRecord(page)?.items;
  if (!Array.isArray(items)) return [];
  return items.flatMap((item): Array<ThreadBead> => {
    const record = asRecord(item);
    if (
      typeof record?.id !== "string" ||
      typeof record.status !== "string" ||
      asRecord(record.metadata)?.[BEADS_THREAD_KEY] !== threadId
    ) {
      return [];
    }
    const labels: ReadonlyArray<unknown> = Array.isArray(record.labels) ? record.labels : [];
    return [
      {
        id: record.id,
        status: record.status,
        ownerCloses: labels.some(BeadsService.isOwnerLabel(ownerLabel)),
        assignee: typeof record.assignee === "string" ? record.assignee.trim() : null,
        waitingLabels: labels.filter(
          (label): label is string =>
            typeof label === "string" && isLabel(BEADS_WAITING_OWNER_LABEL)(label),
        ),
        closeReason: typeof record.close_reason === "string" ? record.close_reason : null,
      },
    ];
  });
};

/** Moves the beads a thread made along with the thread, as the owner chose; reopening brings back the ones this closed. */
export class BeadsThreadSync extends Context.Service<
  BeadsThreadSync,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    /**
     * Follows thread changes from the stored cursor, or from now on the first run, until the
     * stream ends; `start` runs it in the background.
     */
    readonly run: () => Effect.Effect<void>;
  }
>()("t3/beads/BeadsThreadSync") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const eventStore = yield* OrchestrationEventStore.OrchestrationEventStore;
  const beads = yield* BeadsService.BeadsService;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const sql = yield* SqlClient.SqlClient;

  const readCursor = sql<{ readonly last_sequence: number }>`
    SELECT last_sequence FROM beads_thread_sync_cursor WHERE id = 1
  `.pipe(Effect.map((rows) => rows[0]?.last_sequence ?? null));

  const writeCursor = (sequence: number) => sql`
    INSERT INTO beads_thread_sync_cursor (id, last_sequence) VALUES (1, ${sequence})
    ON CONFLICT (id) DO UPDATE SET last_sequence = MAX(last_sequence, excluded.last_sequence)
  `;

  const closedBySync = (threadId: ThreadId, projectId: ProjectId) =>
    sql<{ readonly bead_id: string; readonly wake_noted: number }>`
      SELECT bead_id, wake_noted FROM beads_thread_sync_closed
      WHERE thread_id = ${threadId} AND project_id = ${projectId}
    `;

  const send = (projectId: ProjectId, request: BeadsService.BeadsHttpRequest) =>
    beads.request(projectId, request).pipe(Effect.asVoid);

  const issuePath = (id: string, suffix = "") => `/issues/${encodeURIComponent(id)}${suffix}`;

  const comment = (projectId: ProjectId, id: string, text: string) =>
    send(projectId, {
      method: "POST",
      path: issuePath(id, "/comments"),
      body: { author: SYNC_ACTOR, text },
    });

  /** Comment first: a retry after a failed label repeats the note rather than drop it. */
  const holdForOwner = (projectId: ProjectId, bead: ThreadBead, note: string) =>
    bead.waitingLabels.length > 0
      ? Effect.void
      : comment(projectId, bead.id, note).pipe(
          Effect.andThen(
            send(projectId, {
              method: "PATCH",
              path: issuePath(bead.id),
              body: { actor: SYNC_ACTOR, patch: { add_labels: [BEADS_WAITING_OWNER_LABEL] } },
            }),
          ),
        );

  const releaseFromOwner = (projectId: ProjectId, bead: ThreadBead) =>
    bead.waitingLabels.length === 0
      ? Effect.void
      : send(projectId, {
          method: "PATCH",
          path: issuePath(bead.id),
          body: { actor: SYNC_ACTOR, patch: { remove_labels: bead.waitingLabels } },
        });

  /** Every bead gets its turn; one that fails does not stop the rest, and the step fails after. */
  const forEachBead = <A, E, R>(
    items: ReadonlyArray<A>,
    each: (item: A) => Effect.Effect<unknown, E, R>,
  ) =>
    Effect.forEach(items, (item) => Effect.exit(each(item))).pipe(
      Effect.flatMap((exits) => {
        const failed = exits.find(Exit.isFailure);
        return failed === undefined ? Effect.void : Effect.failCause(failed.cause);
      }),
    );

  const apply = Effect.fn("BeadsThreadSync.apply")(function* (
    step: SyncStep,
    projectId: ProjectId,
    threadId: ThreadId,
    link: string,
    settings: BeadsSettings,
    /** Unarchiving a settled thread leaves it settled. */
    staysSettled: boolean,
    ownerCommand: boolean,
  ) {
    const ends = beadsThreadEnds(settings);
    const forget = sql`
      DELETE FROM beads_thread_sync_closed
      WHERE thread_id = ${threadId} AND project_id = ${projectId}
    `;
    if (isEnd(step) && ends[step] === "nothing") {
      if (step === "deleted") yield* forget;
      return;
    }
    const waitsForSettling = staysSettled && ends.settled !== "nothing";
    if (
      step === "unarchived" &&
      waitsForSettling &&
      (yield* closedBySync(threadId, projectId)).length === 0
    ) {
      return;
    }
    const page = yield* beads.request(projectId, {
      method: "GET",
      path: "/issues",
      query: {
        metadata_field: [`${BEADS_THREAD_KEY}=${threadId}`],
        status: THREAD_STATUSES,
        limit: THREAD_BEADS_LIMIT,
      },
    });
    const threadBeads = threadBeadsOf(page, threadId, settings.ownerLabel);
    const open = threadBeads.filter((bead) => bead.status !== "closed");
    const closed = new Set(
      threadBeads.filter((bead) => bead.status === "closed").map((bead) => bead.id),
    );

    const untrack = (beadId: string) => sql`
      DELETE FROM beads_thread_sync_closed
      WHERE thread_id = ${threadId} AND project_id = ${projectId} AND bead_id = ${beadId}
    `;

    /** Closed by this sync for one of these reasons, and not reopened and closed again by someone else since. */
    const closedFor = (...ends: ReadonlyArray<End>) =>
      new Set(
        threadBeads
          .filter(
            ({ status, closeReason }) =>
              status === "closed" &&
              (closeReason === null
                ? !staysSettled
                : ends.some((end) => closeReason.startsWith(CLOSE_REASONS[end]))),
          )
          .map((bead) => bead.id),
      );
    const bringBack = (
      rows: ReadonlyArray<{ readonly bead_id: string }>,
      closedHere: ReadonlySet<string>,
      reason: string,
    ) =>
      forEachBead(rows, (row) =>
        (closedHere.has(row.bead_id)
          ? send(projectId, {
              method: "POST",
              path: issuePath(row.bead_id, ":reopen"),
              body: { actor: SYNC_ACTOR, reason },
            })
          : Effect.void
        ).pipe(
          // A bead reopened or deleted meanwhile is no longer this sync's to reopen.
          Effect.andThen(untrack(row.bead_id)),
        ),
      );
    const closeWith = (bead: ThreadBead, reason: string) =>
      // Tracked before the close, so a crash between the two still lets the thread's return reopen it.
      sql`
        INSERT INTO beads_thread_sync_closed (thread_id, project_id, bead_id, wake_noted)
        VALUES (${threadId}, ${projectId}, ${bead.id}, 0)
        ON CONFLICT (thread_id, project_id, bead_id) DO UPDATE SET wake_noted = 0
      `.pipe(
        Effect.andThen(
          beads
            .request(projectId, {
              method: "POST",
              path: issuePath(bead.id, ":close"),
              expectedAssignee: bead.assignee,
              body: { actor: SYNC_ACTOR, reason },
            })
            .pipe(
              // A close that never happened is not this sync's to reopen later.
              Effect.catchCause((cause) =>
                untrack(bead.id).pipe(Effect.andThen(Effect.failCause(cause))),
              ),
            ),
        ),
        // The turn judge closed it first: the judge's close is not this sync's to undo.
        Effect.flatMap((response) =>
          response === BeadsService.AUTO_CLOSE_SKIPPED ||
          asRecord(response)?.already_closed === true
            ? Effect.asVoid(untrack(bead.id))
            : Effect.void,
        ),
      );

    switch (step) {
      case "settled":
      case "archived":
      case "deleted": {
        const what = `${CLOSE_REASONS[step]} ${link}`;
        const shell =
          ends[step] === "close" && open.length > 0 ? yield* engine.getThreadShell(threadId) : null;
        const pending =
          (shell !== null && BeadsService.hasUnfinishedWork(shell)) ||
          (step === "settled" &&
            !ownerCommand &&
            shell?.status !== "completed" &&
            shell?.status !== "idle");
        yield* forEachBead(open, (bead) =>
          ends[step] === "wait"
            ? holdForOwner(projectId, bead, `${what}. This task stays open and waits for you.`)
            : bead.ownerCloses
              ? holdForOwner(
                  projectId,
                  bead,
                  `${what}. Only you close this task, so it waits for you.`,
                )
              : workedOnElsewhere(bead, threadId)
                ? holdForOwner(
                    projectId,
                    bead,
                    `${what}, but ${bead.assignee} is still working on it, so it stays open and waits for you.`,
                  )
                : pending ||
                    bead.waitingLabels.length > 0 ||
                    bead.status === "blocked" ||
                    bead.status === "deferred"
                  ? Effect.void
                  : closeWith(bead, what),
        );
        if (step === "deleted") yield* forget;
        return;
      }
      case "reopen": {
        const rows = yield* closedBySync(threadId, projectId);
        yield* bringBack(
          rows,
          closedFor("settled", "archived"),
          `Its thread was reopened: ${link}`,
        );
        const tracked = new Set(rows.map((row) => row.bead_id));
        yield* forEachBead(
          threadBeads.filter((bead) => bead.status !== "closed" || tracked.has(bead.id)),
          (bead) => releaseFromOwner(projectId, bead),
        );
        return;
      }
      case "unarchived": {
        const closedHere = closedFor("archived");
        const rows = (yield* closedBySync(threadId, projectId)).filter((row) =>
          closedHere.has(row.bead_id),
        );
        yield* bringBack(rows, closedHere, `Its thread was unarchived: ${link}`);
        // Unarchiving keeps a settled thread settled, so its beads still wait for the owner.
        if (waitsForSettling) return;
        const back = new Set(rows.map((row) => row.bead_id));
        yield* forEachBead(
          threadBeads.filter((bead) => bead.status !== "closed" || back.has(bead.id)),
          (bead) => releaseFromOwner(projectId, bead),
        );
        return;
      }
      case "note-wake": {
        const rows = yield* closedBySync(threadId, projectId);
        yield* forEachBead(
          rows.filter((row) => row.wake_noted === 0 && closed.has(row.bead_id)),
          (row) =>
            comment(
              projectId,
              row.bead_id,
              `Its thread woke up without you: ${link}. This task stays closed; reopen it if work remains.`,
            ).pipe(
              Effect.andThen(
                sql`
                  UPDATE beads_thread_sync_closed SET wake_noted = 1
                  WHERE thread_id = ${threadId} AND project_id = ${projectId} AND bead_id = ${row.bead_id}
                `,
              ),
            ),
        );
        return;
      }
    }
  });

  const handle = Effect.fn("BeadsThreadSync.handle")(
    function* (stored: OrchestrationV2StoredEvent) {
      const { event } = stored;
      if (!isSyncEvent(event)) return;
      const step = syncStepOf(event, stored.commandId);
      if (step === null) return;
      const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
      if (settings === null || !settings.beads.enabled) return;
      if (Object.values(beadsThreadEnds(settings.beads)).every((end) => end === "nothing")) return;
      const projectId = event.payload.projectId;
      if (!(yield* beads.canServe(projectId))) return;
      const link = formatThreadLink(
        { environmentId: null, threadId: event.threadId },
        event.payload.title,
      );
      const staysSettled =
        event.type === "thread.unarchived" &&
        (event.payload.settledAt !== null || event.payload.settledOverride === "settled");
      yield* apply(
        step,
        projectId,
        event.threadId,
        link,
        settings.beads,
        staysSettled,
        isOwnerCommand(stored.commandId),
      ).pipe(Effect.retry({ times: ATTEMPTS - 1, schedule: Schedule.spaced(RETRY_SPACING) }));
    },
    (effect, stored) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("syncing a thread's beads failed; skipped", {
            threadId: stored.event.threadId,
            sequence: stored.sequence,
            eventType: stored.event.type,
            cause,
          }),
        ),
      ),
  );

  const run: BeadsThreadSync["Service"]["run"] = Effect.fn("BeadsThreadSync.run")(
    function* () {
      let cursor = yield* readCursor;
      if (cursor === null) {
        // First run: no history replay, only what happens from now on.
        cursor = yield* engine.latestEventSequence;
        yield* writeCursor(cursor);
      }
      const prunedThrough = yield* eventStore.prunedThroughSequence;
      if (cursor < prunedThrough) {
        yield* Effect.logWarning("beads thread sync was behind the kept event history; skipped", {
          cursor,
          prunedThrough,
        });
        cursor = prunedThrough;
        yield* writeCursor(cursor);
      }
      const follow = (stored: OrchestrationV2StoredEvent) =>
        handle(stored).pipe(
          Effect.andThen(writeCursor(stored.sequence)),
          Effect.catchCause((cause) =>
            Effect.logWarning("beads thread sync could not save its place", {
              sequence: stored.sequence,
              cause,
            }),
          ),
        );
      // Catch up first, then save the high-water mark, so a restart does not rescan a long
      // stretch with no thread changes in it.
      const highWater = yield* engine.latestEventSequence;
      if (highWater > cursor) {
        yield* Stream.runForEach(
          engine.streamStoredEventsOfTypes({
            afterSequence: cursor,
            throughSequence: highWater,
            eventTypes: SYNC_EVENT_TYPES,
          }),
          follow,
        );
        yield* writeCursor(highWater);
        cursor = highWater;
      }
      yield* Stream.runForEach(
        engine.streamStoredEventsOfTypes({ afterSequence: cursor, eventTypes: SYNC_EVENT_TYPES }),
        follow,
      );
    },
    Effect.catchCause((cause) => Effect.logWarning("beads thread sync stopped", { cause })),
  );

  const start: BeadsThreadSync["Service"]["start"] = Effect.fn("BeadsThreadSync.start")(
    function* () {
      // `run` logs and returns when it fails; the cursor makes starting it again safe.
      yield* forkParked(
        run().pipe(Effect.andThen(Effect.sleep(RESTART_AFTER_FAILURE)), Effect.forever),
      );
    },
  );

  return BeadsThreadSync.of({ start, run });
});

export const layer = Layer.effect(BeadsThreadSync, make);

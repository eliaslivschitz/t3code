import {
  BEADS_OWNER_CLOSES_LABEL,
  BEADS_THREAD_KEY,
  BEADS_WAITING_OWNER_LABEL,
  type CommandId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2StoredEvent,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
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
] as const satisfies ReadonlyArray<OrchestrationV2DomainEvent["type"]>;
const THREAD_STATUSES = ["open", "in_progress", "blocked", "deferred", "closed"];
const THREAD_BEADS_LIMIT = 500;
/** A failed bd call is tried this many times in all before the event is skipped. */
const ATTEMPTS = 3;

const CLIENT_COMMAND_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The owner acts from a client, whose commands carry a bare UUID. Agents (`mcp:`), server
 * reactors (`server:`), scheduled tasks, cascades (`<id>:cascade:<thread>`) and provider events
 * (no command) are not the owner.
 */
export const isOwnerCommand = (commandId: CommandId | null): boolean =>
  commandId !== null && CLIENT_COMMAND_ID.test(commandId);

/**
 * close: the thread settled. reopen: the owner took it back. note-wake: it woke without the
 * owner. hold: archived or deleted, so its open beads wait for the owner. release: unarchived.
 */
type SyncStep = "close" | "reopen" | "note-wake" | "hold" | "release";

type SyncEvent = OrchestrationV2DomainEvent & {
  readonly type: (typeof SYNC_EVENT_TYPES)[number];
};

const isSyncEvent = (event: OrchestrationV2DomainEvent): event is SyncEvent =>
  (SYNC_EVENT_TYPES as ReadonlyArray<string>).includes(event.type);

const syncStepOf = (event: SyncEvent, commandId: CommandId | null): SyncStep | null => {
  switch (event.type) {
    case "thread.settled":
      return "close";
    case "thread.unsettled":
      return isOwnerCommand(commandId) ? "reopen" : "note-wake";
    case "thread.pinned": {
      // Pinning a settled thread makes it active and stamps `unsettledAt` with the event's time.
      const unsettledAt = event.payload.unsettledAt;
      return unsettledAt != null &&
        DateTime.toEpochMillis(unsettledAt) === DateTime.toEpochMillis(event.occurredAt)
        ? "reopen"
        : null;
    }
    case "thread.archived":
    case "thread.deleted":
      return "hold";
    case "thread.unarchived":
      return "release";
  }
};

interface ThreadBead {
  readonly id: string;
  readonly status: string;
  readonly ownerCloses: boolean;
  /** `waiting-owner` as this bead spells it; bd removes a label only by its exact spelling. */
  readonly waitingLabels: ReadonlyArray<string>;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;

const isLabel = (expected: string) => (label: unknown) =>
  typeof label === "string" && label.trim().toLowerCase() === expected;

/** The page's beads stamped with this thread; bd's metadata filter is checked again here. */
const threadBeadsOf = (page: unknown, threadId: ThreadId): ReadonlyArray<ThreadBead> => {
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
        ownerCloses: labels.some(isLabel(BEADS_OWNER_CLOSES_LABEL)),
        waitingLabels: labels.filter(
          (label): label is string =>
            typeof label === "string" && isLabel(BEADS_WAITING_OWNER_LABEL)(label),
        ),
      },
    ];
  });
};

/** Moves the beads a thread made along with the thread: settle closes them, reopen brings back the ones it closed. */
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

  const apply = Effect.fn("BeadsThreadSync.apply")(function* (
    step: SyncStep,
    projectId: ProjectId,
    threadId: ThreadId,
    link: string,
  ) {
    const page = yield* beads.request(projectId, {
      method: "GET",
      path: "/issues",
      query: {
        metadata_field: [`${BEADS_THREAD_KEY}=${threadId}`],
        status: THREAD_STATUSES,
        limit: THREAD_BEADS_LIMIT,
      },
    });
    const threadBeads = threadBeadsOf(page, threadId);
    const open = threadBeads.filter((bead) => bead.status !== "closed");
    const closed = new Set(
      threadBeads.filter((bead) => bead.status === "closed").map((bead) => bead.id),
    );

    switch (step) {
      case "close":
        yield* Effect.forEach(
          open,
          (bead) =>
            bead.ownerCloses
              ? holdForOwner(
                  projectId,
                  bead,
                  `Its thread settled: ${link}. Only you close this task, so it waits for you.`,
                )
              : send(projectId, {
                  method: "POST",
                  path: issuePath(bead.id, ":close"),
                  body: { actor: SYNC_ACTOR, reason: `Its thread settled: ${link}` },
                }).pipe(
                  // After the close, so a failed close is never later "reopened" by this sync.
                  Effect.andThen(
                    sql`
                      INSERT INTO beads_thread_sync_closed (thread_id, project_id, bead_id, wake_noted)
                      VALUES (${threadId}, ${projectId}, ${bead.id}, 0)
                      ON CONFLICT (thread_id, project_id, bead_id) DO UPDATE SET wake_noted = 0
                    `,
                  ),
                ),
          { discard: true },
        );
        return;
      case "reopen": {
        const rows = yield* closedBySync(threadId, projectId);
        yield* Effect.forEach(
          rows,
          (row) =>
            (closed.has(row.bead_id)
              ? send(projectId, {
                  method: "POST",
                  path: issuePath(row.bead_id, ":reopen"),
                  body: { actor: SYNC_ACTOR, reason: `Its thread was reopened: ${link}` },
                })
              : Effect.void
            ).pipe(
              // A bead reopened or deleted meanwhile is no longer this sync's to reopen.
              Effect.andThen(
                sql`
                  DELETE FROM beads_thread_sync_closed
                  WHERE thread_id = ${threadId} AND project_id = ${projectId} AND bead_id = ${row.bead_id}
                `,
              ),
            ),
          { discard: true },
        );
        const tracked = new Set(rows.map((row) => row.bead_id));
        yield* Effect.forEach(
          threadBeads.filter((bead) => bead.status !== "closed" || tracked.has(bead.id)),
          (bead) => releaseFromOwner(projectId, bead),
          { discard: true },
        );
        return;
      }
      case "note-wake": {
        const rows = yield* closedBySync(threadId, projectId);
        yield* Effect.forEach(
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
          { discard: true },
        );
        return;
      }
      case "hold":
        yield* Effect.forEach(
          open,
          (bead) =>
            holdForOwner(
              projectId,
              bead,
              `Its thread was archived or deleted: ${link}. This task stays open and waits for you.`,
            ),
          { discard: true },
        );
        return;
      case "release":
        yield* Effect.forEach(open, (bead) => releaseFromOwner(projectId, bead), {
          discard: true,
        });
        return;
    }
  });

  const handle = Effect.fn("BeadsThreadSync.handle")(
    function* (stored: OrchestrationV2StoredEvent) {
      const { event } = stored;
      if (!isSyncEvent(event)) return;
      const step = syncStepOf(event, stored.commandId);
      if (step === null) return;
      const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
      if (settings === null || !settings.beads.enabled || !settings.beads.syncWithThreads) return;
      const projectId = event.payload.projectId;
      if (!(yield* beads.canServe(projectId))) return;
      const link = formatThreadLink(
        { environmentId: null, threadId: event.threadId },
        event.payload.title,
      );
      yield* apply(step, projectId, event.threadId, link).pipe(
        Effect.retry({ times: ATTEMPTS - 1, schedule: Schedule.exponential("1 second") }),
      );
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
      yield* Stream.runForEach(
        engine.streamStoredEventsOfTypes({ afterSequence: cursor, eventTypes: SYNC_EVENT_TYPES }),
        (stored) =>
          handle(stored).pipe(
            Effect.andThen(writeCursor(stored.sequence)),
            Effect.catchCause((cause) =>
              Effect.logWarning("beads thread sync could not save its place", {
                sequence: stored.sequence,
                cause,
              }),
            ),
          ),
      );
    },
    Effect.catchCause((cause) => Effect.logWarning("beads thread sync stopped", { cause })),
  );

  const start: BeadsThreadSync["Service"]["start"] = Effect.fn("BeadsThreadSync.start")(
    function* () {
      yield* forkParked(run());
    },
  );

  return BeadsThreadSync.of({ start, run });
});

export const layer = Layer.effect(BeadsThreadSync, make);

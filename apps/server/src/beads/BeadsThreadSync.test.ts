import { expect, it } from "@effect/vitest";
import { CommandId, EventId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { BeadsError, type BeadsSettingsPatch } from "@t3tools/contracts/beads";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2StoredEvent,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import BeadsThreadSyncMigration from "../persistence/Migrations/134_BeadsThreadSync.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BeadsService from "./BeadsService.ts";
import * as BeadsThreadSync from "./BeadsThreadSync.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";

const threadId = ThreadId.make("thread:sync");
const otherThreadId = ThreadId.make("thread:other");
const projectId = ProjectId.make("project:sync");
const OWNER = CommandId.make("8f14e45f-ceea-467a-9575-0d1cbb5c3b2e");
const AGENT = CommandId.make("server:auto-settle:thread:sync:0b6f2c1e-6a51-4a39-8f4e-2b7d0f0f4a11");
const NOW = "2026-12-14T10:00:00.000Z";

interface Bead {
  readonly id: string;
  status: string;
  labels: Array<string>;
  readonly thread: ThreadId;
  readonly comments: Array<string>;
  assignee?: string;
  /** The turn judge closes it right after the sync reads it. */
  judgedAfterRead?: boolean;
  /** bd refuses to close it, as with an open blocker. */
  refusesClose?: boolean;
  closeReason?: string;
}

const bead = (
  id: string,
  status = "open",
  labels: Array<string> = [],
  thread = threadId,
): Bead => ({ id, status, labels, thread, comments: [] });

/** bd serve as the sync uses it, with the owner-closes gate BeadsService applies. */
const fakeBeads = (beads: ReadonlyArray<Bead>) => {
  const byId = new Map(beads.map((entry) => [entry.id, entry]));
  const writes: Array<string> = [];
  const request = (_project: ProjectId, request: BeadsService.BeadsHttpRequest) =>
    Effect.suspend(() => {
      if (request.method === "GET") {
        const [field] = (request.query?.metadata_field ?? []) as ReadonlyArray<string>;
        const statuses = (request.query?.status ?? []) as ReadonlyArray<string>;
        const items = [...byId.values()]
          .filter((entry) => field === `t3_thread=${entry.thread}`)
          .filter((entry) => statuses.includes(entry.status))
          .map((entry) => {
            const item = {
              id: entry.id,
              status: entry.status,
              labels: [...entry.labels],
              metadata: { t3_thread: entry.thread },
              ...(entry.assignee === undefined ? {} : { assignee: entry.assignee }),
              ...(entry.closeReason === undefined ? {} : { close_reason: entry.closeReason }),
            };
            if (entry.judgedAfterRead === true) entry.status = "closed";
            return item;
          });
        return Effect.succeed({ items });
      }
      const [, id = "", action = ""] = /^\/issues\/([^/:]+)(.*)$/.exec(request.path) ?? [];
      const target = byId.get(decodeURIComponent(id))!;
      const body = request.body as {
        readonly text?: string;
        readonly reason?: string;
        readonly patch?: { add_labels?: Array<string>; remove_labels?: Array<string> };
      };
      writes.push(`${target.id}${action || " patch"}`);
      switch (action) {
        case ":close":
          if (target.labels.includes("owner-closes")) {
            return Effect.fail(new BeadsError({ message: "only the owner closes it" }));
          }
          if (target.refusesClose === true) {
            return Effect.fail(new BeadsError({ message: "it has an open blocker" }));
          }
          if (target.status === "closed") return Effect.succeed({ already_closed: true });
          target.status = "closed";
          target.closeReason = body.reason ?? "";
          break;
        case ":reopen":
          target.status = "open";
          break;
        case "/comments":
          target.comments.push(body.text ?? "");
          break;
        default:
          target.labels = [
            ...target.labels.filter((label) => !body.patch?.remove_labels?.includes(label)),
            ...(body.patch?.add_labels ?? []),
          ];
      }
      return Effect.succeed({});
    });
  return {
    byId,
    writes,
    service: {
      canServe: () => Effect.succeed(true),
      request,
    } as unknown as BeadsService.BeadsService["Service"],
  };
};

const appThread = (id: ThreadId, unsettledAt: string | null = null): OrchestrationV2AppThread => ({
  createdBy: "user",
  creationSource: "web",
  id,
  projectId,
  title: "Sync the beads",
  providerInstanceId: ProviderInstanceId.make("codex"),
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  forkedFrom: null,
  createdAt: DateTime.makeUnsafe(NOW),
  updatedAt: DateTime.makeUnsafe(NOW),
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  unsettledAt: unsettledAt === null ? null : DateTime.makeUnsafe(unsettledAt),
  lastVisitedAt: null,
  deletedAt: null,
});

const harness = (beads: ReadonlyArray<Bead>, settings: BeadsSettingsPatch = {}) => {
  const bd = fakeBeads(beads);
  const shell: OrchestrationV2ThreadShell = {
    ...liveThreadShell(threadId, { activeRunId: null }),
    status: "completed",
  };
  const state = {
    shell,
    latest: 0,
    prunedThrough: 0,
    events: [] as Array<OrchestrationV2StoredEvent>,
    /** Where each run asked the event stream to start. */
    readFrom: [] as Array<number>,
  };
  const push = (
    type:
      | "thread.settled"
      | "thread.unsettled"
      | "thread.pinned"
      | "thread.archived"
      | "thread.unarchived"
      | "thread.deleted"
      | "thread.guest-share-updated",
    commandId: CommandId | null,
    payload = appThread(threadId),
  ) => {
    const sequence = Math.max(state.latest, ...state.events.map((event) => event.sequence)) + 1;
    state.events.push({
      sequence,
      commandId,
      event: {
        id: EventId.make(`event:${sequence}`),
        type,
        threadId: payload.id,
        occurredAt: DateTime.makeUnsafe(NOW),
        payload,
      },
    });
    return sequence;
  };
  const layer = BeadsThreadSync.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(Orchestrator.OrchestratorV2, {
          getThreadShell: () => Effect.succeed(state.shell),
          latestEventSequence: Effect.sync(() => state.latest),
          streamStoredEventsOfTypes: ({
            afterSequence,
            throughSequence,
            eventTypes,
          }: Parameters<
            Orchestrator.OrchestratorV2["Service"]["streamStoredEventsOfTypes"]
          >[0]) => {
            state.readFrom.push(afterSequence);
            return Stream.fromIterable(
              state.events.filter(
                (stored) =>
                  stored.sequence > afterSequence &&
                  (throughSequence === undefined || stored.sequence <= throughSequence) &&
                  eventTypes.includes(stored.event.type),
              ),
            );
          },
        } as unknown as Orchestrator.OrchestratorV2["Service"]),
        Layer.succeed(OrchestrationEventStore.OrchestrationEventStore, {
          prunedThroughSequence: Effect.sync(() => state.prunedThrough),
        } as unknown as OrchestrationEventStore.OrchestrationEventStore["Service"]),
        Layer.succeed(BeadsService.BeadsService, bd.service),
        ServerSettings.layerTest({ beads: { enabled: true, ...settings } }),
      ),
    ),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  );
  const run = Effect.gen(function* () {
    yield* BeadsThreadSyncMigration;
    yield* (yield* BeadsThreadSync.BeadsThreadSync).run();
  });
  return { bd, state, push, layer, run };
};

it("treats only a client's bare UUID command as the owner", () => {
  const rows: ReadonlyArray<readonly [string | null, boolean]> = [
    [OWNER, true],
    [`mcp:${OWNER}`, false],
    [AGENT, false],
    ["server:settle-after-run:run:1:42", false],
    [`scheduled-task:${OWNER}`, false],
    ["server:mcp-pr-watch:thread:sync:1", false],
    [`${OWNER}:cascade:thread:child`, false],
    [`${OWNER}:side-chat:thread:child`, false],
    [`${OWNER}:delete-thread:thread:sync`, false],
    [null, false],
  ];
  for (const [commandId, owner] of rows) {
    expect(
      BeadsThreadSync.isOwnerCommand(commandId === null ? null : CommandId.make(commandId)),
    ).toBe(owner);
  }
});

it.effect(
  "settling closes the thread's beads, holds owner-closes and taken ones, and repeats do nothing",
  () => {
    const h = harness([
      bead("b-open"),
      { ...bead("b-working", "in_progress"), assignee: `t3:${threadId}` },
      { ...bead("b-taken", "in_progress"), assignee: `t3:${otherThreadId}` },
      bead("b-owner", "open", ["owner-closes"]),
      bead("b-done", "closed"),
      bead("b-elsewhere", "open", [], otherThreadId),
    ]);
    return Effect.gen(function* () {
      h.push("thread.settled", AGENT);
      yield* h.run;
      const status = (id: string) => h.bd.byId.get(id)?.status;
      expect(
        ["b-open", "b-working", "b-taken", "b-owner", "b-done", "b-elsewhere"].map(status),
      ).toEqual(["closed", "closed", "in_progress", "open", "closed", "open"]);
      const owner = h.bd.byId.get("b-owner")!;
      expect(owner.labels).toEqual(["owner-closes", "waiting-owner"]);
      expect(owner.comments).toHaveLength(1);
      // Another thread still works on it, so it waits for the owner instead of closing.
      expect(h.bd.byId.get("b-taken")?.labels).toEqual(["waiting-owner"]);

      // The owner settling it again finds nothing left to do.
      const before = [...h.bd.writes];
      h.push("thread.settled", OWNER);
      yield* h.run;
      expect(h.bd.writes).toEqual(before);
    }).pipe(Effect.provide(h.layer));
  },
);

it.effect("replaying a settlement after a wait cannot close or reopen a still claimed task", () => {
  const claim = { ...bead("claimed", "in_progress"), assignee: `t3:${threadId}` };
  const h = harness([claim, bead("blocked", "blocked")]);
  return Effect.gen(function* () {
    h.state.shell = { ...h.state.shell, blockedOnThreadWait: true };
    h.push("thread.settled", AGENT);
    yield* h.run;
    h.state.shell = { ...h.state.shell, blockedOnThreadWait: false };
    yield* h.run;
    h.state.shell = { ...h.state.shell, status: "cancelled" };
    h.push("thread.settled", AGENT);
    yield* h.run;
    h.push("thread.unsettled", OWNER, appThread(threadId, NOW));
    yield* h.run;
    expect(h.bd.writes).toEqual([]);
    expect(h.bd.byId.get("claimed")).toMatchObject({
      status: "in_progress",
      assignee: `t3:${threadId}`,
    });
    h.state.shell = { ...h.state.shell, status: "completed" };
    h.push("thread.settled", AGENT);
    yield* h.run;
    expect(h.bd.writes).toEqual(["claimed:close"]);
  }).pipe(Effect.provide(h.layer));
});

it.effect("only the owner taking the thread back reopens, and only what the sync closed", () => {
  const h = harness([
    bead("b-open"),
    bead("b-done", "closed"),
    bead("b-owner", "open", ["owner-closes"]),
  ]);
  return Effect.gen(function* () {
    h.push("thread.settled", AGENT);
    yield* h.run;

    // An automatic wake notes it on the closed bead once and reopens nothing.
    h.push("thread.unsettled", null);
    h.push("thread.unsettled", CommandId.make(`mcp:${OWNER}`));
    yield* h.run;
    expect(h.bd.byId.get("b-open")?.status).toBe("closed");
    expect(h.bd.byId.get("b-open")?.comments).toHaveLength(1);
    expect(h.bd.byId.get("b-owner")?.labels).toContain("waiting-owner");

    h.push("thread.unsettled", OWNER, appThread(threadId, NOW));
    yield* h.run;
    expect(h.bd.byId.get("b-open")?.status).toBe("open");
    expect(h.bd.byId.get("b-done")?.status).toBe("closed");
    expect(h.bd.byId.get("b-owner")?.labels).toEqual(["owner-closes"]);

    // Settled again, then pinned: pinning a settled thread takes it back too.
    h.push("thread.settled", AGENT);
    h.push("thread.pinned", OWNER, appThread(threadId, NOW));
    yield* h.run;
    expect(h.bd.byId.get("b-open")?.status).toBe("open");
    expect(h.bd.writes.filter((write) => write === "b-open:reopen")).toHaveLength(2);

    // An agent pinning a settled thread is not the owner taking it back.
    h.push("thread.settled", AGENT);
    h.push("thread.pinned", CommandId.make(`mcp:${OWNER}`), appThread(threadId, NOW));
    yield* h.run;
    expect(h.bd.byId.get("b-open")?.status).toBe("closed");

    // Unarchiving a thread that is still settled keeps its beads waiting for the owner.
    h.push("thread.unarchived", OWNER, {
      ...appThread(threadId),
      settledAt: DateTime.makeUnsafe(NOW),
    });
    yield* h.run;
    expect(h.bd.byId.get("b-owner")?.labels).toContain("waiting-owner");
  }).pipe(Effect.provide(h.layer));
});

it.effect("a bead the turn judge closed first is not the sync's to reopen", () => {
  const h = harness([{ ...bead("b-judged"), judgedAfterRead: true }]);
  return Effect.gen(function* () {
    h.push("thread.settled", OWNER);
    yield* h.run;
    h.push("thread.unsettled", OWNER, appThread(threadId, NOW));
    yield* h.run;
    expect(h.bd.byId.get("b-judged")?.status).toBe("closed");
  }).pipe(Effect.provide(h.layer));
});

it.effect("reopens only what the sync itself still holds closed", () => {
  const h = harness([bead("b-redone"), bead("b-guest"), bead("b-gone")]);
  return Effect.gen(function* () {
    h.push("thread.settled", OWNER);
    yield* h.run;

    // A message to an already-woken thread repeats the event without a new unsettledAt.
    h.push("thread.unsettled", OWNER);
    yield* h.run;
    expect(h.bd.byId.get("b-redone")?.status).toBe("closed");

    // A guest's message wakes it inside the guest-share event: noted, not reopened.
    h.push(
      "thread.guest-share-updated",
      CommandId.make("server:guest-share:1"),
      appThread(threadId, NOW),
    );
    yield* h.run;
    expect(h.bd.byId.get("b-guest")?.status).toBe("closed");
    expect(h.bd.byId.get("b-guest")?.comments).toHaveLength(1);

    // An agent reopened and finished it: that close is not the sync's to undo.
    h.bd.byId.get("b-redone")!.closeReason = "Done by the agent";
    h.push("thread.unsettled", OWNER, appThread(threadId, NOW));
    yield* h.run;
    expect(h.bd.byId.get("b-redone")?.status).toBe("closed");
    expect(h.bd.byId.get("b-guest")?.status).toBe("open");

    // Deleting the thread forgets what the sync closed for it.
    h.push("thread.settled", OWNER);
    h.push("thread.deleted", OWNER);
    h.push("thread.unsettled", OWNER, appThread(threadId, NOW));
    yield* h.run;
    expect(h.bd.byId.get("b-gone")?.status).toBe("closed");
  }).pipe(Effect.provide(h.layer));
});

it.effect("unarchiving a settled thread reopens only what archiving it closed", () => {
  const h = harness([bead("b-settled")], { onThreadArchived: "close" });
  return Effect.gen(function* () {
    h.push("thread.settled", OWNER);
    yield* h.run;
    h.bd.byId.set("b-archived", bead("b-archived"));
    h.push("thread.archived", OWNER);
    yield* h.run;
    expect(h.bd.byId.get("b-archived")?.status).toBe("closed");

    h.push("thread.unarchived", OWNER, {
      ...appThread(threadId),
      settledAt: DateTime.makeUnsafe(NOW),
    });
    yield* h.run;
    expect(h.bd.byId.get("b-archived")?.status).toBe("open");
    expect(h.bd.byId.get("b-settled")?.status).toBe("closed");

    h.push("thread.unsettled", OWNER, appThread(threadId, NOW));
    yield* h.run;
    expect(h.bd.byId.get("b-settled")?.status).toBe("open");
  }).pipe(Effect.provide(h.layer));
});

it.effect("an end nobody chose keeps the old switch, and the owner's own label holds", () => {
  const h = harness([bead("b-open"), bead("b-mine", "open", ["Only-Me"])], {
    syncWithThreads: false,
    onThreadDeleted: "close",
    ownerLabel: "only-me",
  });
  return Effect.gen(function* () {
    h.push("thread.settled", OWNER);
    h.push("thread.archived", OWNER);
    yield* h.run;
    expect(h.bd.writes).toEqual([]);

    h.push("thread.deleted", OWNER);
    yield* h.run;
    expect(h.bd.byId.get("b-open")?.status).toBe("closed");
    expect(h.bd.byId.get("b-mine")?.status).toBe("open");
    expect(h.bd.byId.get("b-mine")?.labels).toContain("waiting-owner");
  }).pipe(Effect.provide(h.layer));
});

it.effect("starts from now on its first run, then resumes from its saved place", () => {
  const h = harness([bead("b-open"), bead("b-later")]);
  return Effect.gen(function* () {
    h.push("thread.settled", OWNER);
    h.state.latest = 10;
    yield* h.run;
    expect(h.bd.byId.get("b-open")?.status).toBe("open");

    const settled = h.push("thread.settled", AGENT);
    yield* h.run;
    expect(h.bd.byId.get("b-open")?.status).toBe("closed");

    h.bd.byId.get("b-open")!.status = "open";
    yield* h.run;
    expect(h.bd.byId.get("b-open")?.status).toBe("open");

    // Behind the pruned history, it skips ahead instead of reading a gap.
    h.state.prunedThrough = 40;
    yield* h.run;
    expect(h.state.readFrom).toEqual([10, 10, settled, 40]);

    // A long stretch with no thread changes is caught up once, then not read again.
    h.state.latest = 60;
    yield* h.run;
    yield* h.run;
    expect(h.state.readFrom).toEqual([10, 10, settled, 40, 40, 60, 60]);
  }).pipe(Effect.provide(h.layer));
});

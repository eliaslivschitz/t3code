import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  type DecisionEngineDecideInput,
  type DecisionEngineDecideResult,
  DecisionEngineError,
  ProjectId,
  ThreadId,
  WorkItemId,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import { TestClock } from "effect/testing";

import * as ServerConfig from "../config.ts";
import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as WorkItemService from "./WorkItemService.ts";

type Decide = (
  input: DecisionEngineDecideInput,
) => Effect.Effect<DecisionEngineDecideResult, DecisionEngineError>;

const makeFakeEngine = () => {
  const calls: Array<DecisionEngineDecideInput> = [];
  let next: Decide = () => Effect.fail(new DecisionEngineError({ message: "unset" }));
  return {
    calls,
    respond: (decide: Decide) => {
      next = decide;
    },
    layer: Layer.succeed(DecisionEngine.DecisionEngine, {
      decide: (input) => {
        calls.push(input);
        return next(input);
      },
    }),
  };
};

const settingsWithTaskTracking = (taskTracking: boolean) =>
  Layer.mock(ServerSettings.ServerSettingsService)({
    getSettings: Effect.succeed({
      ...DEFAULT_SERVER_SETTINGS,
      decisionEngine: { ...DEFAULT_SERVER_SETTINGS.decisionEngine, taskTracking },
    }),
  });

const makeLayer = (engine?: ReturnType<typeof makeFakeEngine>, taskTracking?: boolean) =>
  WorkItemService.layer.pipe(
    Layer.provideMerge(engine?.layer ?? Layer.empty),
    Layer.provideMerge(
      taskTracking === undefined ? Layer.empty : settingsWithTaskTracking(taskTracking),
    ),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "work-items-verify-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const completion = (noul: number, gap: string): DecisionEngineDecideResult => ({
  engine: "gemini",
  model: "judge-model",
  ms: 5,
  answers: {
    complete: { type: "noul", noul, confidence: Math.max(noul, 1 - noul) },
    gap: { type: "choice", choice: gap, probabilities: { [gap]: 0.9 }, confidence: 0.9 },
  },
});

const duplicateAnswer = (choice: string, probability: number): DecisionEngineDecideResult => ({
  engine: "jev",
  model: "judge-model",
  ms: 5,
  answers: {
    duplicate: {
      type: "choice",
      choice,
      probabilities: { [choice]: probability },
      confidence: probability,
    },
  },
});

const projectId = ProjectId.make("project:verify");
const threadA = ThreadId.make("thread:verify-a");
const threadB = ThreadId.make("thread:verify-b");

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  yield* TestClock.setTime(Date.parse("2026-07-01T10:00:00.000Z"));
  yield* sql`
    INSERT INTO projection_projects (
      project_id, title, workspace_root, default_model_selection_json,
      scripts_json, created_at, updated_at, deleted_at
    )
    VALUES (
      ${projectId}, 'Verify Repo', ${path.resolve(config.baseDir, "repos/verify")},
      NULL, '[]', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', NULL
    )
  `;
  for (const threadId of [threadA, threadB]) {
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        active_provider_thread_id, created_at, updated_at, archived_at, deleted_at, payload_json
      )
      VALUES (
        ${threadId}, ${projectId}, ${`Thread ${threadId}`}, 'codex', 'full-access', 'default',
        NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', NULL, NULL, '{}'
      )
    `;
  }
});

const seedUserMessage = (threadId: ThreadId, messageId: string, text: string, at: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO orchestration_v2_projection_messages (
        message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
      )
      VALUES (
        ${messageId}, ${threadId}, NULL, NULL, 'user', 0, ${at}, ${at},
        ${JSON.stringify({ text })}
      )
    `;
  });

it.effect("startFromThread claims open tasks for the thread and skips closed or unknown ids", () =>
  Effect.gen(function* () {
    yield* seed;
    const service = yield* WorkItemService.WorkItemService;
    const todo = (yield* service.create({ title: "Todo task" })).item;
    const running = (yield* service.create({
      title: "Running elsewhere",
      status: "in_progress",
      actingThreadId: threadB,
    })).item;
    const done = (yield* service.create({ title: "Done task", status: "done" })).item;
    expect(running.activeThreadId).toBe(threadB);

    yield* service.startFromThread({
      ids: [todo.id, running.id, done.id, WorkItemId.make("work-item:missing")],
      threadId: threadA,
    });

    const after = yield* Effect.forEach([todo.id, running.id, done.id], (id) =>
      service.get({ id }).pipe(Effect.map((result) => result.item)),
    );
    expect(after.map((item) => [item.status, item.activeThreadId])).toEqual([
      ["in_progress", threadA],
      ["in_progress", threadA],
      ["done", null],
    ]);
    expect(after[0]!.revision).toBe(todo.revision + 1);
    expect(after[2]!.revision).toBe(done.revision);

    // Already claimed by this thread: no write, no revision bump.
    yield* service.startFromThread({ ids: [todo.id], threadId: threadA });
    expect((yield* service.get({ id: todo.id })).item.revision).toBe(after[0]!.revision);
  }).pipe(Effect.provide(makeLayer())),
);

it.effect(
  "listOpenForThread returns open thread-homed and thread-created tasks, in progress first",
  () =>
    Effect.gen(function* () {
      yield* seed;
      const service = yield* WorkItemService.WorkItemService;
      const homed = (yield* service.create({
        title: "Homed",
        home: { _tag: "thread", threadId: threadA },
      })).item;
      yield* TestClock.adjust("1 second");
      const createdFrom = (yield* service.create({
        title: "Created from thread",
        home: { _tag: "project", projectId },
        origin: { createdBy: "agent", creationSource: "mcp", threadId: threadA },
      })).item;
      yield* TestClock.adjust("1 second");
      const started = (yield* service.create({
        title: "Started",
        status: "in_progress",
        home: { _tag: "thread", threadId: threadA },
      })).item;
      yield* service.create({
        title: "Closed",
        status: "done",
        home: { _tag: "thread", threadId: threadA },
      });
      yield* service.create({ title: "Other thread", home: { _tag: "thread", threadId: threadB } });

      const open = yield* service.listOpenForThread(threadA);
      expect(open.map((item) => item.id)).toEqual([started.id, homed.id, createdFrom.id]);
    }).pipe(Effect.provide(makeLayer())),
);

it.effect("activeThreadId follows in_progress from a thread and stays null for human updates", () =>
  Effect.gen(function* () {
    yield* seed;
    const service = yield* WorkItemService.WorkItemService;
    const item = (yield* service.create({ title: "Track me" })).item;

    const human = (yield* service.update({ id: item.id, status: "in_progress" })).item;
    expect(human.activeThreadId).toBeNull();

    const agent = (yield* service.update({
      id: item.id,
      status: "in_progress",
      actingThreadId: threadA,
    })).item;
    expect(agent.activeThreadId).toBe(threadA);
    expect(agent.revision).toBe(human.revision + 1);

    // Unrelated edits keep the active thread; leaving in_progress clears it.
    const renamed = (yield* service.update({ id: item.id, title: "Track me (renamed)" })).item;
    expect(renamed.activeThreadId).toBe(threadA);
    const paused = (yield* service.update({ id: item.id, status: "todo" })).item;
    expect(paused.activeThreadId).toBeNull();
  }).pipe(Effect.provide(makeLayer())),
);

it.effect("submitCompletion maps judge answers to accepted, rejected, and needs_owner", () => {
  const engine = makeFakeEngine();
  return Effect.gen(function* () {
    yield* seed;
    const service = yield* WorkItemService.WorkItemService;
    yield* seedUserMessage(threadA, "m1", "Please fix the CSV export.", "2026-07-01T09:00:00.000Z");
    yield* seedUserMessage(threadA, "m2", "Also use UTC timestamps.", "2026-07-01T09:05:00.000Z");

    // Rejected: low probability; todo moves to in_progress and is claimed by the submitting thread.
    const rejectedItem = (yield* service.create({ title: "Fix CSV export", notes: "UTC please" }))
      .item;
    engine.respond(() => Effect.succeed(completion(0.2, "partial")));
    const rejected = yield* service.submitCompletion({
      id: rejectedItem.id,
      claim: "Changed the formatter.",
      threadId: threadA,
    });
    expect(rejected.verdict).toBe("rejected");
    expect(rejected.gap).toBe("partial");
    expect(rejected.item.status).toBe("in_progress");
    expect(rejected.item.activeThreadId).toBe(threadA);
    expect(rejected.item.review).toMatchObject({ verdict: "rejected", gap: "partial" });

    const state = engine.calls[0]!.state;
    expect(state).toContain("Title: Fix CSV export");
    expect(state).toContain("UTC please");
    expect(state.indexOf("Please fix the CSV export.")).toBeLessThan(
      state.indexOf("Also use UTC timestamps."),
    );
    expect(state).toContain("# The agent's own claim (unverified)\nChanged the formatter.");
    expect(Object.keys(engine.calls[0]!.questions).toSorted()).toEqual(["complete", "gap"]);

    // High probability but the gap judge says partial: the owner decides.
    engine.respond(() => Effect.succeed(completion(0.9, "partial")));
    const mixed = yield* service.submitCompletion({
      id: rejectedItem.id,
      claim: "Changed the formatter and added a test.",
      threadId: threadA,
    });
    expect(mixed.verdict).toBe("needs_owner");
    expect(mixed.gap).toBe("partial");
    expect(mixed.item.status).toBe("in_progress");

    // Accepted: done, completedAt set, active thread cleared.
    engine.respond(() => Effect.succeed(completion(0.92, "complete")));
    const accepted = yield* service.submitCompletion({
      id: rejectedItem.id,
      claim: "Formatter emits ISO UTC; vp test run csv.test.ts passes.",
      threadId: threadA,
    });
    expect(accepted.verdict).toBe("accepted");
    expect(accepted.gap).toBeNull();
    expect(accepted.item.status).toBe("done");
    expect(accepted.item.completedAt).not.toBeNull();
    expect(accepted.item.activeThreadId).toBeNull();
    expect(accepted.item.review).toMatchObject({ verdict: "accepted", gap: null });

    const detail = (yield* service.get({ id: rejectedItem.id })).item;
    expect(detail.verifications.map((entry) => entry.verdict)).toEqual([
      "accepted",
      "needs_owner",
      "rejected",
    ]);
    expect(detail.verifications[0]).toMatchObject({
      engine: "gemini",
      model: "judge-model",
      probability: 0.92,
      threadId: threadA,
      claim: "Formatter emits ISO UTC; vp test run csv.test.ts passes.",
    });

    // Submitting an already-done task does not ask the judge again.
    const callsBefore = engine.calls.length;
    const again = yield* service.submitCompletion({
      id: rejectedItem.id,
      claim: "Done.",
      threadId: threadA,
    });
    expect(again.verdict).toBe("accepted");
    expect(engine.calls.length).toBe(callsBefore);
  }).pipe(Effect.provide(makeLayer(engine)));
});

it.effect("submitCompletion falls back to needs_owner on judge errors and timeouts", () => {
  const engine = makeFakeEngine();
  return Effect.gen(function* () {
    yield* seed;
    const service = yield* WorkItemService.WorkItemService;
    const item = (yield* service.create({ title: "Needs a judge" })).item;

    engine.respond(() =>
      Effect.fail(
        new DecisionEngineError({
          engine: "jev",
          reason: "not_configured",
          message: "Set the jev key",
        }),
      ),
    );
    const notConfigured = yield* service.submitCompletion({
      id: item.id,
      claim: "All done.",
      threadId: null,
    });
    expect(notConfigured.verdict).toBe("needs_owner");
    expect(notConfigured.gap).toBeNull();
    expect(notConfigured.item.status).toBe("in_progress");
    expect(notConfigured.item.activeThreadId).toBeNull();

    const judging = yield* Deferred.make<void>();
    engine.respond(() => Deferred.succeed(judging, undefined).pipe(Effect.andThen(Effect.never)));
    const fiber = yield* service
      .submitCompletion({ id: item.id, claim: "All done, really.", threadId: threadA })
      .pipe(Effect.forkChild);
    yield* Deferred.await(judging);
    yield* Effect.yieldNow;
    yield* TestClock.adjust("16 seconds");
    const timedOut = yield* Fiber.join(fiber);
    expect(timedOut.verdict).toBe("needs_owner");
    // An existing in_progress task without an active thread is claimed by the submitter.
    expect(timedOut.item.activeThreadId).toBe(threadA);

    const detail = (yield* service.get({ id: item.id })).item;
    expect(detail.verifications).toHaveLength(2);
    expect(detail.verifications[0]).toMatchObject({
      verdict: "needs_owner",
      probability: null,
      engine: null,
      model: null,
    });
  }).pipe(Effect.provide(makeLayer(engine)));
});

it.effect("submitCompletion without a Decision Engine service asks the owner", () =>
  Effect.gen(function* () {
    yield* seed;
    const service = yield* WorkItemService.WorkItemService;
    const item = (yield* service.create({ title: "No judge here" })).item;
    const result = yield* service.submitCompletion({ id: item.id, claim: "Done.", threadId: null });
    expect(result.verdict).toBe("needs_owner");
    expect(result.item.review?.verdict).toBe("needs_owner");
  }).pipe(Effect.provide(makeLayer())),
);

it.effect("createDeduped returns a confident duplicate and otherwise creates", () => {
  const engine = makeFakeEngine();
  return Effect.gen(function* () {
    yield* seed;
    const service = yield* WorkItemService.WorkItemService;
    const sql = yield* SqlClient.SqlClient;
    const countRows = () =>
      sql<{ readonly n: number }>`SELECT COUNT(*) AS n FROM work_items`.pipe(
        Effect.map((rows) => Number(rows[0]?.n ?? 0)),
      );
    const threadHome = { _tag: "thread" as const, threadId: threadA };

    // No open candidates: the judge is not asked.
    const first = yield* service.createDeduped({ title: "Fix login redirect", home: threadHome });
    expect(first.duplicate).toBe(false);
    expect(engine.calls).toHaveLength(0);
    // Tasks elsewhere are not candidates; created-from-thread tasks are.
    yield* service.create({
      title: "Other thread task",
      home: { _tag: "thread", threadId: threadB },
    });
    const fromThread = (yield* service.create({
      title: "Write release notes",
      home: { _tag: "environment" },
      origin: { createdBy: "agent", creationSource: "mcp", threadId: threadA },
    })).item;

    engine.respond(() => Effect.succeed(duplicateAnswer(first.item.id, 0.9)));
    const before = yield* countRows();
    const hit = yield* service.createDeduped({
      title: "Login redirect is broken",
      home: threadHome,
    });
    expect(hit).toMatchObject({ duplicate: true, item: { id: first.item.id } });
    expect(yield* countRows()).toBe(before);
    const criteria = (
      engine.calls[0]!.questions.duplicate as { readonly criteria: Record<string, string> }
    ).criteria;
    expect(Object.keys(criteria).toSorted()).toEqual(
      ["new", first.item.id, fromThread.id].toSorted(),
    );

    // Low confidence, `new`, or a judge error all create normally.
    engine.respond(() => Effect.succeed(duplicateAnswer(first.item.id, 0.6)));
    expect((yield* service.createDeduped({ title: "Similar A", home: threadHome })).duplicate).toBe(
      false,
    );
    engine.respond(() => Effect.succeed(duplicateAnswer("new", 0.95)));
    expect((yield* service.createDeduped({ title: "Similar B", home: threadHome })).duplicate).toBe(
      false,
    );
    engine.respond(() => Effect.fail(new DecisionEngineError({ message: "boom" })));
    expect((yield* service.createDeduped({ title: "Similar C", home: threadHome })).duplicate).toBe(
      false,
    );
    expect(yield* countRows()).toBe(before + 3);
  }).pipe(Effect.provide(makeLayer(engine)));
});

it.effect("an owner status change clears the review so a reopened task asks nothing stale", () => {
  const engine = makeFakeEngine();
  return Effect.gen(function* () {
    yield* seed;
    const service = yield* WorkItemService.WorkItemService;
    const item = (yield* service.create({ title: "Ship the export" })).item;
    engine.respond(() => Effect.succeed(completion(0.5, "partial")));
    const pending = yield* service.submitCompletion({
      id: item.id,
      claim: "Mostly done.",
      threadId: threadA,
    });
    expect(pending.item.review?.verdict).toBe("needs_owner");

    const reopened = (yield* service.update({ id: item.id, status: "todo" })).item;
    expect(reopened.review).toBeNull();
    const restarted = yield* service.startFromThread({ ids: [item.id], threadId: threadA });
    expect(restarted).toBeUndefined();
    const afterRun = (yield* service.get({ id: item.id })).item;
    expect(afterRun.status).toBe("in_progress");
    expect(afterRun.review).toBeNull();
    // History keeps the old claim even though the badge is gone.
    expect(afterRun.verifications).toHaveLength(1);

    // A title-only edit is not a status change and keeps a live review.
    engine.respond(() => Effect.succeed(completion(0.5, "partial")));
    yield* service.submitCompletion({ id: item.id, claim: "Again.", threadId: threadA });
    const renamed = (yield* service.update({ id: item.id, title: "Ship the CSV export" })).item;
    expect(renamed.review?.verdict).toBe("needs_owner");
  }).pipe(Effect.provide(makeLayer(engine)));
});

it.effect("a task the owner cancels while the judge runs stays canceled", () => {
  const engine = makeFakeEngine();
  return Effect.gen(function* () {
    yield* seed;
    const service = yield* WorkItemService.WorkItemService;
    const item = (yield* service.create({ title: "Maybe later", status: "in_progress" })).item;
    const judging = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    engine.respond(() =>
      Deferred.succeed(judging, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
        Effect.as(completion(0.95, "complete")),
      ),
    );
    const fiber = yield* service
      .submitCompletion({ id: item.id, claim: "Done and tested.", threadId: threadA })
      .pipe(Effect.forkChild);
    yield* Deferred.await(judging);
    yield* service.update({ id: item.id, status: "canceled" });
    yield* Deferred.succeed(release, undefined);
    const result = yield* Fiber.join(fiber);

    expect(result.item.status).toBe("canceled");
    expect(result.verdict).toBe("rejected");
    expect(result.item.review).toBeNull();
    const detail = (yield* service.get({ id: item.id })).item;
    expect(detail.status).toBe("canceled");
    expect(detail.verifications[0]?.verdict).toBe("accepted");

    // A canceled task is never judged again.
    const callsBefore = engine.calls.length;
    const again = yield* service.submitCompletion({ id: item.id, claim: "x", threadId: null });
    expect(again.item.status).toBe("canceled");
    expect(engine.calls.length).toBe(callsBefore);
  }).pipe(Effect.provide(makeLayer(engine)));
});

it.effect("with task tracking off nothing reaches the engine and claims wait for the owner", () => {
  const engine = makeFakeEngine();
  engine.respond(() => Effect.succeed(completion(0.99, "complete")));
  return Effect.gen(function* () {
    yield* seed;
    const service = yield* WorkItemService.WorkItemService;
    const item = (yield* service.create({ title: "Private work" })).item;
    const result = yield* service.submitCompletion({
      id: item.id,
      claim: "Done.",
      threadId: threadA,
    });
    expect(result.verdict).toBe("needs_owner");
    expect(result.item.status).toBe("in_progress");
    const deduped = yield* service.createDeduped({
      title: "Private work",
      origin: { createdBy: "agent", creationSource: "mcp", threadId: null },
    });
    expect(deduped.duplicate).toBe(false);
    expect(engine.calls).toHaveLength(0);
  }).pipe(Effect.provide(makeLayer(engine, false)));
});

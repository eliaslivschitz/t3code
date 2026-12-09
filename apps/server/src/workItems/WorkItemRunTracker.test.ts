import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  DecisionEngineError,
  type DecisionEngineDecideInput,
  type DecisionEngineDecideResult,
  EventId,
  MessageId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  ProviderInstanceId,
  RunId,
  ThreadId,
  WorkItemId,
  WorkItemSummary,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as WorkItemRunTracker from "./WorkItemRunTracker.ts";
import * as WorkItemService from "./WorkItemService.ts";

const threadId = ThreadId.make("thread:tracker");
const otherThreadId = ThreadId.make("thread:other");
const startedAt = DateTime.makeUnsafe("2026-12-01T10:00:00.000Z");
const decodeTask = Schema.decodeUnknownSync(WorkItemSummary);

const task = (id: string, title: string, status: "todo" | "in_progress", active?: ThreadId) =>
  decodeTask({
    id,
    title,
    status,
    home: { _tag: "thread", threadId },
    resolvedProjectId: null,
    parentId: null,
    sortKey: "a0",
    origin: { createdBy: "user", creationSource: "web", threadId },
    children: { total: 0, closed: 0 },
    revision: 1,
    createdAt: "2026-12-01T09:00:00.000Z",
    updatedAt: "2026-12-01T09:00:00.000Z",
    completedAt: null,
    activeThreadId: active ?? null,
  });

const runStarted = (runId: string, at: DateTime.Utc | null = startedAt) =>
  ({
    id: EventId.make(`event:${runId}`),
    type: "run.updated",
    threadId,
    runId: RunId.make(runId),
    occurredAt: startedAt,
    payload: {
      id: RunId.make(runId),
      threadId,
      ordinal: 1,
      providerInstanceId: ProviderInstanceId.make("codex"),
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.1-codex" },
      providerThreadId: null,
      userMessageId: MessageId.make(`message:${runId}`),
      rootNodeId: null,
      activeAttemptId: null,
      status: at === null ? "queued" : "running",
      requestedAt: startedAt,
      startedAt: at,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
    },
  }) satisfies OrchestrationV2DomainEvent;

const userMessage = (text: string): OrchestrationV2ConversationMessage => ({
  id: MessageId.make("message:run"),
  threadId,
  runId: null,
  nodeId: null,
  role: "user",
  text,
  attachments: [],
  streaming: false,
  createdAt: startedAt,
  updatedAt: startedAt,
  createdBy: "user",
  creationSource: "web",
});

const makeHarness = (input: {
  readonly tasks: ReadonlyArray<WorkItemSummary>;
  readonly decide: (
    request: DecisionEngineDecideInput,
  ) => Effect.Effect<DecisionEngineDecideResult, DecisionEngineError>;
  readonly text?: string;
  readonly taskTracking?: boolean;
}) => {
  const decided: Array<DecisionEngineDecideInput> = [];
  const started: Array<WorkItemService.WorkItemStartFromThreadInput> = [];
  const layer = WorkItemRunTracker.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(Orchestrator.OrchestratorV2)({}),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getRunMessage: () => Effect.succeed(userMessage(input.text ?? "Fix the login bug")),
        }),
        Layer.mock(WorkItemService.WorkItemService)({
          listOpenForThread: () => Effect.succeed(input.tasks),
          startFromThread: (request) => Effect.sync(() => void started.push(request)),
        }),
        Layer.mock(DecisionEngine.DecisionEngine)({
          decide: (request) => Effect.suspend(() => (decided.push(request), input.decide(request))),
        }),
        input.taskTracking === undefined
          ? Layer.empty
          : Layer.mock(ServerSettings.ServerSettingsService)({
              getSettings: Effect.succeed({
                ...DEFAULT_SERVER_SETTINGS,
                decisionEngine: {
                  ...DEFAULT_SERVER_SETTINGS.decisionEngine,
                  taskTracking: input.taskTracking,
                },
              }),
            }),
      ),
    ),
  );
  return { layer, decided, started };
};

const answers = (byKey: Record<string, number>): DecisionEngineDecideResult => ({
  engine: "jev",
  model: "test",
  ms: 1,
  answers: Object.fromEntries(
    Object.entries(byKey).map(([key, noul]) => [
      key,
      { type: "noul" as const, noul, confidence: 1 },
    ]),
  ),
});

it.effect("starts the tasks the run's message asks for, on this thread", () => {
  const harness = makeHarness({
    tasks: [task("item:login", "Fix login bug", "todo"), task("item:docs", "Write docs", "todo")],
    decide: () => Effect.succeed(answers({ t0: 0.92, t1: 0.1 })),
  });
  return Effect.gen(function* () {
    yield* (yield* WorkItemRunTracker.WorkItemRunTracker).handle(runStarted("run:1"));
    assert.strictEqual(harness.decided.length, 1);
    assert.include(harness.decided[0]!.state, "Fix the login bug");
    assert.include(harness.decided[0]!.questions.t0!.instructions, "Fix login bug");
    assert.deepStrictEqual(harness.started, [{ ids: [WorkItemId.make("item:login")], threadId }]);
  }).pipe(Effect.provide(harness.layer));
});

it.effect("asks nothing when the thread has no open tasks to start", () => {
  const harness = makeHarness({
    // Already in progress on this thread: nothing left to mark.
    tasks: [task("item:login", "Fix login bug", "in_progress", threadId)],
    decide: () => Effect.succeed(answers({ t0: 1 })),
  });
  return Effect.gen(function* () {
    yield* (yield* WorkItemRunTracker.WorkItemRunTracker).handle(runStarted("run:1"));
    assert.strictEqual(harness.decided.length, 0);
    assert.strictEqual(harness.started.length, 0);
  }).pipe(Effect.provide(harness.layer));
});

it.effect("claims a task another thread was working on", () => {
  const harness = makeHarness({
    tasks: [task("item:login", "Fix login bug", "in_progress", otherThreadId)],
    decide: () => Effect.succeed(answers({ t0: 0.8 })),
  });
  return Effect.gen(function* () {
    yield* (yield* WorkItemRunTracker.WorkItemRunTracker).handle(runStarted("run:1"));
    assert.deepStrictEqual(harness.started, [{ ids: [WorkItemId.make("item:login")], threadId }]);
  }).pipe(Effect.provide(harness.layer));
});

it.effect("changes nothing when the decision engine fails or is not set up", () => {
  const failing = makeHarness({
    tasks: [task("item:login", "Fix login bug", "todo")],
    decide: () => Effect.fail(new DecisionEngineError({ message: "quota" })),
  });
  const unconfigured = makeHarness({
    tasks: [task("item:login", "Fix login bug", "todo")],
    decide: () =>
      Effect.fail(new DecisionEngineError({ message: "no key", reason: "not_configured" })),
  });
  const track = WorkItemRunTracker.WorkItemRunTracker.use((tracker) =>
    tracker.handle(runStarted("run:1")),
  );
  return Effect.gen(function* () {
    yield* track.pipe(Effect.provide(failing.layer));
    yield* track.pipe(Effect.provide(unconfigured.layer));
    assert.strictEqual(failing.decided.length, 1);
    assert.strictEqual(unconfigured.decided.length, 1);
    assert.strictEqual(failing.started.length + unconfigured.started.length, 0);
  });
});

it.effect("tracks a run once, however often it reports started, and not before it starts", () => {
  const harness = makeHarness({
    tasks: [task("item:login", "Fix login bug", "todo")],
    decide: () => Effect.succeed(answers({ t0: 0.9 })),
  });
  return Effect.gen(function* () {
    const tracker = yield* WorkItemRunTracker.WorkItemRunTracker;
    yield* tracker.handle(runStarted("run:1", null));
    yield* tracker.handle(runStarted("run:1"));
    yield* tracker.handle(runStarted("run:1"));
    assert.strictEqual(harness.decided.length, 1);
    assert.strictEqual(harness.started.length, 1);
  }).pipe(Effect.provide(harness.layer));
});

it.effect("leaves slash commands alone", () => {
  const harness = makeHarness({
    tasks: [task("item:login", "Fix login bug", "todo")],
    decide: () => Effect.succeed(answers({ t0: 0.9 })),
    text: "/compact",
  });
  return Effect.gen(function* () {
    yield* (yield* WorkItemRunTracker.WorkItemRunTracker).handle(runStarted("run:1"));
    assert.strictEqual(harness.decided.length, 0);
  }).pipe(Effect.provide(harness.layer));
});

it.effect("sends nothing to the engine when task tracking is turned off", () => {
  const harness = makeHarness({
    tasks: [task("item:login", "Fix login bug", "todo")],
    decide: () => Effect.succeed(answers({ t0: 1 })),
    taskTracking: false,
  });
  return Effect.gen(function* () {
    yield* (yield* WorkItemRunTracker.WorkItemRunTracker).handle(runStarted("run:1"));
    assert.strictEqual(harness.decided.length, 0);
    assert.strictEqual(harness.started.length, 0);
  }).pipe(Effect.provide(harness.layer));
});

it.effect("still tracks when task tracking is on", () => {
  const harness = makeHarness({
    tasks: [task("item:login", "Fix login bug", "todo")],
    decide: () => Effect.succeed(answers({ t0: 1 })),
    taskTracking: true,
  });
  return Effect.gen(function* () {
    yield* (yield* WorkItemRunTracker.WorkItemRunTracker).handle(runStarted("run:1"));
    assert.strictEqual(harness.decided.length, 1);
    assert.strictEqual(harness.started.length, 1);
  }).pipe(Effect.provide(harness.layer));
});

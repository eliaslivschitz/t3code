import { expect, it } from "@effect/vitest";
import {
  EventId,
  type MessageId,
  MessageId as MessageIdSchema,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  DecisionEngineError,
  type DecisionEngineDecideInput,
  type DecisionEngineDecideResult,
} from "@t3tools/contracts/decisionEngine";
import {
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  OrchestrationV2ConversationMessage,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";
import * as LifecycleHooks from "../lifecycleHooks/LifecycleHooks.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import BeadsTurnJudgeMigration from "../persistence/Migrations/138_BeadsTurnJudge.ts";
import * as ServerSettings from "../serverSettings.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as BeadsService from "./BeadsService.ts";
import * as BeadsTurnJudge from "./BeadsTurnJudge.ts";

const decodeTurnItem = Schema.decodeSync(OrchestrationV2TurnItem);
const decodeMessage = Schema.decodeSync(OrchestrationV2ConversationMessage);

const threadId = ThreadId.make("thread:judge");
const projectId = ProjectId.make("project:judge");
const instanceId = ProviderInstanceId.make("codex");
const userMessageId: MessageId = MessageIdSchema.make("message:judge-source");
const sourceText = "Fix the login redirect and add a test for it";
const runId = RunId.make("run:judge");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };

type Open = { readonly id: string; readonly title: string; readonly description: string };

/** A bead the way bd lists it, stamped with the user message that asked for it. */
const openBead = (bead: Open) => ({
  id: bead.id,
  title: bead.title,
  status: "open",
  priority: 2,
  issue_type: "task",
  assignee: null,
  description: bead.description,
  metadata: { t3_thread: threadId, t3_message: userMessageId },
});

const commandItem = (run: OrchestrationV2Run) =>
  decodeTurnItem({
    type: "command_execution",
    id: TurnItemId.make("item:judge-command"),
    threadId,
    runId: run.id,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: run.requestedAt,
    input: "bun test",
    exitCode: 0,
  });

const noul = (value: number, confidence: number) => ({
  type: "noul" as const,
  noul: value,
  confidence,
});

const verdicts = (
  answers: Record<string, ReturnType<typeof noul>>,
): DecisionEngineDecideResult => ({
  engine: "jev",
  model: "judge-model",
  answers,
  ms: 1,
});

interface HarnessOptions {
  readonly beads?: ReadonlyArray<
    Omit<ReturnType<typeof openBead>, "assignee"> & {
      readonly assignee: string | null;
      readonly labels?: unknown;
    }
  >;
  readonly answer?: (
    input: DecisionEngineDecideInput,
  ) => Effect.Effect<DecisionEngineDecideResult, DecisionEngineError>;
  /** Items the completed run wrote; a chat-only run has none. */
  readonly workItems?: boolean;
  /** Runs on the thread besides the one under judgment. */
  readonly otherRuns?: ReadonlyArray<OrchestrationV2Run>;
  /** Simulated LifecycleHooks decisionFor state, to verify anti-duplication. */
  readonly lifecycleDecision?: "none" | "pending" | "made";
  /** Whether unified lifecycle hooks are enabled in ServerSettings. */
  readonly unifiedEnabled?: boolean;
}

const harness = (options: HarnessOptions = {}) => {
  const requests: Array<{
    readonly projectId: ProjectId;
    readonly request: BeadsService.BeadsHttpRequest;
  }> = [];
  const decides: Array<DecisionEngineDecideInput> = [];
  const shell = {
    ...liveThreadShell(threadId, { activeRunId: null }),
    projectId,
    status: "completed" as const,
  };
  const otherRuns = options.otherRuns ?? [];

  // The run under judgment is built in each test; the store reads it through this slot.
  let current: OrchestrationV2Run | null = null;
  const runs = () => (current === null ? otherRuns : [current, ...otherRuns]);
  const messages = [
    {
      id: userMessageId,
      threadId,
      runId,
      nodeId: null,
      role: "user" as const,
      text: sourceText,
      attachments: [],
      streaming: false,
      createdBy: "user" as const,
      creationSource: "web" as const,
      createdAt: DateTime.makeUnsafe("2026-12-09T00:00:00.000Z"),
      updatedAt: DateTime.makeUnsafe("2026-12-09T00:00:00.000Z"),
    },
  ];
  const turnItems = (run: OrchestrationV2Run | null) =>
    run !== null && options.workItems === true ? [commandItem(run)] : [];

  const layer = BeadsTurnJudge.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.mock(Orchestrator.OrchestratorV2)({}),
        Layer.succeed(ProjectionStore.ProjectionStoreV2, {
          getThreadShell: () => Effect.succeed(shell),
          getMessagesById: (_threadId: ThreadId, ids: ReadonlyArray<MessageId>) =>
            Effect.succeed(
              new Map(
                messages
                  .filter((message) => ids.includes(message.id))
                  .map((message) => [message.id, decodeMessage(message)]),
              ),
            ),
          getThreadRecords: (
            _threadId: ThreadId,
            fields: ReadonlyArray<string>,
            filter: ProjectionStore.ProjectionRecordFilter | undefined,
          ) => {
            const selected = runs().filter(
              (run) => filter?.runStatuses === undefined || filter.runStatuses.includes(run.status),
            );
            return Effect.succeed({
              thread: shell,
              runs: fields.includes("runs") ? selected : [],
              messages: [],
            });
          },
          getTurnItemTail: (
            _threadId: ThreadId,
            input: Parameters<ProjectionStore.ProjectionStoreV2["Service"]["getTurnItemTail"]>[1],
          ) =>
            Effect.succeed(
              turnItems(current).filter(
                (item) =>
                  input.runIds.includes(item.runId) &&
                  (input.before === undefined || item.ordinal < input.before.ordinal),
              ),
            ),
        } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
        Layer.succeed(BeadsService.BeadsService, {
          request: (project: ProjectId, request: BeadsService.BeadsHttpRequest) => {
            requests.push({ projectId: project, request });
            return Effect.succeed(
              request.method === "GET" ? { has_more: false, items: options.beads ?? [] } : {},
            );
          },
        } as unknown as BeadsService.BeadsService["Service"]),
        Layer.succeed(DecisionEngine.DecisionEngine, {
          decide: (input: DecisionEngineDecideInput) => {
            decides.push(input);
            return options.answer?.(input) ?? Effect.succeed(verdicts({}));
          },
        }),
        ...(options.lifecycleDecision === undefined
          ? []
          : [
              Layer.succeed(LifecycleHooks.LifecycleHooks, {
                decisionFor: () => Effect.succeed(options.lifecycleDecision!),
              } as unknown as LifecycleHooks.LifecycleHooks["Service"]),
            ]),
        ServerSettings.layerTest({
          beads: { enabled: true },
          decisionEngine: { engine: "jev", jevKey: "judge-key" },
          lifecycleHooks: { unified: { enabled: options.unifiedEnabled === true } },
        }),
        Layer.effectDiscard(BeadsTurnJudgeMigration).pipe(
          Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
        ),
      ),
    ),
  );

  /** Settles a run on the thread and hands its event to the judge. */
  const finish = Effect.fn("judgeTest.finish")(function* (
    status: OrchestrationV2Run["status"] = "completed",
    id = runId,
  ) {
    const now = yield* DateTime.now;
    const run: OrchestrationV2Run = {
      id,
      threadId,
      ordinal: 2,
      providerInstanceId: instanceId,
      modelSelection,
      providerThreadId: null,
      userMessageId,
      rootNodeId: null,
      activeAttemptId: null,
      status,
      requestedAt: now,
      startedAt: now,
      completedAt: now,
      checkpointId: null,
      contextHandoffId: null,
    };
    current = run;
    shell.latestRunId = id;
    const event = {
      id: EventId.make(`event:${id}`),
      threadId,
      occurredAt: now,
      type: "run.updated",
      runId: run.id,
      payload: run,
    } satisfies OrchestrationV2DomainEvent;
    const judge = yield* BeadsTurnJudge.BeadsTurnJudge;
    yield* judge.handle(event);
  });

  const closes = () =>
    requests.filter(
      (entry) => entry.request.method === "POST" && entry.request.path.endsWith(":close"),
    );

  return { layer, shell, finish, requests, decides, closes };
};

const judged = (id: string) => ({ id, title: `Task ${id}`, description: "" });

it.effect(
  "ignores repeated terminal updates across restarts and closes the same claim once on resume",
  () => {
    const h = harness({
      beads: [
        { ...openBead(judged("mine")), status: "in_progress", assignee: `t3:${threadId}` },
        { ...openBead(judged("taken")), status: "in_progress", assignee: "t3:other" },
        { ...openBead(judged("held")), labels: ["waiting-owner"] },
      ],
      workItems: true,
      answer: () =>
        Effect.succeed(verdicts({ mine: noul(1, 1), taken: noul(1, 1), held: noul(1, 1) })),
    });
    return Effect.gen(function* () {
      h.shell.pendingBackgroundTasks = [{ taskId: "build", kind: "command", awaited: true }];
      yield* h.finish();
      yield* TestClock.adjust("1 second");
      yield* h.finish().pipe(Effect.provide(Layer.fresh(BeadsTurnJudge.layer)));
      h.shell.pendingBackgroundTasks = [];
      yield* h.finish().pipe(Effect.provide(Layer.fresh(BeadsTurnJudge.layer)));
      h.shell.blockedOnThreadWait = true;
      yield* h.finish("completed", RunId.make("waiting"));
      h.shell.blockedOnThreadWait = false;
      h.shell.pendingRuntimeRequest = {
        id: RuntimeRequestId.make("input"),
        kind: "user_input",
        createdAt: yield* DateTime.now,
      };
      yield* h.finish("completed", RunId.make("asking"));
      expect(h.decides).toEqual([]);
      h.shell.pendingRuntimeRequest = null;
      yield* h.finish("completed", RunId.make("resumed"));
      yield* h.finish("completed", RunId.make("resumed"));
      yield* TestClock.adjust("1 second");
      yield* h
        .finish("completed", RunId.make("resumed"))
        .pipe(Effect.provide(Layer.fresh(BeadsTurnJudge.layer)));
      expect(h.decides.map((input) => Object.keys(input.questions))).toEqual([["mine"]]);
      expect(
        h.requests
          .filter(({ request }) => request.method !== "GET")
          .map(({ request }) => request.path),
      ).toEqual(["/issues/mine:close"]);
    }).pipe(Effect.provide(h.layer));
  },
);

it.effect("discards a verdict when work starts while deciding", () => {
  const h = harness({
    beads: [openBead(judged("app-j1"))],
    workItems: true,
    answer: () => {
      h.shell.pendingBackgroundTasks = [{ taskId: "job", kind: "background_task" }];
      return Effect.succeed(verdicts({ "app-j1": noul(1, 1) }));
    },
  });
  return Effect.gen(function* () {
    yield* h.finish();
    expect(h.decides).toHaveLength(1);
    expect(h.closes()).toEqual([]);
  }).pipe(Effect.provide(h.layer));
});

it.effect("closes a bead the engine is sure is done and confident about", () => {
  const h = harness({
    beads: [openBead(judged("app-j1"))],
    workItems: true,
    answer: () => Effect.succeed(verdicts({ "app-j1": noul(0.95, 0.6) })),
  });
  return Effect.gen(function* () {
    yield* h.finish();
    expect(h.closes()).toEqual([
      {
        projectId,
        request: {
          method: "POST",
          path: "/issues/app-j1:close",
          expectedAssignee: null,
          body: expect.objectContaining({ actor: "t3:judge" }),
        },
      },
    ]);
    expect(h.closes()[0]?.request.body).toMatchObject({
      reason: expect.stringMatching(/^Judged done after this thread's turn /),
    });
  }).pipe(Effect.provide(h.layer));
});

it.effect("leaves a bead open that the engine does not judge done, and writes nothing", () => {
  const h = harness({
    beads: [openBead(judged("app-j1"))],
    workItems: true,
    answer: () => Effect.succeed(verdicts({ "app-j1": noul(0.4, 0.9) })),
  });
  return Effect.gen(function* () {
    yield* h.finish();
    expect(h.decides).toHaveLength(1);
    // The engine answered, but the bead needs a 0.8 done score: only reads happened.
    expect(h.requests.map((entry) => entry.request.method)).toEqual(["GET"]);
    expect(h.closes()).toEqual([]);
  }).pipe(Effect.provide(h.layer));
});

it.effect("leaves a bead open when the engine is not confident enough in its answer", () => {
  const h = harness({
    beads: [openBead(judged("app-j1"))],
    workItems: true,
    answer: () => Effect.succeed(verdicts({ "app-j1": noul(0.95, 0.5) })),
  });
  return Effect.gen(function* () {
    yield* h.finish();
    expect(h.closes()).toEqual([]);
  }).pipe(Effect.provide(h.layer));
});

it.effect("leaves an owner-closes bead to the owner and asks the engine nothing", () => {
  const h = harness({
    beads: [{ ...openBead(judged("app-voice")), labels: ["owner-closes"] }],
    workItems: true,
    answer: () => Effect.succeed(verdicts({ "app-voice": noul(0.99, 0.9) })),
  });
  return Effect.gen(function* () {
    yield* h.finish();
    expect(h.decides).toEqual([]);
    expect(h.closes()).toEqual([]);
  }).pipe(Effect.provide(h.layer));
});

it.effect("asks the engine nothing when the thread has no open beads", () => {
  const h = harness({ beads: [], workItems: true });
  return Effect.gen(function* () {
    yield* h.finish();
    expect(h.decides).toEqual([]);
    expect(h.closes()).toEqual([]);
  }).pipe(Effect.provide(h.layer));
});

it.effect("is not called for a chat-only run", () => {
  const h = harness({ beads: [openBead(judged("app-j1"))] });
  return Effect.gen(function* () {
    yield* h.finish();
    expect(h.requests).toEqual([]);
    expect(h.decides).toEqual([]);
  }).pipe(Effect.provide(h.layer));
});

it.effect("judges nothing on a failed or interrupted run", () => {
  const h = harness({
    beads: [openBead(judged("app-j1"))],
    workItems: true,
    answer: () => Effect.succeed(verdicts({ "app-j1": noul(0.95, 0.95) })),
  });
  return Effect.gen(function* () {
    yield* h.finish("failed");
    yield* h.finish("interrupted");
    yield* h.finish("cancelled");
    expect(h.requests).toEqual([]);
    expect(h.decides).toEqual([]);
  }).pipe(Effect.provide(h.layer));
});

it.effect("waits while another run on the thread is queued", () => {
  const queued: OrchestrationV2Run = {
    id: RunId.make("run:judge-queued"),
    threadId,
    ordinal: 3,
    providerInstanceId: instanceId,
    modelSelection,
    providerThreadId: null,
    userMessageId: MessageIdSchema.make("message:judge-queued"),
    rootNodeId: null,
    activeAttemptId: null,
    status: "queued",
    requestedAt: DateTime.makeUnsafe("2026-12-09T00:00:00.000Z"),
    startedAt: null,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  };
  const h = harness({
    beads: [openBead(judged("app-j1"))],
    workItems: true,
    otherRuns: [queued],
    answer: () => Effect.succeed(verdicts({ "app-j1": noul(0.95, 0.95) })),
  });
  return Effect.gen(function* () {
    yield* h.finish();
    expect(h.requests).toEqual([]);
    expect(h.decides).toEqual([]);
  }).pipe(Effect.provide(h.layer));
});

it.effect("closes nothing when the engine fails", () => {
  const h = harness({
    beads: [openBead(judged("app-j1"))],
    workItems: true,
    answer: () =>
      Effect.fail(new DecisionEngineError({ message: "jev is unreachable", engine: "jev" })),
  });
  return Effect.gen(function* () {
    yield* h.finish();
    expect(h.decides).toHaveLength(1);
    expect(h.closes()).toEqual([]);
  }).pipe(Effect.provide(h.layer));
});

it.effect(
  "asks one question per open bead in a single decide call, quoting the user's prompt",
  () => {
    const h = harness({
      beads: [openBead(judged("app-j1")), openBead(judged("app-j2"))],
      workItems: true,
      answer: () => Effect.succeed(verdicts({})),
    });
    return Effect.gen(function* () {
      yield* h.finish();
      expect(h.decides).toHaveLength(1);
      expect(Object.keys(h.decides[0]?.questions ?? {})).toEqual(["app-j1", "app-j2"]);
      expect(h.decides[0]?.state).toContain(sourceText);
    }).pipe(Effect.provide(h.layer));
  },
);

it.effect(
  "yields to lifecycle decision hooks only when unified hooks are enabled, never when off with a custom decision rule",
  () =>
    Effect.gen(function* () {
      // 1. Unified hooks OFF + custom decision rule active -> BeadsTurnJudge STILL judges and closes Beads.
      const customRuleOnly = harness({
        beads: [openBead(judged("app-j1"))],
        workItems: true,
        lifecycleDecision: "pending",
        unifiedEnabled: false,
        answer: () => Effect.succeed(verdicts({ "app-j1": noul(0.95, 0.95) })),
      });
      yield* Effect.gen(function* () {
        yield* customRuleOnly.finish();
        expect(customRuleOnly.decides).toHaveLength(1);
        expect(customRuleOnly.closes().map((entry) => entry.request.path)).toEqual([
          "/issues/app-j1:close",
        ]);
      }).pipe(Effect.provide(customRuleOnly.layer));

      // 2. Unified hooks ON -> BeadsTurnJudge yields so unified decision sync handles Beads once.
      const unifiedOn = harness({
        beads: [openBead(judged("app-j1"))],
        workItems: true,
        lifecycleDecision: "pending",
        unifiedEnabled: true,
        answer: () => Effect.succeed(verdicts({ "app-j1": noul(0.95, 0.95) })),
      });
      yield* Effect.gen(function* () {
        yield* unifiedOn.finish();
        expect(unifiedOn.decides).toEqual([]);
        expect(unifiedOn.closes()).toEqual([]);
      }).pipe(Effect.provide(unifiedOn.layer));
    }),
);

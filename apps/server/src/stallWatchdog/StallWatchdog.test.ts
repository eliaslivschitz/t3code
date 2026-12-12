import { expect, it } from "@effect/vitest";
import {
  type DecisionEngineDecideInput,
  type DecisionEngineDecideResult,
  MessageId,
  type OrchestrationV2Command,
  type OrchestrationV2ThreadShell,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as BeadsService from "../beads/BeadsService.ts";
import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as StallWatchdog from "./StallWatchdog.ts";

const threadId = ThreadId.make("thread:stalled");
const projectId = ProjectId.make("project:stalled");
const runId = RunId.make("run:stalled");
const at = (minutes: number) => DateTime.makeUnsafe(minutes * 60_000);

const verdict = (
  stalled: number,
  action: "nudge" | "tell_owner" | "nothing",
): DecisionEngineDecideResult => ({
  engine: "jev",
  model: "judge-model",
  answers: {
    stalled: { type: "noul", noul: stalled, confidence: 0.9 },
    action: { type: "choice", choice: action, probabilities: { [action]: 0.9 }, confidence: 0.9 },
  },
  ms: 1,
});

interface HarnessOptions {
  readonly shell: Partial<OrchestrationV2ThreadShell>;
  readonly lastAssistantText?: string;
  readonly answer?: DecisionEngineDecideResult;
  readonly enabled?: boolean;
}

const harness = (options: HarnessOptions) => {
  const dispatched: Array<OrchestrationV2Command> = [];
  const decides: Array<DecisionEngineDecideInput> = [];
  const beadRequests: Array<BeadsService.BeadsHttpRequest> = [];
  const shell: {
    -readonly [K in keyof OrchestrationV2ThreadShell]: OrchestrationV2ThreadShell[K];
  } = {
    ...liveThreadShell(threadId, { activeRunId: null }),
    projectId,
    title: "Queue the release",
    latestRunId: runId,
    itemCount: 10,
    updatedAt: at(0),
    ...options.shell,
  };
  const message = (role: "user" | "assistant", text: string, minute: number) => ({
    id: MessageId.make(`message:${role}`),
    role,
    text,
    createdBy: role === "user" ? "agent" : "agent",
    createdAt: at(minute),
  });

  const layer = StallWatchdog.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(Orchestrator.OrchestratorV2)({
          dispatch: ((command: OrchestrationV2Command) => {
            dispatched.push(command);
            return Effect.void;
          }) as unknown as Orchestrator.OrchestratorV2["Service"]["dispatch"],
        }),
        Layer.succeed(ProjectionStore.ProjectionStoreV2, {
          listActiveThreads: () =>
            Effect.succeed([
              {
                id: shell.id,
                projectId,
                title: shell.title,
                lineage: shell.lineage,
                settledOverride: null,
                settledAt: null,
                snoozedUntil: null,
                updatedAt: shell.updatedAt,
              },
            ]),
          getThreadShell: () => Effect.succeed({ ...shell }),
          getThreadRecords: (_threadId: ThreadId, fields: ReadonlyArray<string>) =>
            Effect.succeed({
              thread: shell,
              turnItems: [],
              messages: fields.includes("messages")
                ? [
                    message("user", "Once the server is up, queue Lite 34 then Plus 52.", 0),
                    ...(options.lastAssistantText === undefined
                      ? []
                      : [message("assistant", options.lastAssistantText, 1)]),
                  ]
                : [],
            }),
        } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
        Layer.succeed(BeadsService.BeadsService, {
          request: (_project: ProjectId, request: BeadsService.BeadsHttpRequest) => {
            beadRequests.push(request);
            return Effect.succeed({});
          },
        } as unknown as BeadsService.BeadsService["Service"]),
        Layer.succeed(DecisionEngine.DecisionEngine, {
          decide: (input: DecisionEngineDecideInput) => {
            decides.push(input);
            return Effect.succeed(options.answer ?? verdict(0, "nothing"));
          },
        }),
        ServerSettings.layerTest({
          beads: { enabled: true },
          decisionEngine: { jevKey: "judge-key" },
          nudgeStalledThreads: options.enabled ?? true,
        }),
      ),
    ),
  );

  /** One pass now, then one after the clock moved: the watchdog only acts on its second look. */
  const twoPasses = (minutesBetween: number) =>
    Effect.gen(function* () {
      const watchdog = yield* StallWatchdog.StallWatchdog;
      yield* watchdog.tick;
      yield* TestClock.adjust(Duration.minutes(minutesBetween));
      yield* watchdog.tick;
    });

  /** The thread answered a nudge and stopped again. */
  const stallAgain = Effect.gen(function* () {
    shell.itemCount += 5;
    shell.updatedAt = yield* DateTime.now;
  });

  return { layer, twoPasses, stallAgain, dispatched, decides, beadRequests };
};

const cutByRestart = {
  status: "failed",
  lastErrorClass: "transport_error",
  lastError: "Cursor Agent SDK run.wait failed: Cursor SDK session was closed.",
  latestRunCompletedAt: at(0),
} as const;

it.effect("continues a turn the restart cut, without asking the judge", () => {
  const h = harness({ shell: cutByRestart });
  return Effect.gen(function* () {
    yield* h.twoPasses(5);
    expect(h.decides).toEqual([]);
    expect(h.dispatched).toHaveLength(1);
    expect(h.dispatched[0]).toMatchObject({
      type: "message.dispatch",
      threadId,
      createdBy: "agent",
      creationSource: "server",
      dispatchMode: { type: "start_immediately" },
    });
  }).pipe(Effect.provide(h.layer));
});

it.effect("only notes a thread on the first look", () => {
  const h = harness({ shell: cutByRestart });
  return Effect.gen(function* () {
    yield* (yield* StallWatchdog.StallWatchdog).tick;
    expect(h.dispatched).toEqual([]);
  }).pipe(Effect.provide(h.layer));
});

it.effect("nudges a thread that promised a next step once the judge agrees it is stalled", () => {
  const h = harness({
    shell: { status: "completed" },
    lastAssistantText: "The server should come up on .8. I'll check and then queue both.",
    answer: verdict(0.8, "nudge"),
  });
  return Effect.gen(function* () {
    yield* h.twoPasses(11);
    expect(h.decides).toHaveLength(1);
    expect(h.decides[0]?.state).toContain("a claim, not evidence");
    expect(h.dispatched).toHaveLength(1);
  }).pipe(Effect.provide(h.layer));
});

it.effect("leaves a thread that waits for the owner, and does not ask the judge again", () => {
  const h = harness({
    shell: { status: "completed" },
    lastAssistantText: "Both builds are ready. I'll merge after you approve.",
    answer: verdict(0.2, "tell_owner"),
  });
  return Effect.gen(function* () {
    yield* h.twoPasses(11);
    yield* h.twoPasses(30);
    expect(h.decides).toHaveLength(1);
    expect(h.dispatched).toEqual([]);
    expect(h.beadRequests).toEqual([]);
  }).pipe(Effect.provide(h.layer));
});

it.effect("gives the thread to the owner as a bead when two nudges did not move it", () => {
  const h = harness({
    shell: { status: "completed" },
    lastAssistantText: "I'll queue both.",
    answer: verdict(0.9, "nudge"),
  });
  return Effect.gen(function* () {
    yield* h.twoPasses(11);
    yield* h.stallAgain;
    yield* h.twoPasses(31);
    expect(h.dispatched).toHaveLength(2);
    yield* h.stallAgain;
    yield* h.twoPasses(31);
    expect(h.dispatched).toHaveLength(2);
    expect(h.beadRequests).toHaveLength(1);
    expect(h.beadRequests[0]).toMatchObject({
      method: "POST",
      path: "/issues",
      body: {
        title: "Stalled: Queue the release",
        labels: ["stall-watchdog"],
        metadata: { t3_thread: threadId },
      },
    });
  }).pipe(Effect.provide(h.layer));
});

it.effect("files a bead for a turn that runs silently, and never messages it", () => {
  const h = harness({ shell: { status: "running", activeRunId: runId } });
  return Effect.gen(function* () {
    yield* h.twoPasses(21);
    expect(h.dispatched).toEqual([]);
    expect(h.decides).toEqual([]);
    expect(h.beadRequests).toHaveLength(1);
  }).pipe(Effect.provide(h.layer));
});

it.effect("judges a settled turn immediately, without the quiet wait", () => {
  const h = harness({
    shell: { status: "completed" },
    lastAssistantText: "The server should come up on .8. I'll check and then queue both.",
    answer: verdict(0.8, "nudge"),
  });
  return Effect.gen(function* () {
    yield* (yield* StallWatchdog.StallWatchdog).onTurnSettled(threadId);
    expect(h.decides).toHaveLength(1);
    expect(h.dispatched).toHaveLength(1);
  }).pipe(Effect.provide(h.layer));
});

it.effect(
  "asks the judge when a settled turn looks finished, and leaves it when the judge says so",
  () => {
    const h = harness({
      shell: { status: "completed" },
      lastAssistantText: "Both builds are queued.",
      answer: verdict(0.1, "nothing"),
    });
    return Effect.gen(function* () {
      yield* (yield* StallWatchdog.StallWatchdog).onTurnSettled(threadId);
      expect(h.decides).toHaveLength(1);
      expect(h.dispatched).toEqual([]);
    }).pipe(Effect.provide(h.layer));
  },
);

it.effect("does not judge a settled turn that is waiting on the owner", () => {
  const h = harness({
    shell: { status: "completed", hasActionableProposedPlan: true },
    lastAssistantText: "I'll check once you approve.",
    answer: verdict(0.9, "nudge"),
  });
  return Effect.gen(function* () {
    yield* (yield* StallWatchdog.StallWatchdog).onTurnSettled(threadId);
    expect(h.decides).toEqual([]);
    expect(h.dispatched).toEqual([]);
  }).pipe(Effect.provide(h.layer));
});

it.effect("does nothing when the setting is off", () => {
  const h = harness({ shell: cutByRestart, enabled: false });
  return Effect.gen(function* () {
    yield* h.twoPasses(30);
    expect(h.dispatched).toEqual([]);
  }).pipe(Effect.provide(h.layer));
});

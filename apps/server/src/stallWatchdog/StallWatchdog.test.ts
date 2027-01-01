import { expect, it } from "@effect/vitest";
import { MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { BeadsError } from "@t3tools/contracts/beads";
import {
  type DecisionEngineDecideInput,
  type DecisionEngineDecideResult,
  DecisionEngineError,
} from "@t3tools/contracts/decisionEngine";
import type {
  OrchestrationV2Command,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import {
  DEFAULT_STALL_WATCHDOG_SETTINGS,
  type StallWatchdogSettings,
} from "@t3tools/contracts/stallWatchdog";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as BeadsService from "../beads/BeadsService.ts";
import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";
import * as DecisionLog from "../decisionEngine/DecisionLog.ts";
import * as LifecycleHooks from "../lifecycleHooks/LifecycleHooks.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as StallWatchdogHistory from "../persistence/StallWatchdogHistory.ts";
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
  /** How many judge calls fail before one answers. */
  readonly judgeFailures?: number;
  /** Answers the Beads requests. Without it every one succeeds. */
  readonly beads?: (request: BeadsService.BeadsHttpRequest) => Effect.Effect<unknown, BeadsError>;
  readonly enabled?: boolean;
  readonly watchdog?: Partial<StallWatchdogSettings>;
  /** What a decision hook made of the latest run. */
  readonly decision?: "none" | "pending" | "made";
  /** From this shell read on, the thread looks like this: it changed while the watchdog worked. */
  readonly changesAtRead?: {
    readonly read: number;
    readonly shell: Partial<OrchestrationV2ThreadShell>;
  };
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
  let shellReads = 0;
  const message = (role: "user" | "assistant", text: string, minute: number) => ({
    id: MessageId.make(`message:${role}`),
    role,
    text,
    createdBy: role === "user" ? "agent" : "agent",
    createdAt: at(minute),
  });

  const layer = StallWatchdog.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.mergeAll(StallWatchdogHistory.layer, DecisionLog.layer).pipe(
          Layer.provide(SqlitePersistence.layerMemory),
        ),
        Layer.succeed(Orchestrator.OrchestratorV2, {
          dispatch: (command: OrchestrationV2Command) => {
            dispatched.push(command);
            return Effect.void;
          },
          streamDomainEvents: Stream.never,
        } as unknown as Orchestrator.OrchestratorV2["Service"]),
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
          getThreadShell: () => {
            shellReads += 1;
            if (options.changesAtRead && shellReads >= options.changesAtRead.read) {
              Object.assign(shell, options.changesAtRead.shell);
            }
            return Effect.succeed({ ...shell });
          },
          getThreadRecords: (_threadId: ThreadId, fields: ReadonlyArray<string>) =>
            Effect.succeed({
              thread: shell,
              messages: fields.includes("messages")
                ? [
                    message("user", "Once the server is up, queue Lite 34 then Plus 52.", 0),
                    ...(options.lastAssistantText === undefined
                      ? []
                      : [message("assistant", options.lastAssistantText, 1)]),
                  ]
                : [],
            }),
          getTurnItemTail: () => Effect.succeed([]),
        } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
        Layer.succeed(LifecycleHooks.LifecycleHooks, {
          decisionFor: () => Effect.succeed(options.decision ?? "none"),
        } as unknown as LifecycleHooks.LifecycleHooks["Service"]),
        Layer.succeed(BeadsService.BeadsService, {
          request: (_project: ProjectId, request: BeadsService.BeadsHttpRequest) => {
            beadRequests.push(request);
            return options.beads?.(request) ?? Effect.succeed({});
          },
        } as unknown as BeadsService.BeadsService["Service"]),
        Layer.succeed(DecisionEngine.DecisionEngine, {
          decide: (input: DecisionEngineDecideInput) => {
            decides.push(input);
            if (decides.length <= (options.judgeFailures ?? 0)) {
              return Effect.fail(new DecisionEngineError({ message: "The judge is down" }));
            }
            return Effect.succeed(options.answer ?? verdict(0, "nothing"));
          },
        }),
        ServerSettings.layerTest({
          beads: { enabled: true },
          decisionEngine: { engine: "jev", jevKey: "judge-key" },
          nudgeStalledThreads: options.enabled ?? true,
          ...(options.watchdog === undefined ? {} : { stallWatchdog: options.watchdog }),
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

  const ownerWrites = stallAgain.pipe(
    Effect.andThen(DateTime.now),
    Effect.map((now) => {
      shell.latestUserAuthoredMessageAt = now;
    }),
  );

  return { layer, twoPasses, stallAgain, ownerWrites, dispatched, decides, beadRequests };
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
      dispatchMode: { type: "queue_after_active" },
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

it.effect("leaves a run to the decision hook that answers it", () =>
  Effect.gen(function* () {
    for (const decision of ["pending", "made"] as const) {
      const h = harness({
        shell: { status: "completed" },
        lastAssistantText: "I'll check and then queue both.",
        answer: verdict(0.9, "nudge"),
        decision,
      });
      yield* Effect.gen(function* () {
        yield* h.twoPasses(11);
        yield* (yield* StallWatchdog.StallWatchdog).onTurnSettled(threadId);
      }).pipe(Effect.provide(h.layer));
      expect(h.decides).toEqual([]);
      expect(h.dispatched).toEqual([]);
    }
  }),
);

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

it.effect("stops asking a judge that keeps failing until the thread moves", () => {
  const h = harness({
    shell: { status: "completed" },
    lastAssistantText: "I'll check and then queue both.",
    judgeFailures: Infinity,
  });
  return Effect.gen(function* () {
    const watchdog = yield* StallWatchdog.StallWatchdog;
    const passes = (count: number) =>
      Effect.forEach(
        Array.from({ length: count }),
        () => watchdog.tick.pipe(Effect.andThen(TestClock.adjust(Duration.minutes(5)))),
        { discard: true },
      );
    yield* passes(60);
    expect(h.decides).toHaveLength(5);
    expect((yield* watchdog.history({})).entries.map((entry) => entry.outcome)).toEqual([
      "judge_gave_up",
      "judge_failed",
      "judge_failed",
      "judge_failed",
      "judge_failed",
    ]);
    expect((yield* watchdog.status).suspects).toMatchObject([{ threadId, stage: "cleared" }]);
    yield* h.stallAgain;
    yield* passes(4);
    expect(h.decides.length).toBeGreaterThan(5);
  }).pipe(Effect.provide(h.layer));
});

it.effect("failed judge calls do not use up the tries of a filing", () => {
  let posts = 0;
  const h = harness({
    shell: { status: "completed" },
    lastAssistantText: "I'll check and then queue both.",
    answer: verdict(0.9, "nudge"),
    judgeFailures: 4,
    watchdog: { response: "owner" },
    beads: (request) =>
      Effect.suspend(() => {
        if (request.method === "GET") return Effect.succeed({ items: [], has_more: false });
        posts += 1;
        return posts > 1
          ? Effect.succeed({})
          : Effect.fail(new BeadsError({ message: "The request timed out" }));
      }),
  });
  return Effect.gen(function* () {
    const watchdog = yield* StallWatchdog.StallWatchdog;
    yield* Effect.forEach(
      Array.from({ length: 30 }),
      () => watchdog.tick.pipe(Effect.andThen(TestClock.adjust(Duration.minutes(5)))),
      { discard: true },
    );
    expect(posts).toBe(2);
    expect((yield* watchdog.status).nudged).toMatchObject([{ threadId, givenUp: true }]);
  }).pipe(Effect.provide(h.layer));
});

it.effect("files a bead again after a failed filing, but never twice", () =>
  Effect.gen(function* () {
    for (const landed of [false, true]) {
      const stored: Array<unknown> = [];
      let posts = 0;
      const h = harness({
        shell: { status: "running", activeRunId: runId },
        beads: (request) =>
          Effect.suspend(() => {
            if (request.method === "GET") return Effect.succeed({ items: stored, has_more: false });
            posts += 1;
            if (posts > 1 || landed) stored.push(request.body);
            return posts > 1
              ? Effect.succeed({})
              : Effect.fail(new BeadsError({ message: "The request timed out" }));
          }),
      });
      yield* Effect.gen(function* () {
        const watchdog = yield* StallWatchdog.StallWatchdog;
        yield* h.twoPasses(21);
        expect((yield* watchdog.status).nudged).toEqual([]);
        yield* h.twoPasses(10);
        yield* h.twoPasses(60);
        // The first one was written although its answer never came.
        expect(posts).toBe(landed ? 1 : 2);
        expect(stored).toHaveLength(1);
        expect((yield* watchdog.status).nudged).toMatchObject([{ threadId, givenUp: true }]);
        expect((yield* watchdog.history({})).entries.map((entry) => entry.outcome)).toEqual([
          "filed",
          "bead_failed",
        ]);
      }).pipe(Effect.provide(h.layer));
    }
  }),
);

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

it.effect("does not judge a settled turn that looks finished by default", () => {
  const h = harness({
    shell: { status: "completed" },
    lastAssistantText: "Both builds are queued.",
    answer: verdict(0.9, "nudge"),
  });
  return Effect.gen(function* () {
    yield* (yield* StallWatchdog.StallWatchdog).onTurnSettled(threadId);
    expect(h.decides).toEqual([]);
    expect(h.dispatched).toEqual([]);
  }).pipe(Effect.provide(h.layer));
});

it.effect(
  "asks the judge when every turn is judged and a settled turn looks finished, and leaves it when the judge says so",
  () => {
    const h = harness({
      shell: { status: "completed" },
      lastAssistantText: "Both builds are queued.",
      answer: verdict(0.1, "nothing"),
      watchdog: { judgeEveryTurn: true },
    });
    return Effect.gen(function* () {
      yield* (yield* StallWatchdog.StallWatchdog).onTurnSettled(threadId);
      expect(h.decides).toHaveLength(1);
      expect(h.dispatched).toEqual([]);
    }).pipe(Effect.provide(h.layer));
  },
);

it.effect("does not judge a turn the owner stopped, even when every turn is judged", () => {
  const h = harness({
    shell: { status: "interrupted", latestRunStopRequested: true },
    lastAssistantText: "I'll check and then queue both.",
    answer: verdict(0.9, "nudge"),
    watchdog: { judgeEveryTurn: true },
  });
  return Effect.gen(function* () {
    yield* (yield* StallWatchdog.StallWatchdog).onTurnSettled(threadId);
    expect(h.decides).toEqual([]);
    expect(h.dispatched).toEqual([]);
  }).pipe(Effect.provide(h.layer));
});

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

it.effect("leaves a thread alone when its trigger is turned off", () => {
  const h = harness({
    shell: cutByRestart,
    watchdog: { triggers: { ...DEFAULT_STALL_WATCHDOG_SETTINGS.triggers, cut_by_restart: false } },
  });
  return Effect.gen(function* () {
    yield* h.twoPasses(30);
    const watchdog = yield* StallWatchdog.StallWatchdog;
    expect(h.dispatched).toEqual([]);
    expect((yield* watchdog.status).suspects).toEqual([]);
    expect((yield* watchdog.history({})).entries).toEqual([]);
  }).pipe(Effect.provide(h.layer));
});

it.effect("records the judge verdict and the nudge, newest first", () => {
  const h = harness({
    shell: { status: "completed" },
    lastAssistantText: "The server should come up on .8. I'll check and then queue both.",
    answer: verdict(0.8, "nudge"),
  });
  return Effect.gen(function* () {
    yield* h.twoPasses(11);
    const watchdog = yield* StallWatchdog.StallWatchdog;
    const { entries, nextBefore } = yield* watchdog.history({});
    expect(entries.map((entry) => [entry.kind, entry.outcome])).toEqual([
      ["nudge", "nudged"],
      ["judge", "stalled"],
    ]);
    expect(entries[1]).toMatchObject({
      threadId,
      threadTitle: "Queue the release",
      trigger: "promised_next_step",
      stalled: 0.8,
      action: "nudge",
    });
    expect(nextBefore).toBeNull();
    const page = yield* watchdog.history({ limit: 1 });
    expect(page.entries.map((entry) => entry.kind)).toEqual(["nudge"]);
    expect(
      (yield* watchdog.history({ before: page.nextBefore! })).entries.map((entry) => entry.kind),
    ).toEqual(["judge"]);
    const status = yield* watchdog.status;
    expect(status.counts).toMatchObject({ judgeCalls: 1, nudges: 1 });
    expect(status.counts24h).toMatchObject({ judgeCalls: 1, nudges: 1 });
    expect(status.nudged).toMatchObject([{ threadId, count: 1, givenUp: false }]);
    yield* watchdog.clearHistory;
    expect((yield* watchdog.history({})).entries).toEqual([]);

    const log = yield* DecisionLog.DecisionLog;
    const [listed] = (yield* log.list({ threadId })).entries;
    expect(listed).toMatchObject({
      asker: "stall_watchdog",
      trigger: "promised_next_step",
      runId,
      state: "",
      questions: {},
      answers: { stalled: { noul: 0.8 }, action: { choice: "nudge" } },
      outcome: "nudged",
    });
    const whole = yield* log.list({ threadId, id: listed!.id });
    expect(whole.entries).toMatchObject([
      {
        state: expect.stringContaining("I'll check and then queue both."),
        questions: h.decides[0]!.questions,
      },
    ]);
  }).pipe(Effect.provide(h.layer));
});

it.effect("reports a stale watchdog when no pass finished within two ticks", () => {
  const h = harness({ shell: { status: "completed" }, lastAssistantText: "Done." });
  return Effect.gen(function* () {
    const watchdog = yield* StallWatchdog.StallWatchdog;
    yield* watchdog.runNow;
    expect(yield* watchdog.status).toMatchObject({ health: "ok", passCount: 1 });
    yield* TestClock.adjust(Duration.minutes(11));
    expect((yield* watchdog.status).health).toBe("stale");
    yield* watchdog.runNow;
    expect(yield* watchdog.status).toMatchObject({ health: "ok", passCount: 2 });
  }).pipe(Effect.provide(h.layer));
});

it.effect("applies a new tick length without a restart", () => {
  const h = harness({ shell: { status: "completed" }, lastAssistantText: "Done." });
  return Effect.gen(function* () {
    const watchdog = yield* StallWatchdog.StallWatchdog;
    yield* watchdog.start();
    yield* TestClock.adjust(Duration.minutes(1));
    expect((yield* watchdog.status).passCount).toBe(1);
    yield* (yield* ServerSettings.ServerSettingsService).updateSettings({
      stallWatchdog: { tickMinutes: 1 },
    });
    yield* TestClock.adjust(Duration.minutes(4));
    expect((yield* watchdog.status).passCount).toBe(2);
    yield* TestClock.adjust(Duration.minutes(1));
    expect(yield* watchdog.status).toMatchObject({
      passCount: 3,
      nextPassAt: DateTime.formatIso(at(7)),
    });
  }).pipe(Effect.scoped, Effect.provide(h.layer));
});

const nudgedBefore = (minutes: ReadonlyArray<number>) =>
  Effect.gen(function* () {
    const history = yield* StallWatchdogHistory.StallWatchdogHistoryRepository;
    for (const minute of minutes) {
      yield* history.append(
        {
          at: DateTime.formatIso(at(minute)),
          kind: "nudge",
          threadId,
          threadTitle: "Queue the release",
          trigger: "cut_by_restart",
          stalled: null,
          action: null,
          confidence: null,
          outcome: "nudged",
          detail: "",
        },
        500,
      );
    }
    yield* TestClock.adjust(Duration.minutes(300));
  });

it.effect("keeps the nudge budget across a restart, from the history", () => {
  const h = harness({ shell: cutByRestart });
  return Effect.gen(function* () {
    yield* nudgedBefore([100, 200, 210]);
    yield* h.twoPasses(5);
    expect(h.dispatched).toEqual([]);
    expect(h.beadRequests).toHaveLength(1);
    // The nudges leave their window before the give-up ends; the thread stays with the owner.
    yield* TestClock.adjust(Duration.hours(4));
    yield* h.stallAgain;
    yield* h.twoPasses(5);
    expect(h.dispatched).toEqual([]);
    yield* h.ownerWrites;
    yield* h.twoPasses(5);
    expect(h.dispatched).toHaveLength(1);
  }).pipe(Effect.provide(h.layer));
});

it.effect("ignores history nudges older than the nudge window", () => {
  const h = harness({ shell: cutByRestart });
  return Effect.gen(function* () {
    yield* nudgedBefore([100, 200]);
    yield* h.twoPasses(5);
    expect(h.dispatched).toHaveLength(1);
    expect(h.beadRequests).toEqual([]);
  }).pipe(Effect.provide(h.layer));
});

it.effect("does not nudge a thread that moved while the judge decided", () => {
  const h = harness({
    shell: { status: "completed" },
    lastAssistantText: "I'll check and then queue both.",
    answer: verdict(0.9, "nudge"),
    changesAtRead: { read: 2, shell: { itemCount: 12 } },
  });
  return Effect.gen(function* () {
    const watchdog = yield* StallWatchdog.StallWatchdog;
    yield* watchdog.onTurnSettled(threadId);
    expect(h.decides).toHaveLength(1);
    expect(h.dispatched).toEqual([]);
    expect((yield* watchdog.history({})).entries[0]).toMatchObject({
      kind: "skip",
      outcome: "moved_on",
    });
  }).pipe(Effect.provide(h.layer));
});

it.effect("judges a settled turn once when its run is reported settled again", () => {
  const h = harness({
    shell: { status: "completed" },
    lastAssistantText: "I'll check and then queue both.",
    answer: verdict(0.1, "nothing"),
  });
  return Effect.gen(function* () {
    const watchdog = yield* StallWatchdog.StallWatchdog;
    yield* watchdog.onTurnSettled(threadId);
    yield* watchdog.onTurnSettled(threadId);
    expect(h.decides).toHaveLength(1);
  }).pipe(Effect.provide(h.layer));
});

it.effect("does not start ahead of messages held after a stop", () => {
  const h = harness({ shell: { ...cutByRestart, handoffBlocked: true } });
  return Effect.gen(function* () {
    yield* h.twoPasses(5);
    expect(h.dispatched).toEqual([]);
    expect(h.beadRequests).toEqual([]);
  }).pipe(Effect.provide(h.layer));
});

it.effect("does not continue a restart-cut turn the owner resumed meanwhile", () => {
  const h = harness({
    shell: cutByRestart,
    changesAtRead: { read: 3, shell: { status: "running", activeRunId: runId } },
  });
  return Effect.gen(function* () {
    yield* h.twoPasses(5);
    expect(h.dispatched).toEqual([]);
    expect(h.beadRequests).toEqual([]);
  }).pipe(Effect.provide(h.layer));
});

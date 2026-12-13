import {
  BEADS_THREAD_KEY,
  CommandId,
  type DecisionEngineDecideInput,
  type DecisionEngineSettings,
  isListedThreadLineage,
  MessageId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2ShellThreadStatus,
  type OrchestrationV2ThreadShell,
  type ThreadId,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as BeadsService from "../beads/BeadsService.ts";
import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  detectTrigger,
  nudgeBudget,
  observe,
  NUDGE_WINDOW_MS,
  threadsInWaitCycles,
  TRIGGER_REASON,
  type StallTrigger,
  type ThreadFacts,
  type Watch,
} from "./stallDetection.ts";

const TICK = Duration.minutes(5);
/** Older stalls are the owner's to reopen; the watchdog only minds recent work. */
const RECENT_MS = 6 * 60 * 60_000;
const JUDGE_TIMEOUT = Duration.seconds(30);
const STALLED_THRESHOLD = 0.7;
const ACTION_CONFIDENCE_THRESHOLD = 0.6;
const MESSAGE_CHARS = 600;
const EVIDENCE_LINES = 12;
const WATCHDOG_ACTOR = "t3:watchdog";
const STALLED_LABEL = "stall-watchdog";

const clipHead = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;
const clipTail = (text: string, max: number) =>
  text.length <= max ? text : `…${text.slice(text.length - max + 1)}`;
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const minutesBetween = (laterMs: number, earlierMs: number) =>
  Math.max(0, Math.round((laterMs - earlierMs) / 60_000));

const hasDecisionKey = (decisionEngine: DecisionEngineSettings) => {
  const key = decisionEngine.engine === "jev" ? decisionEngine.jevKey : decisionEngine.geminiKey;
  return typeof key === "string" ? key.trim() !== "" : true;
};

const nudgeText = (trigger: StallTrigger) =>
  [
    `Stall watchdog: this thread looks stopped before its work was finished: ${TRIGGER_REASON[trigger]}.`,
    "Look at what you still owe from your last messages. Before you repeat anything that changes state, confirm it did not already take effect and is not still running.",
    "Then finish the work and report. If you are waiting for something, say plainly what it is and who has to act.",
    "Do not restart the server as part of this. If a restart is the next step, ask the owner first.",
  ].join(" ");

/**
 * Every few minutes, finds threads that owe work nobody is doing and gets them moving once.
 * A settled run is judged as soon as the domain event arrives, from recorded facts, not from
 * what the agent remembers. The tick is only the backstop for a run that never settles.
 * A thread that does not move after two nudges goes to the owner as a bead.
 */
export class StallWatchdog extends Context.Service<
  StallWatchdog,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    /** One pass over the recent threads; never fails. */
    readonly tick: Effect.Effect<void>;
    /** Judge one thread because its run just settled. Never fails. */
    readonly onTurnSettled: (threadId: ThreadId) => Effect.Effect<void>;
  }
>()("t3/stallWatchdog/StallWatchdog") {}

const ACTIVE_RUN: ReadonlyArray<OrchestrationV2ShellThreadStatus> = [
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
];

const settledRun = (
  event: OrchestrationV2DomainEvent,
  since: DateTime.Utc,
): OrchestrationV2Run | null => {
  if (event.type !== "run.updated") return null;
  const run = event.payload;
  if (
    (run.status !== "completed" && run.status !== "failed" && run.status !== "interrupted") ||
    run.startedAt === null ||
    run.completedAt === null
  ) {
    return null;
  }
  return DateTime.isGreaterThanOrEqualTo(run.completedAt, since) ? run : null;
};

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const beads = yield* BeadsService.BeadsService;
  const decisionEngine = yield* DecisionEngine.DecisionEngine;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const serverStartedAt = yield* DateTime.now;
  const serverStartedAtMs = DateTime.toEpochMillis(serverStartedAt);

  // In memory: a restart forgets them, and the first pass after it starts every thread over.
  const watches = new Map<ThreadId, Watch>();
  const nudgedAt = new Map<ThreadId, ReadonlyArray<number>>();
  const givenUpAt = new Map<ThreadId, number>();

  const waitTargets = Effect.fn("StallWatchdog.waitTargets")(function* (
    shell: OrchestrationV2ThreadShell,
  ) {
    if (shell.blockedOnThreadWait !== true || shell.activeRunId === null) return [];
    const { turnItems } = yield* projections.getThreadRecords(shell.id, ["turnItems"], {
      turnItemRunId: shell.activeRunId,
      turnItemTypes: ["dynamic_tool"],
      turnItemStatuses: ["running", "waiting"],
    });
    return turnItems.flatMap((item) => {
      if (item.type !== "dynamic_tool" || resolveT3McpToolId(item.toolName) !== "t3_thread_wait") {
        return [];
      }
      const target = Predicate.isObject(item.input) ? Reflect.get(item.input, "threadId") : null;
      return typeof target === "string" ? [target as ThreadId] : [];
    });
  });

  const lastExchange = Effect.fn("StallWatchdog.lastExchange")(function* (
    shell: OrchestrationV2ThreadShell,
  ) {
    if (shell.latestRunId === null) return { asked: null, last: null };
    const { messages } = yield* projections.getThreadRecords(shell.id, ["messages"], {
      messageRunIds: [shell.latestRunId],
    });
    const ordered = messages.toSorted(
      (a, b) => DateTime.toEpochMillis(a.createdAt) - DateTime.toEpochMillis(b.createdAt),
    );
    return {
      asked: ordered.find((message) => message.role === "user") ?? null,
      last: ordered.at(-1) ?? null,
    };
  });

  const factsOf = (
    shell: OrchestrationV2ThreadShell,
    last: { readonly role: string; readonly text: string } | null,
    inWaitCycle: boolean,
  ): ThreadFacts => ({
    status: shell.status,
    itemCount: shell.itemCount,
    lastActivityMs: DateTime.toEpochMillis(shell.updatedAt),
    latestRunCompletedAtMs:
      shell.latestRunCompletedAt == null
        ? null
        : DateTime.toEpochMillis(shell.latestRunCompletedAt),
    lastErrorClass: shell.lastErrorClass ?? null,
    stopRequested: shell.latestRunStopRequested === true,
    waitingOnOwner:
      shell.pendingRuntimeRequest !== null ||
      shell.hasActionableProposedPlan ||
      (shell.pendingGuestMessageCount ?? 0) > 0 ||
      shell.limitRecovery != null ||
      shell.usageLimitResetAt != null,
    hasBackgroundWork: (shell.pendingBackgroundTasks ?? []).length > 0,
    inWaitCycle,
    lastMessage: last,
  });

  /** The compact, server-recorded picture the judge reads. The agent's words are marked as claims. */
  const evidenceFor = Effect.fn("StallWatchdog.evidenceFor")(function* (
    shell: OrchestrationV2ThreadShell,
    trigger: StallTrigger,
    exchange: {
      readonly asked: { readonly text: string; readonly createdBy?: string } | null;
      readonly last: { readonly role: string; readonly text: string } | null;
    },
    nowMs: number,
  ) {
    const work =
      shell.latestRunId === null
        ? []
        : (yield* projections.getThreadRecords(shell.id, ["turnItems"], {
            turnItemRunId: shell.latestRunId,
            turnItemTypes: ["file_change", "command_execution", "dynamic_tool", "subagent"],
          })).turnItems
            .toSorted((a, b) => a.ordinal - b.ordinal)
            .slice(-EVIDENCE_LINES)
            .map((item) => `${item.type} (${item.status})`);
    const quietMinutes = minutesBetween(nowMs, DateTime.toEpochMillis(shell.updatedAt));
    return [
      `Thread: ${clipHead(oneLine(shell.title), 200)}`,
      `Why it was flagged: ${TRIGGER_REASON[trigger]}.`,
      `Thread status: ${shell.status}. Nothing recorded for ${quietMinutes} minutes.`,
      `Last error: ${shell.lastError == null ? "(none)" : clipHead(oneLine(shell.lastError), 300)}`,
      `The server has no coded request waiting on the owner. Read the message below to see if a person still has to act.`,
      `Message that started the last turn (from ${exchange.asked?.createdBy ?? "unknown"}):\n${
        exchange.asked === null ? "(none)" : clipHead(exchange.asked.text.trim(), MESSAGE_CHARS)
      }`,
      `Recorded by the server in the last turn:\n${work.length === 0 ? "(nothing)" : work.join("\n")}`,
      `End of the agent's last message (a claim, not evidence):\n${
        exchange.last === null || exchange.last.role !== "assistant"
          ? "(none)"
          : clipTail(exchange.last.text.trim(), MESSAGE_CHARS)
      }`,
    ].join("\n\n");
  });

  const judgeInput = (state: string): DecisionEngineDecideInput => ({
    state,
    questions: {
      stalled: {
        type: "noul",
        instructions:
          "Is this thread stalled: does it owe work that nobody is doing and nobody was asked to decide?",
        criteria: {
          true: "Work it took on is unfinished, nothing is running, and it is not waiting for an answer from a person.",
          false:
            "The work is finished, or the thread reported and now waits for a person to decide or act.",
        },
      },
      action: {
        type: "choice",
        instructions: "What should a watchdog do with this thread?",
        criteria: {
          nudge: "Send the thread a message to continue its unfinished work.",
          tell_owner: "The owner has to decide or act; the thread cannot continue by itself.",
          nothing: "Leave it; nothing is owed.",
        },
      },
    },
  });

  const nudge = Effect.fn("StallWatchdog.nudge")(function* (
    shell: OrchestrationV2ThreadShell,
    trigger: StallTrigger,
    nowMs: number,
  ) {
    const text = nudgeText(trigger);
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      // One nudge per thread at a given progress count, even if a pass is repeated.
      commandId: CommandId.make(`server:stall-watchdog:${shell.id}:${shell.itemCount}`),
      messageId: MessageId.make(`stall-watchdog:${shell.id}:${shell.itemCount}`),
      threadId: shell.id,
      text,
      notification: {
        source: { kind: "system" },
        outcome: "updated",
        summary: "This thread looked stalled and was asked to continue",
        detail: text,
      },
      attachments: [],
      createdBy: "agent",
      creationSource: "server",
      dispatchMode: { type: "start_immediately" },
    });
    nudgedAt.set(shell.id, [
      ...(nudgedAt.get(shell.id) ?? []).filter((at) => nowMs - at < NUDGE_WINDOW_MS),
      nowMs,
    ]);
    yield* Effect.logInfo("stall watchdog nudged a thread", { threadId: shell.id, trigger });
  });

  /** A thread the watchdog cannot move becomes a bead on that thread, for the owner. */
  const giveToOwner = Effect.fn("StallWatchdog.giveToOwner")(function* (
    shell: OrchestrationV2ThreadShell,
    trigger: StallTrigger,
    why: string,
    nowMs: number,
    beadsEnabled: boolean,
  ) {
    const earlier = givenUpAt.get(shell.id);
    if (earlier !== undefined && nowMs - earlier < RECENT_MS) return;
    givenUpAt.set(shell.id, nowMs);
    yield* Effect.logWarning("stall watchdog gave a thread to the owner", {
      threadId: shell.id,
      trigger,
      why,
    });
    if (!beadsEnabled) return;
    yield* beads
      .request(shell.projectId, {
        method: "POST",
        path: "/issues",
        body: {
          actor: WATCHDOG_ACTOR,
          title: `Stalled: ${clipHead(oneLine(shell.title), 160)}`,
          description: `The stall watchdog flagged this thread: ${TRIGGER_REASON[trigger]}. ${why}`,
          issue_type: "task",
          priority: 1,
          labels: [STALLED_LABEL],
          metadata: { [BEADS_THREAD_KEY]: shell.id },
        },
      })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("stall watchdog could not file a bead", { threadId: shell.id, cause }),
        ),
      );
  });

  const act = Effect.fn("StallWatchdog.act")(function* (
    shell: OrchestrationV2ThreadShell,
    trigger: StallTrigger,
    exchange: Effect.Success<ReturnType<typeof lastExchange>>,
    nowMs: number,
    settings: { readonly beadsEnabled: boolean; readonly canJudge: boolean },
  ) {
    // A turn that is still running is never interrupted or steered; the owner decides.
    if (trigger === "silent_run" || trigger === "wait_cycle") {
      yield* giveToOwner(
        shell,
        trigger,
        "Its turn is still running, so the watchdog did not touch it.",
        nowMs,
        settings.beadsEnabled,
      );
      return "cleared";
    }
    // The restart cut is a recorded fact; every other trigger is a guess the judge has to confirm.
    if (trigger !== "cut_by_restart") {
      if (!settings.canJudge) return "cleared";
      const state = yield* evidenceFor(shell, trigger, exchange, nowMs);
      const result = yield* decisionEngine.decide(judgeInput(state)).pipe(
        Effect.timeout(JUDGE_TIMEOUT),
        Effect.catchCause((cause) =>
          Effect.logWarning("judging a stalled thread failed", { threadId: shell.id, cause }).pipe(
            Effect.as(null),
          ),
        ),
      );
      if (result === null) return "retry";
      const stalled = result.answers["stalled"];
      const action = result.answers["action"];
      if (
        stalled?.type !== "noul" ||
        action?.type !== "choice" ||
        stalled.noul < STALLED_THRESHOLD ||
        action.choice !== "nudge" ||
        action.confidence < ACTION_CONFIDENCE_THRESHOLD
      ) {
        return "cleared";
      }
    }
    const budget = nudgeBudget(nudgedAt.get(shell.id) ?? [], nowMs);
    if (budget === "cooling_down") return "retry";
    if (budget === "give_up") {
      yield* giveToOwner(
        shell,
        trigger,
        "Two nudges did not get it moving.",
        nowMs,
        settings.beadsEnabled,
      );
      return "cleared";
    }
    yield* nudge(shell, trigger, nowMs);
    return "acted";
  });

  const pass = Effect.fn("StallWatchdog.pass")(function* () {
    const settings = yield* serverSettings.getSettings;
    if (!settings.nudgeStalledThreads) {
      watches.clear();
      return;
    }
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const recent = (yield* projections.listActiveThreads()).filter(
      (entry) =>
        isListedThreadLineage(entry.lineage) &&
        entry.settledAt === null &&
        entry.settledOverride !== "settled" &&
        (entry.snoozedUntil == null || DateTime.toEpochMillis(entry.snoozedUntil) <= nowMs) &&
        nowMs - DateTime.toEpochMillis(entry.updatedAt) < RECENT_MS,
    );
    const shells: Array<OrchestrationV2ThreadShell> = [];
    for (const entry of recent) {
      const shell = yield* projections.getThreadShell(entry.id);
      if (shell !== null && shell.archivedAt === null) shells.push(shell);
    }
    const waitsOn = new Map<ThreadId, ReadonlyArray<ThreadId>>();
    for (const shell of shells) {
      const targets = yield* waitTargets(shell);
      if (targets.length > 0) waitsOn.set(shell.id, targets);
    }
    const cycles = threadsInWaitCycles(waitsOn);

    const seen = new Set<ThreadId>();
    for (const shell of shells) {
      seen.add(shell.id);
      const exchange =
        shell.status === "completed" ? yield* lastExchange(shell) : { asked: null, last: null };
      const facts = factsOf(shell, exchange.last, cycles.has(shell.id));
      const trigger = detectTrigger(facts, serverStartedAtMs);
      const { watch, due } = observe(watches.get(shell.id), facts, trigger, nowMs);
      if (watch === undefined) {
        watches.delete(shell.id);
        continue;
      }
      watches.set(shell.id, watch);
      if (!due || trigger === null) continue;
      const outcome = yield* act(
        shell,
        trigger,
        shell.status === "completed" ? exchange : yield* lastExchange(shell),
        nowMs,
        {
          beadsEnabled: settings.beads.enabled,
          canJudge: hasDecisionKey(settings.decisionEngine),
        },
      ).pipe(
        // One thread that cannot be nudged must not stop the pass for the others.
        Effect.catchCause((cause) =>
          Effect.logWarning("stall watchdog could not act on a thread", {
            threadId: shell.id,
            cause,
          }).pipe(Effect.as("cleared" as const)),
        ),
      );
      if (outcome !== "retry") watches.set(shell.id, { ...watch, stage: "cleared" });
    }
    for (const threadId of watches.keys()) {
      if (!seen.has(threadId)) watches.delete(threadId);
    }
  });

  const tick: StallWatchdog["Service"]["tick"] = pass().pipe(
    Effect.catchCause((cause) => Effect.logWarning("stall watchdog pass failed", { cause })),
  );

  const settleTurn = Effect.fn("StallWatchdog.onTurnSettled")(function* (threadId: ThreadId) {
    const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
    if (settings === null || !settings.nudgeStalledThreads) return;
    const shell = yield* projections
      .getThreadShell(threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (shell === null || shell.archivedAt !== null || shell.deletedAt !== null) return;
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const snoozed =
      shell.snoozedUntil != null && DateTime.toEpochMillis(shell.snoozedUntil) > nowMs;
    if (
      !isListedThreadLineage(shell.lineage) ||
      shell.settledAt !== null ||
      shell.settledOverride === "settled" ||
      snoozed ||
      nowMs - DateTime.toEpochMillis(shell.updatedAt) >= RECENT_MS ||
      (shell.pendingBackgroundTasks ?? []).length > 0 ||
      ACTIVE_RUN.includes(shell.status)
    ) {
      return;
    }
    const exchange = yield* lastExchange(shell);
    const facts = factsOf(shell, exchange.last, false);
    if (facts.waitingOnOwner) return;
    const trigger = detectTrigger(facts, serverStartedAtMs) ?? "turn_ended";
    if (trigger === "silent_run" || trigger === "wait_cycle") return;
    const outcome = yield* act(shell, trigger, exchange, nowMs, {
      beadsEnabled: settings.beads.enabled,
      canJudge: hasDecisionKey(settings.decisionEngine),
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("stall watchdog could not judge a settled turn", {
          threadId,
          cause,
        }).pipe(Effect.as("cleared" as const)),
      ),
    );
    if (outcome !== "retry") {
      watches.set(shell.id, { trigger, itemCount: shell.itemCount, stage: "cleared" });
    }
  });

  const onTurnSettled: StallWatchdog["Service"]["onTurnSettled"] = (threadId) =>
    settleTurn(threadId).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("stall watchdog could not judge a settled turn", { threadId, cause }),
      ),
    );

  const start: StallWatchdog["Service"]["start"] = Effect.fn("StallWatchdog.start")(function* () {
    const threads = yield* KeyedLock.makeRunner<ThreadId>();
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
        settledRun(event, serverStartedAt) === null
          ? Effect.void
          : threads.run(event.threadId, onTurnSettled(event.threadId)),
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("stall watchdog event stream failed", { cause }),
        ),
      ),
    );
    yield* forkParked(tick.pipe(Effect.repeat(Schedule.spaced(TICK))));
  });

  return StallWatchdog.of({ start, tick, onTurnSettled });
});

export const layer = Layer.effect(StallWatchdog, make);

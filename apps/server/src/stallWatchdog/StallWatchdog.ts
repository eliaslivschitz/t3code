import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { BEADS_THREAD_KEY } from "@t3tools/contracts/beads";
import type {
  DecisionEngineDecideInput,
  DecisionEngineSettings,
} from "@t3tools/contracts/decisionEngine";
import {
  isListedThreadLineage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2ShellThreadStatus,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import {
  DEFAULT_STALL_WATCHDOG_SETTINGS,
  STALL_WATCHDOG_HISTORY_DEFAULT_LIMIT,
  STALL_WATCHDOG_STATUS_LIST_MAX,
  type StallWatchdogCounts,
  StallWatchdogError,
  type StallWatchdogHistoryEntry,
  type StallWatchdogHistoryInput,
  type StallWatchdogHistoryKind,
  type StallWatchdogHistoryResult,
  type StallWatchdogSettings,
  type StallWatchdogStatus,
} from "@t3tools/contracts/stallWatchdog";
import { STALL_QUESTIONS } from "@t3tools/contracts/decisionQuestions";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { routineSpan } from "@t3tools/shared/observability";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as BeadsService from "../beads/BeadsService.ts";
import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";
import * as DecisionLog from "../decisionEngine/DecisionLog.ts";
import * as LifecycleHooks from "../lifecycleHooks/LifecycleHooks.ts";
import * as Metrics from "../observability/Metrics.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as StallWatchdogHistory from "../persistence/StallWatchdogHistory.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { subscribeBeforeSnapshotWithoutMutex } from "../utils/subscribeBeforeSnapshot.ts";
import {
  detectAnyTrigger,
  detectTrigger,
  nudgeBudget,
  nudgeWindowMs,
  observe,
  threadsInWaitCycles,
  TRIGGER_REASON,
  type StallTrigger,
  type ThreadFacts,
  type Watch,
} from "./stallDetection.ts";

const JUDGE_TIMEOUT = Duration.seconds(30);
const MESSAGE_CHARS = 600;
const EVIDENCE_LINES = 12;
const WATCHDOG_ACTOR = "t3:watchdog";
const STALLED_LABEL = "stall-watchdog";
/** Names one filing on its bead, so a retry finds a bead whose first answer got lost. */
const FILING_KEY = "stall_watchdog_filing";
const ANY_BEAD_STATUS = ["open", "in_progress", "blocked", "deferred", "closed"];
const MINUTE_MS = 60_000;
// The waits double: a judge or Beads that is down gets five tries over 75 minutes.
const MAX_FAILURES = 5;
const FIRST_RETRY_MS = 5 * MINUTE_MS;
const DAY_MS = 24 * 60 * MINUTE_MS;
const STATUS_CHANGES_BUFFER = 8;
const HISTORY_SEED_ROWS = 5000;
// A restart can cut many threads at once; the rest get their nudge in later passes.
const MAX_NUDGES_PER_PASS = 3;

const clipHead = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;
const clipTail = (text: string, max: number) =>
  text.length <= max ? text : `…${text.slice(text.length - max + 1)}`;
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const minutesBetween = (laterMs: number, earlierMs: number) =>
  Math.max(0, Math.round((laterMs - earlierMs) / 60_000));
const isoAt = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const causeText = (cause: Cause.Cause<unknown>, max: number) =>
  clipHead(oneLine(Cause.pretty(cause)), max);

const hasDecisionKey = (decisionEngine: DecisionEngineSettings) => {
  const key = decisionEngine.engine === "jev" ? decisionEngine.jevKey : decisionEngine.geminiKey;
  return typeof key === "string" ? key.trim() !== "" : true;
};

const NUDGE_REQUEST =
  "Then finish the work and report. If you are waiting for something, say plainly what it is and who has to act.";
/** `own` says what to ask for. What keeps the agent from repeating or breaking things always stays. */
const nudgeText = (trigger: StallTrigger, own: string) =>
  [
    `Stall watchdog: this thread looks stopped before its work was finished: ${TRIGGER_REASON[trigger]}.`,
    "Look at what you still owe from your last messages. Before you repeat anything that changes state, confirm it did not already take effect and is not still running.",
    own.trim() || NUDGE_REQUEST,
    "Do not restart the server as part of this. If a restart is the next step, ask the owner first.",
  ].join(own.trim() ? "\n\n" : " ");

/**
 * Every few minutes, finds threads that owe work nobody is doing and gets them moving once.
 * A settled run the cheap gate flags is judged as soon as the domain event arrives, from
 * recorded facts, not from what the agent remembers. The tick is the backstop for a run that
 * never settles. A thread that does not move after its nudges goes to the owner as a bead.
 */
export class StallWatchdog extends Context.Service<
  StallWatchdog,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    /** One pass over the recent threads; never fails. */
    readonly tick: Effect.Effect<void>;
    /** Judge one thread because its run just settled. Never fails. */
    readonly onTurnSettled: (threadId: ThreadId) => Effect.Effect<void>;
    readonly status: Effect.Effect<StallWatchdogStatus>;
    /** The current snapshot, then every change. */
    readonly statusChanges: Stream.Stream<StallWatchdogStatus>;
    readonly history: (
      query: StallWatchdogHistoryInput,
    ) => Effect.Effect<StallWatchdogHistoryResult, StallWatchdogError>;
    readonly clearHistory: Effect.Effect<void, StallWatchdogError>;
    /** A pass now; while one is already running, waits for it instead of starting another. */
    readonly runNow: Effect.Effect<void>;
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

const NO_COUNTS: StallWatchdogCounts = {
  judgeCalls: 0,
  nudges: 0,
  beadsFiled: 0,
  skipped: 0,
  errors: 0,
};

const COUNT_FIELD = {
  judge: "judgeCalls",
  nudge: "nudges",
  bead: "beadsFiled",
  skip: "skipped",
  error: "errors",
} as const satisfies Record<StallWatchdogHistoryKind, keyof StallWatchdogCounts>;

/** What one decision needs from the settings, read once per pass or settled turn. */
interface ActConfig {
  readonly tunables: StallWatchdogSettings;
  readonly beadsEnabled: boolean;
  readonly canJudge: boolean;
}

interface HistoryNote {
  readonly kind: StallWatchdogHistoryKind;
  readonly shell: Pick<OrchestrationV2ThreadShell, "id" | "title"> | null;
  readonly trigger: StallTrigger | null;
  readonly outcome: string;
  readonly detail: string;
  readonly stalled?: number | null;
  readonly action?: string | null;
  readonly confidence?: number | null;
  /** The logged decision that this came of. */
  readonly decision?: number | undefined;
}

interface RunState {
  readonly passCount: number;
  readonly lastPassAtMs: number | null;
  readonly lastPassMs: number | null;
  readonly lastPassFailed: boolean;
  readonly lastError: string | null;
  readonly nextPassAtMs: number | null;
}

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const beads = yield* BeadsService.BeadsService;
  const decisionEngine = yield* DecisionEngine.DecisionEngine;
  const decisionLog = yield* DecisionLog.DecisionLog;
  const lifecycleHooks = yield* LifecycleHooks.LifecycleHooks;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const historyRepository = yield* StallWatchdogHistory.StallWatchdogHistoryRepository;
  const serverStartedAt = yield* DateTime.now;
  const serverStartedAtMs = DateTime.toEpochMillis(serverStartedAt);

  // Watches live in memory: a restart forgets them. Nudges and give-ups are seeded from history,
  // so a restart keeps them only as far back as the retained history reaches.
  const watches = new Map<ThreadId, Watch>();
  const watchedSince = new Map<ThreadId, { readonly title: string; readonly sinceMs: number }>();
  const nudgedAt = new Map<ThreadId, ReadonlyArray<number>>();
  const givenUpAt = new Map<ThreadId, number>();
  const titles = new Map<ThreadId, string>();
  const settledHandledAt = new Map<ThreadId, number>();
  type Setback = {
    readonly itemCount: number;
    readonly failures: number;
    readonly retryAtMs: number;
  };
  /** Failures since the thread last moved. A filing retry asks the judge again, so each counts alone. */
  const setbacks = { judge: new Map<ThreadId, Setback>(), bead: new Map<ThreadId, Setback>() };
  const filing = new Set<ThreadId>();
  /** When a filing that failed was first tried; its bead may still have been written. */
  const unconfirmedFilings = new Map<ThreadId, number>();

  const counts = yield* Ref.make(NO_COUNTS);
  const runState = yield* Ref.make<RunState>({
    passCount: 0,
    lastPassAtMs: null,
    lastPassMs: null,
    lastPassFailed: false,
    lastError: null,
    nextPassAtMs: null,
  });
  const statusChangesHub = yield* PubSub.sliding<StallWatchdogStatus>(STATUS_CHANGES_BUFFER);
  const passLock = yield* Semaphore.make(1);

  const tunablesNow = serverSettings.getSettings.pipe(
    Effect.map((settings) => settings.stallWatchdog),
    Effect.orElseSucceed(() => DEFAULT_STALL_WATCHDOG_SETTINGS),
  );

  let seeded = false;
  const seedLock = yield* Semaphore.make(1);
  const seedFromHistory = seedLock
    .withPermits(1)(
      Effect.gen(function* () {
        if (seeded) return;
        const tunables = yield* tunablesNow;
        const nowMs = yield* Clock.currentTimeMillis;
        const rowsOf = (kind: StallWatchdogHistoryKind) =>
          historyRepository.list({ limit: HISTORY_SEED_ROWS, before: null, kind, threadId: null });
        const nudgeRows = yield* rowsOf("nudge");
        const gaveUpRows = [
          ...(yield* rowsOf("bead")),
          ...(yield* rowsOf("skip")).filter((entry) => entry.outcome === "give_up"),
        ];
        const windowMs = nudgeWindowMs(tunables);
        const recentMs = tunables.recentHours * 60 * MINUTE_MS;
        const seedNudges = new Map<ThreadId, Array<number>>();
        const seedGiveUps = new Map<ThreadId, number>();
        const seedTitles = new Map<ThreadId, string>();
        for (const entry of nudgeRows) {
          const atMs = DateTime.toEpochMillis(DateTime.makeUnsafe(entry.at));
          if (entry.threadId === null || nowMs - atMs >= windowMs) continue;
          seedNudges.set(entry.threadId, [...(seedNudges.get(entry.threadId) ?? []), atMs]);
          seedTitles.set(entry.threadId, entry.threadTitle ?? "");
        }
        for (const entry of gaveUpRows) {
          const atMs = DateTime.toEpochMillis(DateTime.makeUnsafe(entry.at));
          if (entry.threadId === null || nowMs - atMs >= recentMs) continue;
          seedGiveUps.set(entry.threadId, Math.max(seedGiveUps.get(entry.threadId) ?? 0, atMs));
          seedTitles.set(entry.threadId, entry.threadTitle ?? "");
        }
        // One synchronous step, so an interruption cannot leave the maps half-seeded.
        yield* Effect.sync(() => {
          for (const [threadId, times] of seedNudges) {
            nudgedAt.set(threadId, [...times, ...(nudgedAt.get(threadId) ?? [])]);
          }
          for (const [threadId, atMs] of seedGiveUps) {
            givenUpAt.set(threadId, Math.max(givenUpAt.get(threadId) ?? 0, atMs));
          }
          for (const [threadId, title] of seedTitles) {
            if (!titles.has(threadId)) titles.set(threadId, title);
          }
          seeded = true;
        });
      }),
    )
    .pipe(Effect.ignore({ log: true }), Effect.withSpan("StallWatchdog.seedFromHistory"));

  const setWatch = (shell: OrchestrationV2ThreadShell, watch: Watch, nowMs: number) => {
    const previous = watches.get(shell.id);
    const restarted =
      previous === undefined ||
      previous.trigger !== watch.trigger ||
      previous.itemCount !== watch.itemCount;
    watches.set(shell.id, watch);
    watchedSince.set(shell.id, {
      title: shell.title,
      sinceMs: restarted ? nowMs : (watchedSince.get(shell.id)?.sinceMs ?? nowMs),
    });
  };
  const dropWatch = (threadId: ThreadId) => {
    watches.delete(threadId);
    watchedSince.delete(threadId);
  };

  const status: StallWatchdog["Service"]["status"] = Effect.gen(function* () {
    const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
    const tunables = settings?.stallWatchdog ?? DEFAULT_STALL_WATCHDOG_SETTINGS;
    const nowMs = yield* Clock.currentTimeMillis;
    const run = yield* Ref.get(runState);
    const counts24h = yield* historyRepository
      .countsSince(isoAt(nowMs - DAY_MS))
      .pipe(Effect.orElseSucceed(() => NO_COUNTS));
    const staleAfterMs = 2 * tunables.tickMinutes * MINUTE_MS;
    const health =
      settings?.nudgeStalledThreads !== true
        ? "off"
        : run.lastPassFailed
          ? "error"
          : nowMs - (run.lastPassAtMs ?? serverStartedAtMs) > staleAfterMs
            ? "stale"
            : "ok";
    const suspects = [...watches]
      .map(([threadId, watch]) => {
        const seen = watchedSince.get(threadId);
        return {
          threadId,
          title: clipHead(seen?.title ?? "", 160),
          trigger: watch.trigger,
          stage: watch.stage,
          itemCount: watch.itemCount,
          sinceMs: seen?.sinceMs ?? nowMs,
        };
      })
      .toSorted((a, b) => b.sinceMs - a.sinceMs)
      .slice(0, STALL_WATCHDOG_STATUS_LIST_MAX)
      .map(({ sinceMs, ...suspect }) => ({ ...suspect, sinceAt: isoAt(sinceMs) }));
    const windowMs = nudgeWindowMs(tunables);
    const recentMs = tunables.recentHours * 60 * MINUTE_MS;
    const nudged = [...new Set([...nudgedAt.keys(), ...givenUpAt.keys()])]
      .flatMap((threadId) => {
        const recentNudges = (nudgedAt.get(threadId) ?? []).filter((at) => nowMs - at < windowMs);
        const gaveUp = givenUpAt.get(threadId);
        const givenUp = gaveUp !== undefined && nowMs - gaveUp < recentMs;
        if (recentNudges.length === 0 && !givenUp) return [];
        const lastMs = Math.max(...recentNudges, givenUp ? gaveUp : 0);
        return [
          {
            threadId,
            title: clipHead(titles.get(threadId) ?? "", 160),
            count: recentNudges.length,
            lastMs,
            givenUp,
          },
        ];
      })
      .toSorted((a, b) => b.lastMs - a.lastMs)
      .slice(0, STALL_WATCHDOG_STATUS_LIST_MAX)
      .map(({ lastMs, ...thread }) => ({ ...thread, lastAt: isoAt(lastMs) }));
    return {
      health,
      startedAt: DateTime.formatIso(serverStartedAt),
      lastPassAt: run.lastPassAtMs === null ? null : isoAt(run.lastPassAtMs),
      lastPassMs: run.lastPassMs,
      nextPassAt: run.nextPassAtMs === null ? null : isoAt(run.nextPassAtMs),
      passCount: run.passCount,
      lastError: run.lastError,
      counts: yield* Ref.get(counts),
      counts24h,
      suspects,
      nudged,
    } satisfies StallWatchdogStatus;
  });

  const publishStatus = status.pipe(
    Effect.flatMap((snapshot) => PubSub.publish(statusChangesHub, snapshot)),
    Effect.asVoid,
  );

  /** Best-effort: a history row that cannot be written never stops a pass. */
  const record = Effect.fn("StallWatchdog.record")(function* (note: HistoryNote) {
    yield* Ref.update(counts, (current) => ({
      ...current,
      [COUNT_FIELD[note.kind]]: current[COUNT_FIELD[note.kind]] + 1,
    }));
    yield* Metrics.increment(Metrics.stallWatchdogActionsTotal, { outcome: note.kind });
    const tunables = yield* tunablesNow;
    const entry: Omit<StallWatchdogHistoryEntry, "id"> = {
      at: isoAt(yield* Clock.currentTimeMillis),
      kind: note.kind,
      threadId: note.shell?.id ?? null,
      threadTitle: note.shell === null ? null : clipHead(oneLine(note.shell.title), 160),
      trigger: note.trigger,
      stalled: note.stalled ?? null,
      action: note.action ?? null,
      confidence: note.confidence ?? null,
      outcome: clipHead(note.outcome, 80),
      detail: clipHead(note.detail, 400),
    };
    yield* historyRepository.append(entry, tunables.historyKept).pipe(Effect.ignore({ log: true }));
    yield* decisionLog.settle(note.decision, entry.outcome, entry.detail);
    yield* publishStatus;
  });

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
        : (yield* projections.getTurnItemTail(shell.id, {
            runIds: [shell.latestRunId],
            types: ["file_change", "command_execution", "dynamic_tool", "subagent"],
            limit: EVIDENCE_LINES,
          }))
            .toReversed()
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
    questions: STALL_QUESTIONS,
  });

  const nudge = Effect.fn("StallWatchdog.nudge")(function* (
    shell: OrchestrationV2ThreadShell,
    trigger: StallTrigger,
    nowMs: number,
    tunables: StallWatchdogSettings,
    decision: number | undefined,
  ) {
    const text = nudgeText(trigger, tunables.nudgeText);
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
      // The orchestrator refuses a notice in any other mode; an idle thread starts on it at once.
      dispatchMode: { type: "queue_after_active" },
    });
    const windowMs = nudgeWindowMs(tunables);
    nudgedAt.set(shell.id, [
      ...(nudgedAt.get(shell.id) ?? []).filter((at) => nowMs - at < windowMs),
      nowMs,
    ]);
    titles.set(shell.id, shell.title);
    yield* Effect.logInfo("stall watchdog nudged a thread", { threadId: shell.id, trigger });
    yield* record({
      kind: "nudge",
      shell,
      trigger,
      outcome: "nudged",
      detail: TRIGGER_REASON[trigger],
      decision,
    });
  });

  /** Counts a failed judge call or filing, and says whether the thread gets another try. */
  const setBack = Effect.fn("StallWatchdog.setBack")(function* (
    shell: OrchestrationV2ThreadShell,
    trigger: StallTrigger,
    what: "judge" | "bead",
    cause: Cause.Cause<unknown>,
    nowMs: number,
    decision?: number,
  ) {
    const previous = setbacks[what].get(shell.id);
    const failures = previous?.itemCount === shell.itemCount ? previous.failures + 1 : 1;
    setbacks[what].set(shell.id, {
      itemCount: shell.itemCount,
      failures,
      retryAtMs: nowMs + FIRST_RETRY_MS * 2 ** (failures - 1),
    });
    const gaveUp = failures >= MAX_FAILURES;
    yield* record({
      kind: "error",
      shell,
      trigger,
      outcome: `${what}_${gaveUp ? "gave_up" : "failed"}`,
      detail: `${gaveUp ? `Left alone until the thread moves, after ${failures} failed tries. ` : ""}${causeText(cause, 300)}`,
      decision,
    });
    return gaveUp ? ("cleared" as const) : ("retry" as const);
  });

  const fileBead = Effect.fn("StallWatchdog.fileBead")(function* (
    shell: OrchestrationV2ThreadShell,
    trigger: StallTrigger,
    why: string,
    nowMs: number,
    recentMs: number,
  ) {
    const triedAt = unconfirmedFilings.get(shell.id);
    const unconfirmed = triedAt !== undefined && nowMs - triedAt < recentMs ? triedAt : undefined;
    if (unconfirmed !== undefined) {
      const page = yield* beads.request(shell.projectId, {
        method: "GET",
        path: "/issues",
        query: {
          metadata_field: [`${BEADS_THREAD_KEY}=${shell.id}`, `${FILING_KEY}=${unconfirmed}`],
          status: ANY_BEAD_STATUS,
          limit: 1,
        },
      });
      const items = Predicate.isObject(page) ? Reflect.get(page, "items") : null;
      if (Array.isArray(items) && items.length > 0) return;
    }
    const filingId = unconfirmed ?? nowMs;
    unconfirmedFilings.set(shell.id, filingId);
    yield* beads.request(shell.projectId, {
      method: "POST",
      path: "/issues",
      body: {
        actor: WATCHDOG_ACTOR,
        title: `Stalled: ${clipHead(oneLine(shell.title), 160)}`,
        description: `The stall watchdog flagged this thread: ${TRIGGER_REASON[trigger]}. ${why}`,
        issue_type: "task",
        priority: 1,
        labels: [STALLED_LABEL],
        metadata: { [BEADS_THREAD_KEY]: shell.id, [FILING_KEY]: String(filingId) },
      },
    });
  });

  /** A thread the watchdog cannot move becomes a bead on that thread, for the owner. */
  const giveToOwner = Effect.fn("StallWatchdog.giveToOwner")(function* (
    shell: OrchestrationV2ThreadShell,
    trigger: StallTrigger,
    why: string,
    nowMs: number,
    config: ActConfig,
    decision?: number,
  ) {
    const recentMs = config.tunables.recentHours * 60 * MINUTE_MS;
    const earlier = givenUpAt.get(shell.id);
    if (earlier !== undefined && nowMs - earlier < recentMs) {
      yield* decisionLog.settle(decision, "not_acted");
      return "cleared";
    }
    // A pass and a settled turn can get here together; the second one waits for the outcome.
    if (filing.has(shell.id)) {
      yield* decisionLog.settle(decision, "not_acted");
      return "retry";
    }
    titles.set(shell.id, shell.title);
    const logGivenUp = Effect.logWarning("stall watchdog gave a thread to the owner", {
      threadId: shell.id,
      trigger,
      why,
    });
    const onlyNudges = config.tunables.response === "nudge";
    if (onlyNudges || !config.beadsEnabled) {
      givenUpAt.set(shell.id, nowMs);
      yield* logGivenUp;
      yield* record({
        kind: "skip",
        shell,
        trigger,
        outcome: "give_up",
        detail: `${why} ${onlyNudges ? "The settings ask only for nudges" : "Beads are off"}, so no bead was filed.`,
        decision,
      });
      return "cleared";
    }
    // No step may yield between the check above and this.
    filing.add(shell.id);
    return yield* logGivenUp.pipe(
      Effect.andThen(fileBead(shell, trigger, why, nowMs, recentMs)),
      Effect.matchCauseEffect({
        onSuccess: () => {
          givenUpAt.set(shell.id, nowMs);
          unconfirmedFilings.delete(shell.id);
          return record({
            kind: "bead",
            shell,
            trigger,
            outcome: "filed",
            detail: why,
            decision,
          }).pipe(Effect.as("cleared" as const));
        },
        onFailure: (cause) =>
          Effect.logWarning("stall watchdog could not file a bead", {
            threadId: shell.id,
            cause,
          }).pipe(Effect.andThen(setBack(shell, trigger, "bead", cause, nowMs, decision))),
      }),
      Effect.ensuring(Effect.sync(() => filing.delete(shell.id))),
    );
  });

  /** The pass and the judge take time; a thread that moved, settled or was turned off meanwhile is left alone. */
  const recheck = Effect.fn("StallWatchdog.recheck")(function* (seen: OrchestrationV2ThreadShell) {
    const settings = yield* serverSettings.getSettings.pipe(Effect.option);
    if (Option.isNone(settings)) return "retry";
    if (!settings.value.nudgeStalledThreads) return "off";
    const shell = yield* projections.getThreadShell(seen.id).pipe(Effect.option);
    if (Option.isNone(shell)) return "retry";
    const current = shell.value;
    const nowMs = yield* Clock.currentTimeMillis;
    const owes =
      current !== null &&
      current.archivedAt === null &&
      current.deletedAt === null &&
      current.settledAt === null &&
      current.settledOverride !== "settled" &&
      (current.snoozedUntil == null || DateTime.toEpochMillis(current.snoozedUntil) <= nowMs) &&
      !ACTIVE_RUN.includes(current.status) &&
      current.handoffBlocked !== true &&
      current.itemCount === seen.itemCount;
    return owes ? "owes" : "moved_on";
  });

  const coolingDown = (
    shell: OrchestrationV2ThreadShell,
    trigger: StallTrigger,
    tunables: StallWatchdogSettings,
    decision?: number,
  ) =>
    record({
      kind: "skip",
      shell,
      trigger,
      outcome: "cooling_down",
      detail: `Nudged less than ${tunables.nudgeCooldownMinutes} minutes ago.`,
      decision,
    }).pipe(Effect.as("retry" as const));

  const act = Effect.fn("StallWatchdog.act")(function* (
    shell: OrchestrationV2ThreadShell,
    trigger: StallTrigger,
    exchange: Effect.Success<ReturnType<typeof lastExchange>>,
    nowMs: number,
    config: ActConfig,
  ) {
    yield* Effect.annotateCurrentSpan({ threadId: shell.id, trigger });
    const { tunables } = config;
    // Messages held after a stop are the owner's to release; a nudge would start ahead of them.
    if (shell.handoffBlocked === true && !ACTIVE_RUN.includes(shell.status)) return "retry";
    // The owner wrote after the watchdog gave up, so the thread starts over with a full budget.
    const gaveUpAt = givenUpAt.get(shell.id);
    const wroteAt =
      shell.latestUserAuthoredMessageAt == null
        ? null
        : DateTime.toEpochMillis(shell.latestUserAuthoredMessageAt);
    if (gaveUpAt !== undefined && wroteAt !== null && wroteAt > gaveUpAt) {
      givenUpAt.delete(shell.id);
      nudgedAt.set(
        shell.id,
        (nudgedAt.get(shell.id) ?? []).filter((nudged) => nudged > wroteAt),
      );
    }
    for (const failed of [setbacks.judge.get(shell.id), setbacks.bead.get(shell.id)]) {
      if (failed?.itemCount === shell.itemCount && nowMs < failed.retryAtMs) return "retry";
    }
    // A decision hook chooses what follows this run, and a nudge would undo a "done". One that
    // comes to nothing leaves the thread to a later pass.
    if (shell.status === "completed" && shell.latestRunId !== null) {
      const decision = yield* lifecycleHooks
        .decisionFor(shell.id, shell.latestRunId)
        .pipe(Effect.orElseSucceed(() => "none" as const));
      if (decision !== "none") return decision === "made" ? "cleared" : "retry";
    }
    // A turn that is still running is never interrupted or steered; the owner decides.
    if (trigger === "silent_run" || trigger === "wait_cycle") {
      return yield* giveToOwner(
        shell,
        trigger,
        "Its turn is still running, so the watchdog did not touch it.",
        nowMs,
        config,
      );
    }
    if (trigger !== "cut_by_restart" && !config.canJudge) return "cleared";
    // The nudge window is shorter than a give-up lasts, so the budget alone would start over.
    if (
      givenUpAt.has(shell.id) &&
      nowMs - (givenUpAt.get(shell.id) ?? 0) < tunables.recentHours * 60 * MINUTE_MS
    ) {
      return "cleared";
    }
    // Judging during the cooldown would only repeat a verdict the watchdog cannot act on yet.
    if (nudgeBudget(nudgedAt.get(shell.id) ?? [], nowMs, tunables) === "cooling_down") {
      return yield* coolingDown(shell, trigger, tunables);
    }
    let decision: number | undefined;
    // The restart cut is a recorded fact; every other trigger is a guess the judge has to confirm.
    if (trigger !== "cut_by_restart") {
      const state = yield* evidenceFor(shell, trigger, exchange, nowMs);
      const input = judgeInput(state);
      const asked = {
        asker: "stall_watchdog",
        trigger,
        threadId: shell.id,
        runId: shell.latestRunId,
        input,
      } as const;
      const result = yield* decisionEngine.decide(input).pipe(
        Effect.timeout(JUDGE_TIMEOUT),
        Effect.matchCauseEffect({
          onSuccess: (decided) =>
            Metrics.increment(Metrics.stallWatchdogJudgeCallsTotal, { outcome: "success" }).pipe(
              Effect.as(decided),
            ),
          onFailure: (cause) =>
            Effect.logWarning("judging a stalled thread failed", {
              threadId: shell.id,
              cause,
            }).pipe(
              Effect.andThen(
                Metrics.increment(Metrics.stallWatchdogJudgeCallsTotal, { outcome: "failure" }),
              ),
              Effect.andThen(
                decisionLog.add({
                  ...asked,
                  result: null,
                  outcome: "no_answer",
                  detail: causeText(cause, 300),
                }),
              ),
              Effect.andThen(setBack(shell, trigger, "judge", cause, nowMs)),
            ),
        }),
      );
      if (typeof result === "string") return result;
      setbacks.judge.delete(shell.id);
      const stalled = result.answers["stalled"];
      const action = result.answers["action"];
      const stalledScore = stalled?.type === "noul" ? stalled.noul : null;
      const chosen = action?.type === "choice" ? action : null;
      const shouldNudge =
        stalledScore !== null &&
        chosen !== null &&
        stalledScore >= tunables.stalledThreshold &&
        chosen.choice === "nudge" &&
        chosen.confidence >= tunables.actionConfidence;
      yield* record({
        kind: "judge",
        shell,
        trigger,
        stalled: stalledScore,
        action: chosen?.choice ?? null,
        confidence: chosen?.confidence ?? null,
        outcome: shouldNudge ? "stalled" : "left_alone",
        detail: TRIGGER_REASON[trigger],
      });
      decision = yield* decisionLog.add({
        ...asked,
        result,
        outcome: shouldNudge ? "stalled" : "left_alone",
      });
      if (!shouldNudge) return "cleared";
    }
    const now = yield* recheck(shell);
    if (now === "retry" || now === "off") {
      yield* decisionLog.settle(decision, "not_acted");
      return now === "off" ? "cleared" : "retry";
    }
    if (now === "moved_on") {
      yield* record({
        kind: "skip",
        shell,
        trigger,
        outcome: "moved_on",
        detail: "The thread changed before the watchdog could act.",
        decision,
      });
      return "cleared";
    }
    if (tunables.response === "owner") {
      return yield* giveToOwner(
        shell,
        trigger,
        "The settings ask not to nudge threads.",
        nowMs,
        config,
        decision,
      );
    }
    // Given up only after the judge agrees, so a thread that finished meanwhile is not filed.
    const budget = nudgeBudget(nudgedAt.get(shell.id) ?? [], nowMs, tunables);
    if (budget === "cooling_down") return yield* coolingDown(shell, trigger, tunables, decision);
    if (budget === "give_up") {
      return yield* giveToOwner(
        shell,
        trigger,
        `${tunables.maxNudges} nudges did not get it moving.`,
        nowMs,
        config,
        decision,
      );
    }
    yield* nudge(shell, trigger, nowMs, tunables, decision);
    return "acted";
  });

  const pass = Effect.fn("StallWatchdog.pass", { attributes: routineSpan })(function* () {
    const settings = yield* serverSettings.getSettings;
    if (!settings.nudgeStalledThreads) {
      watches.clear();
      watchedSince.clear();
      settledHandledAt.clear();
      setbacks.judge.clear();
      setbacks.bead.clear();
      return;
    }
    yield* seedFromHistory;
    const tunables = settings.stallWatchdog;
    const config: ActConfig = {
      tunables,
      beadsEnabled: settings.beads.enabled,
      canJudge: tunables.useJudge && hasDecisionKey(settings.decisionEngine),
    };
    const recentMs = tunables.recentHours * 60 * MINUTE_MS;
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const recent = (yield* projections.listActiveThreads()).filter(
      (entry) =>
        isListedThreadLineage(entry.lineage) &&
        entry.settledAt === null &&
        entry.settledOverride !== "settled" &&
        (entry.snoozedUntil == null || DateTime.toEpochMillis(entry.snoozedUntil) <= nowMs) &&
        nowMs - DateTime.toEpochMillis(entry.updatedAt) < recentMs,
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
    let nudges = 0;
    for (const shell of shells) {
      seen.add(shell.id);
      const exchange =
        shell.status === "completed" ? yield* lastExchange(shell) : { asked: null, last: null };
      const facts = factsOf(shell, exchange.last, cycles.has(shell.id));
      const trigger = detectTrigger(facts, serverStartedAtMs, tunables.triggers);
      const { watch, due } = observe(watches.get(shell.id), facts, trigger, nowMs, tunables);
      if (watch === undefined) {
        dropWatch(shell.id);
        continue;
      }
      setWatch(shell, watch, nowMs);
      if (!due || trigger === null || nudges >= MAX_NUDGES_PER_PASS) continue;
      const outcome = yield* act(
        shell,
        trigger,
        shell.status === "completed" ? exchange : yield* lastExchange(shell),
        nowMs,
        config,
      ).pipe(
        // One thread that cannot be nudged must not stop the pass for the others.
        Effect.catchCause((cause) =>
          Effect.logWarning("stall watchdog could not act on a thread", {
            threadId: shell.id,
            cause,
          }).pipe(
            Effect.andThen(
              record({
                kind: "error",
                shell,
                trigger,
                outcome: "act_failed",
                detail: causeText(cause, 400),
              }),
            ),
            Effect.as("cleared" as const),
          ),
        ),
      );
      if (outcome === "acted") nudges += 1;
      if (outcome !== "retry") setWatch(shell, { ...watch, stage: "cleared" }, nowMs);
    }
    for (const threadId of watches.keys()) {
      if (!seen.has(threadId)) dropWatch(threadId);
    }
  });

  /** Runs one pass, records how it went, and with `scheduled` sets when the loop runs the next. */
  const passAndRecord = Effect.fn("StallWatchdog.passAndRecord")(function* (scheduled: boolean) {
    const startedMs = yield* Clock.currentTimeMillis;
    const exit = yield* Effect.exit(pass());
    const endedMs = yield* Clock.currentTimeMillis;
    const tickMinutes = (yield* tunablesNow).tickMinutes;
    const error = Exit.isFailure(exit) ? causeText(exit.cause, 300) : null;
    if (Exit.isFailure(exit)) {
      yield* Effect.logWarning("stall watchdog pass failed", { cause: exit.cause });
      yield* record({
        kind: "error",
        shell: null,
        trigger: null,
        outcome: "pass_failed",
        detail: causeText(exit.cause, 400),
      });
    }
    yield* Ref.update(runState, (current) => ({
      passCount: current.passCount + 1,
      lastPassAtMs: endedMs,
      lastPassMs: Math.max(0, Math.round(endedMs - startedMs)),
      lastPassFailed: error !== null,
      lastError: error,
      nextPassAtMs: scheduled ? endedMs + tickMinutes * MINUTE_MS : current.nextPassAtMs,
    }));
    yield* Metrics.increment(Metrics.stallWatchdogPassesTotal, {
      outcome: error === null ? "success" : "failure",
    });
    yield* Metric.update(Metrics.stallWatchdogLastPass, endedMs / 1000);
    yield* publishStatus;
    return tickMinutes;
  });

  const runPass = (scheduled: boolean) => passLock.withPermits(1)(passAndRecord(scheduled));

  const tick: StallWatchdog["Service"]["tick"] = runPass(false).pipe(Effect.asVoid);

  const runNow: StallWatchdog["Service"]["runNow"] = passLock
    .withPermitsIfAvailable(1)(passAndRecord(false))
    .pipe(
      Effect.flatMap((ran) =>
        Option.isSome(ran) ? Effect.void : passLock.withPermits(1)(Effect.void),
      ),
      Effect.withSpan("StallWatchdog.runNow"),
    );

  const settleTurn = Effect.fn("StallWatchdog.onTurnSettled")(function* (threadId: ThreadId) {
    const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
    if (settings === null || !settings.nudgeStalledThreads) return;
    const tunables = settings.stallWatchdog;
    const shell = yield* projections
      .getThreadShell(threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (shell === null || shell.archivedAt !== null || shell.deletedAt !== null) return;
    const known = watches.get(threadId);
    if (
      settledHandledAt.get(threadId) === shell.itemCount ||
      (known?.stage === "cleared" && known.itemCount === shell.itemCount)
    ) {
      return;
    }
    yield* seedFromHistory;
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const snoozed =
      shell.snoozedUntil != null && DateTime.toEpochMillis(shell.snoozedUntil) > nowMs;
    if (
      !isListedThreadLineage(shell.lineage) ||
      shell.settledAt !== null ||
      shell.settledOverride === "settled" ||
      snoozed ||
      nowMs - DateTime.toEpochMillis(shell.updatedAt) >= tunables.recentHours * 60 * MINUTE_MS ||
      (shell.pendingBackgroundTasks ?? []).length > 0 ||
      ACTIVE_RUN.includes(shell.status)
    ) {
      return;
    }
    const exchange = yield* lastExchange(shell);
    const facts = factsOf(shell, exchange.last, false);
    if (facts.stopRequested || facts.lastErrorClass === "usage_limit") return;
    if (facts.waitingOnOwner) {
      settledHandledAt.set(threadId, shell.itemCount);
      yield* record({
        kind: "skip",
        shell,
        trigger: null,
        outcome: "owner_waiting",
        detail: "A question, approval, plan or limit is waiting on the owner.",
      });
      return;
    }
    // A trigger the owner turned off is never checked; judgeEveryTurn only adds turns the gate
    // found nothing in.
    const found = detectAnyTrigger(facts, serverStartedAtMs);
    const trigger =
      found === null
        ? tunables.judgeEveryTurn && tunables.triggers.turn_ended
          ? "turn_ended"
          : null
        : tunables.triggers[found]
          ? found
          : null;
    if (trigger === null || trigger === "silent_run" || trigger === "wait_cycle") {
      settledHandledAt.set(threadId, shell.itemCount);
      return;
    }
    const outcome = yield* act(shell, trigger, exchange, nowMs, {
      tunables,
      beadsEnabled: settings.beads.enabled,
      canJudge: tunables.useJudge && hasDecisionKey(settings.decisionEngine),
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("stall watchdog could not judge a settled turn", {
          threadId,
          cause,
        }).pipe(
          Effect.andThen(
            record({
              kind: "error",
              shell,
              trigger,
              outcome: "act_failed",
              detail: causeText(cause, 400),
            }),
          ),
          Effect.as("cleared" as const),
        ),
      ),
    );
    if (outcome !== "retry") {
      settledHandledAt.set(threadId, shell.itemCount);
      setWatch(shell, { trigger, itemCount: shell.itemCount, stage: "cleared" }, nowMs);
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
    // The tick length is read after every pass, so a settings change applies from the next wait.
    yield* forkParked(
      Effect.forever(
        runPass(true).pipe(Effect.flatMap((minutes) => Effect.sleep(Duration.minutes(minutes)))),
      ),
    );
  });

  const history: StallWatchdog["Service"]["history"] = Effect.fn("StallWatchdog.history")(
    function* (query) {
      const limit = query.limit ?? STALL_WATCHDOG_HISTORY_DEFAULT_LIMIT;
      const before = query.before === undefined ? null : Number(query.before);
      if (before !== null && !Number.isSafeInteger(before)) {
        return yield* new StallWatchdogError({ message: "The history cursor is not valid." });
      }
      const rows = yield* historyRepository
        .list({
          limit: limit + 1,
          before,
          kind: query.kind ?? null,
          threadId: query.threadId ?? null,
        })
        .pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("could not read the stall watchdog history", { cause }),
          ),
          Effect.mapError(
            () => new StallWatchdogError({ message: "Could not read the stall watchdog history." }),
          ),
        );
      const entries = rows.slice(0, limit);
      return {
        entries,
        nextBefore: rows.length > limit ? (entries.at(-1)?.id ?? null) : null,
      };
    },
  );

  const clearHistory: StallWatchdog["Service"]["clearHistory"] = historyRepository.clear.pipe(
    Effect.tapError((cause) =>
      Effect.logWarning("could not clear the stall watchdog history", { cause }),
    ),
    Effect.mapError(
      () => new StallWatchdogError({ message: "Could not clear the stall watchdog history." }),
    ),
    Effect.andThen(publishStatus),
    Effect.withSpan("StallWatchdog.clearHistory"),
  );

  const statusChanges: StallWatchdog["Service"]["statusChanges"] = Stream.unwrap(
    subscribeBeforeSnapshotWithoutMutex(statusChangesHub, status).pipe(
      Effect.map(({ latest, changes }) => Stream.concat(Stream.make(latest), changes)),
    ),
  );

  return StallWatchdog.of({
    start,
    tick,
    onTurnSettled,
    status,
    statusChanges,
    history,
    clearHistory,
    runNow,
  });
});

export const layer = Layer.effect(StallWatchdog, make);

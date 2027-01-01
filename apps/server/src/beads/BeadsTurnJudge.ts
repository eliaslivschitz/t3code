import type { MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { BEADS_THREAD_KEY } from "@t3tools/contracts/beads";
import { unifiedHooksActive } from "@t3tools/contracts/lifecycleHooks";
import type {
  DecisionEngineDecideInput,
  DecisionEngineSettings,
} from "@t3tools/contracts/decisionEngine";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { taskDoneQuestion } from "@t3tools/contracts/decisionQuestions";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";
import * as DecisionLog from "../decisionEngine/DecisionLog.ts";
import * as LifecycleHooks from "../lifecycleHooks/LifecycleHooks.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BeadsService from "./BeadsService.ts";

const JUDGE_ACTOR = "t3:judge";
const JUDGE_TIMEOUT = Duration.seconds(30);
const OPEN_BEADS_LIMIT = 20;
/** Runs read for evidence, newest first, when the oldest open bead came from long ago. */
const EVIDENCE_RUN_LIMIT = 20;
const TITLE_IN_QUESTION_CHARS = 300;
const DESCRIPTION_CHARS = 2_000;
const SOURCE_MESSAGE_CHARS = 4_000;
const TASKS_CHARS = 50_000;
const EVIDENCE_CHARS = 30_000;
const EVIDENCE_LINE_CHARS = 400;
/** One run can store over a gigabyte of tool output, and a line needs none of it. */
const EVIDENCE_READ_BYTES = 8 * 1024 * 1024;
const EVIDENCE_ITEM_LIMIT = 1_500;
const CLOSING_MESSAGE_CHARS = 8_000;

const ACTIVE_RUN_STATUSES = ["queued", "preparing", "starting", "running", "waiting"] as const;
const WORK_ITEM_TYPES = ["file_change", "command_execution", "dynamic_tool", "subagent"] as const;
type WorkItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: (typeof WORK_ITEM_TYPES)[number] }
>;

const isWorkItem = (item: OrchestrationV2TurnItem): item is WorkItem =>
  (WORK_ITEM_TYPES as ReadonlyArray<string>).includes(item.type);

const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

const hasDecisionKey = (decisionEngine: DecisionEngineSettings) => {
  const key = decisionEngine.engine === "jev" ? decisionEngine.jevKey : decisionEngine.geminiKey;
  return typeof key === "string" ? key.trim() !== "" : true;
};

const evidenceLine = (item: WorkItem): string => {
  switch (item.type) {
    case "command_execution": {
      const outcome =
        item.exitCode !== undefined
          ? `exit ${item.exitCode}`
          : item.outputIndicatesFailure === true
            ? `${item.status}, output shows failure`
            : item.status;
      return `$ ${clip(oneLine(item.input), EVIDENCE_LINE_CHARS)} → ${outcome}`;
    }
    case "file_change": {
      const counts =
        item.additions === undefined && item.deletions === undefined
          ? ""
          : ` +${item.additions ?? 0} -${item.deletions ?? 0}`;
      const paths = item.changes?.map((change) => change.path) ?? [item.fileName];
      return `changed ${clip(paths.join(", "), EVIDENCE_LINE_CHARS)}${counts} (${item.status})`;
    }
    case "dynamic_tool":
      return `tool ${item.toolName ?? item.title ?? "unknown"} (${item.status})`;
    case "subagent":
      return `subagent (${item.status}): ${clip(oneLine(item.prompt), 200)}`;
  }
};

/** The newest lines that fit the evidence budget, oldest first. */
const keepNewest = (newestFirst: ReadonlyArray<string>, max: number, olderUnread: boolean) => {
  const kept: Array<string> = [];
  let size = 0;
  for (const line of newestFirst) {
    if (size + line.length + 1 > max) break;
    kept.push(line);
    size += line.length + 1;
  }
  if (olderUnread || kept.length < newestFirst.length) kept.push("(older entries left out)");
  return kept.reverse();
};

interface OpenBead {
  readonly assignee: string | null;
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly sourceMessageId: MessageId | null;
}

const questionFor = (bead: OpenBead) =>
  taskDoneQuestion(bead.id, clip(oneLine(bead.title), TITLE_IN_QUESTION_CHARS));

/** After a thread's turn that did work, asks the Decision Engine which of its open beads are done and closes those. */
export class BeadsTurnJudge extends Context.Service<
  BeadsTurnJudge,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    /** Judges the turn the event settled, when it is one; never fails. */
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/beads/BeadsTurnJudge") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const beads = yield* BeadsService.BeadsService;
  const decisionEngine = yield* DecisionEngine.DecisionEngine;
  const decisionLog = yield* DecisionLog.DecisionLog;
  const lifecycleHooks = yield* Effect.serviceOption(LifecycleHooks.LifecycleHooks);
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const sql = yield* SqlClient.SqlClient;
  // Recovery can publish terminal updates for work that predates this server.
  const since = yield* DateTime.now;

  const settledRun = (event: OrchestrationV2DomainEvent): OrchestrationV2Run | null => {
    if (event.type !== "run.updated") return null;
    const run = event.payload;
    if (run.status !== "completed" || run.startedAt === null || run.completedAt === null) {
      return null;
    }
    return DateTime.isGreaterThanOrEqualTo(run.completedAt, since) ? run : null;
  };

  const openBeadsOf = (projectId: ProjectId, threadId: ThreadId, ownerLabel: string) =>
    beads
      .request(projectId, {
        method: "GET",
        path: "/issues",
        // Not brief: brief rows drop the description, which the judge reads.
        query: {
          metadata_field: [`${BEADS_THREAD_KEY}=${threadId}`],
          status: ["open", "in_progress"],
          limit: OPEN_BEADS_LIMIT,
        },
      })
      .pipe(
        Effect.map((page) => {
          const rawItems = (page as { readonly items?: unknown } | null)?.items;
          const items: ReadonlyArray<unknown> = Array.isArray(rawItems) ? rawItems : [];
          const descriptions = new Map<string, string>();
          for (const item of items) {
            const record = item as { readonly id?: unknown; readonly description?: unknown };
            if (typeof record?.id === "string" && typeof record.description === "string") {
              descriptions.set(record.id, record.description);
            }
          }
          // Only the owner closes these, so judging them would cost a call for nothing.
          return BeadsService.toThreadIssues(items, ownerLabel)
            .filter(
              (issue) =>
                !issue.ownerCloses &&
                !issue.waitingOwner &&
                (issue.status === "open" || issue.status === "in_progress") &&
                (!issue.assignee || issue.assignee === `t3:${threadId}`),
            )
            .map((issue): OpenBead => ({
              assignee: issue.assignee,
              id: issue.id,
              title: issue.title,
              description: descriptions.get(issue.id) ?? "",
              sourceMessageId: issue.sourceMessageId,
            }));
        }),
        Effect.orElseSucceed((): ReadonlyArray<OpenBead> => []),
      );

  const buildState = Effect.fn("BeadsTurnJudge.buildState")(function* (
    threadId: ThreadId,
    run: OrchestrationV2Run,
    open: ReadonlyArray<OpenBead>,
  ) {
    const sourceIds = [
      ...new Set(
        open.flatMap((bead) => (bead.sourceMessageId === null ? [] : [bead.sourceMessageId])),
      ),
    ];
    const sources =
      sourceIds.length === 0
        ? new Map<MessageId, { readonly text: string }>()
        : yield* projections.getMessagesById(threadId, sourceIds);

    const taskBlocks: Array<string> = [];
    const shownSources = new Map<MessageId, string>();
    let taskChars = 0;
    for (const bead of open) {
      const lines = [`Task ${bead.id}: ${bead.title}`];
      const description = bead.description.trim();
      if (description !== "") lines.push(`Description:\n${clip(description, DESCRIPTION_CHARS)}`);
      const sourceId = bead.sourceMessageId;
      const sourceText = sourceId === null ? undefined : sources.get(sourceId)?.text.trim();
      if (sourceId !== null && sourceText !== undefined && sourceText !== "") {
        const earlier = shownSources.get(sourceId);
        if (earlier !== undefined) {
          lines.push(`Asked for in the same user message as task ${earlier}.`);
        } else if (taskChars + sourceText.length < TASKS_CHARS - DESCRIPTION_CHARS) {
          lines.push(`User message that asked for it:\n${clip(sourceText, SOURCE_MESSAGE_CHARS)}`);
          shownSources.set(sourceId, bead.id);
        }
      }
      const block = lines.join("\n");
      taskChars += block.length;
      taskBlocks.push(block);
    }

    // From the run of the oldest open bead's source message through this one.
    const { runs } = yield* projections.getThreadRecords(threadId, ["runs"], {
      latestRunLimit: EVIDENCE_RUN_LIMIT,
    });
    const sourceSet = new Set<MessageId>(sourceIds);
    const window = runs.filter((candidate) => candidate.ordinal <= run.ordinal);
    const sourceRuns = window.filter((candidate) => sourceSet.has(candidate.userMessageId));
    // A source run older than the window starts the evidence at the window's oldest run.
    const firstOrdinal = Math.min(
      run.ordinal,
      ...(sourceRuns.length < sourceSet.size ? window : sourceRuns).map(
        (candidate) => candidate.ordinal,
      ),
    );
    const evidenceRunIds = window
      .filter((candidate) => candidate.ordinal >= firstOrdinal)
      .map((candidate) => candidate.id);
    const work = {
      runIds: evidenceRunIds.length === 0 ? [run.id] : evidenceRunIds,
      types: WORK_ITEM_TYPES,
    };
    const newest = yield* projections.getTurnItemTail(threadId, {
      ...work,
      limit: EVIDENCE_ITEM_LIMIT,
      maxBytes: EVIDENCE_READ_BYTES,
    });
    const older = yield* projections.getTurnItemTail(threadId, {
      ...work,
      limit: 1,
      before: newest.at(-1),
    });
    const evidence = keepNewest(
      newest.filter(isWorkItem).map(evidenceLine),
      EVIDENCE_CHARS,
      older.length > 0,
    );

    const { messages } = yield* projections.getThreadRecords(threadId, ["messages"], {
      messageRunIds: [run.id],
      messageRoles: ["assistant"],
    });
    const closing = messages
      .toSorted((a, b) => DateTime.toEpochMillis(a.createdAt) - DateTime.toEpochMillis(b.createdAt))
      .at(-1)
      ?.text.trim();

    return [
      `Open tasks:\n\n${taskBlocks.join("\n\n")}`,
      `Recorded by the server:\n${evidence.length === 0 ? "(nothing)" : evidence.join("\n")}`,
      `Agent's closing message (a claim, not evidence):\n${
        closing === undefined || closing === "" ? "(none)" : clip(closing, CLOSING_MESSAGE_CHARS)
      }`,
    ].join("\n\n");
  });

  const readyThread = Effect.fn("BeadsTurnJudge.readyThread")(function* (
    threadId: ThreadId,
    runId: RunId,
    phase: "claim" | "recheck",
  ) {
    const shell = yield* projections.getThreadShell(threadId);
    if (shell === null || shell.archivedAt !== null || shell.deletedAt !== null) return;
    if (shell.lineage.relationshipToParent === "subagent") return;
    if (shell.latestRunId !== runId || shell.status !== "completed") return;
    if (phase === "claim") {
      // A blocked turn is consumed too. Only a new run can supply evidence after the wait.
      const claimed = yield* sql`
        INSERT INTO beads_turn_judge (thread_id, run_id) VALUES (${threadId}, ${runId})
        ON CONFLICT(thread_id) DO UPDATE SET run_id = excluded.run_id
        WHERE beads_turn_judge.run_id <> excluded.run_id
        RETURNING run_id
      `;
      if (claimed.length === 0) return;
    }
    if (BeadsService.hasUnfinishedWork(shell)) return;
    const active = yield* projections.getThreadRecords(threadId, ["runs"], {
      runStatuses: ACTIVE_RUN_STATUSES,
    });
    if (active.runs.length === 0) return shell;
  });

  const judge = Effect.fn("BeadsTurnJudge.judge")(function* (
    threadId: ThreadId,
    run: OrchestrationV2Run,
  ) {
    const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
    if (settings === null || !hasDecisionKey(settings.decisionEngine)) return;
    if (!settings.beads.enabled || !settings.beads.judgeEnabled) return;
    // Only yield to LifecycleHooks when unified hooks are enabled (where LifecycleHooks runs the
    // per-Bead judge on `done`). When unified hooks are off, custom `decision` rules do not sync
    // Beads, so BeadsTurnJudge must continue running normally.
    if (
      unifiedHooksActive(settings) &&
      settings.lifecycleHooks.unified.runSettledDecision &&
      Option.isSome(lifecycleHooks)
    ) {
      const decision = yield* lifecycleHooks.value
        .decisionFor(threadId, run.id)
        .pipe(Effect.orElseSucceed(() => "none" as const));
      if (decision !== "none") return;
    }
    const shell = yield* readyThread(threadId, run.id, "claim");
    if (!shell) return;

    const work = yield* projections.getTurnItemTail(threadId, {
      runIds: [run.id],
      types: WORK_ITEM_TYPES,
      limit: 1,
    });
    if (work.length === 0) return;

    const open = yield* openBeadsOf(shell.projectId, threadId, settings.beads.ownerLabel);
    if (open.length === 0) return;

    const input: DecisionEngineDecideInput = {
      state: yield* buildState(threadId, run, open),
      questions: Object.fromEntries(open.map((bead) => [bead.id, questionFor(bead)])),
    };
    const asked = {
      asker: "beads_judge",
      trigger: "turn_ended",
      threadId,
      runId: run.id,
      input,
    } as const;
    const result = yield* decisionEngine.decide(input).pipe(
      Effect.timeout(JUDGE_TIMEOUT),
      Effect.catchCause((cause) =>
        Effect.logWarning("judging a thread's beads failed", { threadId, cause }).pipe(
          Effect.andThen(decisionLog.add({ ...asked, result: null, outcome: "no_answer" })),
          Effect.as(null),
        ),
      ),
    );
    if (result === null) return;
    const decided = yield* decisionLog.add({ ...asked, result, outcome: "tasks_kept" });
    const closed: Array<string> = [];

    const current = yield* serverSettings.getSettings;
    const { enabled, judgeEnabled, judgeDoneThreshold, judgeConfidence } = current.beads;
    if (!enabled || !judgeEnabled) return;
    for (const bead of open) {
      const answer = result.answers[bead.id];
      if (
        answer?.type !== "noul" ||
        answer.noul < judgeDoneThreshold ||
        answer.confidence < judgeConfidence
      ) {
        continue;
      }
      // A decision can take 30 seconds, during which the thread can resume or change projects.
      if ((yield* readyThread(threadId, run.id, "recheck"))?.projectId !== shell.projectId) return;
      yield* beads
        .request(shell.projectId, {
          expectedAssignee: bead.assignee,
          method: "POST",
          path: `/issues/${encodeURIComponent(bead.id)}:close`,
          body: {
            actor: JUDGE_ACTOR,
            reason: `Judged done after this thread's turn (${result.engine} ${result.model}, ${answer.noul.toFixed(2)})`,
          },
        })
        .pipe(
          Effect.tap(() => {
            closed.push(bead.id);
            return decisionLog.settle(decided, "tasks_closed", closed.join(", "));
          }),
          Effect.catchCause((cause) =>
            Effect.logWarning("closing a judged bead failed", {
              threadId,
              beadId: bead.id,
              cause,
            }),
          ),
        );
    }
  });

  const handle: BeadsTurnJudge["Service"]["handle"] = Effect.fn("BeadsTurnJudge.handle")(
    function* (event) {
      const run = settledRun(event);
      if (run === null) return;
      yield* judge(event.threadId, run);
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("judging a thread's beads failed", { threadId: event.threadId, cause }),
        ),
      ),
  );

  const start: BeadsTurnJudge["Service"]["start"] = Effect.fn("BeadsTurnJudge.start")(function* () {
    const threads = yield* KeyedLock.makeRunner<ThreadId>();
    yield* forkParked(
      Stream.runForEach(engine.streamDomainEvents, (event) =>
        settledRun(event) === null ? Effect.void : threads.run(event.threadId, handle(event)),
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("beads turn judge event stream failed", { cause }),
        ),
      ),
    );
  });

  return BeadsTurnJudge.of({ start, handle });
});

export const layer = Layer.effect(BeadsTurnJudge, make);

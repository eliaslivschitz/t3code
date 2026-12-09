import {
  DECISION_ENGINE_LIMITS,
  DecisionEngineError,
  type DecisionEngineDecideInput,
  type OrchestrationV2DomainEvent,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";
import { makeTaskDecisionsEnabled } from "./taskDecisions.ts";
import { isSlashCommandMessage } from "../orchestration-v2/ContextHandoffDelivery.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { isProviderCommand } from "../orchestration-v2/runOutput.ts";
import { forkParked } from "../serverActivation.ts";
import * as WorkItemService from "./WorkItemService.ts";

const MATCH_PROBABILITY = 0.7;
const DECIDE_TIMEOUT = Duration.seconds(20);
const MESSAGE_CHARS = 20_000;
// Runs already looked at; a run reports started many times, and old ids only need to outlive that.
const SEEN_RUNS_LIMIT = 2_000;
const isDecisionEngineError = Schema.is(DecisionEngineError);

interface StartedRun {
  readonly threadId: ThreadId;
  readonly runId: RunId;
}

/** Marks the thread's tasks a newly started run's message asks for as in progress on that thread. */
export class WorkItemRunTracker extends Context.Service<
  WorkItemRunTracker,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    /** Does the work inline, where `start` forks it; for tests. */
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/workItems/WorkItemRunTracker") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const workItems = yield* WorkItemService.WorkItemService;
  const decisions = yield* DecisionEngine.DecisionEngine;
  const taskDecisionsEnabled = yield* makeTaskDecisionsEnabled;
  // A run updated again after a restart started before it, and was tracked then.
  const since = yield* DateTime.now;
  const seen = new Set<RunId>();

  // Synchronous, so two events for one run cannot both claim it.
  const claim = (event: OrchestrationV2DomainEvent): StartedRun | undefined => {
    if (event.type !== "run.updated") return undefined;
    const run = event.payload;
    if (run.startedAt === null || seen.has(run.id)) return undefined;
    if (!DateTime.isGreaterThanOrEqualTo(run.startedAt, since)) return undefined;
    seen.add(run.id);
    if (seen.size > SEEN_RUNS_LIMIT) seen.delete(seen.values().next().value!);
    return { threadId: event.threadId, runId: run.id };
  };

  const track = Effect.fn("WorkItemRunTracker.track")(
    function* ({ threadId, runId }: StartedRun) {
      const candidates = (yield* workItems.listOpenForThread(threadId))
        .filter((task) => !(task.status === "in_progress" && task.activeThreadId === threadId))
        .slice(0, DECISION_ENGINE_LIMITS.questions);
      if (candidates.length === 0) return;
      if (!(yield* taskDecisionsEnabled)) return;
      const message = yield* projections.getRunMessage(threadId, runId);
      if (
        message === undefined ||
        message.notification !== undefined ||
        message.text.trim() === "" ||
        isSlashCommandMessage(message) ||
        isProviderCommand(message)
      ) {
        return;
      }
      const request: DecisionEngineDecideInput = {
        state: `New user message to a coding agent:\n${message.text.trim().slice(0, MESSAGE_CHARS)}`,
        questions: Object.fromEntries(
          candidates.map((task, index) => [
            `t${index}`,
            {
              type: "noul" as const,
              instructions: `Does this new user message ask the agent to work on this task, fully or partly?\nTask: ${task.title}`,
            },
          ]),
        ),
      };
      const decision = yield* decisions.decide(request).pipe(
        Effect.timeout(DECIDE_TIMEOUT),
        Effect.catch((error) =>
          (isDecisionEngineError(error) && error.reason === "not_configured"
            ? Effect.logDebug("task tracking skipped: decision engine not configured")
            : Effect.logWarning("task tracking decision failed", { threadId, runId, error })
          ).pipe(Effect.as(undefined)),
        ),
      );
      if (decision === undefined) return;
      const ids = candidates.flatMap((task, index) => {
        const answer = decision.answers[`t${index}`];
        return answer?.type === "noul" && answer.noul >= MATCH_PROBABILITY ? [task.id] : [];
      });
      if (ids.length === 0) return;
      yield* workItems.startFromThread({ ids, threadId });
    },
    (effect, { threadId, runId }) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.logWarning("tracking a run's tasks failed", { threadId, runId, cause }),
        ),
      ),
  );

  const handle: WorkItemRunTracker["Service"]["handle"] = (event) =>
    Effect.suspend(() => {
      const started = claim(event);
      return started === undefined ? Effect.void : track(started);
    });

  const start: WorkItemRunTracker["Service"]["start"] = Effect.fn("WorkItemRunTracker.start")(
    function* () {
      const scope = yield* Effect.scope;
      // The decision takes seconds; fork it so the event stream and the turn never wait on it.
      yield* forkParked(
        Stream.runForEach(engine.streamDomainEvents, (event) => {
          const started = claim(event);
          return started === undefined
            ? Effect.void
            : track(started).pipe(Effect.forkIn(scope), Effect.asVoid);
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("work item run tracker stream failed", { cause }),
          ),
        ),
      );
    },
  );

  return WorkItemRunTracker.of({ start, handle });
});

export const layer = Layer.effect(WorkItemRunTracker, make);

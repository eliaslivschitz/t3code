import type {
  MagicComposerAnsweredQuestion,
  MagicComposerAssessResult,
  MagicComposerNamedChoice,
  MagicComposerNamedTrace,
  MagicComposerRun,
  MagicComposerRunStage,
} from "@t3tools/contracts/magicComposer";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import { subscribeBeforeSnapshotWithoutMutex } from "../utils/subscribeBeforeSnapshot.ts";

/** A subscriber this far behind loses the oldest snapshots, which newer ones replace anyway. */
const SUBSCRIBER_BACKLOG = 64;
const WIRE_CHOICES = 24;
const WIRE_OPTIONS = 12;

/** What a run answers when the stage it was in gave no decision. */
const NO_DECISION_REASONS = new Set([
  "not_configured",
  "timeout_or_error",
  "invalid_answer",
  "no_viable_destination",
  "no_project",
]);

/** Reports one assessment as it goes. */
export interface RunRecorder {
  /** With the deciding steps that the message can come to. */
  readonly begin: (
    stages: ReadonlyArray<Pick<MagicComposerRunStage, "kind" | "step">>,
  ) => Effect.Effect<void>;
  readonly gathered: (gathered: NonNullable<MagicComposerRun["gathered"]>) => Effect.Effect<void>;
  /** For a step that takes time. A stage also marks the stage before it as done. */
  readonly walk: (path: ReadonlyArray<string>, stage?: number) => Effect.Effect<void>;
  /** The stage that the message is in gave no decision, and the message goes on. */
  readonly failed: Effect.Effect<void>;
  readonly trace: (trace: MagicComposerNamedTrace) => Effect.Effect<void>;
  readonly answered: (
    questions: ReadonlyArray<MagicComposerAnsweredQuestion>,
  ) => Effect.Effect<void>;
  /** Counts a model call, cut off or not, towards the time of the stage it runs in. */
  readonly timed: <A, E, R>(call: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  /** The first call wins, so a run that already ended keeps its result. */
  readonly end: (result?: MagicComposerAssessResult) => Effect.Effect<void>;
}

/** For replays and model suggestions, which are not a message being decided. */
export const unwatchedRun: RunRecorder = {
  begin: () => Effect.void,
  gathered: () => Effect.void,
  walk: () => Effect.void,
  failed: Effect.void,
  trace: () => Effect.void,
  answered: () => Effect.void,
  timed: (call) => call,
  end: () => Effect.void,
};

const shortenChoice = (choice: MagicComposerNamedChoice): MagicComposerNamedChoice => {
  if (choice.options.length <= WIRE_OPTIONS) return choice;
  const selected = choice.options.indexOf(choice.selected);
  const shown = (_: string, index: number) => index < WIRE_OPTIONS - 1 || index === selected;
  return {
    ...choice,
    options: choice.options.filter(shown),
    ...(choice.optionNames === undefined ? {} : { optionNames: choice.optionNames.filter(shown) }),
  };
};

const shortenTrace = (trace: MagicComposerNamedTrace): MagicComposerNamedTrace =>
  trace.choices === undefined
    ? trace
    : {
        ...trace,
        choices: trace.choices.slice(0, WIRE_CHOICES).map(shortenChoice),
      };

const shortenRun = (run: MagicComposerRun): MagicComposerRun => ({
  ...run,
  stages: run.stages.map((stage) => ({ ...stage, decisions: stage.decisions.map(shortenTrace) })),
});

export const makeRuns = Effect.fn("MagicComposerRuns.make")(function* () {
  const published = yield* PubSub.sliding<MagicComposerRun | undefined>(SUBSCRIBER_BACKLOG);
  const inProgress = new Map<string, MagicComposerRun>();
  let last: MagicComposerRun | undefined;
  let sequence = 0;

  const open = (input: {
    readonly requestedBy: MagicComposerRun["requestedBy"];
    readonly targetKind: MagicComposerRun["targetKind"];
    readonly startedAt: number;
  }): RunRecorder => {
    let run: MagicComposerRun | undefined;
    let stageIndex = -1;
    let stageMs = 0;

    const change = (next: (current: MagicComposerRun) => Partial<MagicComposerRun>) =>
      Effect.suspend(() => {
        if (run === undefined || run.result !== undefined) return Effect.void;
        run = { ...run, ...next(run) };
        if (run.result === undefined) {
          inProgress.set(run.runId, run);
        } else {
          inProgress.delete(run.runId);
          last = run;
        }
        return Effect.asVoid(PubSub.publish(published, run));
      });
    const stagesWith = (
      current: MagicComposerRun,
      next: (stage: MagicComposerRunStage, index: number) => MagicComposerRunStage,
    ) => ({ stages: current.stages.map(next) });
    const leaveStage = (
      stage: MagicComposerRunStage,
      index: number,
      state: "done" | "failed",
    ): MagicComposerRunStage =>
      index === stageIndex ? { ...stage, state, latencyMs: Math.max(0, stageMs) } : stage;

    return {
      begin: (stages) =>
        Effect.suspend(() => {
          sequence += 1;
          run = {
            runId: `${input.startedAt}-${sequence}`,
            startedAt: DateTime.formatIso(DateTime.makeUnsafe(input.startedAt)),
            requestedBy: input.requestedBy,
            targetKind: input.targetKind,
            pipeline: stages.length > 0 ? stages.map(({ kind }) => kind) : ["engine"],
            stages: stages.map((stage) => ({ ...stage, state: "waiting", decisions: [] })),
          };
          return change(() => ({}));
        }),
      gathered: (gathered) => change(() => ({ gathered })),
      walk: (path, next) =>
        change((current) => {
          if (next === undefined) return { path };
          const entered = stagesWith(current, (stage, index) =>
            index === next ? { ...stage, state: "running" } : leaveStage(stage, index, "done"),
          );
          stageIndex = next;
          stageMs = 0;
          return { ...entered, path };
        }),
      failed: change((current) => {
        const left = stagesWith(current, (stage, index) => leaveStage(stage, index, "failed"));
        stageIndex = -1;
        return left;
      }),
      trace: (trace) =>
        change((current) =>
          stagesWith(current, (stage, index) =>
            index === stageIndex ? { ...stage, decisions: [...stage.decisions, trace] } : stage,
          ),
        ),
      answered: (questions) =>
        change((current) => ({ questions: [...(current.questions ?? []), ...questions] })),
      timed: (call) =>
        Effect.flatMap(Clock.currentTimeMillis, (from) =>
          Effect.ensuring(
            call,
            Effect.map(Clock.currentTimeMillis, (now) => {
              stageMs += now - from;
            }),
          ),
        ),
      end: (result) =>
        Effect.flatMap(Clock.currentTimeMillis, (now) =>
          change((current) => {
            const state =
              result === undefined || NO_DECISION_REASONS.has(result.reason ?? "")
                ? "failed"
                : "done";
            return {
              ...stagesWith(current, (stage, index) =>
                stage.state === "waiting"
                  ? { ...stage, state: "notReached" }
                  : leaveStage(stage, index, state),
              ),
              ...(result?.path === undefined ? {} : { path: result.path }),
              result: {
                ...(result?.outcome !== undefined ? { outcome: result.outcome } : {}),
                ...(result?.disposition !== undefined ? { disposition: result.disposition } : {}),
                ...(result?.reason !== undefined ? { reason: result.reason } : {}),
                ...(result?.confidence !== undefined ? { confidence: result.confidence } : {}),
                latencyMs: Math.max(0, Math.round(now - input.startedAt)),
              },
            };
          }),
        ),
    };
  };

  /** Starts with the newest run still going, or else the last one that ended. */
  const watch: Stream.Stream<MagicComposerRun> = Stream.unwrap(
    subscribeBeforeSnapshotWithoutMutex(
      published,
      Effect.sync(() => [...inProgress.values()].at(-1) ?? last),
    ).pipe(Effect.map(({ latest, changes }) => Stream.concat(Stream.make(latest), changes))),
  ).pipe(
    Stream.filter((run) => run !== undefined),
    Stream.map(shortenRun),
  );

  return { open, watch };
});

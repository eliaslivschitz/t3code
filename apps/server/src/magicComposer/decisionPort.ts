import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";

export type MagicDecisionChoiceQuestion = {
  readonly type: "choice";
  readonly instructions: string;
  readonly criteria: Readonly<Record<string, string>>;
};

export interface MagicDecisionRequest {
  readonly state: string;
  readonly questions: Readonly<Record<string, MagicDecisionChoiceQuestion>>;
}

export interface MagicDecisionChoiceAnswer {
  readonly type: "choice";
  readonly choice: string;
  readonly probabilities: Readonly<Record<string, number>>;
  readonly confidence: number;
}

export interface MagicDecisionResult {
  readonly engine: "jev" | "gemini";
  readonly model: string;
  readonly answers: Readonly<Record<string, MagicDecisionChoiceAnswer>>;
  readonly ms: number;
}

export class MagicDecisionPortError extends Schema.TaggedError<MagicDecisionPortError>()(
  "MagicDecisionPortError",
  {
    message: Schema.String,
  },
) {}

/**
 * Decoupled API port from Magic Composer to the standalone Decision Engine service.
 * Communicates strictly through `DecisionEngine.decide`.
 */
export class MagicComposerDecisionPort extends Context.Service<
  MagicComposerDecisionPort,
  {
    readonly isAvailable: Effect.Effect<boolean>;
    readonly decide: (
      request: MagicDecisionRequest,
      options?: { readonly timeoutMs?: number },
    ) => Effect.Effect<MagicDecisionResult, MagicDecisionPortError>;
  }
>()("t3/magicComposer/decisionPort/MagicComposerDecisionPort") {}

const DEFAULT_PORT_TIMEOUT_MS = 2_500;

export const layerFromDecisionEngine = Layer.effect(
  MagicComposerDecisionPort,
  Effect.gen(function* () {
    const decisionEngine = yield* DecisionEngine.DecisionEngine;
    return MagicComposerDecisionPort.of({
      isAvailable: Effect.succeed(true),
      decide: Effect.fn("MagicComposerDecisionPort.decide")(function* (request, options) {
        const timeoutMs = options?.timeoutMs ?? DEFAULT_PORT_TIMEOUT_MS;
        const result = yield* decisionEngine
          .decide({
            state: request.state,
            questions: request.questions,
          })
          .pipe(
            Effect.timeout(Duration.millis(timeoutMs)),
            Effect.mapError(
              (error) =>
                new MagicDecisionPortError({
                  message: error instanceof Error ? error.message : String(error),
                }),
            ),
          );

        const answers: Record<string, MagicDecisionChoiceAnswer> = {};
        for (const [key, answer] of Object.entries(result.answers)) {
          if (answer.type === "choice") {
            answers[key] = {
              type: "choice",
              choice: answer.choice,
              probabilities: answer.probabilities,
              confidence: answer.confidence,
            };
          }
        }

        return {
          engine: result.engine,
          model: result.model,
          answers,
          ms: result.ms,
        };
      }),
    });
  }),
);

export const makeTestLayer = (
  decide:
    | ((request: MagicDecisionRequest, signal: AbortSignal) => Promise<MagicDecisionResult>)
    | null,
) =>
  Layer.succeed(
    MagicComposerDecisionPort,
    MagicComposerDecisionPort.of({
      isAvailable: Effect.succeed(decide !== null),
      decide: Effect.fn("MagicComposerDecisionPort.decide")(function* (request) {
        if (!decide) {
          return yield* new MagicDecisionPortError({ message: "decision engine not configured" });
        }
        return yield* Effect.tryPromise({
          try: (signal) => decide(request, signal),
          catch: (error) =>
            new MagicDecisionPortError({
              message: error instanceof Error ? error.message : "decision engine request failed",
            }),
        });
      }),
    }),
  );

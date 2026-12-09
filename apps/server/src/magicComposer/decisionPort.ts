import {
  DecisionEngineError,
  type DecisionEngineDecideInput,
  type DecisionEngineDecideResult,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";

export class MagicDecisionPortError extends Schema.TaggedError<MagicDecisionPortError>()(
  "MagicDecisionPortError",
  {
    message: Schema.String,
    reason: Schema.optionalKey(Schema.Literals(["not_configured"])),
  },
) {}

/**
 * Decoupled API port from Magic Composer to the standalone Decision Engine service.
 * Communicates strictly through `DecisionEngine.decide`.
 */
export class MagicComposerDecisionPort extends Context.Service<
  MagicComposerDecisionPort,
  {
    readonly decide: (
      request: DecisionEngineDecideInput,
      options?: { readonly timeoutMs?: number },
    ) => Effect.Effect<DecisionEngineDecideResult, MagicDecisionPortError>;
  }
>()("t3/magicComposer/decisionPort/MagicComposerDecisionPort") {}

const DEFAULT_PORT_TIMEOUT_MS = 2_500;
const isDecisionEngineError = Schema.is(DecisionEngineError);

export const layerFromDecisionEngine = Layer.effect(
  MagicComposerDecisionPort,
  Effect.gen(function* () {
    const decisionEngine = yield* DecisionEngine.DecisionEngine;
    return MagicComposerDecisionPort.of({
      decide: Effect.fn("MagicComposerDecisionPort.decide")(function* (request, options) {
        const timeoutMs = options?.timeoutMs ?? DEFAULT_PORT_TIMEOUT_MS;
        return yield* decisionEngine.decide(request).pipe(
          Effect.timeout(Duration.millis(timeoutMs)),
          Effect.mapError((error) => {
            const reason =
              isDecisionEngineError(error) && error.reason === "not_configured"
                ? ("not_configured" as const)
                : undefined;
            return new MagicDecisionPortError({
              message: error instanceof Error ? error.message : String(error),
              ...(reason !== undefined ? { reason } : {}),
            });
          }),
        );
      }),
    });
  }),
);

export const makeTestLayer = (
  decide:
    | ((
        request: DecisionEngineDecideInput,
        signal: AbortSignal,
      ) => Promise<DecisionEngineDecideResult>)
    | null,
) =>
  Layer.succeed(
    MagicComposerDecisionPort,
    MagicComposerDecisionPort.of({
      decide: Effect.fn("MagicComposerDecisionPort.decide")(function* (request) {
        if (!decide) {
          return yield* new MagicDecisionPortError({
            reason: "not_configured",
            message: "decision engine not configured",
          });
        }
        return yield* Effect.tryPromise({
          try: (signal) => decide(request, signal),
          catch: (error) => {
            const reason =
              isDecisionEngineError(error) && error.reason === "not_configured"
                ? ("not_configured" as const)
                : undefined;
            return new MagicDecisionPortError({
              message: error instanceof Error ? error.message : "decision engine request failed",
              ...(reason !== undefined ? { reason } : {}),
            });
          },
        });
      }),
    }),
  );

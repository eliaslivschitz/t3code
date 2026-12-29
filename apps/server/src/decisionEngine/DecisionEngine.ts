import {
  decisionRequestNeedsGemini,
  type DecisionEngineDecideInput,
  type DecisionEngineDecideResult,
  DecisionEngineError,
  type DecisionEngineName,
} from "@t3tools/contracts/decisionEngine";
import type { SettingsSecretValue } from "@t3tools/contracts/settingsSecretValue";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  createTopGitDecisionClient,
  type DecisionAskFn,
  type DecisionFetchLike,
  TopGitDecisionError,
} from "../topGit/topGitDecisionClient.ts";

export interface DecisionEngineShape {
  readonly decide: (
    input: DecisionEngineDecideInput,
  ) => Effect.Effect<DecisionEngineDecideResult, DecisionEngineError>;
}

export class DecisionEngine extends Context.Service<DecisionEngine, DecisionEngineShape>()(
  "t3/decisionEngine/DecisionEngine",
) {}

export interface DecisionEngineLayerOptions {
  readonly fetchImpl?: DecisionFetchLike;
  readonly now?: () => number;
}

const DECIDE_TIMEOUT_MS = 30_000;
const isTopGitDecisionError = Schema.is(TopGitDecisionError);

const make = Effect.fn("DecisionEngine.make")(function* (options?: DecisionEngineLayerOptions) {
  const settings = yield* ServerSettings.ServerSettingsService;
  const resolver = yield* SecretResolver.SecretResolver;
  let cached: { readonly key: string; readonly ask: DecisionAskFn } | null = null;

  const readKey = (engine: DecisionEngineName, source: SettingsSecretValue) =>
    source === ""
      ? Effect.succeed("")
      : requireSettingsSecret(resolver, source).pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("DecisionEngine: replaced a failure", cause),
          ),
          Effect.mapError(
            () =>
              new DecisionEngineError({
                engine,
                message: `${engine} key could not be read`,
              }),
          ),
        );

  const decide = Effect.fn("DecisionEngine.decide")(function* (input: DecisionEngineDecideInput) {
    const config = (yield* settings.getSettings.pipe(
      Effect.tapError((cause) => Effect.logWarning("DecisionEngine: replaced a failure", cause)),
      Effect.mapError(() => new DecisionEngineError({ message: "settings unavailable" })),
    )).decisionEngine;

    const requiredEngine: DecisionEngineName =
      input.engine ?? (decisionRequestNeedsGemini(input) ? "gemini" : config.engine);
    const jevKey =
      requiredEngine === "jev"
        ? yield* readKey("jev", config.jevKey)
        : yield* readKey("jev", config.jevKey).pipe(Effect.orElseSucceed(() => ""));
    const geminiKey =
      requiredEngine === "gemini"
        ? yield* readKey("gemini", config.geminiKey)
        : yield* readKey("gemini", config.geminiKey).pipe(Effect.orElseSucceed(() => ""));

    if ((requiredEngine === "jev" ? jevKey : geminiKey).trim() === "") {
      return yield* new DecisionEngineError({
        engine: requiredEngine,
        reason: "not_configured",
        message: `Set the ${requiredEngine} key in Settings -> Decision Engine`,
      });
    }

    // Rebuilding on engine or key change also resets any active 60s Jev quota block.
    const cacheKey = `${config.engine}\0${jevKey}\0${geminiKey}`;
    if (cached?.key !== cacheKey) {
      cached = {
        key: cacheKey,
        ask: createTopGitDecisionClient({
          engine: config.engine,
          jevKey,
          geminiKey,
          timeoutMs: DECIDE_TIMEOUT_MS,
          ...options,
        }),
      };
    }

    const ask = cached.ask;
    return yield* Effect.tryPromise({
      try: (signal) => ask(input, signal, input.engine ? { engine: input.engine } : undefined),
      catch: (error) =>
        isTopGitDecisionError(error)
          ? new DecisionEngineError({
              message: error.message,
              ...(error.status === undefined ? {} : { status: error.status }),
            })
          : new DecisionEngineError({ message: "decision engine request failed" }),
    });
  });

  return DecisionEngine.of({ decide });
});

export const makeLayer = (options?: DecisionEngineLayerOptions) =>
  Layer.effect(DecisionEngine, make(options));

export const layer = makeLayer();

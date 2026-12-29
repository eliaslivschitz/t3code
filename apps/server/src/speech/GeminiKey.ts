import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import type { ServerSettingsError } from "@t3tools/contracts/settings";
import type { SettingsSecretUnresolvedError } from "@t3tools/contracts/settingsSecretValue";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import * as ServerSettings from "../serverSettings.ts";

/** The Gemini key for voice calls. Each use reads it again, so a newly saved key needs no restart. */
export class GeminiKey extends Context.Service<
  GeminiKey,
  {
    readonly read: Effect.Effect<
      Redacted.Redacted<string>,
      Config.ConfigError | ServerSettingsError | SettingsSecretUnresolvedError
    >;
  }
>()("t3/speech/GeminiKey") {}

const environmentKey = Config.schema(Schema.Redacted(TrimmedNonEmptyString), "GEMINI_API_KEY");

export const layerEnvironment = Layer.succeed(GeminiKey, { read: environmentKey });

/**
 * The Decision Engine's saved key, else GEMINI_API_KEY. Agents inherit the server's environment,
 * so only the saved key stays out of the projects they run.
 */
export const layer = Layer.effect(
  GeminiKey,
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const resolver = yield* SecretResolver.SecretResolver;
    const read = Effect.fn("GeminiKey.read")(function* () {
      const { geminiKey } = (yield* settings.getSettings).decisionEngine;
      if (typeof geminiKey === "string" && geminiKey.trim() === "") return yield* environmentKey;
      return Redacted.make(yield* requireSettingsSecret(resolver, geminiKey));
    });
    return GeminiKey.of({ read: read() });
  }),
);

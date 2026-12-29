import {
  ApiKeyService,
  type ApiKeyState,
  type ApiKeyStates,
  savedApiKey,
} from "@t3tools/contracts/apiKeys";
import type { ServerSettingsError } from "@t3tools/contracts/settings";
import {
  isSecretReference,
  type SettingsSecretValue,
} from "@t3tools/contracts/settingsSecretValue";
import { CloudSpeechApiKey } from "@t3tools/contracts/speech";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as ServerSettings from "../serverSettings.ts";
import { JEV_DECISION_URL } from "../topGit/topGitDecisionClient.ts";

export class ApiKeys extends Context.Service<
  ApiKeys,
  {
    /** Asks each service whether it accepts its saved key, with calls that cost nothing. */
    readonly check: () => Effect.Effect<ApiKeyStates, ServerSettingsError>;
  }
>()("t3/apiKeys/ApiKeys") {}

const bearer = (url: string) => (key: string) =>
  HttpClientRequest.get(url).pipe(HttpClientRequest.bearerToken(key));

const CHECK_REQUESTS: Readonly<
  Record<ApiKeyService, (key: string) => HttpClientRequest.HttpClientRequest>
> = {
  gemini: (key) =>
    HttpClientRequest.get(
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1",
    ).pipe(HttpClientRequest.setHeader("x-goog-api-key", key)),
  openai: bearer("https://api.openai.com/v1/models"),
  xai: bearer("https://api.x.ai/v1/models"),
  openrouter: bearer("https://openrouter.ai/api/v1/key"),
  elevenlabs: (key) =>
    HttpClientRequest.get("https://api.elevenlabs.io/v1/models").pipe(
      HttpClientRequest.setHeader("xi-api-key", key),
    ),
  // Jev has only its decision call. It checks the key first, so an empty body is refused for free.
  jev: (key) =>
    HttpClientRequest.post(JEV_DECISION_URL).pipe(
      HttpClientRequest.bearerToken(key),
      HttpClientRequest.bodyJsonUnsafe({}),
    ),
};

/** Undefined for a refusal that says nothing about the key, such as an unsupported region. */
function stateFromAnswer(
  service: ApiKeyService,
  status: number,
  body: string,
): ApiKeyState | undefined {
  if (status >= 200 && status < 300) return "ready";
  if (status === 402 || status === 429) return "rate-limit";
  // OpenAI and ElevenLabs keys can be limited to the calls a feature makes, which excludes this one.
  if (/missing[ _](?:scope|permission)/i.test(body)) return "ready";
  // Gemini and xAI answer a wrong key with 400, and only the text tells it from other refusals.
  if (status === 401 || ((status === 400 || status === 403) && /api[ _]key/i.test(body))) {
    return "rejected-key";
  }
  // Jev is refusing the empty body, after it accepted the key.
  if (service === "jev" && (status === 400 || status === 422)) return "ready";
  return status >= 500 ? "not-answering" : undefined;
}

const isSendable = Schema.is(CloudSpeechApiKey);

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const resolver = yield* SecretResolver.SecretResolver;
  const http = yield* HttpClient.HttpClient;

  const ask = Effect.fn("ApiKeys.ask")(
    function* (service: ApiKeyService, key: string) {
      const response = yield* http.execute(CHECK_REQUESTS[service](key));
      const ok = response.status >= 200 && response.status < 300;
      return stateFromAnswer(service, response.status, ok ? "" : yield* response.text);
    },
    Effect.timeout("10 seconds"),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
  );

  const stateOf = Effect.fn("ApiKeys.stateOf")(function* (
    service: ApiKeyService,
    saved: SettingsSecretValue,
  ) {
    yield* Effect.annotateCurrentSpan({ "api_key.service": service });
    if (saved === "") return "missing-key";
    const [key] = isSecretReference(saved)
      ? yield* resolver.read([saved], { fresh: true })
      : [saved];
    if (key === undefined || key.trim() === "") return "unreadable-key";
    if (!isSendable(key)) return "rejected-key";
    return yield* ask(service, key).pipe(
      Effect.tapError((error) =>
        Effect.logWarning("Could not check an API key", { service, errorTag: error._tag }),
      ),
      Effect.orElseSucceed(() => "not-answering" as const),
    );
  });

  const check = Effect.fn("ApiKeys.check")(function* () {
    const current = yield* settings.getSettings;
    const states = yield* Effect.forEach(
      ApiKeyService.literals,
      (service) =>
        stateOf(service, savedApiKey(current, { service })).pipe(
          Effect.map((state) => (state === undefined ? [] : [[service, state] as const])),
        ),
      { concurrency: "unbounded" },
    );
    return Object.fromEntries(states.flat());
  });

  return ApiKeys.of({ check });
});

export const layer = Layer.effect(ApiKeys, make);

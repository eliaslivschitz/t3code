import { assert, it } from "@effect/vitest";
import type { ApiKeyService } from "@t3tools/contracts/apiKeys";
import { SecretProviderId } from "@t3tools/contracts/secretReference";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../serverSettings.ts";
import * as ApiKeys from "./ApiKeys.ts";

const SERVICE_AT: Readonly<Record<string, ApiKeyService>> = {
  "generativelanguage.googleapis.com": "gemini",
  "api.openai.com": "openai",
  "api.x.ai": "xai",
  "openrouter.ai": "openrouter",
  "api.elevenlabs.io": "elevenlabs",
  "api.typesafe.ai": "jev",
};

/** The states `check` reports, and the key each service was sent. */
const check = (
  keys: Readonly<Record<ApiKeyService, string | { provider: SecretProviderId; reference: string }>>,
  answers: Readonly<Record<ApiKeyService, readonly [status: number, body: string]>>,
) => {
  const sent: Record<string, string | undefined> = {};
  const { gemini: geminiKey, jev: jevKey, ...cloudSpeechCredentials } = keys;
  return ApiKeys.ApiKeys.use((service) => service.check()).pipe(
    Effect.map((states) => ({ states, sent })),
    Effect.provide(
      ApiKeys.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            ServerSettings.layerTest({
              decisionEngine: { geminiKey, jevKey },
              cloudSpeechCredentials,
            }),
            Layer.succeed(
              SecretResolver.SecretResolver,
              SecretResolver.SecretResolver.of({
                label: (provider) => Effect.succeed(provider),
                read: (references) => Effect.succeed(references.map(() => undefined)),
                invalidate: () => Effect.void,
              }),
            ),
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make((request) =>
                Effect.sync(() => {
                  const service = SERVICE_AT[new URL(request.url).hostname]!;
                  const { authorization, ...headers } = request.headers;
                  sent[service] =
                    authorization?.replace("Bearer ", "") ??
                    headers["x-goog-api-key"] ??
                    headers["xi-api-key"];
                  const [status, body] = answers[service];
                  return HttpClientResponse.fromWeb(request, new Response(body, { status }));
                }),
              ),
            ),
          ),
        ),
      ),
    ),
  );
};

const KEYS = {
  gemini: "gemini-key",
  openai: "openai-key",
  xai: "xai-key",
  openrouter: "openrouter-key",
  elevenlabs: "elevenlabs-key",
  jev: "jev-key",
};

it.effect("asks each service about its own key only", () =>
  Effect.gen(function* () {
    const { states, sent } = yield* check(KEYS, {
      gemini: [200, "{}"],
      openai: [200, "{}"],
      xai: [200, "{}"],
      openrouter: [200, "{}"],
      elevenlabs: [200, "[]"],
      jev: [400, '{"error":"state is required"}'],
    });
    assert.deepEqual(sent, KEYS);
    assert.deepEqual(states, {
      gemini: "ready",
      openai: "ready",
      xai: "ready",
      openrouter: "ready",
      elevenlabs: "ready",
      jev: "ready",
    });
  }),
);

it.effect("tells a wrong key from a limited one, an empty balance and a service that is down", () =>
  Effect.gen(function* () {
    const { states } = yield* check(KEYS, {
      gemini: [400, '{"error":{"details":[{"reason":"API_KEY_INVALID"}]}}'],
      openai: [403, '{"error":{"message":"Missing scopes: api.model.read"}}'],
      xai: [400, '{"error":"Incorrect API key provided"}'],
      openrouter: [402, "{}"],
      elevenlabs: [401, '{"detail":{"status":"missing_permissions"}}'],
      jev: [503, ""],
    });
    assert.deepEqual(states, {
      gemini: "rejected-key",
      openai: "ready",
      xai: "rejected-key",
      openrouter: "rate-limit",
      elevenlabs: "ready",
      jev: "not-answering",
    });
  }),
);

it.effect("doesn't call a key wrong when the service refuses for another reason", () =>
  Effect.gen(function* () {
    const { states } = yield* check(KEYS, {
      gemini: [400, '{"error":{"message":"User location is not supported for the API use."}}'],
      openai: [403, '{"error":{"code":"unsupported_country_region_territory"}}'],
      xai: [403, '{"error":"The API key is blocked"}'],
      openrouter: [404, ""],
      elevenlabs: [200, "[]"],
      jev: [404, ""],
    });
    assert.deepEqual(states, { xai: "rejected-key", elevenlabs: "ready" });
  }),
);

it.effect("sends nothing for a key that is missing, unreadable or not a key", () =>
  Effect.gen(function* () {
    const { states, sent } = yield* check(
      {
        ...KEYS,
        gemini: "",
        openai: { provider: SecretProviderId.make("vault"), reference: "op://Private/OpenAI/key" },
        xai: "the key from the console",
      },
      {
        gemini: [200, "{}"],
        openai: [200, "{}"],
        xai: [200, "{}"],
        openrouter: [401, "{}"],
        elevenlabs: [401, '{"detail":{"status":"invalid_api_key"}}'],
        jev: [401, "{}"],
      },
    );
    assert.deepEqual(sent, {
      openrouter: KEYS.openrouter,
      elevenlabs: KEYS.elevenlabs,
      jev: KEYS.jev,
    });
    assert.deepEqual(states, {
      gemini: "missing-key",
      openai: "unreadable-key",
      xai: "rejected-key",
      openrouter: "rejected-key",
      elevenlabs: "rejected-key",
      jev: "rejected-key",
    });
  }),
);

import { GEMINI_LIVE_MODEL, geminiLiveThreadTools } from "@t3tools/contracts/environmentHttp";
import { LiveCallError } from "@t3tools/contracts/speech";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { failRefusedLiveCall } from "./liveCall.ts";

const Token = Schema.Struct({ name: Schema.NonEmptyString });
const isLiveCallError = Schema.is(LiveCallError);

const execute = Effect.fn("GeminiLive.execute")(function* (
  request: HttpClientRequest.HttpClientRequest,
) {
  const http = yield* HttpClient.HttpClient;
  const response = yield* http.execute(request);
  if (response.status < 200 || response.status >= 300)
    return yield* failRefusedLiveCall("gemini", response);
  return response;
});

const asLiveCallError = Effect.mapError((cause: unknown) =>
  isLiveCallError(cause)
    ? cause
    : new LiveCallError({ provider: "gemini", reason: "unavailable", cause }),
);

export const mintGeminiLiveToken = Effect.fn("GeminiLive.mintToken")(
  function* (key: Redacted.Redacted<string>, allowThreadMessage: boolean, threadSearch = false) {
    const now = yield* DateTime.now;
    const request = HttpClientRequest.post(
      "https://generativelanguage.googleapis.com/v1beta/auth_tokens",
    ).pipe(
      HttpClientRequest.setHeader("x-goog-api-key", Redacted.value(key)),
      HttpClientRequest.bodyJsonUnsafe({
        uses: 1,
        expireTime: DateTime.formatIso(DateTime.add(now, { minutes: 15 })),
        newSessionExpireTime: DateTime.formatIso(DateTime.add(now, { minutes: 1 })),
        bidiGenerateContentSetup: {
          model: GEMINI_LIVE_MODEL,
          tools: geminiLiveThreadTools(allowThreadMessage, threadSearch),
          generationConfig: { responseModalities: ["AUDIO"] },
        },
        // Keep sessionResumption out of the mask: each reconnect sends its own resumption handle.
        fieldMask: "model,generationConfig.responseModalities,tools",
      }),
    );
    const { name } = yield* HttpClientResponse.schemaBodyJson(Token)(yield* execute(request));
    return { token: name, ...(threadSearch && { threadSearch: true }) };
  },
  (effect) =>
    effect.pipe(
      Effect.timeout("10 seconds"),
      asLiveCallError,
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.provide(FetchHttpClient.layer),
    ),
);

const VoicesPage = Schema.Struct({
  voices: Schema.Array(
    Schema.Struct({ id: Schema.String, display_name: Schema.String, language_code: Schema.String }),
  ),
  next_page_token: Schema.optionalKey(Schema.String),
});

export const listGeminiLiveVoices = Effect.fn("GeminiLive.listVoices")(
  function* (key: Redacted.Redacted<string>) {
    const voices: { id: string; name: string; language: string }[] = [];
    const seen = new Set<string>();
    let page = "";
    do {
      seen.add(page);
      const request = HttpClientRequest.get(
        "https://generativelanguage.googleapis.com/v1beta/voices",
      ).pipe(
        HttpClientRequest.setHeader("x-goog-api-key", Redacted.value(key)),
        HttpClientRequest.setUrlParam("type", "prebuilt"),
        HttpClientRequest.setUrlParam("pageSize", "1000"),
      );
      const response = yield* execute(
        page ? HttpClientRequest.setUrlParam(request, "pageToken", page) : request,
      );
      const result = yield* HttpClientResponse.schemaBodyJson(VoicesPage)(response);
      for (const voice of result.voices)
        voices.push({ id: voice.id, name: voice.display_name, language: voice.language_code });
      page = result.next_page_token ?? "";
    } while (page && !seen.has(page));
    return voices;
  },
  (effect) =>
    effect.pipe(
      Effect.timeout("15 seconds"),
      asLiveCallError,
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.provide(FetchHttpClient.layer),
    ),
);

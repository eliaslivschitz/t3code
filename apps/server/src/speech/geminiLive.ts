import { GEMINI_LIVE_MODEL, geminiLiveThreadTools } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

const Token = Schema.Struct({ name: Schema.NonEmptyString });

export const mintGeminiLiveToken = Effect.fn("GeminiLive.mintToken")(
  function* (allowThreadMessage: boolean, threadSearch = false) {
    const key = yield* Config.Redacted("GEMINI_API_KEY");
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
    const http = yield* HttpClient.HttpClient;
    const response = yield* HttpClient.filterStatusOk(http).execute(request);
    const { name } = yield* HttpClientResponse.schemaBodyJson(Token)(response);
    return { token: name, ...(threadSearch && { threadSearch: true }) };
  },
  (effect) =>
    effect.pipe(
      Effect.timeout("10 seconds"),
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
  function* () {
    const key = yield* Config.Redacted("GEMINI_API_KEY");
    const http = yield* HttpClient.HttpClient;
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
      const response = yield* HttpClient.filterStatusOk(http).execute(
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
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.provide(FetchHttpClient.layer),
    ),
);

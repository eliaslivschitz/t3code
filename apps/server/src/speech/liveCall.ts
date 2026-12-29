import { CloudSpeechApiKey, LiveCallError } from "@t3tools/contracts/speech";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

/** A saved key can be a leftover mask or a pasted URL; neither may reach a provider as a header. */
export const isLiveCallKey = Schema.is(CloudSpeechApiKey);

/** Fails with why a provider refused to open a call. Its reply stays on the server, in the cause. */
export const failRefusedLiveCall = Effect.fn("LiveCall.failRefused")(function* (
  provider: LiveCallError["provider"],
  response: HttpClientResponse.HttpClientResponse,
) {
  const body = yield* response.text.pipe(
    Effect.timeout("2 seconds"),
    Effect.orElseSucceed(() => ""),
  );
  // Google answers a malformed key with 400, and OpenAI answers an account without credit with 429.
  const rejected = [401, 402, 403].includes(response.status) || body.includes("API_KEY_INVALID");
  return yield* new LiveCallError({
    provider,
    reason: rejected ? "rejected-key" : response.status === 429 ? "rate-limit" : "unavailable",
    // OpenAI's 401 quotes part of the key it refused, and causes end up in the logs.
    cause: new Error(
      `HTTP ${response.status}` + (response.status === 401 ? "" : `: ${body.slice(0, 2000)}`),
    ),
  });
});

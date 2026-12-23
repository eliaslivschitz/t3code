import * as Effect from "effect/Effect";

import type { ApiKeyCheck, ApiKeyChecks } from "../apiKeys.ts";
import type { PreparedConnection } from "../connection/model.ts";
import { mintGeminiLiveToken } from "./environment.ts";
import type { LiveProvider } from "./geminiLiveHistory.ts";
import { liveCallFailure } from "./liveCallFailure.ts";

function checkFromFailure(error: unknown): ApiKeyCheck {
  const failure = liveCallFailure(error);
  switch (failure) {
    case "missing-key":
    case "rejected-key":
    case "unreadable-key":
    case "rate-limit":
      return failure;
    default:
      return "not-answering";
  }
}

/**
 * Asks a machine for a call token with its key. No call starts. A provider can accept a key and
 * still refuse calls with it, which the check in Settings → API keys can't tell.
 */
export const checkLiveKey = (prepared: PreparedConnection, provider: LiveProvider) =>
  mintGeminiLiveToken(prepared, false, true, provider).pipe(
    Effect.match({
      onFailure: checkFromFailure,
      onSuccess: (answer): ApiKeyCheck =>
        provider === "openai" && answer.threadSearch !== true ? "ready-no-search" : "ready",
    }),
    Effect.map((check): ApiKeyChecks => ({ [provider]: check })),
  );

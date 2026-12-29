import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ServerSettings from "../serverSettings.ts";

/** Each check renews the link's session, which an open stream alone would let expire. */
const ACCESS_RECHECK_INTERVAL = Duration.seconds(30);

export const NO_STORE = { "cache-control": "no-store" };

export const refusal = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: NO_STORE });

/**
 * Admits a peer link's session, as `/mcp` does: no browser origin, the link's own bearer, and no
 * managed policy turning links off here. Routes check the access level they need themselves.
 */
export const admitLink = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.headers.origin !== undefined) return refusal(403, "origin_not_allowed");
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const sessions = yield* SessionStore.SessionStore;
  const settings = yield* ServerSettings.ServerSettingsService;
  // Verifying renews the link's session, as each `/mcp` call does.
  const verify = auth.authenticateMcpClient(request).pipe(Effect.option);
  const client = yield* verify;
  if (client._tag === "None") return refusal(401, "unauthorized");
  if (!client.value.peerLink) return refusal(403, "not_a_link_session");
  if (settings.managedPolicy?.limits?.linkedEnvironments === false) {
    return refusal(403, "linked_environments_off");
  }
  return {
    client: client.value,
    params: new URLSearchParams(request.url.split("?", 2)[1] ?? ""),
    /** Completes once the link's session no longer admits it. */
    revoked: Effect.raceFirst(
      verify.pipe(
        Effect.delay(ACCESS_RECHECK_INTERVAL),
        Effect.repeat({ until: (current) => current._tag === "None" }),
      ),
      sessions.awaitInvalidation(client.value.sessionId).pipe(Effect.ignore),
    ).pipe(Effect.asVoid),
  };
});

export const withLinkExpiry = (
  response: HttpServerResponse.HttpServerResponse,
  linkExpiresAt: DateTime.Utc | undefined,
) =>
  linkExpiresAt === undefined
    ? response
    : HttpServerResponse.setHeader(
        response,
        McpInvocationContext.LINK_EXPIRES_AT_HEADER,
        DateTime.formatIso(linkExpiresAt),
      );

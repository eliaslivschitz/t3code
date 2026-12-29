import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PEER_LINK_PRESENCE_ROUTE, PeerLinkError } from "@t3tools/contracts/peerLink";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ServerLifecycleEvents from "../serverLifecycleEvents.ts";
import * as PeerLinks from "./PeerLinks.ts";

/**
 * Passes the news that a linked environment came online to the clients connected here, so they can
 * stop asking a machine that is away whether it is back. News nobody is listening for is dropped.
 */
export class PeerPresence extends Context.Service<
  PeerPresence,
  {
    readonly publish: (environmentId: EnvironmentId) => Effect.Effect<void>;
    readonly announced: Stream.Stream<EnvironmentId>;
  }
>()("t3/peer/PeerPresence") {}

export const layer = Layer.effect(
  PeerPresence,
  Effect.gen(function* () {
    const announcements = yield* PubSub.unbounded<EnvironmentId>();
    return PeerPresence.of({
      publish: Effect.fn("PeerPresence.publish")(function* (environmentId) {
        yield* PubSub.publish(announcements, environmentId);
      }),
      announced: Stream.fromPubSub(announcements),
    });
  }),
);

/** Gaps of 2 to 128 seconds: a phone's tailnet comes up seconds after its server does. */
const RETRY = { schedule: Schedule.exponential("2 seconds"), times: 7 } as const;

const announceTo = Effect.fn("PeerPresence.announceTo")(function* (
  peer: EnvironmentId,
  self: EnvironmentId,
) {
  const links = yield* PeerLinks.PeerLinks;
  const httpClient = yield* HttpClient.HttpClient;
  const { url, token, capabilities, link } = yield* links.resolve(peer);
  if (capabilities.linkPresence !== true) return;
  const unanswered = (cause: unknown) =>
    new PeerLinkError({
      reason: "unreachable",
      message: `${link.label} did not take the announcement.`,
      cause,
    });
  const response = yield* httpClient
    .execute(
      HttpClientRequest.post(`${url}${PEER_LINK_PRESENCE_ROUTE}`).pipe(
        HttpClientRequest.setHeaders({ authorization: `Bearer ${token}` }),
        HttpClientRequest.bodyJsonUnsafe({ environmentId: self }),
      ),
    )
    .pipe(Effect.timeout(PeerLinks.probeTimeout(url)), Effect.mapError(unanswered));
  if (response.status >= 500) return yield* unanswered(`HTTP ${response.status}`);
  // Any other refusal, such as a link revoked there, is final. Listing the links shows it.
  if (response.status !== 204) return;
  yield* links.recordOutcome(peer, { error: null });
  const renewed = Option.flatMap(
    Option.fromNullishOr(response.headers[McpInvocationContext.LINK_EXPIRES_AT_HEADER]),
    DateTime.make,
  );
  if (Option.isSome(renewed)) yield* links.recordExpiry(peer, renewed.value);
});

/** Tells every environment this one links to that it is online, once, after it is ready. */
export const announceOnline = Effect.gen(function* () {
  const links = yield* PeerLinks.PeerLinks;
  if (links.disabled !== undefined) return;
  const lifecycle = yield* ServerLifecycleEvents.ServerLifecycleEvents;
  yield* lifecycle.awaitReady;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const self = yield* environment.getEnvironmentId;
  yield* Effect.forEach(
    yield* links.names,
    ({ environmentId }) =>
      announceTo(environmentId, self).pipe(
        Effect.retry({ ...RETRY, while: (error) => error.reason === "unreachable" }),
        // Expected: the peer may be away itself, and a later start announces again.
        Effect.catch((error) =>
          Effect.logDebug("A linked environment did not hear that this one is online", {
            environmentId,
            reason: error.reason,
          }),
        ),
      ),
    { concurrency: "unbounded", discard: true },
  );
}).pipe(Effect.ignoreCause({ log: true }), Effect.withSpan("PeerPresence.announceOnline"));

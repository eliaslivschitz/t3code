import { PEER_LINK_PRESENCE_ROUTE, PeerLinkPresence } from "@t3tools/contracts/peerLink";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { admitLink, NO_STORE, refusal, withLinkExpiry } from "./linkAdmission.ts";
import * as PeerPresence from "./PeerPresence.ts";

/** Takes the word of an environment that links here that it is online, at any access level. */
export const layer = HttpRouter.use((router) =>
  Effect.gen(function* () {
    // Taken as the route is built: a request does not bring the service.
    const presence = yield* PeerPresence.PeerPresence;
    yield* router.add(
      "POST",
      PEER_LINK_PRESENCE_ROUTE,
      Effect.gen(function* () {
        const admitted = yield* admitLink;
        if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
        const body = yield* HttpServerRequest.schemaBodyJson(PeerLinkPresence).pipe(Effect.option);
        if (body._tag === "None") return refusal(400, "invalid_request");
        // The id is the caller's own claim, as a link's session does not name its environment. At
        // worst clients that saved that id climb one extra ladder of connection attempts.
        yield* presence.publish(body.value.environmentId);
        return withLinkExpiry(
          HttpServerResponse.empty({ status: 204, headers: NO_STORE }),
          admitted.client.linkExpiresAt,
        );
      }),
    );
  }),
);

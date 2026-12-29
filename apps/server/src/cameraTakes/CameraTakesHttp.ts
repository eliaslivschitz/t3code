import {
  CAMERA_TAKE_TUS_ROUTE_PREFIX,
  CAMERA_TAKE_UPLOAD_OFFSET_HEADER,
  CAMERA_TAKE_UPLOAD_ROUTE_PREFIX,
} from "@t3tools/contracts/cameraTakes";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as CameraTakes from "./CameraTakes.ts";

const NO_STORE = { "cache-control": "no-store" };
// The signed token is a bearer capability; keep it out of request logs and traces.
const ROUTE_OPTIONS = { redactedParams: ["*"] };

const tokenOf = (request: HttpServerRequest.HttpServerRequest) => {
  const pathname = request.url.split("?", 1)[0] ?? "";
  return pathname.startsWith(`${CAMERA_TAKE_UPLOAD_ROUTE_PREFIX}/`)
    ? pathname.slice(CAMERA_TAKE_UPLOAD_ROUTE_PREFIX.length + 1)
    : "";
};

const notFound = HttpServerResponse.text("Not Found", { status: 404, headers: NO_STORE });

const statusRoute = HttpRouter.add(
  "GET",
  `${CAMERA_TAKE_UPLOAD_ROUTE_PREFIX}/*`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const cameraTakes = yield* CameraTakes.CameraTakes;
    const claims = yield* cameraTakes.validateToken(tokenOf(request));
    if (!claims) return notFound;
    const state = yield* cameraTakes.status(claims);
    return HttpServerResponse.jsonUnsafe(state, { headers: NO_STORE });
  }).pipe(
    Effect.catchTags({
      CameraTakeStorageError: () =>
        Effect.succeed(
          HttpServerResponse.text("Storage error", { status: 500, headers: NO_STORE }),
        ),
    }),
  ),
  ROUTE_OPTIONS,
);

const chunkRoute = HttpRouter.add(
  "PUT",
  `${CAMERA_TAKE_UPLOAD_ROUTE_PREFIX}/*`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const cameraTakes = yield* CameraTakes.CameraTakes;
    const claims = yield* cameraTakes.validateToken(tokenOf(request));
    if (!claims) return notFound;
    const header = request.headers[CAMERA_TAKE_UPLOAD_OFFSET_HEADER] ?? "";
    const offset = /^\d+$/u.test(header) ? Number(header) : Number.NaN;
    if (!Number.isSafeInteger(offset)) {
      return HttpServerResponse.text(`Missing ${CAMERA_TAKE_UPLOAD_OFFSET_HEADER} header.`, {
        status: 400,
        headers: NO_STORE,
      });
    }
    // Keep the request stream in the route scope until the response is sent.
    const bodyPull = yield* Stream.toPull(request.stream);
    const result = yield* cameraTakes.appendChunk(
      claims,
      offset,
      Stream.fromPull(Effect.succeed(bodyPull)),
    );
    return result.ok
      ? HttpServerResponse.jsonUnsafe(result.state, { headers: NO_STORE })
      : HttpServerResponse.jsonUnsafe(
          { error: result.detail, ...result.state },
          { status: result.status, headers: NO_STORE },
        );
  }),
  ROUTE_OPTIONS,
);

// tus is a Web Request handler; the body streams through unread until tus writes it to disk.
const tusRoute = HttpRouter.add(
  "*",
  `${CAMERA_TAKE_TUS_ROUTE_PREFIX}/*`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const cameraTakes = yield* CameraTakes.CameraTakes;
    const webRequest = yield* HttpServerRequest.toWeb(request);
    return HttpServerResponse.fromWeb(yield* cameraTakes.handleTusRequest(webRequest));
  }).pipe(Effect.catchTags({ RequestParseError: () => Effect.succeed(notFound) })),
  ROUTE_OPTIONS,
);

export const layer = Layer.mergeAll(statusRoute, chunkRoute, tusRoute);

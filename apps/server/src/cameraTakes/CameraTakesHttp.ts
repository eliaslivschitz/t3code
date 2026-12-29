// oxlint-disable effecttsgo/node-builtin-import -- Range streaming of large MP4 vault files uses Node createReadStream.
import * as NodeFS from "node:fs";
import * as NodeStream from "node:stream";
import {
  CAMERA_TAKE_TUS_ROUTE_PREFIX,
  CAMERA_TAKE_UPLOAD_OFFSET_HEADER,
  CAMERA_TAKE_UPLOAD_ROUTE_PREFIX,
  CAMERA_TAKE_VAULT_STREAM_ROUTE_PREFIX,
} from "@t3tools/contracts/cameraTakes";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as CameraTakes from "./CameraTakes.ts";

const NO_STORE = { "cache-control": "no-store" };
const PRIVATE_NO_STORE = { "cache-control": "private, no-store" };
// The signed token is a bearer capability; keep it out of request logs and traces.
const ROUTE_OPTIONS = { redactedParams: ["*"] };

const tokenOf = (request: HttpServerRequest.HttpServerRequest) => {
  const pathname = request.url.split("?", 1)[0] ?? "";
  return pathname.startsWith(`${CAMERA_TAKE_UPLOAD_ROUTE_PREFIX}/`)
    ? pathname.slice(CAMERA_TAKE_UPLOAD_ROUTE_PREFIX.length + 1)
    : "";
};

const vaultTokenOf = (request: HttpServerRequest.HttpServerRequest) => {
  const pathname = request.url.split("?", 1)[0] ?? "";
  return pathname.startsWith(`${CAMERA_TAKE_VAULT_STREAM_ROUTE_PREFIX}/`)
    ? pathname.slice(CAMERA_TAKE_VAULT_STREAM_ROUTE_PREFIX.length + 1)
    : "";
};

function parseSingleByteRange(header: string | undefined, size: number) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header.trim());
  if (!match) return "invalid" as const;
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return "invalid" as const;
  const start = rawStart ? Number(rawStart) : Math.max(0, size - Number(rawEnd));
  const end = rawStart && rawEnd ? Math.min(size - 1, Number(rawEnd)) : size - 1;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start ||
    start >= size
  ) {
    return "invalid" as const;
  }
  return { start, end };
}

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

const vaultStreamRoute = HttpRouter.add(
  "*",
  `${CAMERA_TAKE_VAULT_STREAM_ROUTE_PREFIX}/*`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (request.method !== "GET" && request.method !== "HEAD") return notFound;
    const cameraTakes = yield* CameraTakes.CameraTakes;
    const target = yield* cameraTakes.resolveVaultStreamToken(vaultTokenOf(request));
    if (!target) return notFound;
    const range = parseSingleByteRange(request.headers.range, target.sizeBytes);
    if (range === "invalid") {
      return HttpServerResponse.empty({
        status: 416,
        headers: { ...PRIVATE_NO_STORE, "content-range": `bytes */${target.sizeBytes}` },
      });
    }
    const start = range ? range.start : 0;
    const end = range ? range.end : Math.max(0, target.sizeBytes - 1);
    const length = target.sizeBytes === 0 ? 0 : end - start + 1;
    const headers: Record<string, string> = {
      ...PRIVATE_NO_STORE,
      "content-type": target.contentType,
      "accept-ranges": "bytes",
      "content-length": String(length),
      "x-content-type-options": "nosniff",
      ...(range ? { "content-range": `bytes ${start}-${end}/${target.sizeBytes}` } : {}),
    };
    const status = range ? 206 : 200;
    if (request.method === "HEAD") {
      return HttpServerResponse.empty({ status, headers });
    }
    const webStream = NodeStream.Readable.toWeb(
      NodeFS.createReadStream(target.filePath, { start, end }),
    ) as ReadableStream<Uint8Array>;
    return HttpServerResponse.fromWeb(new Response(webStream, { status, headers }));
  }),
  ROUTE_OPTIONS,
);

export const layer = Layer.mergeAll(statusRoute, chunkRoute, tusRoute, vaultStreamRoute);

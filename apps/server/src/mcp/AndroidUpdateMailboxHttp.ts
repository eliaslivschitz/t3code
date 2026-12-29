import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as AndroidReleaseDelivery from "./AndroidReleaseDelivery.ts";
import { UNCONFIGURED_BUILD_STATUS } from "./androidReleaseBuildStatus.ts";
import * as AndroidUpdateMailbox from "./AndroidUpdateMailbox.ts";

const NO_STORE_HEADERS = {
  "cache-control": "no-store",
  pragma: "no-cache",
} as const;

const ReceiptBodySchema = Schema.Struct({
  receiptId: Schema.String.check(Schema.isNonEmpty()),
  status: Schema.Literals([
    "downloaded",
    "staged_notified",
    "notifications_disabled",
    "imported",
    "already_imported",
    "failed",
  ]),
  retryable: Schema.optional(Schema.Boolean),
  detail: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
const decodeReceiptBody = Schema.decodeUnknownOption(ReceiptBodySchema);

type ParsedRange =
  | {
      readonly _tag: "Range";
      readonly offset: bigint;
      readonly bytesToRead: bigint;
      readonly contentRange: string;
    }
  | { readonly _tag: "Unsatisfiable" }
  | { readonly _tag: "Ignored" };

function parseSingleByteRange(header: string | undefined, totalSize: number): ParsedRange {
  if (!header || totalSize <= 0) return { _tag: "Ignored" };
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match) return { _tag: "Ignored" };
  const [, rawStart, rawEnd] = match;
  if (rawStart === "" && rawEnd === "") return { _tag: "Ignored" };

  let start: number;
  let end: number;
  if (rawStart === "") {
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { _tag: "Unsatisfiable" };
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === "" ? totalSize - 1 : Math.min(Number(rawEnd), totalSize - 1);
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      start >= totalSize ||
      end < start
    ) {
      return { _tag: "Unsatisfiable" };
    }
  }
  return {
    _tag: "Range",
    offset: BigInt(start),
    bytesToRead: BigInt(end - start + 1),
    contentRange: `bytes ${start}-${end}/${totalSize}`,
  };
}

function authErrorResponse(error: AndroidUpdateMailbox.MailboxAuthFailure, nowUtc: Date) {
  return HttpServerResponse.jsonUnsafe(
    {
      ok: false,
      error: error.reason,
      ...(error.dpopFailureReason ? { dpopFailureReason: error.dpopFailureReason } : {}),
    },
    {
      status: error.status,
      headers: {
        ...NO_STORE_HEADERS,
        ...(error.status === 401 ? { "www-authenticate": "DPoP" } : {}),
        date: nowUtc.toUTCString(),
      },
    },
  );
}

const withMailboxAuth = Effect.fnUntraced(function* <R>(
  handler: (
    principal: AndroidUpdateMailbox.MailboxAuthenticatedPrincipal,
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, never, R>,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const mailbox = yield* AndroidUpdateMailbox.AndroidUpdateMailbox;
  const now = yield* DateTime.now;
  const auth = yield* mailbox.authenticateMailboxRequest(request).pipe(Effect.result);
  if (auth._tag === "Failure") {
    return authErrorResponse(auth.failure, DateTime.toDate(now));
  }
  return yield* handler(auth.success, request);
});

const pingRoute = HttpRouter.add(
  "POST",
  AndroidUpdateMailbox.ANDROID_MAILBOX_PING_ROUTE,
  withMailboxAuth((principal) =>
    Effect.gen(function* () {
      const mailbox = yield* AndroidUpdateMailbox.AndroidUpdateMailbox;
      const environment = yield* ServerEnvironment.ServerEnvironmentIdentity;
      const [environmentId, pending] = yield* Effect.all([
        environment.getEnvironmentId,
        mailbox.listPendingJobsForPrincipal(principal).pipe(Effect.orElseSucceed(() => [])),
      ]);
      const now = yield* DateTime.now;
      return HttpServerResponse.jsonUnsafe(
        {
          ok: true,
          enrollmentId: principal.enrollmentId,
          clientId: principal.clientId,
          environmentId,
          pendingCount: pending.length,
          serverTime: DateTime.formatIso(now),
        },
        {
          status: 200,
          headers: {
            ...NO_STORE_HEADERS,
            date: DateTime.toDate(now).toUTCString(),
          },
        },
      );
    }),
  ),
);

const listJobsRoute = HttpRouter.add(
  "GET",
  AndroidUpdateMailbox.ANDROID_MAILBOX_JOBS_ROUTE,
  withMailboxAuth((principal) =>
    Effect.gen(function* () {
      const mailbox = yield* AndroidUpdateMailbox.AndroidUpdateMailbox;
      const now = yield* DateTime.now;
      const jobsResult = yield* mailbox.listPendingJobsForPrincipal(principal).pipe(Effect.result);
      if (jobsResult._tag === "Failure") {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, error: jobsResult.failure.message },
          { status: 500, headers: NO_STORE_HEADERS },
        );
      }
      return HttpServerResponse.jsonUnsafe(
        {
          ok: true,
          enrollmentId: principal.enrollmentId,
          clientId: principal.clientId,
          serverTime: DateTime.formatIso(now),
          jobs: jobsResult.success,
        },
        {
          status: 200,
          headers: {
            ...NO_STORE_HEADERS,
            date: DateTime.toDate(now).toUTCString(),
          },
        },
      );
    }),
  ),
);

const artifactRoute = HttpRouter.add(
  "GET",
  AndroidUpdateMailbox.ANDROID_MAILBOX_JOB_ARTIFACT_ROUTE,
  withMailboxAuth((principal, request) =>
    Effect.gen(function* () {
      const params = yield* HttpRouter.params;
      const jobId = params.jobId?.trim() ?? "";
      if (!jobId) {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, error: "missing jobId" },
          { status: 400, headers: NO_STORE_HEADERS },
        );
      }
      const mailbox = yield* AndroidUpdateMailbox.AndroidUpdateMailbox;
      const artifactResult = yield* mailbox
        .resolveArtifactForPrincipal(principal, jobId)
        .pipe(Effect.result);
      if (artifactResult._tag === "Failure") {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, error: artifactResult.failure.message },
          { status: 500, headers: NO_STORE_HEADERS },
        );
      }
      if (Option.isNone(artifactResult.success)) {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, error: "update job not found, revoked, expired, or completed" },
          { status: 404, headers: NO_STORE_HEADERS },
        );
      }
      const artifact = artifactResult.success.value;
      const safeName = artifact.fileName.replace(/[^A-Za-z0-9._-]/g, "_") || "update.bin";
      const contentType =
        artifact.artifactKind === "apk"
          ? "application/vnd.android.package-archive"
          : "application/octet-stream";
      const baseHeaders: Record<string, string> = {
        ...NO_STORE_HEADERS,
        "accept-ranges": "bytes",
        "content-type": contentType,
        "content-disposition": `attachment; filename="${safeName}"`,
        "x-t3-artifact-sha256": artifact.sha256,
        etag: `"${artifact.sha256}"`,
      };
      const range = parseSingleByteRange(request.headers.range, artifact.sizeBytes);
      if (range._tag === "Unsatisfiable") {
        return HttpServerResponse.empty({
          status: 416,
          headers: {
            ...baseHeaders,
            "content-range": `bytes */${artifact.sizeBytes}`,
          },
        });
      }
      const status = range._tag === "Range" ? 206 : 200;
      const headers =
        range._tag === "Range"
          ? {
              ...baseHeaders,
              "content-range": range.contentRange,
              "content-length": String(range.bytesToRead),
            }
          : {
              ...baseHeaders,
              "content-length": String(artifact.sizeBytes),
            };
      return yield* HttpServerResponse.file(artifact.spoolPath, {
        status,
        ...(range._tag === "Range" ? { offset: range.offset, bytesToRead: range.bytesToRead } : {}),
        headers,
      }).pipe(
        Effect.orElseSucceed(() =>
          HttpServerResponse.jsonUnsafe(
            { ok: false, error: "spooled artifact is no longer readable on host" },
            { status: 410, headers: NO_STORE_HEADERS },
          ),
        ),
      );
    }),
  ),
);

const receiptRoute = HttpRouter.add(
  "POST",
  AndroidUpdateMailbox.ANDROID_MAILBOX_JOB_RECEIPT_ROUTE,
  withMailboxAuth((principal, request) =>
    Effect.gen(function* () {
      const params = yield* HttpRouter.params;
      const jobId = params.jobId?.trim() ?? "";
      if (!jobId) {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, error: "missing jobId" },
          { status: 400, headers: NO_STORE_HEADERS },
        );
      }
      const rawJson = yield* request.json.pipe(Effect.option);
      if (Option.isNone(rawJson)) {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, error: "invalid JSON body" },
          { status: 400, headers: NO_STORE_HEADERS },
        );
      }
      const bodyOpt = decodeReceiptBody(rawJson.value);
      if (Option.isNone(bodyOpt)) {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, error: "invalid receipt payload" },
          { status: 400, headers: NO_STORE_HEADERS },
        );
      }
      const mailbox = yield* AndroidUpdateMailbox.AndroidUpdateMailbox;
      const result = yield* mailbox
        .recordReceiptForPrincipal(principal, jobId, bodyOpt.value)
        .pipe(Effect.result);
      if (result._tag === "Failure") {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, error: result.failure.message },
          { status: 500, headers: NO_STORE_HEADERS },
        );
      }
      if (Option.isNone(result.success)) {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, error: "update job not found for this device" },
          { status: 404, headers: NO_STORE_HEADERS },
        );
      }
      return HttpServerResponse.jsonUnsafe(result.success.value, {
        status: 200,
        headers: NO_STORE_HEADERS,
      });
    }),
  ),
);

const liteTransferUrlRoute = HttpRouter.add(
  "POST",
  AndroidUpdateMailbox.ANDROID_MAILBOX_JOB_LITE_URL_ROUTE,
  withMailboxAuth((principal) =>
    Effect.gen(function* () {
      const params = yield* HttpRouter.params;
      const jobId = params.jobId?.trim() ?? "";
      if (!jobId) {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, error: "missing jobId" },
          { status: 400, headers: NO_STORE_HEADERS },
        );
      }
      const mailbox = yield* AndroidUpdateMailbox.AndroidUpdateMailbox;
      const result = yield* mailbox
        .mintLiteTransferUrlForPrincipal(principal, jobId)
        .pipe(Effect.result);
      if (result._tag === "Failure") {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, error: result.failure.message },
          { status: 503, headers: NO_STORE_HEADERS },
        );
      }
      if (Option.isNone(result.success)) {
        return HttpServerResponse.jsonUnsafe(
          { ok: false, error: "Lite update job not found for this device" },
          { status: 404, headers: NO_STORE_HEADERS },
        );
      }
      return HttpServerResponse.jsonUnsafe(
        {
          ok: true,
          ...result.success.value,
        },
        { status: 200, headers: NO_STORE_HEADERS },
      );
    }),
  ),
);

const buildStatusRoute = HttpRouter.add(
  "GET",
  AndroidUpdateMailbox.ANDROID_MAILBOX_BUILD_STATUS_ROUTE,
  withMailboxAuth((principal) =>
    Effect.gen(function* () {
      const mailbox = yield* AndroidUpdateMailbox.AndroidUpdateMailbox;
      const environment = yield* ServerEnvironment.ServerEnvironmentIdentity;
      const deliveryOpt = yield* Effect.serviceOption(
        AndroidReleaseDelivery.AndroidReleaseDelivery,
      );
      const [environmentId, pending, status] = yield* Effect.all([
        environment.getEnvironmentId,
        mailbox.listPendingJobsForPrincipal(principal).pipe(Effect.orElseSucceed(() => [])),
        Option.match(deliveryOpt, {
          onNone: () => Effect.succeed(UNCONFIGURED_BUILD_STATUS),
          onSome: (delivery) => delivery.getBuildStatus(principal.clientId),
        }),
      ]);
      const now = yield* DateTime.now;
      return HttpServerResponse.jsonUnsafe(
        {
          ok: true,
          environmentId,
          serverTime: DateTime.formatIso(now),
          pendingCount: pending.length,
          ...status,
        },
        {
          status: 200,
          headers: {
            ...NO_STORE_HEADERS,
            date: DateTime.toDate(now).toUTCString(),
          },
        },
      );
    }),
  ),
);

export const layer = Layer.mergeAll(
  pingRoute,
  buildStatusRoute,
  listJobsRoute,
  artifactRoute,
  receiptRoute,
  liteTransferUrlRoute,
);

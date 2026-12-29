import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as PhoneBridgeBroker from "./PhoneBridgeBroker.ts";

const NO_STORE = { "cache-control": "no-store" };

export const layer = HttpRouter.add(
  "GET",
  PhoneBridgeBroker.PHONE_BRIDGE_FILE_ROUTE,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const params = new URLSearchParams(request.url.split("?", 2)[1] ?? "");
    const token = params.get("t")?.trim() ?? "";
    if (!token) {
      return HttpServerResponse.jsonUnsafe(
        { ok: false, error: "missing file transfer token" },
        { status: 400, headers: NO_STORE },
      );
    }
    const broker = yield* PhoneBridgeBroker.PhoneBridgeBroker;
    const offerOpt = yield* broker.consumeFileOffer(token);
    if (Option.isNone(offerOpt)) {
      return HttpServerResponse.jsonUnsafe(
        { ok: false, error: "unknown, used, or expired file transfer token" },
        { status: 404, headers: NO_STORE },
      );
    }
    const offer = offerOpt.value;
    const safeName = offer.fileName.replace(/[^A-Za-z0-9._-]/g, "_") || "file";
    const contentType = safeName.toLowerCase().endsWith(".apk")
      ? "application/vnd.android.package-archive"
      : "application/octet-stream";
    return yield* HttpServerResponse.file(offer.localPath, {
      headers: {
        ...NO_STORE,
        "content-type": contentType,
        "content-disposition": `attachment; filename="${safeName}"`,
      },
    }).pipe(
      Effect.orElseSucceed(() =>
        HttpServerResponse.jsonUnsafe(
          { ok: false, error: "file is no longer readable on host" },
          { status: 410, headers: NO_STORE },
        ),
      ),
    );
  }),
);

import {
  WhatsAppError,
  type OpenWaGatewayStatus,
  type WhatsAppAccount,
} from "@t3tools/contracts/whatsapp";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import { ServerConfig } from "../config.ts";
import { FileBinding, keepsGatewayRunning, Session, sessionEndpoint } from "./PersonalWhatsApp.ts";

const fail = (reason: WhatsAppError["reason"]) => new WhatsAppError({ reason });
const decodeFile = Schema.decodeUnknownEffect(Schema.fromJsonString(FileBinding));
const SessionRow = Schema.Struct({
  ...Session.fields,
  pushName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  lastError: Schema.optionalKey(Schema.NullOr(Schema.String)),
  connectedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  lastActive: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const decodeSession = Schema.decodeUnknownEffect(SessionRow);
const decodeQr = Schema.decodeUnknownEffect(Schema.Struct({ qrCode: Schema.NonEmptyString }));
// Clients put the QR straight into an image source, so it must be an inline raster image.
const QR_DATA_URL = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const MAX_QR_LENGTH = 256 * 1024;
const decodePairingCode = Schema.decodeUnknownEffect(
  Schema.Struct({ pairingCode: Schema.NonEmptyString }),
);
const decodeHandoff = Schema.decodeUnknownEffect(
  Schema.Struct({ code: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/)) }),
);
const encodePairingBody = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Struct({ phoneNumber: Schema.String })),
);
const encodeHandoffBody = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Struct({ sessionId: Schema.String })),
);

class GatewayHttpError extends Schema.TaggedError<GatewayHttpError>()("GatewayHttpError", {
  status: Schema.Number,
  detail: Schema.optionalKey(Schema.String),
}) {}
// OpenWA answers 400 both for an already started session and for a refused start.
const alreadyStarted = (error: GatewayHttpError | Schema.SchemaError) =>
  error._tag === "GatewayHttpError" &&
  error.status === 400 &&
  /already start/i.test(error.detail ?? "");
// OpenWA's start waits for the engine to launch, which allows itself a minute or more.
const START_TIMEOUT_MS = 120_000;
// Under the clients' 5 second QR refresh, so a refresh never cancels a read still in flight.
const READ_TIMEOUT_MS = 4_000;
const isGatewayHttpError = Schema.is(GatewayHttpError);

/**
 * Manages the OpenWA session that `openwa.json` binds: its link state, pairing and start.
 * Uses the client key, as the inbox does, so a client can manage only what it can already read.
 */
export function makeOpenWaGateway(
  readText: (path: string) => Effect.Effect<string, PlatformError.PlatformError>,
  configPath: string,
  transport = fetch,
) {
  const loadFile = Effect.fn("OpenWaGateway.loadFile")(function* () {
    const text = yield* readText(configPath).pipe(Effect.option);
    if (text._tag === "None") return { _tag: "missing" } as const;
    const file = yield* decodeFile(text.value).pipe(Effect.option);
    if (file._tag === "None") return { _tag: "invalid" } as const;
    return { _tag: "loaded", file: file.value } as const;
  });

  const connect = Effect.fn("OpenWaGateway.connect")(function* (file: typeof FileBinding.Type) {
    const endpoint = sessionEndpoint(file.apiUrl, file.sessionId);
    const keyFile = file.clientApiKeyFile ?? file.apiKeyFile;
    const apiKey = keyFile
      ? yield* readText(keyFile).pipe(
          Effect.map((key) => key.trim()),
          Effect.orElseSucceed(() => ""),
        )
      : (file.apiKey ?? "");
    if (endpoint === null || apiKey === "") return null;
    const requestAt = (url: string, init?: RequestInit, timeoutMs = READ_TIMEOUT_MS) =>
      Effect.tryPromise({
        try: async (signal) => {
          const response = await transport(url, {
            ...init,
            headers: { ...init?.headers, "X-API-Key": apiKey },
            signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
            redirect: "error",
            cache: "no-store",
          });
          if (!response.ok) {
            const detail = (await response.text().catch(() => "")).slice(0, 500);
            throw new GatewayHttpError({ status: response.status, detail });
          }
          return (await response.json()) as unknown;
        },
        catch: (error) => (isGatewayHttpError(error) ? error : new GatewayHttpError({ status: 0 })),
      });
    const request = (path: string, init?: RequestInit, timeoutMs?: number) =>
      requestAt(endpoint + path, init, timeoutMs);
    return { request, requestAt };
  });

  const toWhatsAppError = (error: GatewayHttpError | Schema.SchemaError) =>
    error._tag === "GatewayHttpError" && (error.status === 401 || error.status === 403)
      ? fail("forbidden")
      : fail("unavailable");

  const client = Effect.fn("OpenWaGateway.client")(function* (expected: WhatsAppAccount) {
    const loaded = yield* loadFile();
    if (loaded._tag !== "loaded") return yield* fail("unconfigured");
    // The client acts on the account it shows; a binding changed since then is another account.
    if (loaded.file.sessionId !== expected.sessionId || loaded.file.phone !== expected.phone) {
      return yield* fail("wrongAccount");
    }
    const gateway = yield* connect(loaded.file);
    if (gateway === null) return yield* fail("unconfigured");
    return { ...gateway, file: loaded.file };
  });

  const status = Effect.fn("OpenWaGateway.status")(function* () {
    const loaded = yield* loadFile();
    if (loaded._tag !== "loaded") {
      return {
        configPath,
        binding: null,
        gateway: loaded._tag === "missing" ? "unconfigured" : "invalid",
        session: null,
      } satisfies OpenWaGatewayStatus;
    }
    const { file } = loaded;
    const apiUrl = URL.parse(file.apiUrl);
    const usable = sessionEndpoint(file.apiUrl, file.sessionId) !== null;
    const binding = {
      sessionId: file.sessionId,
      phone: file.phone,
      // Without credentials or query, which the file may hold even when the URL is refused.
      apiUrl: apiUrl ? apiUrl.origin + apiUrl.pathname : "",
      dashboardUrl: usable && apiUrl ? apiUrl.origin + "/" : null,
      agentKey: file.apiKeyFile ? "file" : file.apiKey ? "inline" : "none",
      clientKey: file.clientApiKeyFile ? "file" : "agentKey",
      keepsGatewayRunning: keepsGatewayRunning(file),
      agentAccess:
        file.allowAgentReadAndDraft === true
          ? "allThreads"
          : (file.agentThreadIds?.length ?? 0) > 0
            ? "listedThreads"
            : "none",
      agentThreadCount: file.agentThreadIds?.length ?? 0,
    } satisfies OpenWaGatewayStatus["binding"];
    const gateway = yield* connect(file);
    if (gateway === null) {
      return {
        configPath,
        binding,
        gateway: "invalid",
        session: null,
      } satisfies OpenWaGatewayStatus;
    }
    const row = yield* gateway.request("").pipe(Effect.flatMap(decodeSession), Effect.result);
    if (row._tag === "Failure" || row.success.id !== file.sessionId) {
      const error = row._tag === "Failure" ? row.failure : null;
      const httpStatus = error?._tag === "GatewayHttpError" ? error.status : null;
      return {
        configPath,
        binding,
        gateway:
          error === null || httpStatus === 404
            ? "missingSession"
            : httpStatus === 401 || httpStatus === 403
              ? "forbidden"
              : "unreachable",
        session: null,
      } satisfies OpenWaGatewayStatus;
    }
    const session = {
      status: row.success.status,
      phone: row.success.phone ?? null,
      pushName: row.success.pushName ?? null,
      lastError: row.success.lastError ?? null,
      connectedAt: row.success.connectedAt ?? null,
      lastActive: row.success.lastActive ?? null,
    };
    return { configPath, binding, gateway: "ok", session } satisfies OpenWaGatewayStatus;
  });

  const pairingQr = Effect.fn("OpenWaGateway.pairingQr")(function* (expected: WhatsAppAccount) {
    const gateway = yield* client(expected);
    const qr = yield* gateway.request("/qr").pipe(Effect.flatMap(decodeQr), Effect.result);
    if (qr._tag === "Success") {
      const { qrCode } = qr.success;
      if (qrCode.length > MAX_QR_LENGTH || !QR_DATA_URL.test(qrCode)) {
        return yield* fail("unavailable");
      }
      return { qrCode };
    }
    // OpenWA answers 400 while no QR is pending: still starting, or already linked.
    const error = qr.failure;
    if (error._tag === "GatewayHttpError" && error.status === 400) return { qrCode: null };
    return yield* toWhatsAppError(error);
  });

  const pairingCode = Effect.fn("OpenWaGateway.pairingCode")(function* (expected: WhatsAppAccount) {
    const gateway = yield* client(expected);
    // Only the bound number can be linked, so a client cannot pair some other phone.
    const body = yield* encodePairingBody({ phoneNumber: gateway.file.phone.slice(1) }).pipe(
      Effect.mapError(() => fail("unavailable")),
    );
    return yield* gateway
      .request(
        "/pairing-code",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
        },
        15_000,
      )
      .pipe(
        Effect.flatMap(decodePairingCode),
        Effect.map((result) => result.pairingCode),
        Effect.mapError(toWhatsAppError),
      );
  });

  const start = Effect.fn("OpenWaGateway.start")(function* (expected: WhatsAppAccount) {
    const gateway = yield* client(expected);
    const started = yield* gateway
      .request("/start", { method: "POST" }, START_TIMEOUT_MS)
      .pipe(Effect.asVoid, Effect.result);
    if (started._tag === "Success") return;
    const error = started.failure;
    if (alreadyStarted(error)) return;
    return yield* toWhatsAppError(error);
  });

  const dashboard = Effect.fn("OpenWaGateway.dashboard")(function* (expected: WhatsAppAccount) {
    const gateway = yield* client(expected);
    const url = new URL(gateway.file.apiUrl.replace(/\/$/, "") + "/auth/session/handoff");
    const body = yield* encodeHandoffBody({ sessionId: gateway.file.sessionId }).pipe(
      Effect.mapError(() => fail("unavailable")),
    );
    const { code } = yield* gateway
      .requestAt(url.href, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      })
      .pipe(Effect.flatMap(decodeHandoff), Effect.mapError(toWhatsAppError));
    url.hash = code;
    return { url: url.href };
  });

  return { status, pairingQr, pairingCode, start, dashboard };
}

export class OpenWaGateway extends Context.Service<
  OpenWaGateway,
  ReturnType<typeof makeOpenWaGateway>
>()("t3/whatsapp/OpenWaGateway") {}

export const layer = Layer.effect(
  OpenWaGateway,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const config = yield* ServerConfig;
    const path = yield* Path.Path;
    return makeOpenWaGateway(
      (file) => fs.readFileString(file),
      path.join(config.stateDir, "openwa.json"),
    );
  }),
);

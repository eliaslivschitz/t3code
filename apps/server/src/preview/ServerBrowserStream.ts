import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import { AuthOrchestrationReadScope, AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import {
  PREVIEW_STREAM_HOST_SETUP_CLOSE_CODE,
  PREVIEW_STREAM_UNAVAILABLE_CLOSE_CODE,
  PreviewStreamHostSetup,
} from "@t3tools/contracts/preview";
import { SharedChromeError } from "@t3tools/contracts/sharedChrome";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Multipart from "effect/http/Multipart";
import * as Socket from "effect/socket/Socket";

import { authenticateMediaRequest, failEnvironmentInternal } from "../auth/http.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as DeviceHubProxy from "../device/DeviceHubProxy.ts";
import { assetResponseHeaders } from "../http.ts";
import * as LinkedChrome from "../peer/LinkedChrome.ts";
import * as PreviewBrowser from "./PreviewBrowser.ts";
import * as PreviewBrowserHost from "./PreviewBrowserHost.ts";
import { makePreviewFrameWindow } from "./PreviewFrameWindow.ts";
import * as ServerBrowser from "./ServerBrowser.ts";
import { requestUrl } from "../requestUrl.ts";

const PREVIEW_STREAM_ROUTE_PREFIX = "/api/preview-stream";
const TAB_GONE_CODE = 4404;
/** The codes viewers stop on. They connect again on any other. */
const FINAL_CODES: ReadonlyArray<number> = [
  TAB_GONE_CODE,
  PREVIEW_STREAM_HOST_SETUP_CLOSE_CODE,
  PREVIEW_STREAM_UNAVAILABLE_CLOSE_CODE,
];
const RECONNECT = new Socket.CloseEvent(1012, "reconnect");

const DEFAULT_QUALITY = 70;
const MAX_SOCKET_BUFFER_BYTES = 8 * 1024 * 1024;
const LATENCY_PROBE = new Uint8Array(0);
const textDecoder = new TextDecoder();

const MAX_FRAME_WIDTH = 7680;
const MAX_FRAME_HEIGHT = 4320;
const FRAME_CAP_SUPPORTED = JSON.stringify({ type: "frameCapSupported" });

const intValue = (raw: unknown, fallback: number, max: number) => {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.min(Math.round(value), max) : fallback;
};

const intParam = (params: URLSearchParams, name: string, fallback: number, max: number) =>
  intValue(params.get(name), fallback, max);

type Frame = Extract<ServerBrowser.ServerBrowserViewerOutput, { readonly _tag: "frame" }>;

const isAck = (message: unknown) =>
  typeof message === "object" && message !== null && "type" in message && message.type === "ack";

const isPause = (message: unknown) =>
  typeof message === "object" && message !== null && "type" in message && message.type === "pause";

const isResume = (message: unknown) =>
  typeof message === "object" && message !== null && "type" in message && message.type === "resume";

const asFrameCap = (message: unknown) =>
  typeof message === "object" &&
  message !== null &&
  "type" in message &&
  message.type === "frameCap" &&
  "maxWidth" in message &&
  "maxHeight" in message
    ? {
        maxWidth: intValue(message.maxWidth, 0, MAX_FRAME_WIDTH),
        maxHeight: intValue(message.maxHeight, 0, MAX_FRAME_HEIGHT),
      }
    : null;

const parseMessage = (chunk: Uint8Array | string): unknown => {
  try {
    return JSON.parse(typeof chunk === "string" ? chunk : textDecoder.decode(chunk));
  } catch {
    return null;
  }
};

/** Streams a tab to a viewer whose access the caller has checked, and keeps checking. */
// Request middleware owns tracing, including long-lived WebSocket sessions.
export const serveViewer = Effect.fnUntraced(function* (
  browser: ServerBrowser.ServerBrowser["Service"],
  params: URLSearchParams,
  canOperate: boolean,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const paused = params.get("paused") === "true";
  const threadId = params.get("threadId") ?? "";
  const tabId = params.get("tabId") ?? "";
  if (threadId.length === 0 || tabId.length === 0 || !isUpgrade(request)) {
    return HttpServerResponse.text("Not Found", { status: 404 });
  }
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const attached = yield* browser
        .attachViewer({
          threadId,
          tabId,
          canOperate,
          maxWidth: intParam(params, "maxWidth", 1280, MAX_FRAME_WIDTH),
          maxHeight: intParam(params, "maxHeight", 800, MAX_FRAME_HEIGHT),
          quality: intParam(params, "quality", DEFAULT_QUALITY, 100),
          ...(paused ? { paused: true } : {}),
        })
        .pipe(
          Effect.map((viewer) => ({ _tag: "attached" as const, viewer })),
          Effect.catchTags({
            ServerBrowserTabNotFoundError: () => Effect.succeed({ _tag: "gone" as const }),
            ServerBrowserLaunchError: (error) => {
              const setup = hostSetup(error.cause);
              if (setup !== undefined) return Effect.succeed({ _tag: "hostSetup" as const, setup });
              const message = unavailableMessage(error.cause);
              return message === undefined
                ? Effect.fail(error)
                : Effect.succeed({ _tag: "unavailable" as const, message });
            },
          }),
        );
      const incoming = NodeHttpServerRequest.toIncomingMessage(request);
      // JPEGs are already compressed. Disabling deflate also keeps all
      // pending writes in the socket buffer we bound below, not a zlib queue.
      delete incoming.headers["sec-websocket-extensions"];
      const transport = incoming.socket;
      const socket = yield* request.upgrade;
      const reader = yield* socket.reader;
      const writer = yield* socket.writer;
      // A refused upgrade reads as an auth failure to ticket clients, so a
      // missing tab is a close code they stop on.
      const gone = writer.write(new Socket.CloseEvent(TAB_GONE_CODE, "tab closed"));
      if (attached._tag === "gone") {
        yield* gone;
        return HttpServerResponse.empty();
      }
      if (attached._tag === "hostSetup") {
        yield* writer.write(encodeJson({ type: "hostSetup", ...attached.setup }));
        yield* writer.write(
          new Socket.CloseEvent(PREVIEW_STREAM_HOST_SETUP_CLOSE_CODE, closeReason(attached.setup)),
        );
        return HttpServerResponse.empty();
      }
      if (attached._tag === "unavailable") {
        yield* closeUnavailable(writer, attached.message);
        return HttpServerResponse.empty();
      }
      const viewer = attached.viewer;
      // `write` returns once the frame is queued, so the viewer's `ack` messages say when
      // the link is done with it. One frame is on the wire and only the newest waits behind
      // it, so replies never queue behind stale images on a slow link. Only a link measured
      // as fast carries several unacked frames.
      const window = makePreviewFrameWindow();
      let streamPaused = paused;
      let pending: Frame | null = null;
      // Each unacked frame, with Chromium's ack unless it has been released.
      const held: Array<{ readonly frame: Frame; readonly ack: Effect.Effect<void> | null }> = [];
      const disconnectSlowViewer = Effect.sync(() => transport.destroy()).pipe(
        Effect.andThen(Effect.interrupt),
      );
      const writeAll = (messages: Parameters<typeof writer.writeAll>[0]) =>
        Effect.suspend(() => {
          let bytes = 0;
          for (const data of messages) {
            bytes += (typeof data === "string" ? Buffer.byteLength(data) : data.byteLength) + 14;
          }
          if (transport.writableLength + bytes > MAX_SOCKET_BUFFER_BYTES) {
            return disconnectSlowViewer;
          }
          return writer.writeAll(messages);
        });
      const write = (data: Uint8Array | string) => writeAll([data]);
      // Clients older servers never told this keep reconnecting to change the cap.
      yield* write(FRAME_CAP_SUPPORTED);
      // Frames are frequent and share the session span.
      const sendFrame = Effect.fnUntraced(function* (frame: Frame, now: number) {
        // Viewers ack every binary message and cannot decode an empty one, so it paints
        // nothing and its ack times the link without an image on it.
        const probing = window.idle();
        if (probing) window.sent(now, true);
        window.sent(now, false);
        // On a fast link Chromium is released at once: waiting for the viewer would cap
        // capture at the frames Chromium leaves unacked per round trip.
        const release = window.fast();
        held.push({ frame, ack: release ? null : frame.ack });
        // One write, so no other frame can come between the empty message and its image.
        yield* writeAll(probing ? [LATENCY_PROBE, frame.data] : [frame.data]);
        if (release) yield* Effect.forkScoped(frame.ack);
      });
      const sendOutput = Effect.zip(Queue.take(viewer.output), Clock.currentTimeMillis).pipe(
        Effect.flatMap(([output, now]) => {
          switch (output._tag) {
            case "frame": {
              if (streamPaused) {
                return Effect.forkScoped(output.ack).pipe(Effect.asVoid);
              }
              // A waiting frame is older, so a newer one replaces it and never follows it.
              const superseded = pending;
              const sending = window.canSend(now);
              pending = sending ? null : output;
              // Never sent, but Chromium still waits for its ack.
              return Effect.andThen(
                superseded ? Effect.forkScoped(superseded.ack) : Effect.void,
                sending ? sendFrame(output, now) : Effect.void,
              );
            }
            case "viewport":
            case "control":
            case "clipboard":
            case "download":
            case "fileChooser":
            case "fileChooserClosed":
            case "selectMenu":
            case "selectMenuClosed":
            case "picking":
            case "picked":
            case "popup":
            case "pointer":
            case "probe": {
              const { _tag: type, ...data } = output;
              return write(JSON.stringify({ type, ...data }));
            }
            case "gone":
              return gone.pipe(Effect.andThen(Effect.interrupt));
            case "reconnect":
              return writer.write(RECONNECT).pipe(Effect.andThen(Effect.interrupt));
          }
        }),
      );
      // Incoming messages share the session span; frame acknowledgements are frequent.
      const receive = Effect.fnUntraced(function* (chunk: Uint8Array | string) {
        const message = parseMessage(chunk);
        if (isPause(message) || isResume(message)) {
          const nextPaused = isPause(message);
          streamPaused = nextPaused;
          const dropped = nextPaused ? pending : null;
          if (nextPaused) pending = null;
          return yield* Effect.andThen(
            dropped ? Effect.forkScoped(dropped.ack) : Effect.void,
            viewer.setPaused(nextPaused).pipe(Effect.forkScoped, Effect.asVoid),
          );
        }
        const frameCap = asFrameCap(message);
        if (frameCap !== null) {
          if (frameCap.maxWidth === 0 || frameCap.maxHeight === 0) return;
          return yield* viewer
            .setFrameCap(frameCap.maxWidth, frameCap.maxHeight)
            .pipe(Effect.forkScoped, Effect.asVoid);
        }
        // Ownership serializes actions in the service. Keep reading so dialog
        // replies and takeover can unblock an action already waiting on the page.
        if (!isAck(message))
          return yield* canOperate
            ? viewer.input(message).pipe(Effect.forkScoped, Effect.asVoid)
            : Effect.void;
        const now = yield* Clock.currentTimeMillis;
        const received = window.acked(now) === "frame" ? held.shift() : undefined;
        received?.frame.onReceived?.();
        const next = !streamPaused && window.canSend(now) ? pending : null;
        if (next !== null) pending = null;
        // Forked: Chromium acks are paced and must not hold up input.
        return yield* Effect.andThen(
          received?.ack ? Effect.forkScoped(received.ack) : Effect.void,
          next ? sendFrame(next, now) : Effect.void,
        );
      });
      const receiveInput = reader.pull.pipe(
        Effect.flatMap((chunks) => Effect.forEach(chunks, receive, { discard: true })),
      );
      return yield* Effect.raceFirst(Effect.forever(sendOutput), Effect.forever(receiveInput)).pipe(
        Effect.onInterrupt(() => Effect.sync(() => transport.destroy())),
      );
    }),
  ).pipe(
    Effect.catchTags({
      ServerBrowserLaunchError: (error) =>
        Effect.logWarning("server preview browser failed to start", { cause: error.cause }).pipe(
          Effect.as(HttpServerResponse.text("Service Unavailable", { status: 503 })),
        ),
    }),
    Effect.orElseSucceed(() => HttpServerResponse.empty()),
  );
});

const isUpgrade = (request: HttpServerRequest.HttpServerRequest) =>
  request.headers.upgrade?.toLowerCase() === "websocket";

/** Viewers stop on this, and offer to try again. */
const closeUnavailable = (writer: Socket.Writer, message: string) =>
  writer
    .write(encodeJson({ type: "unavailable", message }))
    .pipe(
      Effect.andThen(
        writer.write(
          new Socket.CloseEvent(
            PREVIEW_STREAM_UNAVAILABLE_CLOSE_CODE,
            Buffer.byteLength(message) <= 123 ? message : "The browser is not available.",
          ),
        ),
      ),
    );

const hostSetup = (cause: unknown): PreviewStreamHostSetup | undefined =>
  isSandboxError(cause)
    ? { need: "sandbox", command: cause.setupCommand }
    : isLibrariesError(cause)
      ? { need: "libraries", command: cause.setupCommand }
      : undefined;
const isSandboxError = Schema.is(PreviewBrowserHost.PreviewBrowserSandboxError);
const isLibrariesError = Schema.is(PreviewBrowserHost.PreviewBrowserLibrariesError);
const isBrowserUnavailable = Schema.is(
  Schema.Union([
    PreviewBrowser.PreviewBrowserInstallError,
    PreviewBrowser.PreviewBrowserInstallingError,
    PreviewBrowser.PreviewBrowserUnsupportedError,
  ]),
);
const isSharedChromeError = Schema.is(SharedChromeError);
/** Why no browser can show the tab, as the user who looks at it reads it. */
const unavailableMessage = (cause: unknown) => {
  if (isBrowserUnavailable(cause)) return cause.message;
  return isSharedChromeError(cause)
    ? "My Chrome is not connected. Open it in Settings → Browser on the computer it runs on."
    : undefined;
};
const encodeHostSetup = Schema.encodeSync(Schema.fromJsonString(PreviewStreamHostSetup));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
// ws throws on a close reason over 123 bytes; the full command goes ahead as a message.
const closeReason = (setup: PreviewStreamHostSetup) => {
  const reason = encodeHostSetup(setup);
  return Buffer.byteLength(reason) <= 123
    ? reason
    : encodeHostSetup({ need: setup.need, command: "sudo npx t3 browser setup" });
};

// The request span already covers this download route.
export const serveDownload = Effect.fnUntraced(function* (
  browser: ServerBrowser.ServerBrowser["Service"],
  params: URLSearchParams,
) {
  const download = yield* browser.openDownload({
    threadId: params.get("threadId") ?? "",
    tabId: params.get("tabId") ?? "",
    downloadId: params.get("id") ?? "",
  });
  if (Option.isNone(download)) return HttpServerResponse.text("Not Found", { status: 404 });
  return yield* HttpServerResponse.file(download.value.path, {
    headers: assetResponseHeaders(download.value.path, {
      download: true,
      fileName: download.value.fileName,
    }),
  }).pipe(
    Effect.catchReason("PlatformError", "NotFound", () =>
      Effect.succeed(HttpServerResponse.text("Not Found", { status: 404 })),
    ),
  );
});

const UPLOAD_MAX_FILE_BYTES = 100 * 1024 * 1024;
const UPLOAD_MAX_FILES = 20;

// The request span already covers this upload route.
export const receiveUpload = Effect.fnUntraced(
  function* (browser: ServerBrowser.ServerBrowser["Service"], params: URLSearchParams) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const fs = yield* FileSystem.FileSystem;
    const parts = yield* request.multipart.pipe(
      Effect.provideContext(
        Multipart.limitsServices({
          maxParts: UPLOAD_MAX_FILES,
          maxFileSize: UPLOAD_MAX_FILE_BYTES,
          maxTotalSize: UPLOAD_MAX_FILE_BYTES,
          // By default a JSON part is read as a field, which would drop an uploaded `.json` file.
          fieldMimeTypes: [],
        }),
      ),
    );
    const files = yield* Effect.forEach(
      Object.values(parts).flatMap((value) =>
        Array.isArray(value) ? value.filter(Multipart.isPersistedFile) : [],
      ),
      (file) =>
        fs.readFile(file.path).pipe(
          Effect.map((bytes) => ({
            name: file.name,
            mimeType: file.contentType,
            buffer: Buffer.from(bytes),
          })),
        ),
    );
    const answered = yield* browser.answerFileChooser({
      threadId: params.get("threadId") ?? "",
      tabId: params.get("tabId") ?? "",
      chooserId: params.get("chooser") ?? "",
      files,
    });
    return answered
      ? HttpServerResponse.empty({ status: 204 })
      : HttpServerResponse.text("The page's file picker is no longer open.", { status: 409 });
  },
  (effect, _browser, _params) => effect.pipe(Effect.scoped),
);

/** The client's ticket admits it here, not to the linked environment. */
const withoutTicket = (params: URLSearchParams) => {
  const passed = new URLSearchParams(params);
  passed.delete("wsTicket");
  return passed;
};

/** The environment that runs the tab talks to the viewer; this one only passes messages on. */
// Request middleware owns tracing, including long-lived WebSocket sessions.
const relayViewer = Effect.fnUntraced(
  function* (
    linkedChrome: LinkedChrome.LinkedChrome["Service"],
    params: URLSearchParams,
    canOperate: boolean,
  ) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const incoming = NodeHttpServerRequest.toIncomingMessage(request);
    delete incoming.headers["sec-websocket-extensions"];
    const client = yield* request.upgrade;
    const reader = yield* client.reader;
    const writer = yield* client.writer;
    const connected = yield* Effect.result(linkedChrome.connect);
    if (Result.isFailure(connected)) {
      yield* closeUnavailable(writer, connected.failure.message);
      return HttpServerResponse.empty();
    }
    const { address, headers, ended } = connected.success;
    const passed = withoutTicket(params);
    if (!canOperate) passed.set("interactive", "false");
    const upstream = yield* Socket.makeWebSocket(address("ws", passed).replace(/^http/, "ws"), {
      openTimeout: "10 seconds",
      headers,
    }).pipe(Effect.provide(DeviceHubProxy.upstreamWebSocketConstructor));
    const upstreamWriter = yield* upstream.writer;
    const close = yield* Effect.raceAllFirst([
      DeviceHubProxy.pumpFrames(upstream.reader, writer),
      DeviceHubProxy.pumpFrames(Effect.succeed(reader), upstreamWriter),
      Deferred.await(ended).pipe(Effect.as(RECONNECT)),
    ]).pipe(
      Effect.onInterrupt(() => Effect.sync(() => incoming.socket.destroy())),
      Effect.catchTags({
        SocketError: ({ reason }) =>
          Effect.succeed(
            reason._tag === "SocketCloseError" && FINAL_CODES.includes(reason.code)
              ? new Socket.CloseEvent(reason.code, reason.closeReason)
              : RECONNECT,
          ),
      }),
    );
    yield* writer.write(close);
    return HttpServerResponse.empty();
  },
  Effect.scoped,
  Effect.orElseSucceed(() => HttpServerResponse.empty()),
);

const noAnswer = HttpServerResponse.text("The computer My Chrome runs on did not answer.", {
  status: 502,
});

const relayFile = Effect.fnUntraced(
  function* (
    linkedChrome: LinkedChrome.LinkedChrome["Service"],
    route: "download" | "upload",
    params: URLSearchParams,
  ) {
    const { address, headers, ended } = yield* linkedChrome.connect;
    const lost = Deferred.await(ended);
    return yield* DeviceHubProxy.proxyHttp(
      yield* HttpServerRequest.HttpServerRequest,
      address(route, withoutTicket(params)),
      // A compressed body would not match the length it is sent with.
      { ...headers, "accept-encoding": "identity" },
      // Breaks the answer off, so that half a file does not pass for a whole one.
      Effect.andThen(lost, Effect.interrupt),
    ).pipe(Effect.raceFirst(Effect.as(lost, noAnswer)));
  },
  Effect.catchTags({
    ServerBrowserOperationError: ({ message }) =>
      Effect.succeed(HttpServerResponse.text(message, { status: 503 })),
    HttpClientError: () => Effect.succeed(noAnswer),
  }),
);

const makeHandler = Effect.fnUntraced(function* (
  browser: ServerBrowser.ServerBrowser["Service"],
  linkedChrome: LinkedChrome.LinkedChrome["Service"],
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const url = requestUrl(request);
  if (Option.isNone(url)) return HttpServerResponse.text("Bad Request", { status: 400 });
  const { pathname, searchParams: params } = url.value;
  const isLinked = linkedChrome
    .tabs(params.get("threadId") ?? "")
    .some((tab) => tab.tabId === params.get("tabId"));
  if (pathname === `${PREVIEW_STREAM_ROUTE_PREFIX}/download`) {
    yield* authenticateMediaRequest(AuthOrchestrationReadScope);
    return yield* isLinked
      ? relayFile(linkedChrome, "download", params)
      : serveDownload(browser, params);
  }
  if (pathname === `${PREVIEW_STREAM_ROUTE_PREFIX}/upload`) {
    if (request.method !== "POST") {
      return HttpServerResponse.text("Method Not Allowed", { status: 405 });
    }
    yield* authenticateMediaRequest(AuthPreviewOperateScope);
    return yield* isLinked
      ? relayFile(linkedChrome, "upload", params)
      : receiveUpload(browser, params);
  }
  if (pathname !== `${PREVIEW_STREAM_ROUTE_PREFIX}/ws` || !isUpgrade(request)) {
    return HttpServerResponse.text("Not Found", { status: 404 });
  }
  const session = yield* authenticateMediaRequest(AuthOrchestrationReadScope);
  const canOperate =
    session.scopes.includes(AuthPreviewOperateScope) && params.get("interactive") !== "false";
  const sessions = yield* SessionStore.SessionStore;
  return yield* Effect.raceFirst(
    isLinked
      ? relayViewer(linkedChrome, params, canOperate)
      : serveViewer(browser, params, canOperate),
    sessions.awaitInvalidation(session.sessionId).pipe(
      Effect.as(HttpServerResponse.empty()),
      Effect.catchTags({
        SessionCredentialVerificationError: (error) =>
          failEnvironmentInternal("internal_error", error),
      }),
    ),
  );
});

export const routeLayer = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const browser = yield* ServerBrowser.ServerBrowser;
    const linkedChrome = yield* LinkedChrome.LinkedChrome;
    const platform = Context.pick(
      HttpClient.HttpClient,
      HttpPlatform.HttpPlatform,
      FileSystem.FileSystem,
      Path.Path,
    )(
      // All of it would replace the request's own scope with the server's.
      yield* Effect.context<
        HttpClient.HttpClient | HttpPlatform.HttpPlatform | FileSystem.FileSystem | Path.Path
      >(),
    );
    const handler = makeHandler(browser, linkedChrome).pipe(Effect.provideContext(platform));
    yield* router.add("GET", `${PREVIEW_STREAM_ROUTE_PREFIX}/*`, handler);
    yield* router.add("POST", `${PREVIEW_STREAM_ROUTE_PREFIX}/upload`, handler);
  }),
);

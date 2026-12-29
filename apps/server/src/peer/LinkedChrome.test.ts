/* oxlint-disable t3code/no-mock-soup-in-tests -- the links, tabs and routes are real; pages would need Google Chrome on Windows */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { type AuthMcpClientAccess, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { MY_CHROME_BROWSER_PROFILE } from "@t3tools/contracts/browserProfile";
import { PEER_LINK_BROWSER_ROUTE } from "@t3tools/contracts/peerLink";
import type { PreviewAutomationRequest } from "@t3tools/contracts/previewAutomation";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as ServerBrowser from "../preview/ServerBrowser.ts";
import * as ServerBrowserStream from "../preview/ServerBrowserStream.ts";
import * as SharedChrome from "../preview/SharedChrome.ts";
import * as LinkBrowserHttp from "./linkBrowserHttp.ts";
import * as LinkedChrome from "./LinkedChrome.ts";
import * as PeerLinks from "./PeerLinks.ts";
import {
  descriptorOf,
  layerEnvironmentAuth,
  layerLinkingEnvironment,
  linkTo,
  servePeer,
} from "./PeerLinks.testkit.ts";

const desk = descriptorOf("environment-desk", "Desk", { linkMyChrome: true });
const box = descriptorOf("environment-box", "Box");
const threadId = ThreadId.make("thread:box");
/** Another machine started this one on the box, over a link below full access. */
const linkedThreadId = ThreadId.make("thread:from-laptop");

const layerPlatform = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  NodeHttpPlatform.layer.pipe(Layer.provide(NodeServices.layer)),
  FetchHttpClient.layer,
);

const agentRequest = (
  operation: PreviewAutomationRequest["operation"],
  input: unknown,
): PreviewAutomationRequest => ({
  requestId: "request",
  threadId,
  agentSessionId: "agent",
  operation,
  input,
  timeoutMs: 15_000,
});

/** Each tab the manager reports as closed, or navigated, from now on. */
const watch = (manager: PreviewManager.PreviewManager["Service"]) =>
  Effect.gen(function* () {
    const seen = yield* Queue.unbounded<string>();
    yield* Stream.fromSubscription(yield* manager.subscribeEvents).pipe(
      Stream.runForEach((event) => Queue.offer(seen, `${event.type} ${event.threadId}`)),
      Effect.forkScoped,
    );
    return Queue.take(seen);
  });

/** The computer with My Chrome. Its tabs, links and routes are real; only the pages are not. */
const serveDesk = Effect.gen(function* () {
  const manager = Context.get(
    yield* Layer.build(PreviewManager.layer.pipe(Layer.fresh)),
    PreviewManager.PreviewManager,
  );
  const state = { hasChrome: true };
  const output = yield* Queue.make<ServerBrowser.ServerBrowserViewerOutput>();
  const viewers = yield* Queue.unbounded<{ readonly canOperate: boolean }>();
  const layerBrowser = Layer.mergeAll(
    Layer.succeed(PreviewManager.PreviewManager, manager),
    Layer.mock(SharedChrome.SharedChrome)({ isAvailable: () => state.hasChrome }),
    Layer.mock(ServerBrowser.ServerBrowser)({
      operate: (request) =>
        request.operation === "click"
          ? Effect.die("The click is done, and its answer is lost.")
          : manager
              .open({
                ...(request.input as { readonly url: string; readonly profileId: string }),
                threadId: request.threadId,
                runtime: "server",
                automationOwner: request.agentSessionId!,
              })
              .pipe(
                Effect.map(({ tabId, profileId }) => ({ ok: true, result: { tabId, profileId } })),
                Effect.orDie,
              ),
      attachViewer: ({ canOperate }) =>
        Queue.offer(viewers, { canOperate }).pipe(
          Effect.as({
            output,
            setPaused: () => Effect.void,
            setFrameCap: () => Effect.void,
            input: () => Effect.void,
          }),
        ),
    }),
  );
  const peer = yield* servePeer(desk, Layer.empty, LinkBrowserHttp.layer).pipe(
    Effect.provide(Layer.merge(layerBrowser, layerPlatform)),
  );
  return { ...peer, manager, state, output, viewers };
});

/** The machine without one, whose agents and users reach it over their link. */
const makeBox = Effect.gen(function* () {
  const linking = yield* layerLinkingEnvironment(box).pipe(Layer.build);
  const context = yield* LinkedChrome.layer.pipe(
    Layer.provideMerge(PreviewManager.layer.pipe(Layer.fresh)),
    Layer.provide(Layer.mock(SharedChrome.SharedChrome)({ isAvailable: () => false })),
    Layer.provide(
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (id) =>
          Effect.succeed({
            ...liveThreadShell(id),
            ...(id === linkedThreadId
              ? { linkOrigin: { sessionId: "laptop", label: "Laptop", access: "auto" as const } }
              : {}),
          }),
      }),
    ),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-linked-chrome-" })),
    Layer.provide(Layer.succeedContext(linking)),
    Layer.provide(layerPlatform),
    Layer.build,
  );
  return {
    links: Context.get(linking, PeerLinks.PeerLinks),
    sql: Context.get(linking, SqlClient.SqlClient),
    chrome: Context.get(context, LinkedChrome.LinkedChrome),
    manager: Context.get(context, PreviewManager.PreviewManager),
  };
});

const openShop = agentRequest("open", { url: "https://shop.example/orders" });

it.effect("shares My Chrome only with a full-access link, and only that link's own tabs", () =>
  Effect.gen(function* () {
    const b = yield* serveDesk;
    const a = yield* makeBox;
    const tokenOf = (access: AuthMcpClientAccess, peerLink = true) =>
      b.auth
        .issueMcpClientSession({
          label: "T3 Code · Box",
          access,
          peerLink,
          client: { deviceType: "bot" },
        })
        .pipe(Effect.map(({ token }) => token));
    const http = yield* HttpClient.HttpClient;
    const refusalOf = (token: string | null, headers: Record<string, string> = {}) =>
      http
        .execute(
          HttpClientRequest.get(`${b.url}${PEER_LINK_BROWSER_ROUTE}/events?instance=one`).pipe(
            HttpClientRequest.setHeaders({
              ...headers,
              ...(token === null ? {} : { authorization: `Bearer ${token}` }),
            }),
          ),
        )
        .pipe(
          Effect.flatMap((response) =>
            response.json.pipe(Effect.map((body) => [response.status, body])),
          ),
        );
    const link = yield* tokenOf("full-access");
    expect(yield* refusalOf(null)).toEqual([401, { error: "unauthorized" }]);
    expect(yield* refusalOf(yield* tokenOf("full-access", false))).toEqual([
      403,
      { error: "not_a_link_session" },
    ]);
    expect(yield* refusalOf(yield* tokenOf("auto"))).toEqual([
      403,
      { error: "full_access_required" },
    ]);
    expect(yield* refusalOf(link, { origin: "https://app.t3.codes" })).toEqual([
      403,
      { error: "origin_not_allowed" },
    ]);
    b.state.hasChrome = false;
    expect(yield* refusalOf(link)).toEqual([403, { error: "no_my_chrome" }]);
    b.state.hasChrome = true;

    // The user's own tab, and one of another link, both named exactly.
    yield* linkTo(a.links, b, "full-access");
    yield* a.chrome.locate({ wait: true });
    yield* a.chrome.operate(openShop);
    yield* b.manager.open({ threadId: ThreadId.make("thread:desk"), runtime: "server" });
    const { sessions } = yield* b.manager.listAll;
    for (const session of sessions) {
      const response = yield* http.execute(
        HttpClientRequest.post(`${b.url}${PEER_LINK_BROWSER_ROUTE}/tab?instance=one`).pipe(
          HttpClientRequest.setHeaders({ authorization: `Bearer ${link}` }),
          HttpClientRequest.bodyJsonUnsafe({
            threadId: session.threadId,
            tabId: session.tabId,
            close: true,
          }),
        ),
      );
      expect(response.status).toBe(204);
    }
    expect((yield* b.manager.listAll).sessions).toEqual(sessions);
    // Nor does a lower link gain it through the box.
    expect(
      yield* a.chrome
        .operate({ ...openShop, threadId: linkedThreadId })
        .pipe(Effect.asVoid, Effect.flip),
    ).toMatchObject({ message: expect.stringContaining("started from Laptop") });
    expect((yield* b.manager.listAll).sessions).toEqual(sessions);

    // An agent that hears only of a failure would order again.
    expect(
      yield* a.chrome.operate(agentRequest("click", {})).pipe(Effect.asVoid, Effect.flip),
    ).toMatchObject({ message: expect.stringContaining("may still have done this") });

    // Ends what is open too, so viewers hear why.
    const connection = yield* a.chrome.connect;
    yield* b.settings.updateSettings({ enableAgentBrowserAccess: false });
    yield* Deferred.await(connection.ended);
    expect(yield* refusalOf(link)).toEqual([403, { error: "agent_browser_off" }]);
    expect(yield* a.chrome.operate(openShop).pipe(Effect.asVoid, Effect.flip)).toMatchObject({
      message:
        "Agent browser access is off on Desk, where My Chrome runs. It can be turned on there, in Settings → Browser. No other browser has its sign-ins.",
    });
    // An agent that does not see it listed may try another browser.
    expect(a.chrome.isOffered()).toBe(true);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeHttpServer.layerTest, layerPlatform))),
);

it.effect("keeps a linked My Chrome tab the same on both sides until either closes it", () =>
  Effect.gen(function* () {
    const b = yield* serveDesk;
    const a = yield* makeBox;
    yield* linkTo(a.links, b, "full-access");
    yield* a.chrome.locate({ wait: true });
    expect(a.chrome.isOffered()).toBe(true);
    const next = { box: yield* watch(a.manager), desk: yield* watch(b.manager) };

    yield* a.chrome.operate(openShop);
    expect(yield* next.box).toBe(`opened ${threadId}`);
    const [tab] = (yield* a.manager.list({ threadId })).sessions;
    expect(tab).toMatchObject({ threadId, profileId: MY_CHROME_BROWSER_PROFILE.id });
    const [deskTab] = (yield* b.manager.listAll).sessions;
    expect(yield* next.desk).toBe(`opened ${deskTab!.threadId}`);
    expect(LinkBrowserHttp.isLinkThread(deskTab!.threadId)).toBe(true);

    yield* b.manager.reportStatus({
      threadId: ThreadId.make(deskTab!.threadId),
      tabId: deskTab!.tabId,
      navStatus: { _tag: "Success", url: "https://shop.example/orders", title: "Orders" },
      canGoBack: false,
      canGoForward: false,
      serverControlled: true,
    });
    expect(yield* next.desk).toBe(`navigated ${deskTab!.threadId}`);
    expect(yield* next.box).toBe(`navigated ${threadId}`);
    expect(a.chrome.tabs(threadId)[0]!.navStatus).toMatchObject({ title: "Orders" });

    // The user closes it in the thread on the box.
    yield* a.manager.close({ threadId, tabId: tab!.tabId });
    expect(yield* next.box).toBe(`closed ${threadId}`);
    expect(yield* next.desk).toBe(`closed ${deskTab!.threadId}`);

    // The user brings it back, then closes it in Chrome.
    yield* a.chrome.open({ threadId, url: "https://shop.example/orders" });
    expect(yield* next.box).toBe(`opened ${threadId}`);
    yield* b.manager.close({ threadId: ThreadId.make(deskTab!.threadId) });
    expect(yield* next.box).toBe(`closed ${threadId}`);

    // The link ends on the desk: the tab stays open there, and is gone here.
    yield* a.chrome.operate(openShop);
    expect(yield* next.box).toBe(`opened ${threadId}`);
    const connection = yield* a.chrome.connect;
    yield* b.auth.revokeSession((yield* b.linkedSessions)[0]!.sessionId);
    yield* Deferred.await(connection.ended);
    expect(yield* a.chrome.operate(openShop).pipe(Effect.asVoid, Effect.flip)).toMatchObject({
      message:
        "Desk no longer shares My Chrome over this link. It needs a new link with full access. No other browser has its sign-ins.",
    });
    expect(yield* next.box).toBe(`closed ${threadId}`);
    expect((yield* b.manager.listAll).sessions).toHaveLength(1);

    // The box replaces its link, then removes it. The desk hears of neither, and nobody asks.
    yield* linkTo(a.links, b, "full-access");
    yield* a.chrome.operate(openShop);
    expect(yield* next.box).toBe(`opened ${threadId}`);
    yield* a.sql`UPDATE peer_environment_links SET secret_name = 'lost'`;
    yield* TestClock.adjust("1 second");
    yield* linkTo(a.links, b, "full-access");
    expect(yield* next.box).toBe(`closed ${threadId}`);
    yield* a.chrome.operate(openShop);
    expect(yield* next.box).toBe(`opened ${threadId}`);
    yield* a.sql`UPDATE peer_environment_links SET secret_name = 'lost'`;
    yield* a.links.unlink(desk.environmentId);
    expect(yield* next.box).toBe(`closed ${threadId}`);
    expect(a.chrome.isOffered()).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeHttpServer.layerTest, layerPlatform))),
);

it.effect("shows a linked My Chrome tab live to a client that may only look", () =>
  Effect.gen(function* () {
    const b = yield* serveDesk;
    const a = yield* makeBox;
    yield* linkTo(a.links, b, "full-access");
    yield* a.chrome.locate({ wait: true });
    yield* a.chrome.operate(openShop);
    const [tab] = a.chrome.tabs(threadId);

    const services = yield* HttpRouter.serve(ServerBrowserStream.routeLayer, {
      disableListenLog: true,
      disableLogger: true,
    }).pipe(
      Layer.provide(Layer.mock(ServerBrowser.ServerBrowser)({})),
      Layer.provide(Layer.succeed(LinkedChrome.LinkedChrome, a.chrome)),
      // A server of its own, not the desk's.
      Layer.provideMerge(Layer.fresh(NodeHttpServer.layerTest)),
      Layer.provideMerge(layerEnvironmentAuth("t3-linked-chrome-box-")),
      Layer.provide(layerPlatform),
      Layer.build,
    );
    const auth = Context.get(services, EnvironmentAuth.EnvironmentAuth);
    const session = yield* auth.issueSession({ scopes: [AuthOrchestrationReadScope] });
    const { ticket } = yield* auth.issueWebSocketTicket(session, { use: "media" });
    const query = new URLSearchParams({
      threadId,
      tabId: tab!.tabId,
      wsTicket: Redacted.value(ticket),
    });
    const origin = HttpServer.formatAddress(Context.get(services, HttpServer.HttpServer).address);
    const frame = Promise.withResolvers<Uint8Array>();
    const closed = Promise.withResolvers<number>();
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const socket = new WebSocket(
          `${origin.replace(/^http/, "ws")}/api/preview-stream/ws?${query}`,
        );
        socket.binaryType = "arraybuffer";
        socket.addEventListener("message", ({ data }) => {
          if (typeof data === "string") return;
          if (data.byteLength > 0) frame.resolve(new Uint8Array(data));
          socket.send(JSON.stringify({ type: "ack" }));
        });
        socket.addEventListener("close", ({ code }) => closed.resolve(code));
        return socket;
      }),
      (socket) => Effect.sync(() => socket.close()),
    );
    expect(yield* Queue.take(b.viewers)).toEqual({ canOperate: false });
    const acked = yield* Deferred.make<void>();
    const data = new Uint8Array([255, 216, 255, 217]);
    yield* Queue.offer(b.output, { _tag: "frame", data, ack: Deferred.succeed(acked, undefined) });
    expect(yield* Effect.promise(() => frame.promise)).toEqual(data);
    yield* Deferred.await(acked);
    yield* Queue.offer(b.output, { _tag: "gone" });
    // Viewers stop on this code, and connect again on others.
    expect(yield* Effect.promise(() => closed.promise)).toBe(4404);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeHttpServer.layerTest, layerPlatform))),
);

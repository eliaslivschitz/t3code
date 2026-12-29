import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { MY_CHROME_BROWSER_PROFILE } from "@t3tools/contracts/browserProfile";
import {
  PEER_LINK_BROWSER_ROUTE,
  PeerLinkBrowserRequest,
  PeerLinkBrowserTabChange,
} from "@t3tools/contracts/peerLink";
import { PreviewListResult, PreviewOpenInput } from "@t3tools/contracts/preview";
import type { PreviewAutomationOpenInput } from "@t3tools/contracts/previewAutomation";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { eventStreamResponse } from "../eventStreamResponse.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as ServerBrowser from "../preview/ServerBrowser.ts";
import * as ServerBrowserStream from "../preview/ServerBrowserStream.ts";
import * as SharedChrome from "../preview/SharedChrome.ts";
import * as ServerSettings from "../serverSettings.ts";
import { admitLink, NO_STORE, refusal, withLinkExpiry } from "./linkAdmission.ts";

const THREAD_PREFIX = "link:";

/** Whether a tab's thread belongs to a linked environment, so clients of this one do not list it. */
export const isLinkThread = (threadId: string) => threadId.startsWith(THREAD_PREFIX);

const encodeList = Schema.encodeEffect(Schema.fromJsonString(PreviewListResult));

/**
 * Admits a full-access link, whose agents can already run anything as this user. A lower link would
 * gain the user's sign-ins, and so would one an administrator's ceiling holds below full access.
 *
 * What ends the sharing is refused with 403. The linking environment then drops its tabs, and takes
 * any other failure as no answer.
 */
const admitBrowser = Effect.gen(function* () {
  const admitted = yield* admitLink;
  if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
  const { client, params } = admitted;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const maxRuntimeMode = serverSettings.managedPolicy?.limits?.maxRuntimeMode ?? "full-access";
  if (client.access !== "full-access" || maxRuntimeMode !== "full-access") {
    return refusal(403, "full_access_required");
  }
  const settings = yield* Effect.option(serverSettings.getSettings);
  if (settings._tag === "None") return refusal(500, "settings_read_failed");
  if (!settings.value.enableAgentBrowserAccess) return refusal(403, "agent_browser_off");
  const sharedChrome = yield* SharedChrome.SharedChrome;
  if (!sharedChrome.isAvailable()) return refusal(403, "no_my_chrome");
  const instance = params.get("instance");
  if (!instance) return refusal(400, "invalid_request");
  const { socket } = NodeHttpServerRequest.toIncomingMessage(
    yield* HttpServerRequest.HttpServerRequest,
  );
  // The same ends all that the link has open here, also a file on its way or a request that is
  // still arriving.
  yield* Effect.raceFirst(
    admitted.revoked,
    // Subscribes before it reads, so no change falls in between.
    serverSettings.subscribeChanges.pipe(
      Effect.map((changes) =>
        Stream.concat(Stream.fromEffect(serverSettings.getSettings), changes),
      ),
      Stream.unwrap,
      Stream.filter((current) => !current.enableAgentBrowserAccess),
      Stream.runHead,
      Effect.ignore,
    ),
  ).pipe(Effect.andThen(Effect.sync(() => socket.destroy())), Effect.forkScoped);
  const manager = yield* PreviewManager.PreviewManager;
  const browser = yield* ServerBrowser.ServerBrowser;
  // No other link, and no earlier process of the linking server, reaches these tabs.
  const prefix = `${THREAD_PREFIX}${client.sessionId}:${instance}:`;
  const own = (threadId: string) => ThreadId.make(`${prefix}${threadId}`);
  const tabParams = new URLSearchParams(params);
  tabParams.set("threadId", own(params.get("threadId") ?? ""));
  return {
    client,
    manager,
    browser,
    own,
    isOwn: (threadId: string) => threadId.startsWith(prefix),
    /** The query as `/api/preview-stream` takes it. */
    tabParams,
    tabs: manager.listAll.pipe(
      Effect.map((list): PreviewListResult => ({
        ...list,
        sessions: list.sessions
          .filter((session) => session.threadId.startsWith(prefix))
          .map((session) => ({ ...session, threadId: session.threadId.slice(prefix.length) })),
      })),
    ),
  };
});

const events = Effect.gen(function* () {
  const admitted = yield* admitBrowser;
  if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
  const { client, isOwn, manager, tabs } = admitted;
  const lists = manager.subscribeEvents.pipe(
    Effect.map((subscription) =>
      Stream.succeed(undefined).pipe(
        Stream.concat(
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((event) => isOwn(event.threadId)),
            // Each list is whole, so a slow reader needs only the latest.
            Stream.buffer({ capacity: 1, strategy: "sliding" }),
          ),
        ),
        Stream.mapEffect(() => tabs),
      ),
    ),
    Stream.unwrap,
  );
  return withLinkExpiry(eventStreamResponse(lists, encodeList), client.linkExpiresAt);
});

const runOperation = Effect.gen(function* () {
  const admitted = yield* admitBrowser;
  if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
  const body = yield* HttpServerRequest.schemaBodyJson(PeerLinkBrowserRequest).pipe(Effect.option);
  if (body._tag === "None") return refusal(400, "invalid_request");
  const { files, ...request } = body.value;
  const outcome = yield* admitted.browser.operate({
    ...request,
    threadId: admitted.own(request.threadId),
    // The other browsers here are not shared.
    ...(request.operation === "open"
      ? {
          input: {
            ...(request.input as PreviewAutomationOpenInput),
            profileId: MY_CHROME_BROWSER_PROFILE.id,
          },
        }
      : {}),
    // Never left out: an upload's paths name files of the linking environment, not of this one.
    files: (files ?? []).map(({ data, ...file }) => ({ ...file, buffer: Buffer.from(data) })),
  });
  return HttpServerResponse.jsonUnsafe(
    { ...outcome, tabs: yield* admitted.tabs },
    { headers: NO_STORE },
  );
});

const openTab = Effect.gen(function* () {
  const admitted = yield* admitBrowser;
  if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
  const opened = yield* HttpServerRequest.schemaBodyJson(PreviewOpenInput).pipe(
    Effect.flatMap((input) =>
      admitted.manager.open({
        ...input,
        threadId: admitted.own(input.threadId),
        runtime: "server",
        profileId: MY_CHROME_BROWSER_PROFILE.id,
      }),
    ),
    Effect.option,
  );
  if (opened._tag === "None") return refusal(400, "invalid_request");
  return HttpServerResponse.jsonUnsafe(
    { tabId: opened.value.tabId, tabs: yield* admitted.tabs },
    { headers: NO_STORE },
  );
});

const changeTab = Effect.gen(function* () {
  const admitted = yield* admitBrowser;
  if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
  const { manager, own } = admitted;
  const body = yield* HttpServerRequest.schemaBodyJson(PeerLinkBrowserTabChange).pipe(
    Effect.option,
  );
  if (body._tag === "None") return refusal(400, "invalid_request");
  const { close, viewport, ...change } = body.value;
  const threadId = own(change.threadId);
  const { tabId } = change;
  yield* Effect.gen(function* () {
    if (close) return yield* manager.close({ threadId, tabId });
    if (viewport) yield* manager.resize({ threadId, tabId, viewport });
    yield* manager.adjust({ ...change, threadId });
  }).pipe(
    // The tab closed here meanwhile, which `events` says.
    Effect.catchTags({ PreviewSessionLookupError: () => Effect.void }),
  );
  return HttpServerResponse.empty({ status: 204 });
});

const viewer = Effect.gen(function* () {
  const admitted = yield* admitBrowser;
  if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
  const { browser, tabParams } = admitted;
  const canOperate = tabParams.get("interactive") !== "false";
  return yield* ServerBrowserStream.serveViewer(browser, tabParams, canOperate);
});

const download = Effect.gen(function* () {
  const admitted = yield* admitBrowser;
  return HttpServerResponse.isHttpServerResponse(admitted)
    ? admitted
    : yield* ServerBrowserStream.serveDownload(admitted.browser, admitted.tabParams);
});

const upload = Effect.gen(function* () {
  const admitted = yield* admitBrowser;
  return HttpServerResponse.isHttpServerResponse(admitted)
    ? admitted
    : yield* ServerBrowserStream.receiveUpload(admitted.browser, admitted.tabParams);
});

/** What an environment serves of its My Chrome to the environments linked to it with full access. */
export const layer = HttpRouter.use((router) =>
  Effect.gen(function* () {
    // The server gives these to its routes as it builds them. A request does not bring them.
    const services = Context.pick(
      PreviewManager.PreviewManager,
      ServerBrowser.ServerBrowser,
      SharedChrome.SharedChrome,
    )(
      // All of it would replace the request's own scope with the server's.
      yield* Effect.context<
        PreviewManager.PreviewManager | ServerBrowser.ServerBrowser | SharedChrome.SharedChrome
      >(),
    );
    const serve = <E, R>(
      method: "GET" | "POST",
      route: string,
      handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
    ) =>
      router.add(
        method,
        `${PEER_LINK_BROWSER_ROUTE}/${route}`,
        Effect.provideContext(handler, services),
      );
    yield* serve("GET", "events", events);
    yield* serve("POST", "request", runOperation);
    yield* serve("POST", "open", openTab);
    yield* serve("POST", "tab", changeTab);
    yield* serve("GET", "ws", viewer);
    yield* serve("GET", "download", download);
    yield* serve("POST", "upload", upload);
  }),
);

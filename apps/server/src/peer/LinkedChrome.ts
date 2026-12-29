import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { linkOriginIsFenced } from "@t3tools/contracts/orchestrationV2";
import {
  PEER_LINK_BROWSER_ROUTE,
  type PeerLink,
  PeerLinkBrowserOpened,
  PeerLinkBrowserRequest,
  PeerLinkBrowserResponse,
  type PeerLinkBrowserTabChange,
} from "@t3tools/contracts/peerLink";
import {
  PreviewLinkedChromeError,
  PreviewListResult,
  type PreviewOpenInput,
  type PreviewSessionSnapshot,
} from "@t3tools/contracts/preview";
import type {
  PreviewAutomationRequest,
  PreviewAutomationStatus,
  PreviewAutomationUploadInput,
} from "@t3tools/contracts/previewAutomation";
import type { SharedChromeStatus } from "@t3tools/contracts/sharedChrome";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Sse from "effect/encoding/Sse";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Mime from "effect/http/Mime";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { outsideLinkMessage } from "../mcp/linkOrigin.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PreviewManager from "../preview/Manager.ts";
import {
  DOWNLOAD_LIMIT,
  DOWNLOAD_MAX_BYTES,
  ServerBrowserOperationError,
  STATUS_OPERATIONS,
} from "../preview/ServerBrowserPage.ts";
import * as SharedChrome from "../preview/SharedChrome.ts";
import * as PeerLinks from "./PeerLinks.ts";

/** The linked environment sends a heartbeat every 20 seconds. */
const SILENT_STREAM_TIMEOUT = Duration.seconds(75);
const SEARCH_INTERVAL_MS = 60_000;
const STATUS_SEARCH_WAIT = Duration.seconds(3);
const RECONNECT_INTERVAL = Duration.seconds(15);
/** Starting Chrome and loading the first page both fit; the broker allows for a browser install. */
const OPERATION_TIMEOUT_MS = 120_000;
const ANSWER_GRACE_MS = 500;
const TAB_CHANGE_TIMEOUT_MS = 10_000;
const DOWNLOAD_WAIT_MS = 8_000;
/** Playwright's own limit for files it is not given as paths. */
const UPLOAD_MAX_BYTES = 50 * 1024 * 1024;

/** An open line to the My Chrome of a linked environment. */
export interface LinkedChromeConnection {
  readonly label: string;
  /** Where that environment serves `route` for this server's tabs. */
  readonly address: (route: string, params?: URLSearchParams) => string;
  readonly headers: Readonly<Record<string, string>>;
  /**
   * Completes once that environment stops answering, or stops sharing My Chrome. What it still
   * answers then says nothing about the next connection.
   */
  readonly ended: Deferred.Deferred<void>;
}

/** An attempt to connect, and the connection it becomes. */
interface Line {
  readonly ready: Deferred.Deferred<LinkedChromeConnection, ServerBrowserOperationError>;
  readonly ended: LinkedChromeConnection["ended"];
}

/**
 * The My Chrome of an environment this one links to with full access, for a server that has none
 * itself. That environment owns the tabs. This one lists them in its own threads and passes on what
 * its agents and users do. It hears of changes as whole lists, so the two cannot drift apart.
 */
export class LinkedChrome extends Context.Service<
  LinkedChrome,
  {
    /** Whether agents here can open My Chrome over a link. */
    readonly isOffered: () => boolean;
    /**
     * Checks that the link still allows it, and looks for another one if not. A linked machine that
     * is off takes long to give up on, so only an agent that names My Chrome should `wait` for it.
     */
    readonly locate: (options: { readonly wait: boolean }) => Effect.Effect<void>;
    readonly tabs: (threadId: string) => ReadonlyArray<PreviewSessionSnapshot>;
    /** Opens a tab for the user, such as one they closed. */
    readonly open: (
      input: PreviewOpenInput,
    ) => Effect.Effect<PreviewSessionSnapshot, PreviewLinkedChromeError>;
    /** Runs an agent's operation. */
    readonly operate: (
      request: PreviewAutomationRequest,
    ) => Effect.Effect<unknown, ServerBrowserOperationError>;
    /**
     * Refuses work that another environment's link started here with less than full access. Its
     * agents reach no My Chrome: not the one of this server, nor one over this server's own links.
     */
    readonly refuseFencedWork: (
      threadId: ThreadId,
    ) => Effect.Effect<void, ServerBrowserOperationError>;
    readonly connect: Effect.Effect<LinkedChromeConnection, ServerBrowserOperationError>;
    /** What Settings shows of My Chrome here, or of the linked environment it runs on. */
    readonly status: Effect.Effect<SharedChromeStatus>;
  }
>()("t3/peer/LinkedChrome") {}

interface TabDownloads {
  /** Ends with the tab: stops what is still being copied, and deletes the copies. */
  readonly scope: Scope.Closeable;
  readonly dir: string;
  /** By their path on the linked environment. */
  readonly files: Map<string, DownloadCopy>;
}

interface DownloadCopy {
  readonly path: string;
  complete: boolean;
}

const encodeRequest = Schema.encodeEffect(PeerLinkBrowserRequest);
const decodeResponse = Schema.decodeUnknownEffect(PeerLinkBrowserResponse);
const decodeOpened = Schema.decodeUnknownEffect(PeerLinkBrowserOpened);
const decodeList = Schema.decodeUnknownOption(Schema.fromJsonString(PreviewListResult));
const decodeRefusal = Schema.decodeUnknownEffect(Schema.Struct({ error: Schema.String }));
const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);

const failure = (message: string, cause?: unknown) =>
  new ServerBrowserOperationError({
    tag: "PreviewAutomationExecutionError",
    message,
    ...(cause === undefined ? {} : { cause }),
  });

const NO_OTHER_BROWSER = "My Chrome runs there, and no other browser has its sign-ins.";

const unanswered = (label: string, cause?: unknown) =>
  failure(`${label} did not answer. ${NO_OTHER_BROWSER}`, cause);

/** The same, once an operation is on its way: an agent must not order something twice. */
const unfinished = (label: string, cause?: unknown) =>
  failure(
    `${label} did not answer, and may still have done this. Look at the page before you repeat it. ${NO_OTHER_BROWSER}`,
    cause,
  );

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const httpClient = yield* HttpClient.HttpClient;
  const links = yield* PeerLinks.PeerLinks;
  const manager = yield* PreviewManager.PreviewManager;
  const sharedChrome = yield* SharedChrome.SharedChrome;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const scope = yield* Effect.scope;
  const fileServices = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const browserDir = path.join(config.stateDir, "server-browser");
  // Agents take a My Chrome that `preview_status` does not list as one that does not exist, and may
  // try another browser. So it stays listed when this server starts while that environment is off.
  const savedHostPath = path.join(browserDir, "my-chrome-environment");
  // Tabs of an earlier process of this server are nobody's here.
  const { serverEpoch: instance } = yield* manager.listAll;

  let host: PeerLink | null = null;
  let searchedAt = Number.NEGATIVE_INFINITY;
  /** One at a time; null once it ends. */
  let line: Line | null = null;
  let applied: PreviewListResult | null = null;
  let tabs = new Map<string, PreviewSessionSnapshot>();
  /** Closed here, but not yet in what the linked environment lists. */
  const closing = new Map<string, PreviewSessionSnapshot>();
  const downloads = new Map<string, TabDownloads>();

  const usableLink = Effect.fnUntraced(function* (environmentId: EnvironmentId) {
    const link = yield* links.get(environmentId);
    const now = yield* DateTime.now;
    return Option.filter(
      link,
      ({ access, expiresAt }) => access === "full-access" && DateTime.isGreaterThan(expiresAt, now),
    );
  });

  const setTabs = (next: typeof tabs) => {
    const gone = [...tabs.keys()].filter((tabId) => !next.has(tabId));
    tabs = next;
    return Effect.forEach(
      gone,
      (tabId) => {
        const saved = downloads.get(tabId);
        downloads.delete(tabId);
        return saved === undefined ? Effect.void : Scope.close(saved.scope, Exit.void);
      },
      { discard: true },
    );
  };
  const showTabs = manager.mirror(() => [...tabs.values()]);

  /** My Chrome no longer serves this server, so its tabs are gone here. They stay open there. */
  const lose = Effect.fnUntraced(function* (message: string) {
    const reason = failure(`${message} No other browser has its sign-ins.`);
    const lost = line;
    line = null;
    if (lost !== null) {
      yield* Deferred.fail(lost.ready, reason);
      yield* Deferred.succeed(lost.ended, undefined);
    }
    closing.clear();
    yield* setTabs(new Map());
    yield* showTabs;
    return yield* reason;
  }, Effect.uninterruptible);

  /** The linked environment may not have heard of it, and would go on answering. */
  const endRemovedLink: Effect.Effect<void> = Effect.gen(function* () {
    const known = host;
    if (known === null) return;
    const stored = yield* usableLink(known.environmentId).pipe(Effect.option);
    if (host !== known) return yield* endRemovedLink;
    if (Option.isNone(stored)) return;
    const link = Option.getOrNull(stored.value);
    // Linking again makes another link, with tabs of its own.
    if (link !== null && DateTime.Equivalence(link.linkedAt, known.linkedAt)) return;
    host = link;
    yield* lose(`The link to ${known.label}, where My Chrome runs, ended.`).pipe(Effect.ignore);
  });

  const search = Effect.gen(function* () {
    const usable = yield* Effect.forEach(yield* links.names, ({ environmentId }) =>
      usableLink(environmentId),
    );
    const candidates = usable.flatMap(Option.toArray);
    // Not counted as a search, so the first link is found as soon as an agent looks.
    if (candidates.length === 0) return;
    searchedAt = yield* Clock.currentTimeMillis;
    const found = yield* Effect.forEach(
      candidates,
      ({ environmentId }) =>
        links.resolve(environmentId).pipe(
          Effect.map((peer) => (peer.capabilities.linkMyChrome === true ? peer.link : undefined)),
          Effect.orElseSucceed(() => undefined),
        ),
      { concurrency: "unbounded" },
    );
    const link = found.find((candidate) => candidate !== undefined);
    if (link === undefined || host !== null) return;
    host = link;
    yield* writeFileStringAtomically({
      filePath: savedHostPath,
      contents: link.environmentId,
    }).pipe(Effect.provideContext(fileServices));
  }).pipe(
    Effect.catch((cause) => Effect.logWarning("Could not look for a linked My Chrome", { cause })),
  );

  const locate: LinkedChrome["Service"]["locate"] = Effect.fn("LinkedChrome.locate")(function* ({
    wait,
  }) {
    if (sharedChrome.isAvailable() || links.disabled !== undefined) return;
    yield* endRemovedLink;
    if (host !== null) return;
    if (wait) return yield* search;
    if ((yield* Clock.currentTimeMillis) - searchedAt < SEARCH_INTERVAL_MS) return;
    const searching = yield* search.pipe(Effect.forkIn(scope));
    yield* Fiber.join(searching).pipe(Effect.timeoutOption(STATUS_SEARCH_WAIT));
  });

  /** The response, or why there is none. It stays open until the scope closes. */
  const send = Effect.fnUntraced(function* (
    to: LinkedChromeConnection,
    request: HttpClientRequest.HttpClientRequest,
  ) {
    const response = yield* HttpClient.withScope(httpClient).execute(
      request.pipe(HttpClientRequest.setHeaders(to.headers)),
    );
    if (response.status === 401 || response.status === 403) {
      const reason = yield* response.json.pipe(
        Effect.flatMap(decodeRefusal),
        Effect.map(({ error }) => error),
        Effect.orElseSucceed(() => ""),
      );
      if (Deferred.isDoneUnsafe(to.ended)) return yield* unanswered(to.label);
      // Agents and users both read these. It stays listed, so that agents who need it hear them.
      if (reason === "agent_browser_off") {
        return yield* lose(
          `Agent browser access is off on ${to.label}, where My Chrome runs. It can be turned on there, in Settings → Browser.`,
        );
      }
      const message = `${to.label} no longer shares My Chrome over this link. It needs a new link with full access.`;
      const refused = host;
      // Ends it first: by the time this is recorded, there may be another connection.
      return yield* lose(message).pipe(
        Effect.ensuring(
          refused === null
            ? Effect.void
            : links.recordOutcome(refused.environmentId, { error: message }),
        ),
      );
    }
    // Also a proxy's answer when that environment's own did not arrive, whatever it did by then.
    if (response.status >= 500) return yield* HttpClientResponse.filterStatusOk(response);
    if (response.status >= 300) {
      return yield* failure(
        `${to.label} answered with an error (HTTP ${response.status}). ${NO_OTHER_BROWSER}`,
      );
    }
    return response;
  });

  const post = (to: LinkedChromeConnection, route: string, body: unknown) =>
    send(
      to,
      HttpClientRequest.post(to.address(route)).pipe(HttpClientRequest.bodyJsonUnsafe(body)),
    );

  const ask = <A>(
    to: LinkedChromeConnection,
    route: string,
    body: unknown,
    decode: (answer: unknown) => Effect.Effect<A, Schema.SchemaError>,
    lost = unanswered,
  ) =>
    post(to, route, body).pipe(
      Effect.flatMap((response) => response.json),
      Effect.flatMap(decode),
      Effect.scoped,
      Effect.mapError((cause) =>
        cause._tag === "ServerBrowserOperationError" ? cause : lost(to.label, cause),
      ),
    );

  const apply = Effect.fnUntraced(function* (
    from: LinkedChromeConnection,
    list: PreviewListResult,
  ) {
    if (Deferred.isDoneUnsafe(from.ended)) return;
    if (list.serverEpoch === applied?.serverEpoch && list.revision <= applied.revision) return;
    applied = list;
    const listed = new Map(list.sessions.map((session) => [session.tabId as string, session]));
    for (const tabId of closing.keys()) if (!listed.delete(tabId)) closing.delete(tabId);
    yield* setTabs(listed);
    yield* showTabs;
  });

  /** Follows the linked environment's tabs until it stops answering. */
  const follow = Effect.fn("LinkedChrome.follow")(function* ({ ready, ended }: Line) {
    if (host === null) return yield* lose("My Chrome is not available over a link.");
    const { environmentId, label } = host;
    const resolved = yield* Effect.result(links.resolve(environmentId));
    if (Deferred.isDoneUnsafe(ended)) return yield* unanswered(label);
    if (Result.isFailure(resolved)) {
      const cause = resolved.failure;
      if (cause.reason === "unreachable") return yield* unanswered(label, cause);
      if (cause.reason === "storage") return yield* failure(cause.message, cause);
      // The link ended here, and its tabs with it.
      host = null;
      return yield* lose(`My Chrome is not available. ${cause.message}`);
    }
    const { url, token, capabilities, link } = resolved.success;
    if (capabilities.linkMyChrome !== true) {
      host = null;
      return yield* lose(`${label} has no My Chrome to share.`);
    }
    host = link;
    const next: LinkedChromeConnection = {
      label: link.label,
      address: (route, params) =>
        `${url}${PEER_LINK_BROWSER_ROUTE}/${route}?${new URLSearchParams([["instance", instance], ...(params ?? [])])}`,
      headers: { authorization: `Bearer ${token}` },
      ended,
    };
    const response = yield* send(next, HttpClientRequest.get(next.address("events"))).pipe(
      Effect.timeoutOrElse({
        duration: PeerLinks.probeTimeout(url),
        orElse: () => Effect.fail(unanswered(label)),
      }),
      Effect.catchTags({ HttpClientError: (cause) => Effect.fail(unanswered(label, cause)) }),
    );
    yield* links.recordOutcome(environmentId, { error: null });
    const renewed = Option.flatMap(
      Option.fromNullishOr(response.headers[McpInvocationContext.LINK_EXPIRES_AT_HEADER]),
      DateTime.make,
    );
    if (Option.isSome(renewed)) yield* links.recordExpiry(environmentId, renewed.value);
    // Changes made here while it did not answer are not in its list.
    applied = null;
    yield* Deferred.succeed(ready, next);
    yield* response.stream.pipe(
      Stream.timeoutOrElse({ duration: SILENT_STREAM_TIMEOUT, orElse: () => Stream.empty }),
      Stream.decodeText,
      Stream.pipeThroughChannel(Sse.decode()),
      Stream.runForEach((event) =>
        Option.match(decodeList(event.data), {
          onNone: () => Effect.logWarning("Could not read the tabs of a linked My Chrome"),
          onSome: (list) => apply(next, list),
        }),
      ),
      Effect.mapError((cause) => unanswered(label, cause)),
    );
    return yield* unanswered(label);
  }, Effect.scoped);

  const openLine = Effect.suspend(() => {
    if (line !== null) return Effect.succeed(line);
    const opening: Line = { ready: Deferred.makeUnsafe(), ended: Deferred.makeUnsafe() };
    line = opening;
    // In this order one that ends before this starts never follows.
    return Deferred.await(opening.ended).pipe(
      Effect.raceFirst(follow(opening)),
      Effect.onExit((exit) => {
        if (line === opening) line = null;
        // Only `lose` ends it otherwise, and says why.
        const failed = Exit.isFailure(exit)
          ? Deferred.failCause(opening.ready, exit.cause)
          : Effect.void;
        return Effect.andThen(failed, Deferred.succeed(opening.ended, undefined));
      }),
      Effect.ignoreCause({ log: "Debug" }),
      Effect.forkIn(scope),
      Effect.as(opening),
    );
  }).pipe(
    // Others wait for it too, so an interrupted caller must not leave it without a follower.
    Effect.uninterruptible,
  );

  const connect: LinkedChrome["Service"]["connect"] = endRemovedLink.pipe(
    Effect.andThen(openLine),
    Effect.flatMap(({ ready }) => Deferred.await(ready)),
    Effect.withSpan("LinkedChrome.connect"),
  );

  const changeTab = Effect.fn("LinkedChrome.changeTab")(function* (
    change: PeerLinkBrowserTabChange,
  ) {
    yield* endRemovedLink;
    const current = line === null ? Option.none() : yield* Deferred.poll(line.ready);
    if (Option.isNone(current)) return yield* showTabs;
    yield* current.value.pipe(
      Effect.flatMap((connection) => post(connection, "tab", change)),
      Effect.scoped,
      Effect.timeout(TAB_CHANGE_TIMEOUT_MS),
      // What the user sees goes back to how the tab still is.
      Effect.catch(() => showTabs),
    );
  });

  const closeTab = (snapshot: PreviewSessionSnapshot) =>
    changeTab({
      threadId: ThreadId.make(snapshot.threadId),
      tabId: snapshot.tabId,
      close: true,
    });

  const open: LinkedChrome["Service"]["open"] = Effect.fn("LinkedChrome.open")(
    function* (input) {
      yield* locate({ wait: true });
      const current = yield* connect;
      const opened = yield* ask(current, "open", input, decodeOpened).pipe(
        Effect.timeoutOrElse({
          duration: TAB_CHANGE_TIMEOUT_MS,
          orElse: () => Effect.fail(unanswered(current.label)),
        }),
      );
      yield* apply(current, opened.tabs);
      return tabs.get(opened.tabId) ?? (yield* failure("The tab closed as it opened."));
    },
    Effect.mapError(({ message }) => new PreviewLinkedChromeError({ message })),
  );

  /** The files a page gets, which its own machine does not have. */
  const readUploads = Effect.fnUntraced(
    function* ({ paths }: PreviewAutomationUploadInput) {
      let total = 0;
      for (const file of paths) {
        if (!path.isAbsolute(file)) {
          return yield* failure(`Upload paths must be absolute: ${file}`);
        }
        total += Number((yield* fs.stat(file)).size);
      }
      if (total > UPLOAD_MAX_BYTES) {
        return yield* failure("My Chrome on a linked environment takes at most 50 MB of files.");
      }
      return yield* Effect.forEach(paths, (file) =>
        fs.readFile(file).pipe(
          Effect.map((data) => ({
            name: path.basename(file),
            mimeType: Option.getOrElse(Mime.getType(file), () => "application/octet-stream"),
            data,
          })),
        ),
      );
    },
    Effect.catchTags({
      PlatformError: (cause) =>
        Effect.fail(failure(`Could not read a file to upload: ${cause.message}`, cause)),
    }),
  );

  /**
   * Agents here cannot read a path of the linked environment, so each file is copied once. Waits for
   * a copy it starts, and not for one an earlier status started.
   */
  const copyDownload = Effect.fnUntraced(
    function* (
      from: LinkedChromeConnection,
      { threadId, tabId }: { readonly threadId: string; readonly tabId: string },
      download: NonNullable<PreviewAutomationStatus["downloads"]>[number],
    ) {
      const [folder, name] = yield* Effect.all([random.uuidV4(), random.uuidV4()]).pipe(
        Effect.orDie,
      );
      // Nothing would delete the copies of a tab that closed meanwhile.
      if (!tabs.has(tabId)) return;
      let saved = downloads.get(tabId);
      if (saved === undefined) {
        const dir = path.join(browserDir, "downloads", folder);
        saved = { scope: Scope.forkUnsafe(scope), dir, files: new Map() };
        downloads.set(tabId, saved);
        yield* Scope.addFinalizer(
          saved.scope,
          fs.remove(dir, { recursive: true, force: true }).pipe(Effect.ignore),
        );
      }
      const { dir, files } = saved;
      if (files.has(download.path)) return;
      // Clients and asset previews pick a viewer from the path's extension.
      const extension = path.extname(download.fileName).toLowerCase();
      const copy = {
        path: path.join(dir, `${name}${/^\.[a-z0-9]{1,10}$/.test(extension) ? extension : ""}`),
        complete: false,
      };
      files.set(download.path, copy);
      const copying = yield* Effect.gen(function* () {
        yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 });
        const params = new URLSearchParams({ threadId, tabId, id: download.path });
        const response = yield* send(from, HttpClientRequest.get(from.address("download", params)));
        yield* response.stream.pipe(Stream.run(fs.sink(copy.path, { mode: 0o600 })));
        copy.complete = true;
      }).pipe(
        Effect.scoped,
        Effect.catch((cause) => {
          // The next status tries again.
          files.delete(download.path);
          return fs
            .remove(copy.path, { force: true })
            .pipe(
              Effect.ignore,
              Effect.andThen(
                Effect.logWarning("Could not copy a download from a linked My Chrome", { cause }),
              ),
            );
        }),
        Effect.forkIn(saved.scope),
      );
      yield* Effect.interruptible(Fiber.await(copying));
    },
    // A caller that stops waiting must not leave a copy listed that never starts.
    Effect.uninterruptible,
  );

  const withLocalDownloads = Effect.fnUntraced(function* (
    from: LinkedChromeConnection,
    threadId: string,
    result: unknown,
    waitMs: number,
  ) {
    const { tabId, downloads: listed = [] } = (result ?? {}) as Partial<PreviewAutomationStatus>;
    if (!tabId || listed.length === 0) return result;
    const remote = listed.filter(({ sizeBytes }) => sizeBytes <= DOWNLOAD_MAX_BYTES);
    yield* Effect.forEach(remote, (download) => copyDownload(from, { threadId, tabId }, download), {
      concurrency: "unbounded",
      discard: true,
    }).pipe(Effect.timeoutOption(waitMs));
    const files = downloads.get(tabId)?.files ?? new Map<string, DownloadCopy>();
    for (const [source, copy] of files) {
      if (files.size <= DOWNLOAD_LIMIT) break;
      if (!copy.complete || remote.some((download) => download.path === source)) continue;
      files.delete(source);
      yield* fs.remove(copy.path, { force: true }).pipe(Effect.ignore);
    }
    return {
      ...(result as PreviewAutomationStatus),
      // One still on its way is listed by a later status, as one still downloading is.
      downloads: remote.flatMap((download) => {
        const copy = files.get(download.path);
        return copy?.complete ? [{ ...download, path: copy.path }] : [];
      }),
    };
  });

  const refuseFencedWork: LinkedChrome["Service"]["refuseFencedWork"] = Effect.fnUntraced(
    function* (threadId) {
      const { linkOrigin: origin } = yield* threads.getThreadShell(threadId).pipe(
        Effect.flatMap(Effect.fromNullishOr),
        Effect.mapError((cause) => failure("Could not read this thread.", cause)),
      );
      if (origin === undefined || !linkOriginIsFenced(origin)) return;
      return yield* failure(
        outsideLinkMessage(
          origin,
          "it cannot use My Chrome, nor another tab while My Chrome is open in its thread.",
        ),
      );
    },
  );

  const operate: LinkedChrome["Service"]["operate"] = Effect.fn("LinkedChrome.operate")(
    function* (request) {
      const startedAt = yield* Clock.currentTimeMillis;
      yield* refuseFencedWork(request.threadId);
      const timeLeft = Effect.map(
        Clock.currentTimeMillis,
        (now) => Math.min(request.timeoutMs, OPERATION_TIMEOUT_MS) - (now - startedAt),
      );
      const files =
        request.operation === "upload"
          ? { files: yield* readUploads(request.input as PreviewAutomationUploadInput) }
          : {};
      const current = yield* connect;
      const timeoutMs = yield* timeLeft;
      // The agent has heard by now that this took too long, and does not expect it to happen.
      if (timeoutMs <= 0) return yield* unanswered(current.label);
      const body = yield* encodeRequest({
        ...request,
        ...files,
        // Leaves time for the answer to arrive, which says why a click timed out.
        timeoutMs: Math.ceil(timeoutMs * 0.9),
      }).pipe(Effect.orDie);
      const answer = yield* ask(current, "request", body, decodeResponse, unfinished).pipe(
        Effect.timeoutOrElse({
          duration: timeoutMs + ANSWER_GRACE_MS,
          orElse: () => Effect.fail(unfinished(current.label)),
        }),
      );
      yield* apply(current, answer.tabs);
      if (answer.ok) {
        if (!STATUS_OPERATIONS.has(request.operation)) return answer.result;
        const waitMs = Math.max(0, Math.min(DOWNLOAD_WAIT_MS, yield* timeLeft));
        return yield* withLocalDownloads(current, request.threadId, answer.result, waitMs);
      }
      const {
        _tag: tag,
        message,
        detail,
      } = answer.error ?? {
        _tag: "PreviewAutomationExecutionError",
        message: "The operation failed.",
      };
      return yield* new ServerBrowserOperationError({
        tag,
        // An agent here cannot tell which machine a message about Chrome or Settings means.
        message: request.operation === "open" ? `On ${current.label}: ${message}` : message,
        detail,
      });
    },
  );

  yield* manager.registerBeforeClose((snapshots) =>
    Effect.gen(function* () {
      const closed = snapshots.filter(({ tabId }) => tabs.has(tabId));
      if (closed.length === 0) return;
      for (const snapshot of closed) closing.set(snapshot.tabId, snapshot);
      yield* setTabs(new Map([...tabs].filter(([tabId]) => !closing.has(tabId))));
      yield* Effect.forEach(closed, closeTab, { concurrency: "unbounded", discard: true }).pipe(
        Effect.forkIn(scope),
      );
    }),
  );
  // Only what a user changes here arrives as `resized`; a mirrored change does not.
  yield* Stream.fromSubscription(yield* manager.subscribeEvents).pipe(
    Stream.runForEach((event) => {
      if (event.type !== "resized" || !tabs.has(event.tabId)) return Effect.void;
      const { viewport, colorScheme, zoomFactor } = event.snapshot;
      return changeTab({
        threadId: ThreadId.make(event.threadId),
        tabId: event.tabId,
        viewport,
        colorScheme,
        zoomFactor,
        ...event.request,
      });
    }),
    Effect.forkScoped,
  );
  yield* links.onEnded.pipe(
    Stream.runForEach(() => endRemovedLink),
    Effect.forkScoped,
  );
  // Agents and viewers connect when they need to. This keeps tabs nobody is using up to date, and
  // closes the ones that did not close when the user asked. A link also ends when it expires, and
  // when the CLI removes it.
  yield* Effect.gen(function* () {
    yield* endRemovedLink;
    if (tabs.size + closing.size === 0) return;
    yield* connect;
    yield* Effect.forEach(closing.values(), closeTab, { discard: true });
  }).pipe(Effect.ignore, Effect.repeat(Schedule.spaced(RECONNECT_INTERVAL)), Effect.forkScoped);

  const savedHost = yield* fs
    .readFileString(savedHostPath)
    .pipe(Effect.option, Effect.map(Option.flatMap(decodeEnvironmentId)));
  if (Option.isSome(savedHost) && links.disabled === undefined) {
    host = yield* usableLink(savedHost.value).pipe(
      Effect.map(Option.getOrNull),
      Effect.orElseSucceed(() => null),
    );
  }
  yield* locate({ wait: false }).pipe(Effect.forkScoped);

  return LinkedChrome.of({
    isOffered: () => host !== null,
    locate,
    tabs: (threadId) => [...tabs.values()].filter((tab) => tab.threadId === threadId),
    open,
    operate,
    refuseFencedWork,
    connect,
    status: locate({ wait: false }).pipe(
      Effect.andThen(sharedChrome.status),
      Effect.map((status) =>
        status.chromeAvailable ? status : { ...status, linkedEnvironment: host?.label },
      ),
    ),
  });
});

export const layer = Layer.effect(LinkedChrome, make);

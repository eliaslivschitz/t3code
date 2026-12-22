// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-date -- Manages a local Chrome process and Playwright CDP connection outside Effect timers.
import {
  normalizeSharedChromeOrigin,
  SHARED_CHROME_APPROVED_ORIGINS_MAX,
  SHARED_CHROME_PROFILE_NAME,
  SharedChromeError,
  type SharedChromeConnectionState,
  type SharedChromeErrorReason,
  type SharedChromeStatus,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { constVoid } from "effect/Function";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import type { BrowserContext, Page } from "playwright-core";

import * as ServerConfig from "../config.ts";

const requirePlaywright = NodeModule.createRequire(import.meta.url);
const loadPlaywright = () =>
  requirePlaywright("playwright-core") as typeof import("playwright-core");

const DEVTOOLS_PORT_TIMEOUT_MS = 30_000;
const DEVTOOLS_POLL_INTERVAL_MS = 100;
const CDP_CONNECT_TIMEOUT_MS = 15_000;
const APPROVED_ORIGINS_FILE_NAME = "approved-origins.json";

const ApprovedOriginsJson = Schema.fromJsonString(Schema.Array(Schema.String));
const decodeApprovedOrigins = Schema.decodeUnknownSync(ApprovedOriginsJson);
const encodeApprovedOrigins = Schema.encodeSync(ApprovedOriginsJson);

export interface SharedChromeCookie {
  readonly name: string;
  readonly value: string;
  readonly domain: string;
  readonly path: string;
  readonly expires: number;
  readonly httpOnly: boolean;
  readonly secure: boolean;
  readonly sameSite: string;
}

export interface SharedChromeAgentPage {
  readonly page: Page;
  readonly context: BrowserContext;
  readonly close: () => Promise<void>;
}

export interface SharedChromeBrowserLike {
  contexts: () => ReadonlyArray<BrowserContext>;
  newBrowserCDPSession: () => Promise<{
    readonly send: (
      method: "Storage.getCookies",
      params?: { readonly urls?: ReadonlyArray<string> },
    ) => Promise<{
      readonly cookies?: ReadonlyArray<{
        readonly name: string;
        readonly value: string;
        readonly domain: string;
        readonly path?: string;
        readonly expires?: number;
        readonly httpOnly?: boolean;
        readonly secure?: boolean;
        readonly sameSite?: string;
      }>;
    }>;
    readonly detach: () => Promise<void>;
  }>;
  close: () => Promise<void>;
  on: (event: "disconnected", listener: () => void) => unknown;
}

export interface SharedChromeRuntime {
  readonly findExecutable: (platform: NodeJS.Platform) => string | null;
  readonly spawnChrome: (executable: string, profileDir: string) => void;
  readonly readDevToolsEndpoint: (profileDir: string) => Promise<string | null>;
  readonly connectOverCDP: (wsEndpoint: string) => Promise<SharedChromeBrowserLike>;
}

export const findMyChromeExecutable = (platform: NodeJS.Platform, env: NodeJS.ProcessEnv) => {
  if (platform !== "win32") return null;
  const roots = [
    env.ProgramFiles ?? "C:\\Program Files",
    env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
    ...(env.LOCALAPPDATA ? [env.LOCALAPPDATA] : []),
  ];
  return (
    roots
      .map((root) => NodePath.join(root, "Google", "Chrome", "Application", "chrome.exe"))
      .find((candidate) => NodeFS.existsSync(candidate)) ?? null
  );
};

const defaultReadDevToolsEndpoint = async (profileDir: string) => {
  const portFile = NodePath.join(profileDir, "DevToolsActivePort");
  try {
    const content = await NodeFSP.readFile(portFile, "utf8");
    const [portRaw, wsPathRaw] = content.trim().split(/\r?\n/);
    const port = Number(portRaw);
    const wsPath = wsPathRaw?.trim();
    if (!Number.isInteger(port) || port <= 0 || port >= 65536 || !wsPath?.startsWith("/")) {
      return null;
    }
    return `ws://127.0.0.1:${port}${wsPath}`;
  } catch {
    return null;
  }
};

const defaultSpawnChrome = (executable: string, profileDir: string) => {
  const child = NodeChildProcess.spawn(
    executable,
    [
      "--remote-debugging-port=0",
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      // Port 0 makes Chrome report navigator.webdriver, and sites then refuse the user's sign-in.
      "--disable-blink-features=AutomationControlled",
      "about:blank",
    ],
    // Windows ends a child that is not detached with the server, closing the user's window.
    { stdio: "ignore", detached: true },
  );
  // An unhandled spawn error would crash the server; connect already reports the missing endpoint.
  child.on("error", constVoid);
  child.unref();
};

const defaultRuntime: SharedChromeRuntime = {
  findExecutable: (platform) => findMyChromeExecutable(platform, process.env),
  spawnChrome: defaultSpawnChrome,
  readDevToolsEndpoint: defaultReadDevToolsEndpoint,
  connectOverCDP: async (wsEndpoint) => {
    const { chromium } = loadPlaywright();
    return (await chromium.connectOverCDP(wsEndpoint, {
      timeout: CDP_CONNECT_TIMEOUT_MS,
      // The defaults apply to every tab: they move the user's own downloads to a temp folder.
      noDefaults: true,
    })) as unknown as SharedChromeBrowserLike;
  },
};

export const SharedChromeRuntimeProvider = Context.Reference<SharedChromeRuntime>(
  "t3/preview/SharedChrome/RuntimeProvider",
  { defaultValue: () => defaultRuntime },
);

const cookieMatchesOrigin = (cookie: SharedChromeCookie, target: URL, nowMs: number) => {
  const domain = cookie.domain.toLowerCase();
  const host = target.hostname.toLowerCase();
  const domainMatch = domain.startsWith(".")
    ? host === domain.slice(1) || host.endsWith(domain)
    : host === domain;
  if (!domainMatch) return false;
  if (cookie.secure && target.protocol !== "https:") return false;
  if (Number.isFinite(cookie.expires) && cookie.expires > 0 && cookie.expires * 1000 <= nowMs) {
    return false;
  }
  return true;
};

const loadApprovedOrigins = async (filePath: string): Promise<Set<string>> => {
  try {
    const raw = await NodeFSP.readFile(filePath, "utf8");
    const parsed = decodeApprovedOrigins(raw);
    const out = new Set<string>();
    for (const entry of parsed) {
      const normalized = normalizeSharedChromeOrigin(entry);
      if (normalized) out.add(normalized);
      if (out.size >= SHARED_CHROME_APPROVED_ORIGINS_MAX) break;
    }
    return out;
  } catch {
    return new Set();
  }
};

export class SharedChrome extends Context.Service<
  SharedChrome,
  {
    readonly status: Effect.Effect<SharedChromeStatus>;
    readonly connect: Effect.Effect<SharedChromeStatus, SharedChromeError>;
    /** Kill-switch: disconnects CDP without closing the user's Chrome window or tabs. */
    readonly disconnect: Effect.Effect<SharedChromeStatus>;
    /** Whether this host has a Chrome that T3 can manage. */
    readonly isAvailable: () => boolean;
    readonly onDisconnected: Stream.Stream<void>;
    /** Opens a tab, connecting first unless the user disconnected. */
    readonly openAgentPage: Effect.Effect<SharedChromeAgentPage, SharedChromeError>;
    readonly approveOrigin: (
      origin: string,
    ) => Effect.Effect<SharedChromeStatus, SharedChromeError>;
    readonly revokeOrigin: (origin: string) => Effect.Effect<SharedChromeStatus, SharedChromeError>;
    /** In-memory only: never logged, never persisted, restricted to user-approved origins. */
    readonly cookiesForOrigin: (
      origin: string,
    ) => Effect.Effect<ReadonlyArray<SharedChromeCookie>, SharedChromeError>;
  }
>()("t3/preview/SharedChrome") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const runtime = yield* SharedChromeRuntimeProvider;
  const baseDir = NodePath.join(config.stateDir, SHARED_CHROME_PROFILE_NAME);
  const profileDir = NodePath.join(baseDir, "profile");
  const originsFile = NodePath.join(baseDir, APPROVED_ORIGINS_FILE_NAME);
  const lock = yield* Semaphore.make(1);
  const disconnectedEvents = yield* PubSub.unbounded<void>();
  const runFork = Effect.runForkWith(yield* Effect.context<never>());

  let state: SharedChromeConnectionState = "disconnected";
  let lastError: SharedChromeErrorReason | undefined;
  let manuallyDisconnected = false;
  let browser: SharedChromeBrowserLike | null = null;
  let generation = 0;
  const agentPages = new Set<Page>();
  const approvedOrigins = yield* Effect.promise(() => loadApprovedOrigins(originsFile));

  const isAvailable = () => runtime.findExecutable(platform) !== null;

  const snapshotStatus = (): SharedChromeStatus => ({
    state,
    profileName: SHARED_CHROME_PROFILE_NAME,
    chromeAvailable: isAvailable(),
    manuallyDisconnected,
    approvedOrigins: [...approvedOrigins].sort(),
    activeAgentTabs: agentPages.size,
    ...(lastError === undefined ? {} : { error: lastError }),
  });

  const persistOrigins = () =>
    fs.makeDirectory(baseDir, { recursive: true }).pipe(
      Effect.andThen(
        writeFileStringAtomically({
          filePath: originsFile,
          contents: encodeApprovedOrigins([...approvedOrigins].sort()),
        }),
      ),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.Platform, platform),
      Effect.ignore,
    );

  const dropConnection = Effect.fnUntraced(function* (
    nextState: SharedChromeConnectionState,
    error?: SharedChromeErrorReason,
  ) {
    const previous = browser;
    generation += 1;
    browser = null;
    agentPages.clear();
    state = nextState;
    lastError = error;
    if (previous !== null) {
      yield* PubSub.publish(disconnectedEvents, undefined);
      // With connectOverCDP, close() detaches CDP only and keeps Chrome running.
      yield* Effect.promise(() => previous.close().catch(constVoid));
    }
    return snapshotStatus();
  });

  // Chrome rewrites the endpoint file when it starts. The stale one stays until then, because a
  // Chrome that is still running keeps it, and without it nothing could connect to that Chrome.
  const waitForEndpoint = async (stale: string | null) => {
    const deadline = Date.now() + DEVTOOLS_PORT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const endpoint = await runtime.readDevToolsEndpoint(profileDir);
      if (endpoint !== null && endpoint !== stale) return endpoint;
      await new Promise<void>((resolve) => setTimeout(resolve, DEVTOOLS_POLL_INTERVAL_MS));
    }
    return null;
  };

  const attachBrowser = (wsEndpoint: string, expectedGen: number) =>
    Effect.tryPromise({
      try: () => runtime.connectOverCDP(wsEndpoint),
      catch: (cause) => new SharedChromeError({ reason: "connect-failed", cause }),
    }).pipe(
      Effect.tap((attached) =>
        Effect.sync(() => {
          if (generation !== expectedGen) {
            void attached.close().catch(constVoid);
            return;
          }
          browser = attached;
          state = "connected";
          lastError = undefined;
          // Without a listener Playwright dismisses every dialog, even in the user's own tabs.
          attached.contexts()[0]?.on("dialog", constVoid);
          attached.on("disconnected", () => {
            if (browser !== attached) return;
            browser = null;
            generation += 1;
            agentPages.clear();
            state = "disconnected";
            lastError = undefined;
            runFork(PubSub.publish(disconnectedEvents, undefined));
          });
        }),
      ),
    );

  // Callers hold the lock.
  const attach = Effect.fn("SharedChrome.attach")(function* () {
    if (browser !== null && state === "connected") return;
    state = "connecting";
    lastError = undefined;
    const myGen = ++generation;

    // Reuse an already-running managed Chrome before spawning a new one.
    const existingEndpoint = yield* Effect.promise(() => runtime.readDevToolsEndpoint(profileDir));
    if (existingEndpoint !== null) {
      const reused = yield* attachBrowser(existingEndpoint, myGen).pipe(Effect.option);
      if (reused._tag === "Some" && browser !== null) return;
    }

    const executable = runtime.findExecutable(platform);
    if (executable === null) {
      state = "error";
      lastError = "chrome-not-found";
      return yield* new SharedChromeError({ reason: "chrome-not-found" });
    }

    yield* Effect.tryPromise({
      try: async () => {
        await NodeFSP.mkdir(profileDir, { recursive: true });
        runtime.spawnChrome(executable, profileDir);
      },
      catch: (cause) => new SharedChromeError({ reason: "launch-failed", cause }),
    }).pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          state = "error";
          lastError = "launch-failed";
        }),
      ),
    );

    const endpoint = yield* Effect.promise(() => waitForEndpoint(existingEndpoint));
    if (endpoint === null) {
      state = "error";
      lastError = "connect-failed";
      return yield* new SharedChromeError({ reason: "connect-failed" });
    }

    yield* attachBrowser(endpoint, myGen).pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          state = "error";
          lastError = "connect-failed";
        }),
      ),
    );
  });

  const connect = Effect.fn("SharedChrome.connect")(function* () {
    manuallyDisconnected = false;
    yield* attach();
    return snapshotStatus();
  }, lock.withPermits(1));

  const disconnect = Effect.fn("SharedChrome.disconnect")(function* () {
    return yield* lock.withPermits(1)(
      Effect.suspend(() => {
        manuallyDisconnected = true;
        return dropConnection("disconnected");
      }),
    );
  });

  // The lock keeps a disconnect from landing between the check and the new tab.
  const openAgentPage = Effect.fn("SharedChrome.openAgentPage")(function* () {
    if (manuallyDisconnected) {
      return yield* new SharedChromeError({ reason: "manually-disconnected" });
    }
    yield* attach();
    const active = browser;
    if (active === null || state !== "connected") {
      return yield* new SharedChromeError({ reason: "disconnected" });
    }
    const context = active.contexts()[0];
    if (!context) {
      return yield* new SharedChromeError({ reason: "connect-failed" });
    }
    const page = yield* Effect.tryPromise({
      try: () => context.newPage(),
      catch: (cause) => new SharedChromeError({ reason: "connect-failed", cause }),
    });
    agentPages.add(page);
    page.once("close", () => {
      agentPages.delete(page);
    });
    return {
      page,
      context,
      close: async () => {
        agentPages.delete(page);
        if (!page.isClosed()) await page.close().catch(constVoid);
      },
    };
  }, lock.withPermits(1));

  const approveOrigin: SharedChrome["Service"]["approveOrigin"] = Effect.fn(
    "SharedChrome.approveOrigin",
  )(function* (rawOrigin) {
    const normalized = normalizeSharedChromeOrigin(rawOrigin);
    if (normalized === null) return yield* new SharedChromeError({ reason: "invalid-origin" });
    if (
      !approvedOrigins.has(normalized) &&
      approvedOrigins.size >= SHARED_CHROME_APPROVED_ORIGINS_MAX
    ) {
      return yield* new SharedChromeError({ reason: "invalid-origin" });
    }
    approvedOrigins.add(normalized);
    yield* persistOrigins();
    return snapshotStatus();
  });

  const revokeOrigin: SharedChrome["Service"]["revokeOrigin"] = Effect.fn(
    "SharedChrome.revokeOrigin",
  )(function* (rawOrigin) {
    const normalized = normalizeSharedChromeOrigin(rawOrigin);
    if (normalized === null) return yield* new SharedChromeError({ reason: "invalid-origin" });
    if (approvedOrigins.delete(normalized)) yield* persistOrigins();
    return snapshotStatus();
  });

  const cookiesForOrigin: SharedChrome["Service"]["cookiesForOrigin"] = Effect.fn(
    "SharedChrome.cookiesForOrigin",
  )(function* (rawOrigin) {
    const normalized = normalizeSharedChromeOrigin(rawOrigin);
    if (normalized === null) return yield* new SharedChromeError({ reason: "invalid-origin" });
    if (!approvedOrigins.has(normalized)) {
      return yield* new SharedChromeError({ reason: "origin-not-approved" });
    }
    const active = browser;
    if (active === null || state !== "connected") {
      return yield* new SharedChromeError({ reason: "disconnected" });
    }
    const targetUrl = new URL(normalized);
    const nowMs = yield* Clock.currentTimeMillis;
    return yield* Effect.tryPromise({
      try: async () => {
        const cdp = await active.newBrowserCDPSession();
        try {
          const result = await cdp.send("Storage.getCookies", {
            urls: [`${normalized}/`],
          });
          const out: Array<SharedChromeCookie> = [];
          for (const entry of result.cookies ?? []) {
            if (typeof entry.name !== "string" || typeof entry.value !== "string") continue;
            if (typeof entry.domain !== "string") continue;
            const cookie: SharedChromeCookie = {
              name: entry.name,
              value: entry.value,
              domain: entry.domain,
              path: typeof entry.path === "string" ? entry.path : "/",
              expires: typeof entry.expires === "number" ? entry.expires : -1,
              httpOnly: entry.httpOnly === true,
              secure: entry.secure === true,
              sameSite: typeof entry.sameSite === "string" ? entry.sameSite : "Lax",
            };
            if (cookieMatchesOrigin(cookie, targetUrl, nowMs)) out.push(cookie);
          }
          return out;
        } finally {
          await cdp.detach().catch(constVoid);
        }
      },
      catch: (cause) => new SharedChromeError({ reason: "connect-failed", cause }),
    });
  });

  // On server shutdown, detach CDP without closing the user's Chrome.
  yield* Effect.addFinalizer(() => dropConnection("disconnected").pipe(Effect.asVoid));

  return SharedChrome.of({
    status: Effect.sync(snapshotStatus),
    connect: connect(),
    disconnect: disconnect(),
    isAvailable,
    onDisconnected: Stream.fromPubSub(disconnectedEvents),
    openAgentPage: openAgentPage(),
    approveOrigin,
    revokeOrigin,
    cookiesForOrigin,
  });
});

export const layer = Layer.effect(SharedChrome, make);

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
  readonly isDefaultOnHost?: (platform: NodeJS.Platform) => boolean;
}

const chromeCandidates = (
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): ReadonlyArray<string> => {
  const override = env.T3CODE_SHARED_CHROME_EXECUTABLE?.trim();
  const list: Array<string> = override ? [override] : [];
  if (platform === "win32") {
    const programFiles = env.ProgramFiles ?? "C:\\Program Files";
    const programFilesX86 = env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
    const localAppData = env.LOCALAPPDATA;
    list.push(
      NodePath.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
      NodePath.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
    );
    if (localAppData) {
      list.push(NodePath.join(localAppData, "Google", "Chrome", "Application", "chrome.exe"));
    }
  } else if (platform === "darwin") {
    list.push("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
  } else {
    list.push("/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser");
  }
  return list;
};

const defaultFindExecutable = (platform: NodeJS.Platform) => {
  for (const candidate of chromeCandidates(platform, process.env)) {
    if (NodeFS.existsSync(candidate)) return candidate;
  }
  return null;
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
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  // Let the managed Chrome window survive CDP disconnects and server restarts.
  child.unref();
};

const defaultRuntime: SharedChromeRuntime = {
  findExecutable: defaultFindExecutable,
  spawnChrome: defaultSpawnChrome,
  readDevToolsEndpoint: defaultReadDevToolsEndpoint,
  connectOverCDP: async (wsEndpoint) => {
    const { chromium } = loadPlaywright();
    return (await chromium.connectOverCDP(wsEndpoint, {
      timeout: CDP_CONNECT_TIMEOUT_MS,
    })) as unknown as SharedChromeBrowserLike;
  },
  isDefaultOnHost: (platform) => platform === "win32",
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
    readonly isConnected: () => boolean;
    readonly isDefaultHost: () => boolean;
    readonly onDisconnected: Stream.Stream<void>;
    readonly openAgentPage: Effect.Effect<SharedChromeAgentPage, SharedChromeError>;
    readonly ensureAgentPage: Effect.Effect<SharedChromeAgentPage, SharedChromeError>;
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

  const isDefaultHost = () => (runtime.isDefaultOnHost ?? ((p) => p === "win32"))(platform);

  const snapshotStatus = (): SharedChromeStatus => ({
    state,
    profileName: SHARED_CHROME_PROFILE_NAME,
    chromeAvailable: runtime.findExecutable(platform) !== null,
    defaultOnHost: isDefaultHost(),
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

  const waitForEndpoint = async () => {
    const deadline = Date.now() + DEVTOOLS_PORT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const endpoint = await runtime.readDevToolsEndpoint(profileDir);
      if (endpoint !== null) return endpoint;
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

  const connect = Effect.fn("SharedChrome.connect")(function* () {
    return yield* lock.withPermits(1)(
      Effect.gen(function* () {
        manuallyDisconnected = false;
        if (browser !== null && state === "connected") return snapshotStatus();
        state = "connecting";
        lastError = undefined;
        const myGen = ++generation;

        // Reuse an already-running managed Chrome before spawning a new one.
        const existingEndpoint = yield* Effect.promise(() =>
          runtime.readDevToolsEndpoint(profileDir),
        );
        if (existingEndpoint !== null) {
          const reused = yield* attachBrowser(existingEndpoint, myGen).pipe(Effect.option);
          if (reused._tag === "Some" && browser !== null) return snapshotStatus();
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
            await NodeFSP.rm(NodePath.join(profileDir, "DevToolsActivePort"), { force: true });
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

        const endpoint = yield* Effect.promise(waitForEndpoint);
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
        return snapshotStatus();
      }),
    );
  });

  const disconnect = Effect.fn("SharedChrome.disconnect")(function* () {
    return yield* lock.withPermits(1)(
      Effect.suspend(() => {
        manuallyDisconnected = true;
        return dropConnection("disconnected");
      }),
    );
  });

  const openAgentPage = Effect.fn("SharedChrome.openAgentPage")(function* () {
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
  });

  const ensureAgentPage = Effect.fn("SharedChrome.ensureAgentPage")(function* () {
    if (manuallyDisconnected) {
      return yield* new SharedChromeError({ reason: "manually-disconnected" });
    }
    if (browser === null || state !== "connected") {
      yield* connect();
    }
    return yield* openAgentPage();
  });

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
    isConnected: () => browser !== null && state === "connected",
    isDefaultHost,
    onDisconnected: Stream.fromPubSub(disconnectedEvents),
    openAgentPage: openAgentPage(),
    ensureAgentPage: ensureAgentPage(),
    approveOrigin,
    revokeOrigin,
    cookiesForOrigin,
  });
});

export const layer = Layer.effect(SharedChrome, make);

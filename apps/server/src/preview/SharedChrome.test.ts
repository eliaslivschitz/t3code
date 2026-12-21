import { expect, it } from "@effect/vitest";
import { normalizeSharedChromeOrigin } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import type { BrowserContext, Page } from "playwright-core";

import * as ServerConfig from "../config.ts";
import * as SharedChrome from "./SharedChrome.ts";

function makeFakeBrowser(
  cookies: ReadonlyArray<{
    readonly name: string;
    readonly value: string;
    readonly domain: string;
    readonly path?: string;
    readonly expires?: number;
    readonly httpOnly?: boolean;
    readonly secure?: boolean;
    readonly sameSite?: string;
  }> = [],
) {
  const closedPages: Array<string> = [];
  let browserCloseCalls = 0;
  let contextCloseCalls = 0;
  let detachCalls = 0;
  const listeners = new Map<string, Array<() => void>>();

  const makePage = (label: string) => {
    let closed = false;
    const pageListeners = new Map<string, Array<() => void>>();
    return {
      label,
      isClosed: () => closed,
      close: async () => {
        closed = true;
        closedPages.push(label);
        for (const fn of pageListeners.get("close") ?? []) fn();
      },
      once: (event: string, fn: () => void) => {
        const list = pageListeners.get(event) ?? [];
        list.push(fn);
        pageListeners.set(event, list);
      },
    };
  };

  const userTab = makePage("user-tab");
  let nextAgent = 0;
  const context = {
    pages: () => [userTab],
    newPage: async () => makePage(`agent-tab-${++nextAgent}`),
    close: async () => {
      contextCloseCalls += 1;
    },
  } as unknown as BrowserContext;

  const browser: SharedChrome.SharedChromeBrowserLike = {
    contexts: () => [context],
    newBrowserCDPSession: async () => ({
      send: async () => ({ cookies }),
      detach: async () => {
        detachCalls += 1;
      },
    }),
    close: async () => {
      browserCloseCalls += 1;
    },
    on: (event, listener) => {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
    },
  };

  return {
    browser,
    userTab,
    get browserCloseCalls() {
      return browserCloseCalls;
    },
    get contextCloseCalls() {
      return contextCloseCalls;
    },
    get detachCalls() {
      return detachCalls;
    },
    closedPages,
  };
}

function makeTestLayer(runtime: SharedChrome.SharedChromeRuntime) {
  return SharedChrome.layer.pipe(
    Layer.provideMerge(Layer.succeed(SharedChrome.SharedChromeRuntimeProvider, runtime)),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-shared-chrome-" })),
    Layer.provideMerge(NodeServices.layer),
  );
}

it("normalizes strict http(s) origins and rejects unsafe forms", () => {
  expect(normalizeSharedChromeOrigin("https://Example.COM/")).toBe("https://example.com");
  expect(normalizeSharedChromeOrigin("http://127.0.0.1:3000")).toBe("http://127.0.0.1:3000");
  expect(normalizeSharedChromeOrigin("https://example.com/path")).toBeNull();
  expect(normalizeSharedChromeOrigin("https://example.com?a=1")).toBeNull();
  expect(normalizeSharedChromeOrigin("https://example.com#hash")).toBeNull();
  expect(normalizeSharedChromeOrigin("https://user:pass@example.com")).toBeNull();
  expect(normalizeSharedChromeOrigin("https://*.example.com")).toBeNull();
  expect(normalizeSharedChromeOrigin("file:///etc/passwd")).toBeNull();
});

it.effect(
  "reuses running Chrome, opens agent tabs without closing user tabs, and gates cookies",
  () => {
    const fake = makeFakeBrowser([
      {
        name: "session",
        value: "secret-1",
        domain: ".example.com",
        path: "/",
        expires: -1,
        httpOnly: true,
        secure: true,
        sameSite: "Lax",
      },
      {
        name: "other",
        value: "nope",
        domain: "other.com",
        path: "/",
        expires: -1,
        httpOnly: true,
        secure: true,
        sameSite: "Lax",
      },
      {
        name: "expired",
        value: "old",
        domain: "example.com",
        path: "/",
        expires: 1,
        httpOnly: false,
        secure: true,
        sameSite: "Lax",
      },
    ]);
    let spawned = 0;

    return Effect.gen(function* () {
      const shared = yield* SharedChrome.SharedChrome;
      const connected = yield* shared.connect;
      expect(connected.state).toBe("connected");
      expect(spawned).toBe(0);

      // Cookies require explicit origin approval.
      const unapproved = yield* Effect.exit(shared.cookiesForOrigin("https://example.com"));
      expect(unapproved._tag).toBe("Failure");

      const approved = yield* shared.approveOrigin("https://example.com");
      expect(approved.approvedOrigins).toEqual(["https://example.com"]);

      yield* TestClock.adjust("5 seconds");
      const cookies = yield* shared.cookiesForOrigin("https://example.com");
      expect(cookies.map((c) => c.name)).toEqual(["session"]);
      expect(fake.detachCalls).toBe(1);

      const agent = yield* shared.openAgentPage;
      expect((yield* shared.status).activeAgentTabs).toBe(1);
      expect(fake.userTab.isClosed()).toBe(false);

      // Closing one agent tab leaves user tabs and the shared context untouched.
      yield* Effect.promise(() => agent.close());
      expect(fake.closedPages).toEqual(["agent-tab-1"]);
      expect(fake.userTab.isClosed()).toBe(false);
      expect(fake.contextCloseCalls).toBe(0);

      // Kill-switch detaches CDP without closing the user's browser or tabs.
      const afterDisconnect = yield* shared.disconnect;
      expect(afterDisconnect.state).toBe("disconnected");
      expect(fake.browserCloseCalls).toBe(1);
      expect(fake.contextCloseCalls).toBe(0);
      expect(fake.userTab.isClosed()).toBe(false);

      const revoked = yield* shared.revokeOrigin("https://example.com");
      expect(revoked.approvedOrigins).toEqual([]);
    }).pipe(
      Effect.provide(
        makeTestLayer({
          findExecutable: () => "C:\\chrome.exe",
          spawnChrome: () => {
            spawned += 1;
          },
          readDevToolsEndpoint: async () => "ws://127.0.0.1:9222/devtools/browser/fake",
          connectOverCDP: async () => fake.browser,
        }),
      ),
    );
  },
);

it.effect("fails with chrome-not-found when no system Chrome binary exists", () =>
  Effect.gen(function* () {
    const shared = yield* SharedChrome.SharedChrome;
    const exit = yield* Effect.exit(shared.connect);
    expect(exit._tag).toBe("Failure");
    const status = yield* shared.status;
    expect(status.state).toBe("error");
    expect(status.error).toBe("chrome-not-found");
  }).pipe(
    Effect.provide(
      makeTestLayer({
        findExecutable: () => null,
        spawnChrome: () => {},
        readDevToolsEndpoint: async () => null,
        connectOverCDP: async () => makeFakeBrowser().browser,
      }),
    ),
  ),
);

it.effect("closes only the opened agent page handle returned by openAgentPage", () => {
  const fake = makeFakeBrowser();
  return Effect.gen(function* () {
    const shared = yield* SharedChrome.SharedChrome;
    yield* shared.connect;
    const page1 = yield* shared.openAgentPage;
    const page2 = yield* shared.openAgentPage;
    expect((page1.page as unknown as { label: string }).label).toBe("agent-tab-1");
    expect((page2.page as unknown as { label: string }).label).toBe("agent-tab-2");
    expect((yield* shared.status).activeAgentTabs).toBe(2);
    yield* Effect.promise(() => page1.close());
    expect((yield* shared.status).activeAgentTabs).toBe(1);
    expect(fake.userTab.isClosed()).toBe(false);
    // Avoid unused type import lint warning.
    const _typed: Page = page2.page;
    expect(_typed).toBeDefined();
  }).pipe(
    Effect.provide(
      makeTestLayer({
        findExecutable: () => "C:\\chrome.exe",
        spawnChrome: () => {},
        readDevToolsEndpoint: async () => "ws://127.0.0.1:9222/devtools/browser/fake",
        connectOverCDP: async () => fake.browser,
      }),
    ),
  );
});

it.effect("auto-connects on ensureAgentPage and respects manual disconnect kill-switch", () => {
  const fake = makeFakeBrowser();
  let connectCalls = 0;
  return Effect.gen(function* () {
    const shared = yield* SharedChrome.SharedChrome;
    const first = yield* shared.ensureAgentPage;
    expect(connectCalls).toBe(1);
    expect((yield* shared.status).state).toBe("connected");
    expect((yield* shared.status).manuallyDisconnected).toBe(false);
    yield* Effect.promise(() => first.close());

    const afterDisconnect = yield* shared.disconnect;
    expect(afterDisconnect.manuallyDisconnected).toBe(true);

    const blocked = yield* Effect.exit(shared.ensureAgentPage);
    expect(blocked._tag).toBe("Failure");
    expect(connectCalls).toBe(1);

    yield* shared.connect;
    const second = yield* shared.ensureAgentPage;
    expect(connectCalls).toBe(2);
    yield* Effect.promise(() => second.close());
  }).pipe(
    Effect.provide(
      makeTestLayer({
        findExecutable: () => "C:\\chrome.exe",
        spawnChrome: () => {},
        readDevToolsEndpoint: async () => "ws://127.0.0.1:9222/devtools/browser/fake",
        connectOverCDP: async () => {
          connectCalls += 1;
          return fake.browser;
        },
        isDefaultOnHost: () => true,
      }),
    ),
  );
});

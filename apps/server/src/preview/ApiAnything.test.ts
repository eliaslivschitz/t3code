import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ApiAnything from "./ApiAnything.ts";
import * as SharedChrome from "./SharedChrome.ts";

function makeFakeChromeRuntime(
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
): SharedChrome.SharedChromeRuntime {
  return {
    findExecutable: () => "C:\\chrome.exe",
    spawnChrome: () => {},
    readDevToolsEndpoint: async () => "ws://127.0.0.1:9222/devtools/browser/fake",
    connectOverCDP: async () => ({
      contexts: () => [],
      newBrowserCDPSession: async () => ({
        send: async () => ({ cookies }),
        detach: async () => {},
      }),
      openBackgroundPage: () => Promise.reject(new Error("These calls open no pages.")),
      watchDownloads: async () => {},
      close: async () => {},
      on: () => {},
    }),
  };
}

function makeLayer(
  host: ApiAnything.ApiAnythingHostAdapter | null,
  cookies: Parameters<typeof makeFakeChromeRuntime>[0] = [
    {
      name: "sid",
      value: "abc-secret",
      domain: "app.example.com",
      path: "/",
      expires: -1,
      httpOnly: true,
      secure: true,
      sameSite: "Lax",
    },
  ],
) {
  const sharedChromeLayer = SharedChrome.layer.pipe(
    Layer.provideMerge(
      Layer.succeed(SharedChrome.SharedChromeRuntimeProvider, makeFakeChromeRuntime(cookies)),
    ),
  );
  return ApiAnything.layer.pipe(
    Layer.provideMerge(Layer.succeed(ApiAnything.ApiAnythingHostProvider, () => host)),
    Layer.provideMerge(sharedChromeLayer),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-api-anything-" })),
    Layer.provideMerge(NodeServices.layer),
  );
}

it.effect("falls back to browser when api-anything is not installed", () =>
  Effect.gen(function* () {
    const api = yield* ApiAnything.ApiAnything;
    expect(yield* api.list).toEqual([]);
    const res = yield* api.call({ site: "app.example.com", op: "invoices" });
    expect(res).toMatchObject({ status: "fallback-browser", reason: "unavailable" });
  }).pipe(Effect.provide(makeLayer(null))),
);

it.effect(
  "injects approved cookies only on matching origin and promotes read op to verified",
  () => {
    const seenCookies = new Map<string, string | null>();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      seenCookies.set(url, new Headers(init?.headers).get("cookie"));
      return new Response("{}");
    }) as typeof globalThis.fetch;

    const host: ApiAnything.ApiAnythingHostAdapter = {
      hostSites: () => [
        {
          name: "app.example.com",
          hosts: ["app.example.com"],
          operations: [
            {
              name: "invoices",
              readOnly: true,
              pages: ["https://app.example.com/invoices"],
            },
          ],
        },
      ],
      planCall: (site, op) => ({
        ok: true,
        site,
        op,
        readOnly: true,
        signedIn: true,
        tier: 1,
        maxTier: 1,
        args: {},
        request: { method: "GET", url: "https://app.example.com/api/invoices" },
        fingerprint: "fp-read-1",
      }),
      callPlanned: async (_plan, opts) => {
        await opts?.fetchImpl?.("https://app.example.com/api/invoices");
        await opts?.fetchImpl?.("https://other.example.net/telemetry");
        return { ok: true, data: [{ id: 1 }] };
      },
    };

    return Effect.gen(function* () {
      const chrome = yield* SharedChrome.SharedChrome;
      yield* chrome.connect;
      yield* chrome.approveOrigin("https://app.example.com");

      const api = yield* ApiAnything.ApiAnything;
      expect((yield* api.list)[0]?.trust).toBe("observed");

      const res = yield* api.call({ site: "app.example.com", op: "invoices" });
      expect(res).toMatchObject({ status: "ok", trust: "verified", data: [{ id: 1 }] });
      expect(seenCookies.get("https://app.example.com/api/invoices")).toBe("sid=abc-secret");
      expect(seenCookies.get("https://other.example.net/telemetry")).toBeNull();
      expect((yield* api.list)[0]?.trust).toBe("verified");
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          globalThis.fetch = originalFetch;
        }),
      ),
      Effect.provide(makeLayer(host)),
    );
  },
);

it.effect("blocks write operations until a single-use human approval is recorded", () => {
  let called = 0;
  const host: ApiAnything.ApiAnythingHostAdapter = {
    hostSites: () => [],
    planCall: (site, op) => ({
      ok: true,
      site,
      op,
      readOnly: false,
      signedIn: true,
      tier: 1,
      maxTier: 1,
      args: {},
      request: { method: "POST", url: "https://app.example.com/api/invoices" },
      fingerprint: "fp-write-exact",
    }),
    callPlanned: async (_plan, opts) => {
      called += 1;
      expect(opts?.allowWrites).toBe(true);
      expect(opts?.maxTier).toBe(1);
      return { ok: true, data: { created: true } };
    },
  };

  return Effect.gen(function* () {
    const chrome = yield* SharedChrome.SharedChrome;
    yield* chrome.connect;
    yield* chrome.approveOrigin("https://app.example.com");

    const api = yield* ApiAnything.ApiAnything;
    const blocked = yield* api.call({ site: "app.example.com", op: "createInvoice" });
    expect(blocked).toMatchObject({
      status: "needs-approval",
      fingerprint: "fp-write-exact",
      preview: { method: "POST", url: "https://app.example.com/api/invoices" },
    });
    expect(called).toBe(0);
    expect(yield* api.pendingApprovals).toHaveLength(1);

    // Denying removes the pending request without executing.
    const denied = yield* api.resolveApproval({ fingerprint: "fp-write-exact", approve: false });
    expect(denied).toEqual([]);
    expect((yield* api.call({ site: "app.example.com", op: "createInvoice" })).status).toBe(
      "needs-approval",
    );
    expect(called).toBe(0);

    // Human approves once; next call consumes it and executes; replay is blocked again.
    yield* api.resolveApproval({ fingerprint: "fp-write-exact", approve: true });
    const approved = yield* api.call({ site: "app.example.com", op: "createInvoice" });
    expect(approved).toMatchObject({ status: "ok", data: { created: true } });
    expect(called).toBe(1);

    const replay = yield* api.call({ site: "app.example.com", op: "createInvoice" });
    expect(replay.status).toBe("needs-approval");
    expect(called).toBe(1);
  }).pipe(Effect.provide(makeLayer(host)));
});

it.effect("falls back to browser when origin is not approved or Chrome is disconnected", () => {
  const host: ApiAnything.ApiAnythingHostAdapter = {
    hostSites: () => [],
    planCall: (site, op) => ({
      ok: true,
      site,
      op,
      readOnly: true,
      signedIn: true,
      tier: 1,
      maxTier: 1,
      args: {},
      request: { method: "GET", url: "https://app.example.com/api/me" },
      fingerprint: "fp-me",
    }),
    callPlanned: async () => ({ ok: true, data: {} }),
  };

  return Effect.gen(function* () {
    const chrome = yield* SharedChrome.SharedChrome;
    const api = yield* ApiAnything.ApiAnything;

    const unapproved = yield* api.call({ site: "app.example.com", op: "me" });
    expect(unapproved).toMatchObject({ status: "fallback-browser", reason: "origin-not-approved" });

    yield* chrome.approveOrigin("https://app.example.com");
    const disconnected = yield* api.call({ site: "app.example.com", op: "me" });
    expect(disconnected).toMatchObject({
      status: "fallback-browser",
      reason: "chrome-disconnected",
    });
  }).pipe(Effect.provide(makeLayer(host)));
});

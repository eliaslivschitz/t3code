import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import {
  AVAILABLE_CONNECTION_STATE,
  BearerConnectionTarget,
  ConnectionOnboarding,
  EnvironmentRegistry,
  EnvironmentSupervisor,
  type ConnectionCatalogEntry,
  type NetworkStatus,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import { ClientCapabilities, Persistence } from "@t3tools/client-runtime/platform";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import { layerRemoteHttpClient, type RpcSession } from "@t3tools/client-runtime/rpc";
import { AuthAccessTokenType } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { CONNECTION_CATALOG_KEY } from "../../connection/catalog-store";
import * as ConnectionStorage from "../../connection/storage";
import { MobileSecureStorage } from "../../persistence/mobile-secure-storage";
import { assistantInbox } from "@t3tools/shared/assistantInbox";
import { liteEnvironmentId, liteThreadId, previousLiteThreadId } from "./lite";
import {
  createLiteVoiceSync,
  sharedVoiceSettings,
  applyVoiceSettings,
  liteVoiceRequest,
  decodeLiteRequest,
} from "./litePair";
import { ensureLiteSession, registerLitePairingLink } from "./litePairClient";
import { issueLiteGrant } from "./litePairHost";

const nativeRequest = vi.hoisted(() => vi.fn<(request: string) => Promise<string>>());
vi.mock("expo", () => ({
  requireOptionalNativeModule: () => ({ requestConnection: nativeRequest }),
}));
vi.mock("expo-secure-store", () => ({}));
vi.mock("../../connection/runtime", () => ({}));
vi.mock("react-native", () => ({ Platform: { OS: "android" } }));

const host = "https://desk.example/";
const grant = { environmentId: liteEnvironmentId, httpBaseUrl: host, credential: "one-use-grant" };

function environmentResponse(environmentId = liteEnvironmentId) {
  return Response.json({
    environmentId,
    label: "Desk",
    platform: { os: "linux", arch: "x64" },
    serverVersion: "test",
    orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
    capabilities: { repositoryIdentity: true, accessTokenRenewal: true },
  });
}

function accessTokenResponse(accessToken: string) {
  return Response.json({
    access_token: accessToken,
    issued_token_type: AuthAccessTokenType,
    token_type: "DPoP",
    expires_in: 3600,
    scope: "orchestration:read orchestration:operate",
  });
}

function rejectedCredentialResponse() {
  return Response.json(
    {
      _tag: "EnvironmentAuthInvalidError",
      code: "auth_invalid",
      reason: "invalid_credential",
      traceId: "trace-lite-session",
    },
    { status: 401 },
  );
}

function formBody(body: BodyInit | null | undefined) {
  return new URLSearchParams(
    body instanceof Uint8Array ? new TextDecoder().decode(body) : String(body),
  );
}

interface StoredCatalog {
  targets: Array<{ _tag: string; environmentId: string; label: string; connectionId: string }>;
  profiles: Array<{
    _tag?: string;
    connectionId?: string;
    environmentId?: string;
    label?: string;
    httpBaseUrl: string;
    wsBaseUrl?: string;
    learned?: boolean;
  }>;
  credentials: Array<{
    connectionId?: string;
    credential: {
      _tag: string;
      accessToken?: string;
      expiresAtEpochMs?: number;
      token?: string;
    };
  }>;
  lastConnectedRoutes?: Array<{ environmentId: string; routeId: string }>;
}

function readCatalog(storage: Map<string, string>): StoredCatalog {
  return JSON.parse(storage.get(CONNECTION_CATALOG_KEY)!);
}

function writeCatalog(storage: Map<string, string>, document: StoredCatalog) {
  storage.set(CONNECTION_CATALOG_KEY, JSON.stringify(document));
}

function seedLiteSession(storage: Map<string, string>) {
  nativeRequest.mockReset().mockResolvedValueOnce(JSON.stringify(grant));
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    if (String(input) === host + ".well-known/t3/environment") return environmentResponse();
    return accessTokenResponse("lite-session");
  });
  return launch(storage, fetch);
}

function plusGrant(phase: "connected" | "offline", fetch: typeof globalThis.fetch) {
  return Effect.gen(function* () {
    const environmentId = EnvironmentId.make(liteEnvironmentId);
    const target = new BearerConnectionTarget({
      environmentId,
      label: "Desk",
      connectionId: "plus",
    });
    const supervisor = Layer.mock(EnvironmentSupervisor.EnvironmentSupervisor)({
      target,
      state: yield* SubscriptionRef.make<SupervisorConnectionState>({
        ...AVAILABLE_CONNECTION_STATE,
        phase,
      }),
      session: yield* SubscriptionRef.make<Option.Option<RpcSession>>(Option.none()),
      prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(
        Option.some({
          target,
          environmentId,
          label: target.label,
          httpBaseUrl: host,
          socketUrl: "wss://desk.example/ws",
          httpAuthorization: { _tag: "Bearer", token: "private-plus-session" },
        }),
      ),
    });
    return yield* issueLiteGrant.pipe(
      Effect.provide(Layer.merge(supervisor, layerRemoteHttpClient(fetch))),
    );
  });
}

function launch(storage: Map<string, string>, fetch: typeof globalThis.fetch, link?: string) {
  const disk = ConnectionStorage.layer.pipe(
    Layer.provide(
      Layer.succeed(MobileSecureStorage, {
        getItem: (key) => Effect.succeed(storage.get(key) ?? null),
        setItem: (key, value) =>
          Effect.sync(() => {
            storage.set(key, value);
          }),
        removeItem: (key) =>
          Effect.sync(() => {
            storage.delete(key);
          }),
      }),
    ),
  );
  const registry = Layer.unwrap(
    Effect.gen(function* () {
      const store = yield* Persistence.ConnectionRegistrationStore;
      return Layer.mock(EnvironmentRegistry.EnvironmentRegistry)({
        entries: yield* SubscriptionRef.make<ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>>(
          new Map(),
        ),
        networkStatus: yield* SubscriptionRef.make<NetworkStatus>("online"),
        register: (registration) =>
          store.register(registration, [registration.target]).pipe(Effect.as(true)),
        setCompatibility: () => Effect.void,
        setEnabled: store.setEnabled,
      });
    }),
  ).pipe(Layer.provide(disk));
  const services = Layer.mergeAll(
    disk,
    registry,
    layerRemoteHttpClient(fetch),
    Layer.mock(ClientCapabilities.SshEnvironmentGateway)({}),
    Layer.succeed(ClientCapabilities.ClientPresentation, { metadata: { label: "T3 Lite" } }),
    Layer.mock(ManagedRelay.ManagedRelayDpopSigner)({
      createProof: ({ method, url }) => Effect.succeed(`lite-proof:${method}:${url}`),
    }),
  );
  const session = link === undefined ? ensureLiteSession() : registerLitePairingLink(link);
  return session.pipe(
    Effect.provide(ConnectionOnboarding.layer.pipe(Layer.provideMerge(services))),
  );
}

describe("the Lite session handoff", () => {
  it("ignores late replies on a newer Lite choice or a different session", async () => {
    const prefs = {
      voice: "marin",
      language: "",
      captions: true,
      patience: "balanced" as const,
      interruptible: true,
      instructions: "",
      proactiveVideo: false,
    };
    const book = { selectProvider: vi.fn(), savePreferences: vi.fn(), preferences: () => prefs };
    const delayed = Promise.withResolvers<string>();
    const requested = Promise.withResolvers<void>();
    const sync = createLiteVoiceSync(async (raw) => {
      const request = decodeLiteRequest(raw);
      if (request.operation !== "assistant-preferences-v1") throw new Error("unexpected handoff");
      if (request.select) return JSON.stringify(sharedVoiceSettings(request.select, prefs));
      requested.resolve();
      return delayed.promise;
    });
    let current = true;
    const active = () => current;
    const read = sync("first", active, book);
    await requested.promise;
    const write = sync("first", active, book, "openai");
    delayed.resolve(JSON.stringify(sharedVoiceSettings("gemini", prefs)));
    await Promise.all([read, write]);
    expect(book.selectProvider.mock.calls).toEqual([["openai"]]);
    const stale = sync("first", active, book);
    current = false;
    await stale;
    expect(book.savePreferences).toHaveBeenCalledOnce();
  });

  it("shares personal voice choices in either direction without exporting private settings", () => {
    const request = decodeLiteRequest(liteVoiceRequest("openai"));
    expect(request).toEqual({
      ...assistantInbox,
      operation: "assistant-preferences-v1",
      select: "openai",
    });
    expect(decodeLiteRequest(liteVoiceRequest())).not.toHaveProperty("select");
    for (const key of ["environmentId", "projectId", "threadId", "select"]) {
      expect(() => decodeLiteRequest(JSON.stringify({ ...request, [key]: "other" }))).toThrow();
    }
    const prefs = {
      voice: "marin",
      language: "he",
      captions: false,
      patience: "patient" as const,
      interruptible: false,
      instructions: "private",
      proactiveVideo: true,
    };
    const reply = sharedVoiceSettings("openai", prefs);
    expect(reply).not.toHaveProperty("instructions");
    expect(reply).not.toHaveProperty("proactiveVideo");
    const book = {
      selectProvider: vi.fn(),
      savePreferences: vi.fn(),
      preferences: () => ({
        ...prefs,
        instructions: "local",
        proactiveVideo: false,
        voice: "cedar",
        captions: true,
      }),
    };
    expect(() =>
      applyVoiceSettings(book, JSON.stringify({ ...reply, threadId: previousLiteThreadId })),
    ).toThrow();
    expect(book.selectProvider).not.toHaveBeenCalled();
    applyVoiceSettings(
      book,
      JSON.stringify({ ...reply, instructions: "other", proactiveVideo: true }),
    );
    expect(book.selectProvider).toHaveBeenCalledWith("openai");
    expect(book.savePreferences).toHaveBeenCalledWith(
      { ...prefs, instructions: "local", proactiveVideo: false },
      "openai",
    );
  });

  it("opens the same personal inbox as Plus and keeps the old conversation distinct", () => {
    expect(liteEnvironmentId).toBe(assistantInbox.environmentId);
    expect(liteThreadId).toBe(assistantInbox.threadId);
    expect(previousLiteThreadId).not.toBe(liteThreadId);
  });

  it.effect("pairs without Plus, then renews the saved proof-bound session on restart", () =>
    Effect.gen(function* () {
      nativeRequest.mockReset().mockRejectedValue(new Error("plus_missing"));
      const storage = new Map<string, string>();
      const exchanged: (string | null)[] = [];
      const link = "t3code-lite://pair?pairingUrl=" + encodeURIComponent(host + "pair#token=setup");
      const fetch: typeof globalThis.fetch = async (input, init) => {
        if (String(input) === host + ".well-known/t3/environment") return environmentResponse();
        expect(String(input)).toBe(host + "oauth/token");
        expect(new Headers(init?.headers).get("dpop")).toBeTruthy();
        exchanged.push(formBody(init?.body).get("subject_token"));
        return accessTokenResponse("saved");
      };
      expect(yield* launch(storage, fetch, link)).toBe(liteEnvironmentId);
      expect(storage.get(CONNECTION_CATALOG_KEY)).not.toContain("setup");
      expect(yield* launch(storage, fetch)).toBe(liteEnvironmentId);
      expect(exchanged).toEqual(["setup", "saved"]);
      expect(nativeRequest).not.toHaveBeenCalled();
    }),
  );

  it.effect("rejects another environment before sending the pairing code", () =>
    Effect.gen(function* () {
      const storage = new Map<string, string>();
      const requests: string[] = [];
      const result = yield* launch(
        storage,
        async (input) => {
          requests.push(String(input));
          return environmentResponse("different-environment");
        },
        host + "pair#token=setup",
      ).pipe(Effect.exit);
      expect(result._tag).toBe("Failure");
      expect(requests).toEqual([host + ".well-known/t3/environment"]);
      expect(storage.has(CONNECTION_CATALOG_KEY)).toBe(false);
    }),
  );

  it.effect(
    "exchanges one Binder grant for a signed session and restores it with Plus closed",
    () =>
      Effect.gen(function* () {
        const storage = new Map<string, string>();
        const response = yield* plusGrant("connected", async (input, init) => {
          expect(String(input)).toBe(host + "api/auth/pairing-token");
          expect(new Headers(init?.headers).get("authorization")).toBe(
            "Bearer private-plus-session",
          );
          const body = init?.body;
          expect(
            JSON.parse(body instanceof Uint8Array ? new TextDecoder().decode(body) : String(body)),
          ).toEqual({
            label: "T3 Lite",
            scopes: ["orchestration:read", "orchestration:operate"],
          });
          return Response.json({
            id: "grant-id",
            credential: grant.credential,
            expiresAt: "2030-01-01T00:00:00Z",
          });
        });
        expect(response).toEqual(grant);

        nativeRequest
          .mockReset()
          .mockImplementationOnce(async (raw) => {
            expect(decodeLiteRequest(raw)).toEqual({
              environmentId: liteEnvironmentId,
              operation: "handoff",
            });
            return JSON.stringify(response);
          })
          .mockRejectedValue(new Error("plus_missing"));

        const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
          if (String(input) === host + ".well-known/t3/environment") {
            return Response.json({
              environmentId: liteEnvironmentId,
              label: "Desk",
              platform: { os: "linux", arch: "x64" },
              serverVersion: "test",
              orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
              capabilities: { repositoryIdentity: true, accessTokenRenewal: true },
            });
          }
          expect(String(input)).toBe(host + "oauth/token");
          expect(new Headers(init?.headers).get("dpop")).toBe(
            "lite-proof:POST:" + host + "oauth/token",
          );
          const body = init?.body;
          const form = new URLSearchParams(
            body instanceof Uint8Array ? new TextDecoder().decode(body) : String(body),
          );
          expect(form.get("subject_token")).toBe(
            form.get("subject_token_type") === AuthAccessTokenType
              ? "lite-session"
              : grant.credential,
          );
          return Response.json({
            access_token: "lite-session",
            issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
            token_type: "DPoP",
            expires_in: 3600,
            scope: "orchestration:read orchestration:operate",
          });
        });
        expect(yield* launch(storage, fetch)).toBe(liteEnvironmentId);
        const stored = storage.get(CONNECTION_CATALOG_KEY)!;
        expect(JSON.parse(stored)).toMatchObject({
          profiles: [{ httpBaseUrl: host, environmentId: liteEnvironmentId }],
          credentials: [
            { credential: { _tag: "DpopConnectionCredential", accessToken: "lite-session" } },
          ],
        });
        expect(stored).not.toContain(grant.credential);
        expect(yield* launch(storage, fetch)).toBe(liteEnvironmentId);
        expect(nativeRequest).toHaveBeenCalledTimes(1);
        expect(fetch.mock.calls.map((call) => String(call[0]))).toEqual([
          host + ".well-known/t3/environment",
          host + "oauth/token",
          host + ".well-known/t3/environment",
          host + "oauth/token",
        ]);
      }),
  );

  it.effect("renews an expired saved token in place and does not ask Plus", () =>
    Effect.gen(function* () {
      const storage = new Map<string, string>();
      expect(yield* seedLiteSession(storage)).toBe(liteEnvironmentId);
      const saved = readCatalog(storage);
      saved.credentials[0]!.credential.expiresAtEpochMs = 0;
      writeCatalog(storage, saved);
      nativeRequest.mockRejectedValue(new Error("plus_missing"));
      const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
        const url = String(input);
        if (url === host + ".well-known/t3/environment") return environmentResponse();
        const form = formBody(init?.body);
        expect(form.get("subject_token")).toBe("lite-session");
        expect(form.get("subject_token_type")).toBe(AuthAccessTokenType);
        return accessTokenResponse("renewed-session");
      });
      expect(yield* launch(storage, fetch)).toBe(liteEnvironmentId);
      expect(nativeRequest).toHaveBeenCalledTimes(1);
      expect(readCatalog(storage).credentials[0]?.credential.accessToken).toBe("renewed-session");
    }),
  );

  it.effect("asks Plus for a new handoff when an unexpired saved token has been revoked", () =>
    Effect.gen(function* () {
      const storage = new Map<string, string>();
      expect(yield* seedLiteSession(storage)).toBe(liteEnvironmentId);
      nativeRequest.mockResolvedValueOnce(
        JSON.stringify({ ...grant, credential: "replacement-grant" }),
      );
      const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
        const url = String(input);
        if (url.endsWith("/.well-known/t3/environment")) return environmentResponse();
        const form = formBody(init?.body);
        if (form.get("subject_token_type") === AuthAccessTokenType) {
          return rejectedCredentialResponse();
        }
        expect(form.get("subject_token")).toBe("replacement-grant");
        return accessTokenResponse("replaced-session");
      });
      expect(yield* launch(storage, fetch)).toBe(liteEnvironmentId);
      expect(nativeRequest).toHaveBeenCalledTimes(2);
      expect(readCatalog(storage).credentials[0]?.credential.accessToken).toBe("replaced-session");
      expect(JSON.stringify(readCatalog(storage))).not.toContain("lite-session");
    }),
  );

  it.effect("asks Plus when the saved host answers as a different environment", () =>
    Effect.gen(function* () {
      const storage = new Map<string, string>();
      expect(yield* seedLiteSession(storage)).toBe(liteEnvironmentId);
      const fresh = "https://fresh.example/";
      nativeRequest.mockResolvedValueOnce(
        JSON.stringify({ ...grant, httpBaseUrl: fresh, credential: "fresh-grant" }),
      );
      let described = 0;
      const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
        const url = String(input);
        if (url.endsWith("/.well-known/t3/environment")) {
          described += 1;
          return environmentResponse(described === 1 ? "other-environment" : liteEnvironmentId);
        }
        expect(formBody(init?.body).get("subject_token")).toBe("fresh-grant");
        return accessTokenResponse("fresh-session");
      });
      expect(yield* launch(storage, fetch)).toBe(liteEnvironmentId);
      expect(nativeRequest).toHaveBeenCalledTimes(2);
      expect(readCatalog(storage).profiles[0]?.httpBaseUrl).toBe(fresh);
      expect(readCatalog(storage).credentials[0]?.credential.accessToken).toBe("fresh-session");
    }),
  );

  it.effect("does not keep a saved session whose host answers that it is gone", () =>
    Effect.gen(function* () {
      const storage = new Map<string, string>();
      expect(yield* seedLiteSession(storage)).toBe(liteEnvironmentId);
      nativeRequest.mockRejectedValueOnce({ code: "plus_missing" });
      let described = 0;
      const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
        if (!String(input).endsWith("/.well-known/t3/environment")) {
          return accessTokenResponse("should-not-mint");
        }
        described += 1;
        return described === 1
          ? Response.json(
              {
                _tag: "EnvironmentResourceNotFoundError",
                code: "not_found",
                reason: "thread_not_found",
                traceId: "trace-lite-gone",
              },
              { status: 404 },
            )
          : environmentResponse();
      });
      expect(yield* launch(storage, fetch).pipe(Effect.flip)).toMatchObject({
        code: "plus_missing",
      });
      expect(readCatalog(storage).credentials[0]?.credential.accessToken).toBe("lite-session");
    }),
  );

  it.effect("keeps a saved session when its host is unreachable and Plus is closed", () =>
    Effect.gen(function* () {
      const storage = new Map<string, string>();
      expect(yield* seedLiteSession(storage)).toBe(liteEnvironmentId);
      const saved = readCatalog(storage);
      saved.profiles[0]!.httpBaseUrl = "https://old.example/";
      writeCatalog(storage, saved);
      nativeRequest.mockRejectedValueOnce({ code: "plus_missing" });
      const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
        if (String(input).startsWith("https://old.example")) {
          throw new TypeError("network down");
        }
        return environmentResponse();
      });
      expect(yield* launch(storage, fetch)).toBe(liteEnvironmentId);
      expect(nativeRequest).toHaveBeenCalledTimes(2);
      expect(readCatalog(storage).credentials[0]?.credential.accessToken).toBe("lite-session");
      expect(readCatalog(storage).profiles[0]?.httpBaseUrl).toBe("https://old.example/");
    }),
  );

  it.effect("replaces an unreachable saved host when Plus can hand off", () =>
    Effect.gen(function* () {
      const storage = new Map<string, string>();
      expect(yield* seedLiteSession(storage)).toBe(liteEnvironmentId);
      const saved = readCatalog(storage);
      saved.profiles[0]!.httpBaseUrl = "https://old.example/";
      writeCatalog(storage, saved);
      const fresh = "https://fresh.example/";
      nativeRequest.mockResolvedValueOnce(
        JSON.stringify({ ...grant, httpBaseUrl: fresh, credential: "fresh-grant" }),
      );
      const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
        const url = String(input);
        if (url.startsWith("https://old.example")) throw new TypeError("network down");
        if (url.endsWith("/.well-known/t3/environment")) return environmentResponse();
        expect(formBody(init?.body).get("subject_token")).toBe("fresh-grant");
        return accessTokenResponse("fresh-session");
      });
      expect(yield* launch(storage, fetch)).toBe(liteEnvironmentId);
      expect(readCatalog(storage).profiles[0]?.httpBaseUrl).toBe(fresh);
      expect(readCatalog(storage).credentials[0]?.credential.accessToken).toBe("fresh-session");
    }),
  );

  it.effect("asks Plus when the saved credential is not a device session", () =>
    Effect.gen(function* () {
      const storage = new Map<string, string>();
      expect(yield* seedLiteSession(storage)).toBe(liteEnvironmentId);
      const saved = readCatalog(storage);
      saved.credentials[0]!.credential = { _tag: "BearerConnectionCredential", token: "bearer" };
      writeCatalog(storage, saved);
      nativeRequest.mockResolvedValueOnce(
        JSON.stringify({ ...grant, credential: "replacement-grant" }),
      );
      const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
        if (String(input).endsWith("/.well-known/t3/environment")) return environmentResponse();
        expect(formBody(init?.body).get("subject_token")).toBe("replacement-grant");
        return accessTokenResponse("replaced-session");
      });
      expect(yield* launch(storage, fetch)).toBe(liteEnvironmentId);
      expect(nativeRequest).toHaveBeenCalledTimes(2);
      expect(fetch.mock.calls.map((call) => String(call[0]))).toEqual([
        host + ".well-known/t3/environment",
        host + "oauth/token",
      ]);
      expect(readCatalog(storage).credentials[0]?.credential).toMatchObject({
        _tag: "DpopConnectionCredential",
        accessToken: "replaced-session",
      });
    }),
  );

  it.effect("requires a connected Plus supervisor before minting", () =>
    Effect.gen(function* () {
      const fetch = vi.fn();
      expect(yield* plusGrant("offline", fetch).pipe(Effect.flip)).toMatchObject({
        code: "not_connected",
      });
      expect(fetch).not.toHaveBeenCalled();
    }),
  );

  it.effect.each(["plus_missing", "not_connected", "denied", "timeout"])(
    "preserves the first-launch retry reason %s",
    (code) =>
      Effect.gen(function* () {
        nativeRequest.mockRejectedValueOnce({ code });
        const storage = new Map<string, string>();
        expect(yield* launch(storage, vi.fn()).pipe(Effect.flip)).toMatchObject({ code });
        expect(storage.size).toBe(0);
      }),
  );

  it.effect("rejects another environment and the old socket and header operations", () =>
    Effect.gen(function* () {
      expect(() =>
        decodeLiteRequest(JSON.stringify({ environmentId: "other", operation: "handoff" })),
      ).toThrow();
      for (const operation of ["describe", "socket", "headers"]) {
        expect(() =>
          decodeLiteRequest(JSON.stringify({ environmentId: liteEnvironmentId, operation })),
        ).toThrow();
      }
      nativeRequest.mockResolvedValueOnce(JSON.stringify({ ...grant, environmentId: "other" }));
      const fetch = vi.fn();
      expect(yield* launch(new Map(), fetch).pipe(Effect.flip)).toMatchObject({ code: "failed" });
      expect(fetch).not.toHaveBeenCalled();
    }),
  );

  it.effect(
    "renews an existing Lite session over a reachable alternate route without asking Plus",
    () =>
      Effect.gen(function* () {
        const storage = new Map<string, string>();
        expect(yield* seedLiteSession(storage)).toBe(liteEnvironmentId);
        const saved = readCatalog(storage);
        const baseId = saved.targets[0]!.connectionId;
        const lanUrl = "http://192.168.50.213:3773/";
        const relayUrl = "https://relay.example/";
        const learnedId = `learned:${liteEnvironmentId}:${relayUrl}@${baseId}`;
        saved.profiles[0]!.httpBaseUrl = lanUrl;
        saved.targets.push({
          _tag: "BearerConnectionTarget",
          environmentId: liteEnvironmentId,
          label: "Desk",
          connectionId: learnedId,
        });
        saved.profiles.push({
          _tag: "BearerConnectionProfile",
          connectionId: learnedId,
          environmentId: liteEnvironmentId,
          label: "Desk",
          httpBaseUrl: relayUrl,
          wsBaseUrl: "wss://relay.example/",
          learned: true,
        });
        writeCatalog(storage, saved);

        nativeRequest.mockReset().mockRejectedValue(new Error("should_not_handoff"));
        const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
          const url = String(input);
          if (url.startsWith(lanUrl)) throw new TypeError("lan unreachable");
          if (url === relayUrl + ".well-known/t3/environment") return environmentResponse();
          expect(url).toBe(relayUrl + "oauth/token");
          expect(formBody(init?.body).get("subject_token")).toBe("lite-session");
          return accessTokenResponse("renewed-over-relay");
        });

        expect(yield* launch(storage, fetch)).toBe(liteEnvironmentId);
        expect(nativeRequest).not.toHaveBeenCalled();
        const updated = readCatalog(storage);
        expect(updated.credentials).toHaveLength(1);
        expect(updated.credentials[0]?.credential.accessToken).toBe("renewed-over-relay");
        expect(updated.lastConnectedRoutes).toEqual([
          { environmentId: liteEnvironmentId, routeId: learnedId },
        ]);
      }),
  );

  it.effect("refuses to send an HTTPS-paired token over a learned plain-HTTP LAN route", () =>
    Effect.gen(function* () {
      const storage = new Map<string, string>();
      expect(yield* seedLiteSession(storage)).toBe(liteEnvironmentId);
      const saved = readCatalog(storage);
      const baseId = saved.targets[0]!.connectionId;
      const lanUrl = "http://192.168.50.213:3773/";
      const learnedId = `learned:${liteEnvironmentId}:${lanUrl}@${baseId}`;
      saved.targets.push({
        _tag: "BearerConnectionTarget",
        environmentId: liteEnvironmentId,
        label: "Desk",
        connectionId: learnedId,
      });
      saved.profiles.push({
        _tag: "BearerConnectionProfile",
        connectionId: learnedId,
        environmentId: liteEnvironmentId,
        label: "Desk",
        httpBaseUrl: lanUrl,
        wsBaseUrl: "ws://192.168.50.213:3773/",
        learned: true,
      });
      writeCatalog(storage, saved);

      nativeRequest.mockReset().mockRejectedValueOnce({ code: "plus_missing" });
      const dialed: string[] = [];
      const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
        const url = String(input);
        dialed.push(url);
        if (url.startsWith(host)) throw new TypeError("https unreachable");
        return environmentResponse();
      });

      expect(yield* launch(storage, fetch)).toBe(liteEnvironmentId);
      expect(dialed.some((url) => url.startsWith(lanUrl))).toBe(false);
    }),
  );

  it.effect(
    "falls through a rejected older route credential to a valid newer route credential without asking Plus",
    () =>
      Effect.gen(function* () {
        const storage = new Map<string, string>();
        expect(yield* seedLiteSession(storage)).toBe(liteEnvironmentId);
        const saved = readCatalog(storage);
        const newerId = "bearer:newer-lite";
        const newerUrl = "https://relay.example/";
        saved.targets.push({
          _tag: "BearerConnectionTarget",
          environmentId: liteEnvironmentId,
          label: "Desk",
          connectionId: newerId,
        });
        saved.profiles.push({
          _tag: "BearerConnectionProfile",
          connectionId: newerId,
          environmentId: liteEnvironmentId,
          label: "Desk",
          httpBaseUrl: newerUrl,
          wsBaseUrl: "wss://relay.example/",
        });
        saved.credentials.push({
          connectionId: newerId,
          credential: {
            _tag: "DpopConnectionCredential",
            accessToken: "newer-lite-session",
            expiresAtEpochMs: 1_000,
          },
        });
        saved.lastConnectedRoutes = [
          { environmentId: liteEnvironmentId, routeId: saved.targets[0]!.connectionId },
        ];
        writeCatalog(storage, saved);

        nativeRequest.mockReset().mockRejectedValue(new Error("should_not_handoff"));
        const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
          const url = String(input);
          if (url.endsWith("/.well-known/t3/environment")) return environmentResponse();
          const subjectToken = formBody(init?.body).get("subject_token");
          if (subjectToken === "lite-session") return rejectedCredentialResponse();
          expect(subjectToken).toBe("newer-lite-session");
          return accessTokenResponse("renewed-newer-session");
        });

        expect(yield* launch(storage, fetch)).toBe(liteEnvironmentId);
        expect(nativeRequest).not.toHaveBeenCalled();
        const updated = readCatalog(storage);
        expect(
          updated.credentials.find((entry) => entry.connectionId === newerId)?.credential
            .accessToken,
        ).toBe("renewed-newer-session");
        expect(updated.lastConnectedRoutes).toEqual([
          { environmentId: liteEnvironmentId, routeId: newerId },
        ]);
      }),
  );

  it.effect(
    "tries another route sharing the same credential when a route-specific 401 rejects the first URL",
    () =>
      Effect.gen(function* () {
        const storage = new Map<string, string>();
        expect(yield* seedLiteSession(storage)).toBe(liteEnvironmentId);
        const saved = readCatalog(storage);
        const baseId = saved.targets[0]!.connectionId;
        const relayUrl = "https://relay.example/";
        const learnedId = `learned:${liteEnvironmentId}:${relayUrl}@${baseId}`;
        saved.targets.push({
          _tag: "BearerConnectionTarget",
          environmentId: liteEnvironmentId,
          label: "Desk",
          connectionId: learnedId,
        });
        saved.profiles.push({
          _tag: "BearerConnectionProfile",
          connectionId: learnedId,
          environmentId: liteEnvironmentId,
          label: "Desk",
          httpBaseUrl: relayUrl,
          wsBaseUrl: "wss://relay.example/",
          learned: true,
        });
        saved.lastConnectedRoutes = [{ environmentId: liteEnvironmentId, routeId: baseId }];
        writeCatalog(storage, saved);

        nativeRequest.mockReset().mockRejectedValue(new Error("should_not_handoff"));
        const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
          const url = String(input);
          if (url.endsWith("/.well-known/t3/environment")) return environmentResponse();
          if (url === host + "oauth/token") return rejectedCredentialResponse();
          expect(url).toBe(relayUrl + "oauth/token");
          return accessTokenResponse("renewed-via-second-url");
        });

        expect(yield* launch(storage, fetch)).toBe(liteEnvironmentId);
        expect(nativeRequest).not.toHaveBeenCalled();
        expect(readCatalog(storage).credentials[0]?.credential.accessToken).toBe(
          "renewed-via-second-url",
        );
      }),
  );
});

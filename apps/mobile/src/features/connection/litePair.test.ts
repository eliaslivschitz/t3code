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
import { EnvironmentId, ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { CONNECTION_CATALOG_KEY } from "../../connection/catalog-store";
import * as ConnectionStorage from "../../connection/storage";
import { MobileSecureStorage } from "../../persistence/mobile-secure-storage";
import { liteEnvironmentId } from "./lite";
import { decodeLiteRequest } from "./litePair";
import { ensureLiteSession } from "./litePairClient";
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

function launch(storage: Map<string, string>, fetch: typeof globalThis.fetch) {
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
  return ensureLiteSession().pipe(
    Effect.provide(ConnectionOnboarding.layer.pipe(Layer.provideMerge(services))),
  );
}

describe("the Lite session handoff", () => {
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
          expect(form.get("subject_token")).toBe(grant.credential);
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
        expect(fetch).toHaveBeenCalledTimes(2);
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
});

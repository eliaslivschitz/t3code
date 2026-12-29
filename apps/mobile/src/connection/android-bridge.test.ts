import { describe, expect, it } from "@effect/vitest";
import { EnvironmentRegistry } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { beforeEach, vi } from "vite-plus/test";

const {
  subscribe,
  request,
  dispatchAndroidBridge,
  getAndroidMailboxPublicJwk,
  getAndroidMailboxStatus,
  removeAndroidMailboxEnrollment,
  saveAndroidMailboxEnrollment,
  setAndroidBackgroundUpdatesEnabled,
} = vi.hoisted(() => ({
  subscribe: vi.fn(),
  request: vi.fn((method: string, payload: unknown) => ({ method, payload })),
  dispatchAndroidBridge: vi.fn(),
  getAndroidMailboxPublicJwk: vi.fn(),
  getAndroidMailboxStatus: vi.fn(),
  removeAndroidMailboxEnrollment: vi.fn(),
  saveAndroidMailboxEnrollment: vi.fn(),
  setAndroidBackgroundUpdatesEnabled: vi.fn(),
}));

vi.mock("@t3tools/client-runtime/rpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/rpc")>()),
  subscribe,
  request,
}));
vi.mock("expo-constants", () => ({ default: { expoConfig: { version: "test" } } }));
vi.mock("expo-device", () => ({ manufacturer: null, modelName: "Test phone" }));
vi.mock("expo-secure-store", () => ({}));
vi.mock("../lib/native/android-control", () => ({
  ANDROID_BRIDGE_CAPABILITIES: [],
  dispatchAndroidBridge,
  isAndroidControlAvailable: () => true,
  isAndroidUpdateMailboxAvailable: () => true,
  getAndroidMailboxPublicJwk,
  getAndroidMailboxStatus,
  removeAndroidMailboxEnrollment,
  saveAndroidMailboxEnrollment,
  setAndroidBackgroundUpdatesEnabled,
}));

import * as MobileSecureStorage from "../persistence/mobile-secure-storage";
import * as MobileStorage from "../persistence/mobile-storage";
import {
  getAndroidBridgeSnapshot,
  layerAndroidBridge,
  setAndroidBridgeBackgroundUpdatesEnabled,
} from "./android-bridge";

describe("mobile Android bridge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getAndroidMailboxStatus.mockResolvedValue({ enabled: true, enrollments: [] });
    getAndroidMailboxPublicJwk.mockResolvedValue({
      kty: "EC",
      crv: "P-256",
      x: "x-test",
      y: "y-test",
    });
    saveAndroidMailboxEnrollment.mockResolvedValue(undefined);
    removeAndroidMailboxEnrollment.mockResolvedValue(undefined);
    setAndroidBackgroundUpdatesEnabled.mockResolvedValue(undefined);
  });

  it.effect("waits for the persisted device identity before connecting", () =>
    Effect.gen(function* () {
      const environmentId = EnvironmentId.make("android-bridge-test");
      const entries = yield* SubscriptionRef.make(new Map([[environmentId, {}]]));
      const registry = EnvironmentRegistry.EnvironmentRegistry.of({
        entries,
        followStream: () => Stream.concat(Stream.succeed({ _tag: "connected" }), Stream.never),
        run: () => Effect.die("unexpected"),
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
      let storedId: string | null = null;
      const secureStorage = MobileSecureStorage.MobileSecureStorage.of({
        getItem: (key) =>
          Effect.suspend(() =>
            storedId === null
              ? Effect.fail(
                  new MobileSecureStorage.MobileSecureStorageError({
                    operation: "read",
                    key,
                    cause: new Error("storage unavailable"),
                  }),
                )
              : Effect.succeed(storedId),
          ),
        setItem: () => Effect.void,
        removeItem: () => Effect.void,
      });

      yield* Layer.build(
        layerAndroidBridge.pipe(
          Layer.provide(MobileStorage.layer),
          Layer.provide(Layer.succeed(MobileSecureStorage.MobileSecureStorage, secureStorage)),
          Layer.provide(Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registry)),
        ),
      );
      yield* TestClock.adjust("10 seconds");
      expect(getAndroidBridgeSnapshot()).toMatchObject({ clientId: null, connectedCount: 0 });
      expect(getAndroidBridgeSnapshot().identityUnavailable).toBe(true);
      expect(subscribe).not.toHaveBeenCalled();

      storedId = "persisted-device";
      yield* TestClock.adjust("10 seconds");
      expect(getAndroidBridgeSnapshot()).toMatchObject({
        clientId: "t3plus-persisted-device",
        connectedEnvironmentIds: [environmentId],
        identityUnavailable: false,
      });
      expect(subscribe).toHaveBeenCalledExactlyOnceWith(
        WS_METHODS.phoneBridgeConnect,
        expect.objectContaining({ clientId: "t3plus-persisted-device" }),
        expect.anything(),
      );
    }).pipe(
      Effect.scoped,
      Effect.andThen(
        Effect.sync(() => {
          expect(getAndroidBridgeSnapshot()).toMatchObject({
            clientId: null,
            connectedCount: 0,
            identityUnavailable: false,
          });
        }),
      ),
    ),
  );

  it.live("hands each request's caller to the native bridge, filling in its environment", () =>
    Effect.gen(function* () {
      const environmentId = EnvironmentId.make("android-caller-env");
      const entries = yield* SubscriptionRef.make(
        new Map([[environmentId, { target: { label: "Desk Box" } }]]),
      );
      const registry = EnvironmentRegistry.EnvironmentRegistry.of({
        entries,
        followStream: () =>
          Stream.concat(
            Stream.succeed({ _tag: "connected" }),
            Stream.concat(
              Stream.fromIterable([
                {
                  _tag: "request",
                  requestId: "req-titled",
                  method: "status",
                  caller: { threadTitle: "Fix the build", environmentName: "Phone name" },
                },
                { _tag: "request", requestId: "req-bare", method: "location" },
              ]),
              Stream.never,
            ),
          ),
        run: () => Effect.succeed({ ok: true }),
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
      const secureStorage = MobileSecureStorage.MobileSecureStorage.of({
        getItem: () => Effect.succeed("fold-caller"),
        setItem: () => Effect.void,
        removeItem: () => Effect.void,
      });
      dispatchAndroidBridge.mockResolvedValue({ ok: true, result: {} });

      yield* Layer.build(
        layerAndroidBridge.pipe(
          Layer.provide(MobileStorage.layer),
          Layer.provide(Layer.succeed(MobileSecureStorage.MobileSecureStorage, secureStorage)),
          Layer.provide(Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registry)),
        ),
      );

      yield* Effect.promise(() =>
        vi.waitFor(() => {
          expect(dispatchAndroidBridge).toHaveBeenCalledTimes(2);
        }),
      );
      expect(dispatchAndroidBridge).toHaveBeenCalledWith("status", undefined, {
        threadTitle: "Fix the build",
        environmentId,
        environmentName: "Phone name",
      });
      expect(dispatchAndroidBridge).toHaveBeenCalledWith("location", undefined, {
        environmentId,
        environmentName: "Desk Box",
      });
    }).pipe(Effect.scoped),
  );

  it.live("enrolls mailbox on connect, revokes on disable, and clears removed environments", () =>
    Effect.gen(function* () {
      const environmentId = EnvironmentId.make("android-mailbox-env");
      const entries = yield* SubscriptionRef.make(new Map([[environmentId, {}]]));
      const rpcCalls: Array<{ readonly envId: EnvironmentId; readonly call: unknown }> = [];
      const enrolledResult = {
        enrollmentId: "enr-1",
        mailboxToken: "tok-1",
        baseUrl: "https://host.t3.codes",
        environmentId,
        clientId: "t3plus-fold-device",
        expiresAt: "2027-01-01T00:00:00.000Z",
      };
      const registry = EnvironmentRegistry.EnvironmentRegistry.of({
        entries,
        followStream: () => Stream.concat(Stream.succeed({ _tag: "connected" }), Stream.never),
        run: (envId: EnvironmentId, call: unknown) => {
          rpcCalls.push({ envId, call });
          return Effect.succeed(enrolledResult);
        },
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
      const secureStorage = MobileSecureStorage.MobileSecureStorage.of({
        getItem: () => Effect.succeed("fold-device"),
        setItem: () => Effect.void,
        removeItem: () => Effect.void,
      });

      yield* Layer.build(
        layerAndroidBridge.pipe(
          Layer.provide(MobileStorage.layer),
          Layer.provide(Layer.succeed(MobileSecureStorage.MobileSecureStorage, secureStorage)),
          Layer.provide(Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registry)),
        ),
      );

      // Wait briefly for the detached connect enrollment fiber to settle.
      yield* Effect.promise(() =>
        vi.waitFor(() => {
          expect(saveAndroidMailboxEnrollment).toHaveBeenCalledWith(enrolledResult);
        }),
      );
      expect(rpcCalls).toContainEqual({
        envId: environmentId,
        call: {
          method: WS_METHODS.phoneBridgeMailboxEnroll,
          payload: expect.objectContaining({
            clientId: "t3plus-fold-device",
            appVariant: "plus",
          }),
        },
      });

      // Disabling background updates revokes on connected servers and wipes locally.
      yield* Effect.promise(() => setAndroidBridgeBackgroundUpdatesEnabled(false));
      expect(rpcCalls).toContainEqual({
        envId: environmentId,
        call: {
          method: WS_METHODS.phoneBridgeMailboxRevoke,
          payload: { clientId: "t3plus-fold-device" },
        },
      });
      expect(setAndroidBackgroundUpdatesEnabled).toHaveBeenCalledWith(false);

      // Removing an environment cleans up its native mailbox enrollment.
      yield* SubscriptionRef.set(entries, new Map());
      yield* Effect.promise(() =>
        vi.waitFor(() => {
          expect(removeAndroidMailboxEnrollment).toHaveBeenCalledWith(environmentId);
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.live("propagates offline disable revocation on reconnect and sends currentEnrollmentId", () =>
    Effect.gen(function* () {
      const environmentId = EnvironmentId.make("android-mailbox-disabled");
      const entries = yield* SubscriptionRef.make(new Map([[environmentId, {}]]));
      const rpcCalls: Array<{ readonly envId: EnvironmentId; readonly call: unknown }> = [];
      getAndroidMailboxStatus.mockResolvedValue({ enabled: false, enrollments: [] });
      const registry = EnvironmentRegistry.EnvironmentRegistry.of({
        entries,
        followStream: () => Stream.concat(Stream.succeed({ _tag: "connected" }), Stream.never),
        run: (envId: EnvironmentId, call: unknown) => {
          rpcCalls.push({ envId, call });
          return Effect.succeed({ revokedCount: 1 });
        },
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
      const secureStorage = MobileSecureStorage.MobileSecureStorage.of({
        getItem: () => Effect.succeed("fold-offline-disable"),
        setItem: () => Effect.void,
        removeItem: () => Effect.void,
      });

      yield* Layer.build(
        layerAndroidBridge.pipe(
          Layer.provide(MobileStorage.layer),
          Layer.provide(Layer.succeed(MobileSecureStorage.MobileSecureStorage, secureStorage)),
          Layer.provide(Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registry)),
        ),
      );

      yield* Effect.promise(() =>
        vi.waitFor(() => {
          expect(rpcCalls).toContainEqual({
            envId: environmentId,
            call: {
              method: WS_METHODS.phoneBridgeMailboxRevoke,
              payload: { clientId: "t3plus-fold-offline-disable" },
            },
          });
        }),
      );
      expect(saveAndroidMailboxEnrollment).not.toHaveBeenCalled();
    }).pipe(Effect.scoped),
  );

  it.live("skips enroll and revoke when native mailbox status rejects", () =>
    Effect.gen(function* () {
      const environmentId = EnvironmentId.make("android-mailbox-status-reject");
      const entries = yield* SubscriptionRef.make(new Map([[environmentId, {}]]));
      const rpcCalls: Array<{ readonly envId: EnvironmentId; readonly call: unknown }> = [];
      getAndroidMailboxStatus.mockRejectedValue(new Error("native status unavailable"));
      const registry = EnvironmentRegistry.EnvironmentRegistry.of({
        entries,
        followStream: () => Stream.concat(Stream.succeed({ _tag: "connected" }), Stream.never),
        run: (envId: EnvironmentId, call: unknown) => {
          rpcCalls.push({ envId, call });
          return Effect.succeed({});
        },
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
      const secureStorage = MobileSecureStorage.MobileSecureStorage.of({
        getItem: () => Effect.succeed("fold-status-reject"),
        setItem: () => Effect.void,
        removeItem: () => Effect.void,
      });

      yield* Layer.build(
        layerAndroidBridge.pipe(
          Layer.provide(MobileStorage.layer),
          Layer.provide(Layer.succeed(MobileSecureStorage.MobileSecureStorage, secureStorage)),
          Layer.provide(Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registry)),
        ),
      );

      yield* Effect.promise(() =>
        vi.waitFor(() => {
          expect(getAndroidMailboxStatus).toHaveBeenCalledTimes(1);
        }),
      );
      // Let the rejected status fiber settle through ignoreCause before asserting no follow-up RPCs ran.
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      expect(rpcCalls).toEqual([]);
      expect(getAndroidMailboxPublicJwk).not.toHaveBeenCalled();
      expect(saveAndroidMailboxEnrollment).not.toHaveBeenCalled();
    }).pipe(Effect.scoped),
  );

  it.live("does not revoke when native mailbox status omits enabled", () =>
    Effect.gen(function* () {
      const environmentId = EnvironmentId.make("android-mailbox-missing-enabled");
      const entries = yield* SubscriptionRef.make(new Map([[environmentId, {}]]));
      const rpcCalls: Array<{ readonly envId: EnvironmentId; readonly call: unknown }> = [];
      const enrolledResult = {
        enrollmentId: "enr-missing-enabled",
        mailboxToken: "tok-missing-enabled",
        baseUrl: "https://host.t3.codes",
        environmentId,
        clientId: "t3plus-fold-missing-enabled",
        expiresAt: "2027-01-01T00:00:00.000Z",
      };
      getAndroidMailboxStatus.mockResolvedValue({ enrollments: [] });
      const registry = EnvironmentRegistry.EnvironmentRegistry.of({
        entries,
        followStream: () => Stream.concat(Stream.succeed({ _tag: "connected" }), Stream.never),
        run: (envId: EnvironmentId, call: unknown) => {
          rpcCalls.push({ envId, call });
          return Effect.succeed(enrolledResult);
        },
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
      const secureStorage = MobileSecureStorage.MobileSecureStorage.of({
        getItem: () => Effect.succeed("fold-missing-enabled"),
        setItem: () => Effect.void,
        removeItem: () => Effect.void,
      });

      yield* Layer.build(
        layerAndroidBridge.pipe(
          Layer.provide(MobileStorage.layer),
          Layer.provide(Layer.succeed(MobileSecureStorage.MobileSecureStorage, secureStorage)),
          Layer.provide(Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registry)),
        ),
      );

      yield* Effect.promise(() =>
        vi.waitFor(() => {
          expect(saveAndroidMailboxEnrollment).toHaveBeenCalledWith(enrolledResult);
        }),
      );
      expect(rpcCalls).not.toContainEqual({
        envId: environmentId,
        call: expect.objectContaining({
          method: WS_METHODS.phoneBridgeMailboxRevoke,
        }),
      });
      expect(rpcCalls).toContainEqual({
        envId: environmentId,
        call: {
          method: WS_METHODS.phoneBridgeMailboxEnroll,
          payload: expect.objectContaining({
            clientId: "t3plus-fold-missing-enabled",
            appVariant: "plus",
          }),
        },
      });
    }).pipe(Effect.scoped),
  );
});

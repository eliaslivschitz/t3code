import { describe, expect, it } from "@effect/vitest";
import { EnvironmentRegistry } from "@t3tools/client-runtime/connection";
import { EnvironmentId, WS_METHODS } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

const subscribe = vi.hoisted(() => vi.fn());

vi.mock("@t3tools/client-runtime/rpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/rpc")>()),
  subscribe,
}));
vi.mock("expo-constants", () => ({ default: { expoConfig: { version: "test" } } }));
vi.mock("expo-device", () => ({ manufacturer: null, modelName: "Test phone" }));
vi.mock("expo-secure-store", () => ({}));
vi.mock("../lib/native/android-control", () => ({
  ANDROID_BRIDGE_CAPABILITIES: [],
  dispatchAndroidBridge: vi.fn(),
  isAndroidControlAvailable: () => true,
}));

import * as MobileSecureStorage from "../persistence/mobile-secure-storage";
import * as MobileStorage from "../persistence/mobile-storage";
import { getAndroidBridgeSnapshot, layerAndroidBridge } from "./android-bridge";

describe("mobile Android bridge", () => {
  it.effect("waits for the persisted device identity before connecting", () =>
    Effect.gen(function* () {
      const environmentId = EnvironmentId.make("android-bridge-test");
      const entries = yield* SubscriptionRef.make(new Map([[environmentId, {}]]));
      const registry = EnvironmentRegistry.EnvironmentRegistry.of({
        entries,
        followStream: () => Stream.concat(Stream.succeed({ _tag: "connected" }), Stream.never),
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
});

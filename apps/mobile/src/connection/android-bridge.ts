import { EnvironmentRegistry } from "@t3tools/client-runtime/connection";
import { request, subscribe } from "@t3tools/client-runtime/rpc";
import { type EnvironmentId, WS_METHODS } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import Constants from "expo-constants";
import * as Device from "expo-device";

import {
  ANDROID_BRIDGE_CAPABILITIES,
  dispatchAndroidBridge,
  isAndroidControlAvailable,
} from "../lib/native/android-control";
import * as MobileStorage from "../persistence/mobile-storage";

const RESPOND_TIMEOUT_MS = 15_000;

const connectedEnvironments = new Set<EnvironmentId>();
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function getAndroidBridgeConnectedCount(): number {
  return connectedEnvironments.size;
}

export function subscribeAndroidBridgeState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function resolveDeviceName(): string {
  const parts = [Device.manufacturer, Device.modelName ?? Device.deviceName]
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part));
  if (parts.length === 0) return "Android phone";
  if (parts.length === 2 && parts[1]!.toLowerCase().startsWith(parts[0]!.toLowerCase())) {
    return parts[1]!;
  }
  return parts.join(" ");
}

export const layerAndroidBridge = Layer.effectDiscard(
  Effect.gen(function* () {
    if (!isAndroidControlAvailable()) {
      return;
    }

    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    const storage = yield* MobileStorage.MobileStorage;
    const clientId = yield* storage.loadOrCreateAgentAwarenessDeviceId.pipe(
      Effect.map((deviceId) => `t3plus-${deviceId}`),
      Effect.orElseSucceed(() => "t3plus-android"),
    );
    const deviceName = resolveDeviceName();
    const appVersion = Constants.expoConfig?.version ?? "2.4.0";

    const activeFibers = new Map<EnvironmentId, Fiber.Fiber<void, never>>();

    const startEnvironmentBridge = (environmentId: EnvironmentId) =>
      registry
        .followStream(
          environmentId,
          subscribe(
            WS_METHODS.phoneBridgeConnect,
            {
              clientId,
              deviceName,
              appVariant: "plus",
              platform: "android",
              appVersion,
              capabilities: [...ANDROID_BRIDGE_CAPABILITIES],
            },
            {
              retryExpectedFailureAfter: "30 seconds",
              onExpectedFailure: () =>
                Effect.sync(() => {
                  if (connectedEnvironments.delete(environmentId)) {
                    notifyListeners();
                  }
                }),
            },
          ),
        )
        .pipe(
          Stream.runForEach((event) => {
            if (event._tag === "connected") {
              return Effect.sync(() => {
                if (!connectedEnvironments.has(environmentId)) {
                  connectedEnvironments.add(environmentId);
                  notifyListeners();
                }
              });
            }
            return Effect.promise(() => dispatchAndroidBridge(event.method, event.params)).pipe(
              Effect.flatMap((reply) =>
                registry
                  .run(
                    environmentId,
                    request(WS_METHODS.phoneBridgeRespond, {
                      requestId: event.requestId,
                      ok: reply.ok,
                      ...(reply.result !== undefined ? { result: reply.result } : {}),
                      ...(reply.error !== undefined ? { error: reply.error } : {}),
                    }),
                  )
                  .pipe(Effect.timeout(`${RESPOND_TIMEOUT_MS} millis`), Effect.ignoreCause),
              ),
              Effect.forkDetach,
              Effect.asVoid,
            );
          }),
          Effect.ensuring(
            Effect.sync(() => {
              if (connectedEnvironments.delete(environmentId)) {
                notifyListeners();
              }
            }),
          ),
          Effect.ignoreCause,
        );

    const reconcile = Effect.fn("mobile.androidBridge.reconcile")(function* (
      entries: ReadonlyMap<EnvironmentId, unknown>,
    ) {
      for (const [envId, fiber] of activeFibers) {
        if (!entries.has(envId)) {
          activeFibers.delete(envId);
          yield* Fiber.interrupt(fiber).pipe(Effect.ignoreCause);
        }
      }
      for (const envId of entries.keys()) {
        if (!activeFibers.has(envId)) {
          const fiber = yield* Effect.forkScoped(startEnvironmentBridge(envId));
          activeFibers.set(envId, fiber);
        }
      }
    });

    const initialEntries = yield* SubscriptionRef.get(registry.entries);
    yield* reconcile(initialEntries);

    yield* SubscriptionRef.changes(registry.entries).pipe(
      Stream.runForEach((entries) => reconcile(entries)),
      Effect.forkScoped,
    );
  }),
);

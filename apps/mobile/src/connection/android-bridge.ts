import { EnvironmentRegistry } from "@t3tools/client-runtime/connection";
import { request, subscribe } from "@t3tools/client-runtime/rpc";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PhoneBridgeRequestCaller } from "@t3tools/contracts/phoneBridge";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import Constants from "expo-constants";
import * as Device from "expo-device";

import { beginForegroundHandoff } from "../lib/foreground-handoff";
import {
  ANDROID_BRIDGE_CAPABILITIES,
  dispatchAndroidBridge,
  getAndroidMailboxPublicJwk,
  getAndroidMailboxStatus,
  isAndroidControlAvailable,
  isAndroidUpdateMailboxAvailable,
  removeAndroidMailboxEnrollment,
  saveAndroidMailboxEnrollment,
  setAndroidBackgroundUpdatesEnabled,
} from "../lib/native/android-control";
import * as MobileStorage from "../persistence/mobile-storage";

const RESPOND_TIMEOUT_MS = 15_000;
const BRIDGE_RETRY_DELAY = "10 seconds";

export interface AndroidBridgeSnapshot {
  readonly connectedCount: number;
  readonly connectedEnvironmentIds: readonly EnvironmentId[];
  readonly deviceName: string;
  readonly clientId: string | null;
  readonly identityUnavailable: boolean;
  readonly reconnecting: boolean;
}

const connectedEnvironments = new Set<EnvironmentId>();
const listeners = new Set<() => void>();
let currentDeviceName = "Android phone";
let currentClientId: string | null = null;
let identityUnavailable = false;
let reconnecting = false;
let triggerReconnect: (() => void) | null = null;
let triggerMailboxToggle: ((enabled: boolean) => Promise<void>) | null = null;

let cachedSnapshot: AndroidBridgeSnapshot = {
  connectedCount: 0,
  connectedEnvironmentIds: [],
  deviceName: currentDeviceName,
  clientId: currentClientId,
  identityUnavailable,
  reconnecting: false,
};

function rebuildSnapshot(): void {
  cachedSnapshot = {
    connectedCount: connectedEnvironments.size,
    connectedEnvironmentIds: Array.from(connectedEnvironments),
    deviceName: currentDeviceName,
    clientId: currentClientId,
    identityUnavailable,
    reconnecting,
  };
}

function notifyListeners(): void {
  rebuildSnapshot();
  for (const listener of listeners) {
    listener();
  }
}

export function getAndroidBridgeConnectedCount(): number {
  return cachedSnapshot.connectedCount;
}

export function getAndroidBridgeSnapshot(): AndroidBridgeSnapshot {
  return cachedSnapshot;
}

export function subscribeAndroidBridgeState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function reconnectAndroidBridge(): void {
  triggerReconnect?.();
}

export async function setAndroidBridgeBackgroundUpdatesEnabled(enabled: boolean): Promise<void> {
  if (triggerMailboxToggle) {
    await triggerMailboxToggle(enabled);
    return;
  }
  await setAndroidBackgroundUpdatesEnabled(enabled);
}

function resolveDeviceName(): string {
  const parts = [Device.manufacturer, Device.modelName ?? Device.deviceName]
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part));
  // oxlint-disable-next-line t3code/no-untranslated-copy -- protocol fallback device name sent to the server
  if (parts.length === 0) return "Android phone";
  if (parts.length === 2 && parts[1]!.toLowerCase().startsWith(parts[0]!.toLowerCase())) {
    return parts[1]!;
  }
  return parts.join(" ");
}

// The server knows the caller's thread; this app knows which environment the request came over.
function withEnvironmentFallback(
  caller: PhoneBridgeRequestCaller | undefined,
  environmentId: EnvironmentId,
  label: string | undefined,
): PhoneBridgeRequestCaller {
  return {
    ...caller,
    environmentId: caller?.environmentId ?? environmentId,
    ...(caller?.environmentName === undefined && label !== undefined && label !== ""
      ? { environmentName: label }
      : {}),
  };
}

export const layerAndroidBridge = Layer.effectDiscard(
  Effect.gen(function* () {
    if (!isAndroidControlAvailable()) {
      return;
    }

    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    const storage = yield* MobileStorage.MobileStorage;
    const deviceName = resolveDeviceName();
    const appVersion = Constants.expoConfig?.version ?? "2.5.0";

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        currentClientId = null;
        identityUnavailable = false;
        reconnecting = false;
        notifyListeners();
      }),
    );

    currentDeviceName = deviceName;
    const clientId = yield* storage.loadOrCreateAgentAwarenessDeviceId.pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          if (!identityUnavailable) {
            identityUnavailable = true;
            notifyListeners();
          }
        }),
      ),
      // oxlint-disable-next-line t3code/no-unbounded-retry -- the bridge identity is read until the Android service answers; a spaced loop stops with the scope
      Effect.retry(Schedule.spaced(BRIDGE_RETRY_DELAY)),
      Effect.map((deviceId) => `t3plus-${deviceId}`),
    );

    currentClientId = clientId;
    identityUnavailable = false;
    notifyListeners();

    const activeFibers = new Map<EnvironmentId, Fiber.Fiber<void, never>>();
    const reconnectQueue = yield* Queue.sliding<void>(1);
    const layerScope = yield* Scope.Scope;

    const enrollMailboxForEnvironment = Effect.fn("mobile.androidBridge.enrollMailbox")(function* (
      environmentId: EnvironmentId,
    ) {
      if (!isAndroidUpdateMailboxAvailable()) return;
      const status = yield* Effect.promise(() => getAndroidMailboxStatus());
      if (status?.enabled === false) {
        // Propagate offline disable to hosts that reconnect later so stale server enrollments are revoked.
        yield* registry
          .run(environmentId, request(WS_METHODS.phoneBridgeMailboxRevoke, { clientId }))
          .pipe(Effect.timeout(`${RESPOND_TIMEOUT_MS} millis`), Effect.ignoreCause);
        return;
      }
      const existing = status?.enrollments.find(
        (entry) => entry.environmentId === environmentId && !entry.authRevoked,
      );
      const publicJwk = yield* Effect.promise(() => getAndroidMailboxPublicJwk(environmentId));
      if (!publicJwk) return;
      const enrolled = yield* registry
        .run(
          environmentId,
          request(WS_METHODS.phoneBridgeMailboxEnroll, {
            clientId,
            deviceName,
            appVariant: "plus",
            appVersion,
            publicJwk,
            ...(existing ? { currentEnrollmentId: existing.enrollmentId } : {}),
          }),
        )
        .pipe(Effect.timeout(`${RESPOND_TIMEOUT_MS} millis`));
      yield* Effect.promise(() => saveAndroidMailboxEnrollment(enrolled));
    });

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
                const changed = !connectedEnvironments.has(environmentId) || reconnecting;
                connectedEnvironments.add(environmentId);
                reconnecting = false;
                if (changed) {
                  notifyListeners();
                }
              }).pipe(
                // Refresh mailbox enrollment & trigger immediate WorkManager drain on every WS reconnect.
                Effect.andThen(
                  Effect.forkIn(
                    enrollMailboxForEnvironment(environmentId).pipe(Effect.ignoreCause),
                    layerScope,
                  ),
                ),
                Effect.asVoid,
              );
            }
            return Effect.acquireUseRelease(
              // A restart into an update waits until the agent has its reply.
              Effect.sync(beginForegroundHandoff),
              () =>
                SubscriptionRef.get(registry.entries).pipe(
                  Effect.flatMap((entries) =>
                    Effect.promise(async () => {
                      if (event.method === "files" && event.params) {
                        const action = (event.params as Record<string, unknown>).action;
                        if (
                          action === "uploadToServer" ||
                          action === "uploadStatus" ||
                          action === "uploadCancel"
                        ) {
                          const { handleVaultBridgeFilesAction } =
                            await import("../features/camera/vaultUploadBridge");
                          const handled = await handleVaultBridgeFilesAction(
                            environmentId,
                            event.params as Record<string, unknown>,
                          );
                          if (handled) return handled;
                        }
                      }
                      return dispatchAndroidBridge(
                        event.method,
                        event.params,
                        withEnvironmentFallback(
                          event.caller,
                          environmentId,
                          entries.get(environmentId)?.target?.label,
                        ),
                      );
                    }),
                  ),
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
                ),
              (endHandoff) => Effect.sync(endHandoff),
            ).pipe(Effect.forkDetach, Effect.asVoid);
          }),
          Effect.ensuring(
            Effect.sync(() => {
              if (connectedEnvironments.delete(environmentId)) {
                notifyListeners();
              }
            }),
          ),
          Effect.ignoreCause,
          Effect.repeat(Schedule.spaced(BRIDGE_RETRY_DELAY)),
          Effect.asVoid,
        );

    const reconcile = Effect.fn("mobile.androidBridge.reconcile")(function* (
      entries: ReadonlyMap<EnvironmentId, unknown>,
    ) {
      for (const [envId, fiber] of activeFibers) {
        if (!entries.has(envId)) {
          activeFibers.delete(envId);
          yield* Fiber.interrupt(fiber).pipe(Effect.ignoreCause);
          yield* Effect.promise(() => removeAndroidMailboxEnrollment(envId)).pipe(
            Effect.ignoreCause,
          );
        }
      }
      for (const envId of entries.keys()) {
        if (!activeFibers.has(envId)) {
          const fiber = yield* Effect.forkScoped(startEnvironmentBridge(envId));
          activeFibers.set(envId, fiber);
        }
      }
    });

    const forceReconnectAll = Effect.fn("mobile.androidBridge.forceReconnectAll")(function* () {
      reconnecting = true;
      connectedEnvironments.clear();
      notifyListeners();
      for (const [envId, fiber] of activeFibers) {
        activeFibers.delete(envId);
        yield* Fiber.interrupt(fiber).pipe(Effect.ignoreCause);
      }
      const entries = yield* SubscriptionRef.get(registry.entries);
      yield* reconcile(entries);
      if (entries.size === 0) {
        reconnecting = false;
        notifyListeners();
      }
    });

    const runWithContext = Effect.runPromiseWith(yield* Effect.context<never>());

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        triggerReconnect = () => {
          Queue.offerUnsafe(reconnectQueue, undefined);
        };
        triggerMailboxToggle = async (enabled: boolean) => {
          const targets = Array.from(connectedEnvironments);
          if (!enabled) {
            await Promise.allSettled(
              targets.map((envId) =>
                runWithContext(
                  registry
                    .run(envId, request(WS_METHODS.phoneBridgeMailboxRevoke, { clientId }))
                    .pipe(Effect.timeout("5 seconds"), Effect.ignoreCause),
                ),
              ),
            );
            await setAndroidBackgroundUpdatesEnabled(false);
          } else {
            await setAndroidBackgroundUpdatesEnabled(true);
            await Promise.allSettled(
              targets.map((envId) =>
                runWithContext(enrollMailboxForEnvironment(envId).pipe(Effect.ignoreCause)),
              ),
            );
          }
        };
      }),
      () =>
        Effect.sync(() => {
          triggerReconnect = null;
          triggerMailboxToggle = null;
        }),
    );

    const initialEntries = yield* SubscriptionRef.get(registry.entries);
    yield* reconcile(initialEntries);

    yield* SubscriptionRef.changes(registry.entries).pipe(
      Stream.runForEach((entries) => reconcile(entries)),
      Effect.forkScoped,
    );

    yield* Stream.fromQueue(reconnectQueue).pipe(
      Stream.runForEach(() => forceReconnectAll()),
      Effect.forkScoped,
    );
  }).pipe(Effect.forkScoped, Effect.asVoid),
);

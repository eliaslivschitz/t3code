import { EnvironmentRegistry, EnvironmentSupervisor } from "@t3tools/client-runtime/connection";
import { Discovery } from "@t3tools/client-runtime/relay";
import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { DeviceEventEmitter, NativeModules } from "react-native";

import { connectionAtomRuntime } from "../../connection/runtime";
import { addressOutsideApp } from "../../lib/addressOutsideApp";
import { appAtomRegistry } from "../../state/atom-registry";
import { decodeLiteRequest, LiteConnectionError, liteConnectionErrorKey } from "./litePair";

export const issueLiteGrant = Effect.gen(function* () {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const state = yield* SubscriptionRef.get(supervisor.state);
  const prepared = yield* SubscriptionRef.get(supervisor.prepared);
  if (state.phase !== "connected" || Option.isNone(prepared)) {
    return yield* new LiteConnectionError({ code: "not_connected" });
  }
  const [{ credential }, response] = yield* executeConnectedEnvironmentHttpRequest({
    group: "auth",
    method: "POST",
    url: (urls) => urls.pairingCredential(),
    timeoutMs: 8_000,
    request: ({ client, headers }) =>
      client.pairingCredential({
        headers,
        responseMode: "decoded-and-response",
        payload: {
          // oxlint-disable-next-line t3code/no-untranslated-copy -- product name stored in the host access list
          label: "T3 Lite",
          scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
        },
      }),
  });
  // Relay authorization can select a fresh origin while minting the grant.
  return {
    environmentId: prepared.value.environmentId,
    httpBaseUrl: new URL("/", response.request.url).href,
    credential,
  };
});

async function answer(raw: string) {
  const { environmentId } = decodeLiteRequest(raw);
  const context = await Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, connectionAtomRuntime),
  );
  return Effect.runPromise(
    Effect.gen(function* () {
      const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
      const grant = yield* registry.run(EnvironmentId.make(environmentId), issueLiteGrant);
      const discovery = yield* Discovery.RelayEnvironmentDiscovery;
      const relay = yield* SubscriptionRef.get(discovery.state);
      // T3 Lite has a Tailscale of its own, which can be signed out. It learns the other addresses
      // from the server.
      return {
        ...grant,
        httpBaseUrl: addressOutsideApp(relay, grant.environmentId, grant.httpBaseUrl),
      };
    }).pipe(
      Effect.catchTags({
        EnvironmentNotRegisteredError: () =>
          Effect.fail(new LiteConnectionError({ code: "not_connected" })),
      }),
      Effect.provide(context),
    ),
  );
}

interface LiteConnectionHost {
  setLiteConnectionReady(ready: boolean): void;
  completeLiteConnection(id: string, response: string | null, error: string | null): void;
}

export function installLitePairHost(): () => void {
  const mod = NativeModules.T3PlusAndroidControl as LiteConnectionHost | undefined;
  if (!mod?.setLiteConnectionReady) return () => {};
  const subscription = DeviceEventEmitter.addListener(
    "t3LiteConnection",
    ({ id, request }: { id: string; request: string }) => {
      void answer(request).then(
        (result) => mod.completeLiteConnection(id, JSON.stringify(result), null),
        (error: unknown) => mod.completeLiteConnection(id, null, liteConnectionErrorKey(error)),
      );
    },
  );
  mod.setLiteConnectionReady(true);
  return () => {
    mod.setLiteConnectionReady(false);
    subscription.remove();
  };
}

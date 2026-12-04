import {
  RemoteEnvironmentAuthorization,
  resolveRemoteDpopWebSocketConnectionUrl,
  resolveRemoteWebSocketConnectionUrl,
} from "@t3tools/client-runtime/authorization";
import { EnvironmentRegistry, EnvironmentSupervisor } from "@t3tools/client-runtime/connection";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import { EnvironmentId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { HttpMethod } from "effect/http";
import { AtomRegistry } from "effect/reactivity";
import { DeviceEventEmitter, NativeModules } from "react-native";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  answerLiteRequest,
  decodeLiteRequest,
  LiteConnectionError,
  liteConnectionErrorKey,
} from "./litePair";

async function answer(raw: string) {
  const request = decodeLiteRequest(raw);
  const environmentId = EnvironmentId.make(request.environmentId);
  const context = await Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, connectionAtomRuntime),
  );
  const registry = Context.get(context, EnvironmentRegistry.EnvironmentRegistry);
  const live = await Effect.runPromise(
    registry
      .run(
        environmentId,
        Effect.gen(function* () {
          const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
          if ((yield* SubscriptionRef.get(supervisor.state)).phase !== "connected") return null;
          return Option.getOrNull(yield* SubscriptionRef.get(supervisor.prepared));
        }),
      )
      .pipe(Effect.orElseSucceed(() => null)),
  );
  const auth = live?.httpAuthorization;
  if (!live || !auth || auth._tag === "Delegated") throw new Error("not_connected");

  const remote = Context.get(context, RemoteEnvironmentAuthorization);
  const signer = Context.get(context, ManagedRelay.ManagedRelayDpopSigner);
  const currentAuth = Effect.gen(function* () {
    if (auth._tag === "Bearer") return auth;
    if (auth.directConnection) return yield* remote.authorizeDirectDpopHttp(auth.directConnection);
    const renewed = yield* remote.authorizeDpopHttp({ expectedEnvironmentId: environmentId });
    if (
      live.target._tag === "RelayConnectionTarget" &&
      new URL(renewed.httpBaseUrl).origin !== new URL(live.httpBaseUrl).origin
    ) {
      return yield* new LiteConnectionError({ code: "not_connected" });
    }
    return renewed.httpAuthorization;
  });

  return answerLiteRequest(request, {
    ...live,
    openSocket: () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const auth = yield* currentAuth;
          // The prepared socket's ticket and DPoP proof were consumed by Plus.
          const address = new URL(live.socketUrl);
          const endpoint = {
            wsBaseUrl: address.origin + address.pathname,
            httpBaseUrl: live.httpBaseUrl,
            clientMetadata: { label: "T3 Lite" },
          };
          return auth._tag === "Bearer"
            ? yield* resolveRemoteWebSocketConnectionUrl({ ...endpoint, bearerToken: auth.token })
            : yield* resolveRemoteDpopWebSocketConnectionUrl({
                ...endpoint,
                accessToken: auth.accessToken,
                createProof: signer.createProof,
              });
        }).pipe(Effect.provide(context)),
      ),
    headers: (method: HttpMethod.HttpMethod, url: string) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const auth = yield* currentAuth;
          if (auth._tag === "Bearer") return { authorization: "Bearer " + auth.token };
          const dpop = yield* signer.createProof({ method, url, accessToken: auth.accessToken });
          return { authorization: "DPoP " + auth.accessToken, dpop };
        }),
      ),
  });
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

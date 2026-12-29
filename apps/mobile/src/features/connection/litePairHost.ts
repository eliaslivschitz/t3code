import { EnvironmentRegistry, EnvironmentSupervisor } from "@t3tools/client-runtime/connection";
import { Discovery } from "@t3tools/client-runtime/relay";
import { executeConnectedEnvironmentHttpRequest } from "@t3tools/client-runtime/state/environmentHttpAuth";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { DeviceEventEmitter, NativeModules } from "react-native";

import { connectionAtomRuntime } from "../../connection/runtime";
import { addressOutsideApp } from "../../lib/addressOutsideApp";
import { appAtomRegistry } from "../../state/atom-registry";
import { isAssistantInbox } from "@t3tools/shared/assistantInbox";
import {
  sharedVoiceSettings,
  decodeLiteRequest,
  LiteConnectionError,
  liteConnectionErrorKey,
} from "./litePair";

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
  const request = decodeLiteRequest(raw);
  const environmentId = EnvironmentId.make(request.environmentId);
  const context = await Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, connectionAtomRuntime),
  );
  return Effect.runPromise(
    Effect.gen(function* () {
      const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
      if (request.operation === "assistant-preferences-v1") {
        const connected = yield* registry.run(
          environmentId,
          Effect.gen(function* () {
            const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
            return (yield* SubscriptionRef.get(supervisor.state)).phase === "connected";
          }),
        );
        if (!connected) return yield* new LiteConnectionError({ code: "not_connected" });
        return yield* Effect.tryPromise({
          try: async () => {
            const [
              { readEnvironmentScope },
              { environmentThreadShells },
              { mobileLiveNotebook },
              { liveLanguageCode },
            ] = await Promise.all([
              import("../../state/session"),
              import("../../state/threads"),
              import("../voice-input/geminiLiveNotebook"),
              import("@t3tools/client-runtime/voice-input"),
            ]);
            if (
              !readEnvironmentScope(environmentId, AuthAccessWriteScope) ||
              !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) ||
              !appAtomRegistry
                .get(environmentThreadShells.allThreadShellsAtom)
                .some(
                  (thread) => thread.environmentId === environmentId && isAssistantInbox(thread),
                )
            )
              throw new LiteConnectionError({ code: "denied" });
            const book = mobileLiveNotebook(true);
            const selected = request.select ?? book.provider();
            const prefs = book.preferences(selected);
            const response = sharedVoiceSettings(selected, {
              ...prefs,
              language: liveLanguageCode(prefs.language) ?? "",
            });
            if (request.select && request.select !== book.provider())
              book.selectProvider(request.select);
            return response;
          },
          catch: (cause) => new LiteConnectionError({ code: liteConnectionErrorKey(cause) }),
        });
      }
      const grant = yield* registry.run(environmentId, issueLiteGrant);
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

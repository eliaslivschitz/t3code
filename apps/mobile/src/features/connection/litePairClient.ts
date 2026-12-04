import {
  ConnectionOnboarding,
  CredentialStore,
  EnvironmentRegistry,
  credentialConnectionId,
} from "@t3tools/client-runtime/connection";
import { Persistence } from "@t3tools/client-runtime/platform";
import { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { requireOptionalNativeModule } from "expo";

import { liteEnvironmentId } from "./lite";
import {
  decodeLiteGrant,
  LiteConnectionError,
  liteConnectionErrorKey,
  liteHandoffRequest,
} from "./litePair";

interface LiteConnectionModule {
  requestConnection(request: string): Promise<string>;
}

export const ensureLiteSession = Effect.fn("mobile.ensureLiteSession")(function* () {
  const environmentId = EnvironmentId.make(liteEnvironmentId);
  const targets = yield* Persistence.ConnectionTargetStore;
  for (const target of yield* targets.list) {
    if (target.environmentId !== environmentId || target._tag !== "BearerConnectionTarget")
      continue;
    const credentials = yield* CredentialStore.ConnectionCredentialStore;
    const credential = yield* credentials.get(credentialConnectionId(target.connectionId));
    if (Option.isSome(credential)) {
      if ((yield* targets.listDisabled).includes(environmentId)) {
        const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
        yield* registry.setEnabled(environmentId, true);
      }
      return environmentId;
    }
  }

  const grant = yield* Effect.tryPromise({
    try: async () => {
      const mod = requireOptionalNativeModule<LiteConnectionModule>("T3LiteConnection");
      if (!mod) throw new LiteConnectionError({ code: "plus_missing" });
      const raw = await mod.requestConnection(liteHandoffRequest);
      return decodeLiteGrant(raw);
    },
    catch: (cause) => new LiteConnectionError({ code: liteConnectionErrorKey(cause) }),
  });

  const onboarding = yield* ConnectionOnboarding.ConnectionOnboarding;
  return yield* onboarding.registerPairing({
    expectedEnvironmentId: environmentId,
    host: grant.httpBaseUrl,
    pairingCode: grant.credential,
    requireDpop: true,
  });
});

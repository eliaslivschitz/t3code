import {
  exchangeRemoteDpopAccessToken,
  type RemoteEnvironmentAuthError,
} from "@t3tools/client-runtime/authorization";
import {
  BearerConnectionProfile,
  ConnectionOnboarding,
  CredentialStore,
  DpopConnectionCredential,
  EnvironmentRegistry,
  ProfileStore,
  credentialConnectionId,
  type ConnectionCredential,
} from "@t3tools/client-runtime/connection";
import {
  environmentEndpointUrl,
  fetchRemoteEnvironmentDescriptor,
} from "@t3tools/client-runtime/environment";
import { Persistence } from "@t3tools/client-runtime/platform";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import { AuthAccessTokenType } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { requireOptionalNativeModule } from "expo";

import { liteEnvironmentId } from "./lite";
import {
  decodeLiteGrant,
  LiteConnectionError,
  liteConnectionErrorKey,
  liteHandoffRequest,
  parseLitePairingInput,
} from "./litePair";

interface LiteConnectionModule {
  requestConnection(request: string): Promise<string>;
}

interface SavedLiteSession {
  readonly connectionId: string;
  readonly httpBaseUrl: string;
  readonly credential: ConnectionCredential;
}

/** `replace` must obtain a new session. `replace-or-keep` keeps the saved one when Plus cannot. */
type SavedLiteDecision = "keep" | "replace" | "replace-or-keep";

const SAVED_SESSION_PROBE_MS = 6_000;
const isBearerProfile = Schema.is(BearerConnectionProfile);

const findSavedLiteSession = Effect.fn("mobile.findSavedLiteSession")(function* (
  environmentId: EnvironmentId,
) {
  const targets = yield* Persistence.ConnectionTargetStore;
  const credentials = yield* CredentialStore.ConnectionCredentialStore;
  const profiles = yield* ProfileStore.ConnectionProfileStore;
  for (const target of yield* targets.list) {
    if (target.environmentId !== environmentId || target._tag !== "BearerConnectionTarget")
      continue;
    // A learned route borrows another route's credential, so it is not the saved session.
    if (credentialConnectionId(target.connectionId) !== target.connectionId) continue;
    const credential = yield* credentials.get(target.connectionId);
    if (Option.isNone(credential)) continue;
    const profile = yield* profiles.get(target.connectionId);
    const httpBaseUrl =
      Option.isSome(profile) && isBearerProfile(profile.value) ? profile.value.httpBaseUrl : "";
    return {
      connectionId: target.connectionId,
      httpBaseUrl,
      credential: credential.value,
    } satisfies SavedLiteSession;
  }
  return null;
});

function credentialRejected(error: RemoteEnvironmentAuthError): boolean {
  switch (error._tag) {
    case "EnvironmentAuthInvalidError":
    case "EnvironmentScopeRequiredError":
    case "EnvironmentOperationForbiddenError":
      return true;
    default:
      return false;
  }
}

function savedHostVerdict(error: RemoteEnvironmentAuthError): "stale" | "unreachable" {
  switch (error._tag) {
    case "EnvironmentResourceNotFoundError":
    case "RemoteEnvironmentAuthInvalidJsonError":
    case "EnvironmentRequestInvalidError":
    case "EnvironmentAuthInvalidError":
      return "stale";
    case "RemoteEnvironmentAuthUndeclaredStatusError":
      return error.status >= 500 ? "unreachable" : "stale";
    default:
      return "unreachable";
  }
}

const renewSavedLiteSession = Effect.fn("mobile.renewSavedLiteSession")(function* (
  saved: SavedLiteSession & { readonly credential: DpopConnectionCredential },
) {
  const signer = yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner);
  if (Option.isNone(signer)) return "unreachable" as const;
  const proof = yield* signer.value
    .createProof({
      method: "POST",
      url: environmentEndpointUrl(saved.httpBaseUrl, "/oauth/token"),
    })
    .pipe(Effect.option);
  if (Option.isNone(proof)) return "unreachable" as const;
  const exchanged = yield* exchangeRemoteDpopAccessToken({
    httpBaseUrl: saved.httpBaseUrl,
    credential: saved.credential.accessToken,
    credentialType: AuthAccessTokenType,
    dpopProof: proof.value,
    timeoutMs: SAVED_SESSION_PROBE_MS,
  }).pipe(Effect.result);
  if (Result.isFailure(exchanged)) {
    return credentialRejected(exchanged.failure) ? ("stale" as const) : ("unreachable" as const);
  }
  const credentials = yield* CredentialStore.ConnectionCredentialStore;
  yield* credentials.put(
    saved.connectionId,
    new DpopConnectionCredential({
      accessToken: exchanged.success.access_token,
      expiresAtEpochMs: (yield* Clock.currentTimeMillis) + exchanged.success.expires_in * 1_000,
    }),
  );
  return "fresh" as const;
});

const classifySavedLiteSession = Effect.fn("mobile.classifySavedLiteSession")(function* (
  saved: SavedLiteSession,
  environmentId: EnvironmentId,
) {
  if (
    saved.credential._tag !== "DpopConnectionCredential" ||
    saved.credential.accessToken === "" ||
    saved.httpBaseUrl === ""
  ) {
    return "replace" as const;
  }
  const probed = yield* fetchRemoteEnvironmentDescriptor({
    httpBaseUrl: saved.httpBaseUrl,
    timeoutMs: SAVED_SESSION_PROBE_MS,
  }).pipe(Effect.result);
  if (Result.isFailure(probed)) {
    return savedHostVerdict(probed.failure) === "stale"
      ? ("replace" as const)
      : ("replace-or-keep" as const);
  }
  if (probed.success.environmentId !== environmentId) return "replace" as const;
  // Local expiry cannot reveal a revoked session. Renewal also proves Lite still owns its key.
  const renewed = yield* renewSavedLiteSession({ ...saved, credential: saved.credential });
  if (renewed === "fresh") return "keep" as const;
  return renewed === "stale" ? ("replace" as const) : ("replace-or-keep" as const);
});

const enableLiteEnvironment = Effect.fn("mobile.enableLiteEnvironment")(function* (
  environmentId: EnvironmentId,
) {
  const targets = yield* Persistence.ConnectionTargetStore;
  if (!(yield* targets.listDisabled).includes(environmentId)) return;
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  yield* registry.setEnabled(environmentId, true);
});

const requestLiteHandoff = Effect.fn("mobile.requestLiteHandoff")(function* (
  environmentId: EnvironmentId,
) {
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

export const registerLitePairingLink = Effect.fn("mobile.registerLitePairingLink")(function* (
  input: string,
) {
  const target = parseLitePairingInput(input);
  if (!target) {
    return yield* new LiteConnectionError({ code: "failed" });
  }
  const environmentId = EnvironmentId.make(liteEnvironmentId);
  const onboarding = yield* ConnectionOnboarding.ConnectionOnboarding;
  const registered = yield* onboarding.registerPairing({
    expectedEnvironmentId: environmentId,
    host: target.httpBaseUrl,
    pairingCode: target.credential,
    requireDpop: true,
  });
  yield* enableLiteEnvironment(environmentId);
  return registered;
});

export const ensureLiteSession = Effect.fn("mobile.ensureLiteSession")(function* () {
  const environmentId = EnvironmentId.make(liteEnvironmentId);
  const saved = yield* findSavedLiteSession(environmentId);
  const decision: SavedLiteDecision =
    saved === null ? "replace" : yield* classifySavedLiteSession(saved, environmentId);
  if (decision === "keep") {
    yield* enableLiteEnvironment(environmentId);
    return environmentId;
  }
  const replaced = yield* requestLiteHandoff(environmentId).pipe(Effect.exit);
  if (Exit.isSuccess(replaced)) return replaced.value;
  // A host that does not answer can be offline. Plus replaces that session only
  // when the handoff succeeds, so a closed Plus app leaves the saved session to retry.
  if (decision === "replace-or-keep") {
    yield* enableLiteEnvironment(environmentId);
    return environmentId;
  }
  return yield* Effect.failCause(replaced.cause);
});

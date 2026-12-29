import {
  exchangeRemoteDpopAccessToken,
  type RemoteEnvironmentAuthError,
} from "@t3tools/client-runtime/authorization";
import {
  BearerConnectionProfile,
  ConnectionOnboarding,
  type ConnectionRoute,
  CredentialStore,
  DpopConnectionCredential,
  EnvironmentRegistry,
  ProfileStore,
  credentialConnectionId,
  isNearbyAddress,
  sendsTokenInClear,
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

export async function requestFromPlus(request: string) {
  const mod = requireOptionalNativeModule<LiteConnectionModule>("T3LiteConnection");
  if (!mod) throw new LiteConnectionError({ code: "plus_missing" });
  return mod.requestConnection(request);
}

interface SavedLiteSession {
  readonly routeId: string;
  readonly credentialId: string;
  readonly httpBaseUrl: string;
  readonly credential: ConnectionCredential;
}

/** `replace` must obtain a new session. `replace-or-keep` keeps the saved one when Plus cannot. */
type SavedLiteDecision = "keep" | "replace" | "replace-or-keep";

const SAVED_SESSION_PROBE_MS = 6_000;
const SAVED_NEARBY_PROBE_MS = 1_500;
const isBearerProfile = Schema.is(BearerConnectionProfile);

const findSavedLiteSessions = Effect.fn("mobile.findSavedLiteSessions")(function* (
  environmentId: EnvironmentId,
) {
  const targets = yield* Persistence.ConnectionTargetStore;
  const credentials = yield* CredentialStore.ConnectionCredentialStore;
  const profiles = yield* ProfileStore.ConnectionProfileStore;
  const lastConnectedRoute = (yield* targets.listLastConnectedRoutes).get(environmentId);
  const environmentRoutes: ConnectionRoute[] = [];
  for (const target of yield* targets.list) {
    if (target.environmentId !== environmentId || target._tag !== "BearerConnectionTarget")
      continue;
    const profile = yield* profiles.get(target.connectionId);
    environmentRoutes.push({ target, profile });
  }
  const candidates: SavedLiteSession[] = [];
  const seenRouteKeys = new Set<string>();
  for (const route of environmentRoutes) {
    if (route.target._tag !== "BearerConnectionTarget") continue;
    if (sendsTokenInClear(environmentRoutes, route)) continue;
    const credentialId = credentialConnectionId(route.target.connectionId);
    const credential = yield* credentials.get(credentialId);
    if (Option.isNone(credential)) continue;
    const profile = Option.getOrNull(route.profile);
    const httpBaseUrl = profile && isBearerProfile(profile) ? profile.httpBaseUrl : "";
    const dedupeKey = `${credentialId}\n${httpBaseUrl}`;
    if (httpBaseUrl !== "" && seenRouteKeys.has(dedupeKey)) continue;
    if (httpBaseUrl !== "") seenRouteKeys.add(dedupeKey);
    candidates.push({
      routeId: route.target.connectionId,
      credentialId,
      httpBaseUrl,
      credential: credential.value,
    });
  }
  return candidates.sort((left, right) => {
    const leftLast = left.routeId === lastConnectedRoute ? 0 : 1;
    const rightLast = right.routeId === lastConnectedRoute ? 0 : 1;
    if (leftLast !== rightLast) return leftLast - rightLast;
    const leftHttps = left.httpBaseUrl.startsWith("https:") ? 0 : 1;
    const rightHttps = right.httpBaseUrl.startsWith("https:") ? 0 : 1;
    if (leftHttps !== rightHttps) return leftHttps - rightHttps;
    const leftExp =
      left.credential._tag === "DpopConnectionCredential" ? left.credential.expiresAtEpochMs : 0;
    const rightExp =
      right.credential._tag === "DpopConnectionCredential" ? right.credential.expiresAtEpochMs : 0;
    return rightExp - leftExp;
  });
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
  timeoutMs: number,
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
    timeoutMs,
  }).pipe(Effect.result);
  if (Result.isFailure(exchanged)) {
    return credentialRejected(exchanged.failure) ? ("stale" as const) : ("unreachable" as const);
  }
  const credentials = yield* CredentialStore.ConnectionCredentialStore;
  yield* credentials.put(
    saved.credentialId,
    new DpopConnectionCredential({
      accessToken: exchanged.success.access_token,
      expiresAtEpochMs: (yield* Clock.currentTimeMillis) + exchanged.success.expires_in * 1_000,
    }),
  );
  return "fresh" as const;
});

const classifySavedLiteSessions = Effect.fn("mobile.classifySavedLiteSessions")(function* (
  savedRoutes: ReadonlyArray<SavedLiteSession>,
  environmentId: EnvironmentId,
) {
  if (savedRoutes.length === 0) return "replace" as const;
  const registrations = yield* Effect.serviceOption(Persistence.ConnectionRegistrationStore);
  let sawUnreachable = false;
  for (const saved of savedRoutes) {
    if (
      saved.credential._tag !== "DpopConnectionCredential" ||
      saved.credential.accessToken === "" ||
      saved.httpBaseUrl === ""
    ) {
      continue;
    }
    const probeTimeoutMs = isNearbyAddress(saved.httpBaseUrl)
      ? SAVED_NEARBY_PROBE_MS
      : SAVED_SESSION_PROBE_MS;
    const probed = yield* fetchRemoteEnvironmentDescriptor({
      httpBaseUrl: saved.httpBaseUrl,
      timeoutMs: probeTimeoutMs,
    }).pipe(Effect.result);
    if (Result.isFailure(probed)) {
      if (savedHostVerdict(probed.failure) !== "stale") sawUnreachable = true;
      continue;
    }
    if (probed.success.environmentId !== environmentId) continue;
    // Local expiry cannot reveal a revoked session. Renewal also proves Lite still owns its key.
    const renewed = yield* renewSavedLiteSession(
      { ...saved, credential: saved.credential },
      probeTimeoutMs,
    );
    if (renewed === "fresh") {
      if (Option.isSome(registrations)) {
        yield* registrations.value
          .setLastConnectedRoute(environmentId, saved.routeId)
          .pipe(Effect.ignore);
      }
      return "keep" as const;
    }
    if (renewed === "stale") continue;
    sawUnreachable = true;
  }
  return sawUnreachable ? ("replace-or-keep" as const) : ("replace" as const);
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
      const raw = await requestFromPlus(liteHandoffRequest);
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
    replaceExistingRoutes: true,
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
    replaceExistingRoutes: true,
  });
  yield* enableLiteEnvironment(environmentId);
  return registered;
});

export const ensureLiteSession = Effect.fn("mobile.ensureLiteSession")(function* () {
  const environmentId = EnvironmentId.make(liteEnvironmentId);
  const savedRoutes = yield* findSavedLiteSessions(environmentId);
  const decision: SavedLiteDecision = yield* classifySavedLiteSessions(savedRoutes, environmentId);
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

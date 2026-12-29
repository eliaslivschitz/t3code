import {
  AuthWhatsAppReadScope,
  type AuthSessionState,
  sessionGrantsScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WhatsAppAccountInfo } from "@t3tools/contracts/whatsapp";
import type { EnvironmentConnectionPresentation } from "@t3tools/client-runtime/connection";
import * as AsyncResult from "effect/reactivity/AsyncResult";

export type WhatsAppCandidate = {
  readonly environmentId: EnvironmentId;
  readonly connectionPhase: EnvironmentConnectionPresentation["phase"];
  readonly session: AsyncResult.AsyncResult<AuthSessionState, unknown>;
  readonly account: AsyncResult.AsyncResult<typeof WhatsAppAccountInfo.Type, unknown> | null;
};

export type WhatsAppResolution =
  | { readonly status: "inactive" }
  | { readonly status: "empty" }
  | { readonly status: "loading" }
  | { readonly status: "forbidden" }
  | { readonly status: "unavailable" }
  | {
      readonly status: "ready";
      readonly environmentId: EnvironmentId;
      readonly account: typeof WhatsAppAccountInfo.Type;
    };

export function sameWhatsAppResolution(a: WhatsAppResolution, b: WhatsAppResolution): boolean {
  if (a.status !== b.status) return false;
  if (a.status !== "ready" || b.status !== "ready") return true;
  return (
    a.environmentId === b.environmentId &&
    a.account.supportsChatSync === b.account.supportsChatSync &&
    a.account.phone === b.account.phone &&
    a.account.sessionId === b.account.sessionId
  );
}

export function resolveWhatsAppEnvironment(
  candidates: ReadonlyArray<WhatsAppCandidate>,
): WhatsAppResolution {
  if (candidates.length === 0) return { status: "empty" };

  let anyPending = false;
  let anyDenied = false;
  let anyUnavailable = false;

  for (const candidate of candidates) {
    const phase = candidate.connectionPhase;
    if (phase === "connecting" || phase === "reconnecting") {
      anyPending = true;
      continue;
    }
    if (phase !== "connected") {
      anyUnavailable = true;
      continue;
    }

    const sessionValue = AsyncResult.getOrElse(candidate.session, () => null);
    const hasScope =
      candidate.session._tag !== "Failure" &&
      sessionValue !== null &&
      sessionGrantsScope(sessionValue, AuthWhatsAppReadScope);

    if (!hasScope) {
      if (candidate.session._tag === "Initial" || candidate.session.waiting) {
        anyPending = true;
      } else if (candidate.session._tag === "Success") {
        anyDenied = true;
      } else {
        anyUnavailable = true;
      }
      continue;
    }

    if (candidate.account === null) {
      anyPending = true;
      continue;
    }
    if (candidate.account._tag === "Success" && candidate.account.value) {
      return {
        status: "ready",
        environmentId: candidate.environmentId,
        account: candidate.account.value,
      };
    }
    if (candidate.account._tag === "Initial" || candidate.account.waiting) {
      anyPending = true;
    } else {
      anyUnavailable = true;
    }
  }

  if (anyPending) return { status: "loading" };
  if (anyDenied && !anyUnavailable) return { status: "forbidden" };
  return { status: "unavailable" };
}

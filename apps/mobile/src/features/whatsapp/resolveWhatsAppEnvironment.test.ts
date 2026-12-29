import { describe, expect, it } from "vite-plus/test";
import { AuthWhatsAppReadScope, type AuthSessionState } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WhatsAppAccount } from "@t3tools/contracts/whatsapp";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import {
  resolveWhatsAppEnvironment,
  sameWhatsAppResolution,
  type WhatsAppCandidate,
} from "./resolveWhatsAppEnvironment";

const envA = "env-a" as EnvironmentId;
const envB = "env-b" as EnvironmentId;

const accountA: WhatsAppAccount = { phone: "+972542666261", sessionId: "session-1" };

const makeSession = (scopes: ReadonlyArray<string>): AuthSessionState =>
  ({
    authenticated: true,
    sessionId: "sess",
    scopes,
  }) as unknown as AuthSessionState;

const permittedSession = AsyncResult.success(makeSession([AuthWhatsAppReadScope]));
const unpermittedSession = AsyncResult.success(makeSession(["orchestration:read"]));
const initialSession = AsyncResult.initial<AuthSessionState>();

describe("resolveWhatsAppEnvironment", () => {
  it("returns empty when no environments exist", () => {
    expect(resolveWhatsAppEnvironment([])).toEqual({ status: "empty" });
  });

  it("auto-selects the single working WhatsApp server even when other saved machines exist", () => {
    const candidates: WhatsAppCandidate[] = [
      {
        environmentId: envA,
        connectionPhase: "available",
        session: initialSession,
        account: null,
      },
      {
        environmentId: envB,
        connectionPhase: "connected",
        session: permittedSession,
        account: AsyncResult.success(accountA),
      },
    ];
    expect(resolveWhatsAppEnvironment(candidates)).toEqual({
      status: "ready",
      environmentId: envB,
      account: accountA,
    });
  });

  it("skips a connected server without OpenWA and picks the one with a valid account", () => {
    const candidates: WhatsAppCandidate[] = [
      {
        environmentId: envA,
        connectionPhase: "connected",
        session: permittedSession,
        account: AsyncResult.fail(new Error("unconfigured")),
      },
      {
        environmentId: envB,
        connectionPhase: "connected",
        session: permittedSession,
        account: AsyncResult.success(accountA),
      },
    ];
    expect(resolveWhatsAppEnvironment(candidates)).toEqual({
      status: "ready",
      environmentId: envB,
      account: accountA,
    });
  });

  it("does not spin forever on disabled or error saved machines", () => {
    expect(
      resolveWhatsAppEnvironment([
        {
          environmentId: envA,
          connectionPhase: "available",
          session: initialSession,
          account: null,
        },
        {
          environmentId: envB,
          connectionPhase: "error",
          session: initialSession,
          account: null,
        },
      ]),
    ).toEqual({ status: "unavailable" });
  });

  it("stays loading while a connecting machine or connected lookup is still settling", () => {
    expect(
      resolveWhatsAppEnvironment([
        {
          environmentId: envA,
          connectionPhase: "connecting",
          session: initialSession,
          account: null,
        },
      ]),
    ).toEqual({ status: "loading" });

    expect(
      resolveWhatsAppEnvironment([
        {
          environmentId: envA,
          connectionPhase: "connected",
          session: permittedSession,
          account: AsyncResult.initial<WhatsAppAccount>(true),
        },
      ]),
    ).toEqual({ status: "loading" });
  });

  it("returns forbidden only on confirmed scope denial, and unavailable on session lookup failure", () => {
    expect(
      resolveWhatsAppEnvironment([
        {
          environmentId: envA,
          connectionPhase: "connected",
          session: unpermittedSession,
          account: null,
        },
      ]),
    ).toEqual({ status: "forbidden" });

    expect(
      resolveWhatsAppEnvironment([
        {
          environmentId: envA,
          connectionPhase: "connected",
          session: AsyncResult.fail(new Error("timeout")),
          account: null,
        },
      ]),
    ).toEqual({ status: "unavailable" });
  });

  it("compares resolutions structurally", () => {
    expect(
      sameWhatsAppResolution(
        { status: "ready", environmentId: envA, account: { ...accountA } },
        { status: "ready", environmentId: envA, account: { ...accountA } },
      ),
    ).toBe(true);
    expect(sameWhatsAppResolution({ status: "loading" }, { status: "loading" })).toBe(true);
    expect(sameWhatsAppResolution({ status: "loading" }, { status: "unavailable" })).toBe(false);
  });
});

import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  McpCapabilityUnavailableError,
  PreviewAutomationUnavailableError,
} from "@t3tools/contracts/previewAutomation";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";

import * as McpInvocationContext from "./McpInvocationContext.ts";

it.effect("reports other missing capabilities with the neutral error", () => {
  const invocation: McpInvocationContext.McpInvocationScope = {
    environmentId: EnvironmentId.make("environment-1"),
    requestNamespace: "provider-session-1",
    thread: {
      threadId: ThreadId.make("thread-1"),
      providerSessionId: "provider-session-1",
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    client: undefined,
    capabilities: new Set(["preview"]),
    issuedAt: 1,
  };

  return Effect.gen(function* () {
    const error = yield* McpInvocationContext.requireMcpCapability("pull-requests").pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
      Effect.flip,
    );

    expect(error).toBeInstanceOf(McpCapabilityUnavailableError);
    expect(error).toMatchObject({
      capability: "pull-requests",
      threadId: invocation.thread?.threadId,
    });

    const scope = yield* McpInvocationContext.requireMcpCapability("preview").pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
    );
    expect(scope).toBe(invocation);
  });
});

it.effect("refuses thread-owned capabilities to a caller signed in from outside a thread", () => {
  const invocation: McpInvocationContext.McpInvocationScope = {
    environmentId: EnvironmentId.make("environment-1"),
    requestNamespace: "client:session-1",
    thread: undefined,
    client: { sessionId: "session-1", label: "Claude Code", access: "auto" },
    capabilities: new Set(["preview", "orchestration"]),
    issuedAt: 1,
  };

  return Effect.gen(function* () {
    const error = yield* McpInvocationContext.requireThreadMcpCapability("preview").pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
      Effect.flip,
    );
    expect(error).toBeInstanceOf(PreviewAutomationUnavailableError);
    expect(error).toMatchObject({ capability: "preview", environmentId: "environment-1" });
    expect(error.threadId).toBeUndefined();
  });
});

it("acts at an administrator's ceiling for a client approved above it", () => {
  const scope = (
    access: McpInvocationContext.McpClientCaller["access"],
    narrowedTo?: McpInvocationContext.ClientModes,
  ): McpInvocationContext.McpInvocationScope => ({
    environmentId: EnvironmentId.make("environment-1"),
    requestNamespace: "client:session-1",
    thread: undefined,
    client: { sessionId: "session-1", label: "Claude Code", access, narrowedTo },
    capabilities: new Set(["orchestration"]),
    issuedAt: 1,
  });
  const modes = (invocation: McpInvocationContext.McpInvocationScope, ceiling?: "auto") =>
    McpInvocationContext.clientModeCeiling(
      McpInvocationContext.withRuntimeModeCeiling(invocation, ceiling).client,
    );

  expect(modes(scope("full-access"), "auto")).toEqual({
    runtimeMode: "auto",
    interactionMode: "default",
  });
  // A narrower request and the approved mode still win below the ceiling.
  expect(
    modes(
      scope("full-access", { runtimeMode: "approval-required", interactionMode: "plan" }),
      "auto",
    ),
  ).toEqual({ runtimeMode: "approval-required", interactionMode: "plan" });
  expect(modes(scope("auto-accept-edits"), "auto").runtimeMode).toBe("auto-accept-edits");
  expect(modes(scope("full-access")).runtimeMode).toBe("full-access");
  // The scope says what the ceiling is, for a thread caller too.
  expect(
    McpInvocationContext.withRuntimeModeCeiling(scope("full-access"), "auto").runtimeModeCeiling,
  ).toBe("auto");
  expect(
    McpInvocationContext.withRuntimeModeCeiling(
      { ...scope("full-access"), client: undefined },
      "auto",
    ).runtimeModeCeiling,
  ).toBe("auto");
});

it.effect("hides t3_decide without a scope, for outside clients, or while unconfigured", () =>
  Effect.gen(function* () {
    expect(McpInvocationContext.hiddenWhileDecisionEngineUnconfigured()).toBe(false);

    const check = (invocation: McpInvocationContext.McpInvocationScope) =>
      Effect.sync(() => McpInvocationContext.hiddenWhileDecisionEngineUnconfigured()).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
      );

    const base: McpInvocationContext.McpInvocationScope = {
      environmentId: EnvironmentId.make("environment-1"),
      requestNamespace: "provider:session-1",
      thread: undefined,
      client: undefined,
      capabilities: new Set(["orchestration"]),
      issuedAt: 1,
    };

    expect(yield* check({ ...base, decisionEngine: false })).toBe(false);
    expect(
      yield* check({
        ...base,
        decisionEngine: true,
        client: { sessionId: "session-1", label: "External", access: "full-access" },
      }),
    ).toBe(false);
    expect(yield* check({ ...base, decisionEngine: true })).toBe(true);
  }),
);

it.effect("shows Magic Composer to orchestration threads, including subagents", () =>
  Effect.gen(function* () {
    const check = (invocation: McpInvocationContext.McpInvocationScope) =>
      Effect.sync(() => McpInvocationContext.hiddenWhileMagicComposerOff()).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
      );
    const base: McpInvocationContext.McpInvocationScope = {
      environmentId: EnvironmentId.make("environment-magic"),
      requestNamespace: "provider:magic",
      thread: {
        threadId: ThreadId.make("thread:magic"),
        providerSessionId: "provider:magic",
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      capabilities: new Set(["orchestration"]),
      magicComposer: true,
      issuedAt: 1,
    };

    expect(McpInvocationContext.hiddenWhileMagicComposerOff()).toBe(false);
    expect(yield* check(base)).toBe(true);
    expect(yield* check({ ...base, thread: undefined })).toBe(false);
    expect(yield* check({ ...base, capabilities: new Set() })).toBe(false);
    expect(yield* check({ ...base, magicComposer: false })).toBe(false);
    expect(yield* check({ ...base, thread: { ...base.thread!, subagent: true } })).toBe(true);
    expect(
      yield* check({
        ...base,
        client: { sessionId: "linked", label: "Linked", access: "auto", linked: true },
      }),
    ).toBe(false);
  }),
);

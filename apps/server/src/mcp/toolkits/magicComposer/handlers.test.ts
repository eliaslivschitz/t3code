import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { MagicComposerPreparedActionRef } from "@t3tools/contracts/magicComposer";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { CALM_HOST_PRESSURE } from "@t3tools/contracts/resourceTelemetry";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as McpSchema from "effect/ai/McpSchema";

import * as Environment from "../../../environment/ServerEnvironment.ts";
import * as HostResources from "../../../resourceTelemetry/HostResources.ts";
import * as MagicComposer from "../../../magicComposer/MagicComposer.ts";
import * as McpSignIn from "../../../mcpApps/McpSignIn.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Projects from "../../../project/ProjectService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as Settings from "../../../serverSettings.ts";
import * as EnvironmentHandlers from "../environment/handlers.ts";
import { EnvironmentToolkit } from "../environment/tools.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as MagicComposerHandlers from "./handlers.ts";
import { MagicComposerToolkit } from "./tools.ts";

const callerId = ThreadId.make("thread:magic-caller");
const siblingId = ThreadId.make("thread:magic-sibling");
const environmentId = EnvironmentId.make("environment:magic");
const providerInstanceId = ProviderInstanceId.make("codex");
const prepared = {
  actionId: "action:magic-test",
  revision: 0,
  environmentId,
  preparedId: "prepared-action-id-with-enough-entropy-123",
} satisfies MagicComposerPreparedActionRef;
const task = {
  id: "task:one",
  title: "Fix the issue",
  text: "Fix the issue in the sibling thread",
  start: 0,
  end: 37,
  sourceRanges: [
    { start: 0, end: 12 },
    { start: 20, end: 37 },
  ],
  sharedRanges: [{ start: 5, end: 8 }],
  modelSelection: {
    instanceId: providerInstanceId,
    model: "test-model",
    options: [{ id: "reasoningEffort", value: "private-option-value" }],
  },
  relation: "independent" as const,
  destination: {
    _tag: "thread" as const,
    threadId: siblingId,
    projectId: ProjectId.make("project:mcp-test"),
    title: "Sibling",
  },
  confidence: 0.9,
};

it.effect("only exposes compose and sends a verified approved proposal once", () =>
  Effect.gen(function* () {
    const sessions = yield* McpProviderSessions.McpProviderSessions;
    yield* sessions.showsApprovalRequests(providerInstanceId);
    const request = Ref.makeUnsafe<McpSchema.InputRequired | undefined>(undefined);
    const assessments: unknown[] = [];
    const reads: string[] = [];
    const deliveries: Array<{ readonly operation: string; readonly confirmed?: boolean }> = [];
    let nextPreparedId = prepared.preparedId;
    let activePrepared = prepared;
    const dependencies = Layer.mergeAll(
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId,
        requestNamespace: "provider:magic",
        thread: {
          threadId: callerId,
          providerSessionId: "provider:magic",
          providerInstanceId,
        },
        client: undefined,
        magicComposer: true,
        capabilities: new Set(["orchestration" as const]),
        issuedAt: 0,
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (threadId: ThreadId) => Effect.succeed(liveThreadShell(threadId)),
      }),
      Layer.mock(MagicComposer.MagicComposer)({
        assess: (input) => {
          assessments.push(input);
          activePrepared = {
            ...prepared,
            preparedId: nextPreparedId,
            actionId: input.intent?.actionId ?? prepared.actionId,
            revision: input.intent?.revision ?? prepared.revision,
          };
          return Effect.succeed({
            outcome: "propose",
            segments: [],
            tasks: [task],
            rulesRevision: "rules-1",
            latencyMs: 3,
            actionId: input.intent?.actionId ?? prepared.actionId,
            revision: input.intent?.revision ?? prepared.revision,
            environmentId,
            prepared: activePrepared,
          });
        },
        readAgentProposal: (_reference, _caller, text) => {
          reads.push(text);
          return Effect.succeed({
            outcome: "propose",
            segments: [],
            tasks: [task],
            rulesRevision: "rules-1",
            latencyMs: 1,
            actionId: activePrepared.actionId,
            revision: activePrepared.revision,
            environmentId,
          });
        },
        deliver: (input) => {
          deliveries.push({
            operation: input.operation,
            ...("confirmed" in input && input.confirmed !== undefined
              ? { confirmed: input.confirmed }
              : {}),
          });
          return Effect.succeed(
            input.operation === "validate"
              ? {
                  reference: activePrepared,
                  operation: "validate",
                  status: "valid",
                  replayed: false,
                  tasks: [],
                }
              : {
                  reference: activePrepared,
                  operation: "commit",
                  status: "committed",
                  replayed: false,
                  tasks: [
                    {
                      taskId: task.id,
                      status: "accepted",
                      environmentId,
                      threadId: siblingId,
                      replayed: false,
                    },
                  ],
                },
          );
        },
      }),
    );

    const call = (
      params: { readonly text: string; readonly clientRequestId?: string },
      reply?: {
        readonly action?: "accept" | "decline";
        readonly state: string;
      },
    ) =>
      Effect.gen(function* () {
        const toolkit = yield* MagicComposerToolkit;
        const context = McpSchema.McpRequestContext.of({
          clientId: 1,
          protocolVersion: "2026-07-28",
          clientCapabilities: new McpSchema.ClientCapabilities({ elicitation: {} }),
          ...(reply === undefined
            ? {}
            : {
                ...(reply.action === undefined
                  ? {}
                  : { inputResponses: { "magic-composer": { action: reply.action } } }),
                requestState: reply.state,
              }),
        });
        return yield* toolkit.handle("t3_magic_compose", params).pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.map((parts) => parts.at(-1)?.result),
          Effect.provideService(McpClientInput.McpClientInput, { request, sessions }),
          Effect.provideService(McpSchema.McpRequestContext, context),
        );
      }).pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(MagicComposerHandlers.layer).pipe(
            Layer.provideMerge(dependencies),
          ),
        ),
      );

    expect(Object.keys(MagicComposerToolkit.tools)).toEqual(["t3_magic_compose"]);
    const first = yield* call({
      text: "Fix the issue in the sibling thread",
      clientRequestId: "request-one",
    });
    expect(first).toMatchObject({ status: "approval_required" });
    const asked = Ref.getUnsafe(request);
    const message = String(asked?.inputRequests?.["magic-composer"]?.params?.message);
    expect(message).toContain("Approve Magic Composer operation");
    expect(message).toContain(siblingId);
    expect(message).toContain(
      "Part 1 of 1 · original characters 0 to 12 · original characters 20 to 37 · original characters 0 to 37 · shared characters 5 to 8",
    );
    expect(message).toContain(`${providerInstanceId}/test-model`);
    expect(message).not.toContain("Sibling");
    expect(message).not.toContain("private-option-value");
    expect(message).not.toContain(task.text);
    const state = asked?.requestState;
    expect(state).toBeDefined();
    const repeated = yield* call({
      text: "Fix the issue in the sibling thread",
      clientRequestId: "request-one",
    });
    expect(repeated).toMatchObject({ status: "approval_required" });
    expect(Ref.getUnsafe(request)?.requestState).toBe(state);
    const pending = yield* call(
      { text: "Fix the issue in the sibling thread", clientRequestId: "request-one" },
      { state: state! },
    );
    expect(pending).toMatchObject({ status: "approval_required" });
    yield* sessions.answerApprovalRequests(callerId, message, true);

    const second = yield* call(
      { text: "Fix the issue in the sibling thread", clientRequestId: "request-one" },
      { action: "accept", state: state! },
    );
    expect(second).toMatchObject({
      status: "sent",
      rulesRevision: "rules-1",
      tasks: [{ id: task.id, targetKind: "thread", targetId: siblingId, status: "sent" }],
    });
    expect(state).toContain("rules-1");
    expect(assessments).toHaveLength(2);
    expect(reads).toEqual([
      "Fix the issue in the sibling thread",
      "Fix the issue in the sibling thread",
    ]);
    expect(deliveries).toEqual([
      { operation: "validate", confirmed: true },
      { operation: "commit", confirmed: true },
    ]);

    nextPreparedId = "prepared-action-id-renewed-with-enough-entropy-456";
    const renewed = yield* call({
      text: "Fix the issue in the sibling thread",
      clientRequestId: "request-one",
    });
    expect(renewed).toMatchObject({ status: "approval_required" });
    const renewedRequest = Ref.getUnsafe(request);
    expect(renewedRequest?.requestState).not.toBe(state);
    expect(renewedRequest?.inputRequests?.["magic-composer"]?.params?.message).not.toBe(message);
  }).pipe(Effect.provide(McpProviderSessions.layer)),
);

it.effect("does not assess while Magic Composer is disabled", () =>
  Effect.gen(function* () {
    let assessed = false;
    const dependencies = Layer.mergeAll(
      Layer.succeed(McpInvocationContext.McpInvocationContext, {
        environmentId,
        requestNamespace: "provider:magic",
        thread: { threadId: callerId, providerSessionId: "provider:magic", providerInstanceId },
        client: undefined,
        magicComposer: false,
        capabilities: new Set(["orchestration" as const]),
        issuedAt: 0,
      }),
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (threadId: ThreadId) => Effect.succeed(liveThreadShell(threadId)),
      }),
      Layer.mock(MagicComposer.MagicComposer)({
        assess: () => {
          assessed = true;
          return Effect.succeed({ outcome: "send", segments: [], latencyMs: 0 });
        },
      }),
    );
    const request = Ref.makeUnsafe<McpSchema.InputRequired | undefined>(undefined);
    const result = yield* Effect.gen(function* () {
      const toolkit = yield* MagicComposerToolkit;
      return yield* toolkit
        .handle("t3_magic_compose", { text: "Do not call the decision engine" })
        .pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.provideService(McpClientInput.McpClientInput, { request }),
          Effect.provideService(
            McpSchema.McpRequestContext,
            McpSchema.McpRequestContext.of({
              clientId: 1,
              protocolVersion: "2026-07-28",
              clientCapabilities: new McpSchema.ClientCapabilities({ elicitation: {} }),
            }),
          ),
        );
    }).pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(MagicComposerHandlers.layer).pipe(
          Layer.provideMerge(dependencies),
        ),
      ),
    );
    expect(assessed).toBe(false);
    expect(Ref.getUnsafe(request)).toBeUndefined();
    expect(result).toBeDefined();
  }),
);

const magicScope = (subagent = false): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: "provider:magic",
  thread: {
    threadId: callerId,
    providerSessionId: "provider:magic",
    providerInstanceId,
    ...(subagent ? { subagent: true } : {}),
  },
  client: undefined,
  magicComposer: true,
  capabilities: new Set(["orchestration" as const]),
  issuedAt: 0,
});

const requestContext = McpSchema.McpRequestContext.of({
  clientId: 1,
  protocolVersion: "2026-07-28",
  clientCapabilities: new McpSchema.ClientCapabilities({ elicitation: {} }),
});

it.effect("lets a subagent consult without delivering or asking for approval", () =>
  Effect.gen(function* () {
    const assessments: Array<{ readonly dryRun?: boolean }> = [];
    let delivered = false;
    const result = yield* Effect.gen(function* () {
      const toolkit = yield* MagicComposerToolkit;
      return yield* toolkit
        .handle("t3_magic_compose", {
          text: "Fix the issue in the sibling thread",
          consultOnly: true,
        })
        .pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.provideService(McpSchema.McpRequestContext, requestContext),
        );
    }).pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(MagicComposerHandlers.layer).pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              Layer.succeed(McpInvocationContext.McpInvocationContext, magicScope(true)),
              Layer.mock(ThreadManagement.ThreadManagementService)({
                getThreadShell: (threadId: ThreadId) => Effect.succeed(liveThreadShell(threadId)),
              }),
              Layer.mock(MagicComposer.MagicComposer)({
                assess: (input) => {
                  assessments.push(input);
                  return Effect.succeed({
                    outcome: "propose",
                    disposition: "review",
                    reason: "ambiguous_target",
                    confidence: 0.72,
                    segments: [],
                    tasks: [task],
                    rulesRevision: "rules-consult",
                    decisions: [
                      {
                        stage: "route",
                        participant: "engine",
                        engine: "gemini",
                        latencyMs: 12,
                        questionCount: 1,
                        optionCount: 2,
                      },
                    ],
                    latencyMs: 1,
                  });
                },
                deliver: () => {
                  delivered = true;
                  return Effect.die("consult must not deliver");
                },
              }),
            ),
          ),
        ),
      ),
    );
    expect(result.at(-1)?.result).toMatchObject({
      status: "consulted",
      rulesRevision: "rules-consult",
      disposition: "review",
      reason: "ambiguous_target",
      confidence: 0.72,
      decisions: [
        {
          stage: "route",
          participant: "engine",
          engine: "gemini",
          latencyMs: 12,
          questionCount: 1,
          optionCount: 2,
        },
      ],
      tasks: [
        {
          id: task.id,
          targetKind: "thread",
          targetId: siblingId,
          status: "proposed",
          confidence: task.confidence,
          relation: task.relation,
          modelSelection: task.modelSelection,
        },
      ],
    });
    expect(assessments).toMatchObject([{ dryRun: true }]);
    expect(delivered).toBe(false);
  }),
);

it.effect("refuses a subagent that tries to deliver", () =>
  Effect.gen(function* () {
    let assessed = false;
    const result = yield* Effect.gen(function* () {
      const toolkit = yield* MagicComposerToolkit;
      return yield* toolkit
        .handle("t3_magic_compose", { text: "Fix the issue in the sibling thread" })
        .pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.provideService(McpSchema.McpRequestContext, requestContext),
        );
    }).pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(MagicComposerHandlers.layer).pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              Layer.succeed(McpInvocationContext.McpInvocationContext, magicScope(true)),
              Layer.mock(ThreadManagement.ThreadManagementService)({
                getThreadShell: (threadId: ThreadId) => Effect.succeed(liveThreadShell(threadId)),
              }),
              Layer.mock(MagicComposer.MagicComposer)({
                assess: () => {
                  assessed = true;
                  return Effect.succeed({ outcome: "send", segments: [], latencyMs: 0 });
                },
              }),
            ),
          ),
        ),
      ),
    );
    expect(assessed).toBe(false);
    expect(result.at(-1)?.result).toMatchObject({
      code: "capability_denied",
      message: "Magic Composer needs an enabled, active provider thread in this environment.",
    });
  }),
);

it.effect("does not ask approval or deliver when the decision is a hold", () =>
  Effect.gen(function* () {
    const sessions = yield* McpProviderSessions.McpProviderSessions;
    yield* sessions.showsApprovalRequests(providerInstanceId);
    const request = Ref.makeUnsafe<McpSchema.InputRequired | undefined>(undefined);
    let delivered = false;
    const result = yield* Effect.gen(function* () {
      const toolkit = yield* MagicComposerToolkit;
      return yield* toolkit
        .handle("t3_magic_compose", { text: "Fix the issue in the sibling thread" })
        .pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.provideService(McpClientInput.McpClientInput, { request, sessions }),
          Effect.provideService(McpSchema.McpRequestContext, requestContext),
        );
    }).pipe(
      Effect.provide(
        McpToolAccess.HandlersLayer.layer(MagicComposerHandlers.layer).pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              Layer.succeed(McpInvocationContext.McpInvocationContext, magicScope()),
              Layer.mock(ThreadManagement.ThreadManagementService)({
                getThreadShell: (threadId: ThreadId) => Effect.succeed(liveThreadShell(threadId)),
              }),
              Layer.mock(MagicComposer.MagicComposer)({
                assess: () =>
                  Effect.succeed({
                    outcome: "propose",
                    disposition: "hold",
                    segments: [],
                    tasks: [task],
                    rulesRevision: "rules-hold",
                    latencyMs: 1,
                    prepared,
                  }),
                deliver: () => {
                  delivered = true;
                  return Effect.die("a hold must not deliver");
                },
              }),
            ),
          ),
        ),
      ),
    );
    expect(result.at(-1)?.result).toMatchObject({
      status: "not_sent",
      rulesRevision: "rules-hold",
      tasks: [],
    });
    expect(Ref.getUnsafe(request)).toBeUndefined();
    expect(delivered).toBe(false);
  }).pipe(Effect.provide(McpProviderSessions.layer)),
);

it.effect("reads back magicComposer rules updated through environment preferences", () => {
  const state = {
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      magicComposer: {
        ...DEFAULT_SERVER_SETTINGS.magicComposer,
        enabled: true,
        instructions: "keep me",
      },
    },
  };
  return Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const updated = yield* toolkit
      .handle("t3_environment_preferences_update", {
        magicComposer: {
          requireConfirmation: true,
          pipeline: ["agent"],
          allowedDestinations: ["thread", "new"],
        },
      })
      .pipe(Stream.unwrap, Stream.runCollect);
    const read = yield* toolkit
      .handle("t3_environment_read", {})
      .pipe(Stream.unwrap, Stream.runCollect);
    const saved = state.settings.magicComposer;
    expect(saved).toMatchObject({
      enabled: true,
      instructions: "keep me",
      requireConfirmation: true,
      pipeline: ["agent"],
      allowedDestinations: ["thread", "new"],
    });
    expect(updated.at(-1)?.result).toMatchObject({ magicComposer: saved });
    expect(read.at(-1)?.result).toMatchObject({ preferences: { magicComposer: saved } });
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            ThreadCommandExecutor.layer,
            Layer.mock(McpSignIn.McpSignIn)({}),
            Layer.succeed(McpInvocationContext.McpInvocationContext, magicScope()),
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: (threadId: ThreadId) => Effect.succeed(liveThreadShell(threadId)),
            }),
            Layer.mock(Environment.ServerEnvironment)({
              getDescriptor: Effect.succeed({
                environmentId,
                label: "Test",
                platform: { os: "linux", arch: "x64" },
                serverVersion: "0.0.0",
                capabilities: { repositoryIdentity: false },
              }),
            }),
            Layer.mock(Settings.ServerSettingsService)({
              getSettings: Effect.sync(() => state.settings),
              updateSettings: (patch) =>
                Effect.sync(() => {
                  state.settings = applyServerSettingsPatch(state.settings, patch);
                  return state.settings;
                }),
            }),
            Layer.mock(Projects.ProjectService)({
              getById: () => Effect.succeedNone,
            }),
            Layer.mock(SecretRequests.SecretRequests)({}),
            Layer.mock(HostResources.HostResources)({
              read: Effect.succeed({
                sampledAt: 0,
                cpuUtilization: 0.1,
                cpuCount: 8,
                availableMemoryBytes: 4e9,
                totalMemoryBytes: 16e9,
                diskFreeBytes: 100e9,
                diskTotalBytes: 200e9,
              }),
              readPressure: Effect.succeed(CALM_HOST_PRESSURE),
            }),
          ),
        ),
      ),
    ),
  );
});

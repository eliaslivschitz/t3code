/* oxlint-disable t3code/no-mock-soup-in-tests -- the studio reads a little of many services; only the settings, where a save arrives, matter here */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { LifecycleHookRule } from "@t3tools/contracts/lifecycleHooks";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as McpSchema from "effect/ai/McpSchema";

import * as ServerConfig from "../../../config.ts";
import * as ContinuityMemory from "../../../continuityMemory/ContinuityMemoryService.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as Keybindings from "../../../keybindings.ts";
import * as LifecycleHooks from "../../../lifecycleHooks/LifecycleHooks.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ManagedPolicy from "../../../policy/ManagedPolicy.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ScheduledTasks from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as SkillLibrary from "../../../skills/SkillLibrary.ts";
import * as StallWatchdog from "../../../stallWatchdog/StallWatchdog.ts";
import * as AgentStudio from "../../../studio/AgentStudio.ts";
import * as StudioCanvases from "../../../studio/StudioCanvases.ts";
import * as Workflows from "../../../workflows/Workflows.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as StudioHandlers from "./handlers.ts";
import { needsOwner } from "./policy.ts";
import { type StudioInput, StudioToolkit } from "./tools.ts";

const own = ThreadId.make("thread:own");
const rule: LifecycleHookRule = {
  id: "side",
  name: "Side",
  enabled: true,
  scope: { type: "global" },
  on: "run_settled",
  outcomes: ["completed"],
  action: "agents",
  agents: { prompt: "Check the answer.", reviewers: [{}] },
};
const NO_PASSES = { judgeCalls: 0, nudges: 0, beadsFiled: 0, skipped: 0, errors: 0 };

const environment = (
  options: {
    readonly subagent?: boolean;
    readonly origin?: { readonly guarded?: boolean; readonly scheduled?: boolean };
    /** What somebody else saves after the tool looked and before it saves. */
    readonly meanwhile?: ServerSettingsPatch;
  } = {},
) =>
  McpToolAccess.HandlersLayer.layer(StudioHandlers.layer).pipe(
    Layer.provideMerge(AgentStudio.layer),
    Layer.provideMerge(
      Layer.unwrap(
        Effect.map(ServerSettings.ServerSettingsService, (settings) =>
          Layer.mock(ThreadCommandExecutor.ThreadCommandExecutor)({
            withLock: (_threadId, effect) =>
              Effect.andThen(
                Effect.orDie(settings.updateSettings(options.meanwhile ?? {})),
                effect,
              ),
          }),
        ),
      ),
    ),
    Layer.provideMerge(
      Layer.mergeAll(
        ServerSettings.layerTest({ lifecycleHooks: { rules: [rule] } }),
        ManagedPolicy.layerTest(),
        ProviderRegistry.layerEmpty,
        McpProviderSessions.layer,
        Layer.mock(Keybindings.Keybindings)({
          getSnapshot: Effect.succeed({ keybindings: [], issues: [] }),
        }),
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getDescriptor: Effect.succeed({
            environmentId: EnvironmentId.make("environment:studio"),
            label: "Here",
            platform: { os: "linux", arch: "x64" },
            serverVersion: "1.0.0",
            capabilities: { repositoryIdentity: true, studioCanvases: true },
          }),
        }),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: (threadId) =>
            Effect.succeed(McpToolAccessTestkit.liveThreadShell(threadId)),
          listProjectThreads: () =>
            Effect.succeed([
              { ...McpToolAccessTestkit.liveThreadShell(own), settingsThread: null },
            ]),
        }),
        Layer.mock(ProjectService.ProjectService)({ listShells: () => Effect.succeed([]) }),
        Layer.mock(ScheduledTasks.ScheduledTaskService)({
          list: () => Effect.succeed({ tasks: [], timeZone: "UTC" }),
        }),
        Layer.mock(LifecycleHooks.LifecycleHooks)({
          originOf: () =>
            Effect.succeed({
              threadIds: new Set([own]),
              guarded: false,
              scheduled: false,
              ...options.origin,
            }),
        }),
        Layer.mock(StallWatchdog.StallWatchdog)({
          status: Effect.succeed({
            health: "ok",
            startedAt: "2026-01-01T00:00:00.000Z",
            lastPassAt: null,
            lastPassMs: null,
            nextPassAt: null,
            passCount: 0,
            lastError: null,
            counts: NO_PASSES,
            counts24h: NO_PASSES,
            suspects: [],
            nudged: [],
          }),
        }),
        Layer.mock(Workflows.Workflows)({
          watch: Stream.succeed({ workflows: [], runs: [], questions: [] }),
        }),
        Layer.mock(SkillLibrary.SkillLibrary)({}),
        Layer.mock(ContinuityMemory.ContinuityMemoryService)({}),
        StudioCanvases.layer.pipe(
          Layer.provide(
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-studio-agent-" }).pipe(
              Layer.provideMerge(NodeServices.layer),
            ),
          ),
        ),
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId: EnvironmentId.make("environment:studio"),
          requestNamespace: "thread:studio",
          thread: {
            threadId: own,
            providerSessionId: "session",
            providerInstanceId: ProviderInstanceId.make("codex"),
            ...(options.subagent === true ? { subagent: true } : {}),
          },
          client: undefined,
          capabilities: new Set(["orchestration" as const]),
          issuedAt: 0,
        }),
      ),
    ),
  );

const call = Effect.fnUntraced(function* (
  input: StudioInput,
  client: Partial<McpSchema.McpRequestContext["Service"]> = {},
) {
  const request = yield* Ref.make<McpSchema.InputRequired | undefined>(undefined);
  const toolkit = yield* StudioToolkit;
  const result = yield* toolkit.handle("t3_studio", input as never).pipe(
    Stream.unwrap,
    Stream.runCollect,
    Effect.map((parts) => parts.at(-1)?.result),
    Effect.provideService(McpClientInput.McpClientInput, { request }),
    Effect.provideService(
      McpSchema.McpRequestContext,
      McpSchema.McpRequestContext.of({
        clientId: 1,
        protocolVersion: "2026-07-28",
        clientCapabilities: new McpSchema.ClientCapabilities({}),
        ...client,
      }),
    ),
  );
  return { result, asked: yield* Ref.get(request) };
});
const edit = (input: Omit<StudioInput, "action">, client?: Parameters<typeof call>[1]) =>
  call({ action: "edit", ...input }, client);
const canAsk = {
  clientCapabilities: new McpSchema.ClientCapabilities({ elicitation: { form: {} } }),
};
const settingsNow = Effect.flatMap(
  ServerSettings.ServerSettingsService,
  (settings) => settings.getSettings,
);

const guided = {
  feature: "magic",
  steps: [{ do: "set" as const, card: "guide", values: { all: "Ask the reviewer first." } }],
};
const renamed = {
  feature: "threads",
  steps: [{ do: "set" as const, card: "Side", values: { name: "Second look" } }],
};

it.effect("every field of a card can be read", () =>
  Effect.gen(function* () {
    const card = { cards: [{ id: "guide", fields: expect.arrayContaining([expect.anything()]) }] };
    const { result } = yield* call({ action: "read", feature: "magic", cards: ["guide"] });
    expect(result).toMatchObject(card);
  }).pipe(Effect.provide(environment())),
);

it.effect("opens development versions and requires owner approval for a new sound graph", () =>
  Effect.gen(function* () {
    const development = yield* call({
      action: "read",
      feature: "development",
      canvas: "adaptive-development",
    });
    expect(development.result).toMatchObject({
      canvas: "adaptive-development",
      cards: expect.arrayContaining([expect.objectContaining({ id: "step/plan" })]),
    });
    const input = {
      feature: "sound",
      steps: [{ do: "create" as const, title: "תמלול חי עם דוברים" }],
    };
    expect((yield* edit(input)).result).toMatchObject({
      saved: false,
      problems: [],
      feature: "sound",
    });
    const { asked } = yield* edit({ ...input, save: true }, canAsk);
    expect(asked?.inputRequests).toBeDefined();
    const answer = (action: "accept" | "decline") =>
      edit(
        { ...input, save: true },
        {
          ...canAsk,
          inputResponses: { "studio-edit": { action } },
          requestState: asked?.requestState,
        },
      );
    expect((yield* answer("decline")).result).toMatchObject({ saved: false });
    const accepted = yield* answer("accept");
    expect(accepted.result).toMatchObject({ saved: true, canvas: expect.any(String) });
    const { canvas } = accepted.result as { canvas: string };
    expect((yield* call({ action: "read", feature: "sound", canvas })).result).toMatchObject({
      canvas,
      cards: expect.arrayContaining([expect.anything()]),
    });
  }).pipe(Effect.provide(environment())),
);

it.effect("a save works on what is saved by then, and never over what somebody else changed", () =>
  Effect.gen(function* () {
    const beside = yield* Effect.gen(function* () {
      expect((yield* edit(guided)).result).toMatchObject({ saved: false });
      expect((yield* settingsNow).magicComposer.instructions).toBe("");
      expect((yield* edit({ ...guided, save: true })).result).toMatchObject({ saved: true });
      return (yield* settingsNow).magicComposer;
    }).pipe(Effect.provide(environment({ meanwhile: { magicComposer: { useMemory: false } } })));
    expect(beside).toMatchObject({ instructions: "Ask the reviewer first.", useMemory: false });

    const over = yield* Effect.gen(function* () {
      expect((yield* edit({ ...guided, save: true })).result).toMatchObject({ saved: false });
      return (yield* settingsNow).magicComposer;
    }).pipe(
      Effect.provide(environment({ meanwhile: { magicComposer: { instructions: "Theirs." } } })),
    );
    expect(over.instructions).toBe("Theirs.");
  }),
);

it.effect("a hook rule for every chat waits for the owner's yes", () =>
  Effect.gen(function* () {
    const input = { ...renamed, save: true };
    const nameNow = Effect.map(settingsNow, ({ lifecycleHooks }) => lifecycleHooks.rules[0]?.name);

    // This client has no way to ask, so nothing is saved.
    expect((yield* edit(input)).result).toMatchObject({ saved: false });

    const { asked } = yield* edit(input, canAsk);
    expect(JSON.stringify(asked?.inputRequests)).toContain("Second look");
    const answer = (action: "accept" | "decline") =>
      edit(input, {
        ...canAsk,
        inputResponses: { "studio-edit": { action } },
        requestState: asked?.requestState,
      });
    expect((yield* answer("decline")).result).toMatchObject({ saved: false });
    expect(yield* nameNow).toBe("Side");
    expect((yield* answer("accept")).result).toMatchObject({ saved: true });
    expect(yield* nameNow).toBe("Second look");
  }).pipe(Effect.provide(environment())),
);

it("asks before a gate script goes without its task, and before a card of the owner changes", () => {
  const card = (ask: string) => ({ id: "own", params: { ask } });
  const gate = { place: "tasks", path: "task.t.gateScript", base: "exit 1", next: null };
  const cards = { place: "canvases", path: "extras.threads", base: [card("Mine")] };
  expect(needsOwner([gate])).toBe(true);
  expect(needsOwner([gate, { ...gate, path: "task.t.title" }])).toBe(false);
  expect(needsOwner([{ ...cards, next: [card("Theirs")] }])).toBe(true);
  expect(needsOwner([{ ...cards, next: [] }])).toBe(true);
  expect(needsOwner([{ ...cards, next: [card("Mine"), { id: "new" }] }])).toBe(false);
});

it.effect("work that no person started previews a canvas and never saves it", () =>
  Effect.gen(function* () {
    for (const options of [
      { subagent: true },
      { origin: { guarded: true } },
      { origin: { scheduled: true } },
    ]) {
      yield* Effect.gen(function* () {
        const before = (yield* settingsNow).magicComposer;
        expect((yield* edit(guided)).result).toMatchObject({ changed: [expect.any(String)] });
        expect((yield* edit({ ...guided, save: true })).result).toMatchObject({
          code: "capability_denied",
        });
        expect((yield* settingsNow).magicComposer).toEqual(before);
      }).pipe(Effect.provide(environment(options)));
    }
  }),
);

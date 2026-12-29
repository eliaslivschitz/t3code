/* oxlint-disable t3code/no-mock-soup-in-tests -- the handler reads only the origin check and a project lookup; a real hooks service needs the whole orchestration store */
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { LifecycleHookRule } from "@t3tools/contracts/lifecycleHooks";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as LifecycleHooks from "../../../lifecycleHooks/LifecycleHooks.ts";
import * as OwnerNotifications from "../../../lifecycleHooks/OwnerNotifications.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as HooksHandlers from "./handlers.ts";
import { HooksToolkit } from "./tools.ts";

const own = ThreadId.make("thread:own");
const other = ThreadId.make("thread:other");

const rule = (id: string, threadId: ThreadId, enabled = true): LifecycleHookRule => ({
  id,
  name: id,
  enabled,
  scope: { type: "thread", threadId },
  on: "run_settled",
  outcomes: ["completed"],
  action: "agents",
  agents: { prompt: "Check the answer.", reviewers: [{}] },
});

// The thread-scope form `t3_hooks` takes: the rule's thread is a field, not a scope.
const ruleInput = (id: string, threadId: ThreadId) => ({
  id,
  name: id,
  enabled: true,
  threadId,
  action: "agents" as const,
  agents: { prompt: "Check the answer.", reviewers: [{}] },
});

const project: ProjectStore.ProjectRow = {
  projectId: ProjectId.make("project:mcp-test"),
  title: "Acme",
  hasCustomTitle: false,
  workspaceRoot: "/home/user/code/acme-app",
  defaultModelSelection: null,
  defaultThreadEnvMode: null,
  autoPull: false,
  faviconPath: null,
  projectIcon: null,
  scripts: [
    { id: "lint", name: "Lint", command: "pnpm lint", icon: "lint", runOnWorktreeCreate: false },
  ],
  trackedFolders: [],
  pinnedAt: null,
  archivedAt: null,
  devAssistantThreadId: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  deletedAt: null,
};

const environment = (
  options: {
    subagent?: boolean;
    hookOrigin?: boolean;
    told?: Array<OwnerNotifications.OwnerNotification>;
  } = {},
) =>
  McpToolAccess.HandlersLayer.layer(HooksHandlers.layer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        McpToolAccessTestkit.liveThreadsLayer,
        ServerSettings.ServerSettingsService.layerTest({
          lifecycleHooks: { rules: [rule("on-own", own, false), rule("on-other", other)] },
        }),
        Layer.mock(LifecycleHooks.LifecycleHooks)({
          originOf: () =>
            Effect.succeed({
              threadIds: new Set([own]),
              guarded: options.hookOrigin === true,
              scheduled: false,
            }),
        }),
        Layer.mock(OwnerNotifications.OwnerNotifications)({
          notify: (input) => {
            options.told?.push(input);
            return Effect.succeed({ phone: "posted", inApp: "recorded", threadId: input.threadId });
          },
        }),
        Layer.mock(ProjectStore.ProjectStoreV2)({ get: () => Effect.succeedSome(project) }),
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId: EnvironmentId.make("environment:hooks"),
          requestNamespace: "thread:hooks",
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

const call = (input: Record<string, unknown>) =>
  Effect.gen(function* () {
    const toolkit = yield* HooksToolkit;
    return yield* toolkit.handle("t3_hooks", input as never).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((parts) => parts.at(-1)?.result),
    );
  });

const savedRules = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  return (yield* settings.getSettings).lifecycleHooks.rules.map(({ id, enabled }) => ({
    id,
    enabled,
  }));
});

it.effect("a thread changes another thread's rule, and its own only by tightening", () =>
  Effect.gen(function* () {
    expect(yield* call({ action: "upsert", rule: ruleInput("new", other) })).toMatchObject({
      rule: { id: "new", scope: { type: "thread", threadId: other }, outcomes: ["completed"] },
    });
    expect(yield* call({ action: "toggle", ruleId: "on-other", enabled: false })).toMatchObject({
      rule: { id: "on-other", enabled: false },
    });
    expect(yield* call({ action: "toggle", ruleId: "on-own", enabled: true })).toMatchObject({
      rule: { id: "on-own", enabled: true },
    });
    expect(yield* savedRules).toEqual([
      { id: "on-own", enabled: true },
      { id: "on-other", enabled: false },
      { id: "new", enabled: true },
    ]);

    // The refusal cases live in policy.test.ts; this proves the handler applies one.
    const refusal = yield* call({ action: "toggle", ruleId: "on-own", enabled: false });
    expect(refusal).toMatchObject({ code: "capability_denied" });
    expect(JSON.stringify(refusal)).toContain("Settings → Hooks");
    expect(yield* savedRules).toHaveLength(3);
    expect(yield* call({ action: "delete", ruleId: "new" })).toEqual({ deleted: "new" });
  }).pipe(Effect.provide(environment())),
);

it.effect("a script the thread's project does not declare is refused, a declared one saved", () =>
  Effect.gen(function* () {
    const script = (scriptId: string) => ({
      ...ruleInput("script", other),
      action: "script" as const,
      script: { scriptId },
    });
    expect(yield* call({ action: "upsert", rule: script("deploy") })).toMatchObject({
      code: "invalid_request",
    });
    expect(yield* savedRules).toHaveLength(2);
    expect(yield* call({ action: "upsert", rule: script("lint") })).toMatchObject({
      rule: { id: "script", script: { scriptId: "lint" } },
    });
  }).pipe(Effect.provide(environment())),
);

it.effect("notify tells the owner on the caller's thread, and names no device", () => {
  const told: Array<OwnerNotifications.OwnerNotification> = [];
  return Effect.gen(function* () {
    const notice = { action: "notify", title: "Ready", text: "Look at it.", idempotencyKey: "one" };
    expect(yield* call(notice)).toMatchObject({ phone: "posted", inApp: "recorded" });
    expect(yield* call({ ...notice, threadId: other })).toMatchObject({ threadId: other });
    const { idempotencyKey: _key, ...withoutKey } = notice;
    expect(yield* call(withoutKey)).toMatchObject({
      code: "invalid_request",
    });
    expect(told).toEqual([
      { id: `mcp:${own}:one`, threadId: own, title: "Ready", text: "Look at it." },
      { id: `mcp:${other}:one`, threadId: other, title: "Ready", text: "Look at it." },
    ]);
  }).pipe(Effect.provide(environment({ told })));
});

it.effect("a decision rule is saved alone, and refused with anything else to do", () =>
  Effect.gen(function* () {
    const { agents: _agents, ...base } = ruleInput("decide", other);
    const decision = { ...base, action: "decision" as const };
    const refusals = [
      { ...decision, outcomes: ["failed"] },
      { ...decision, next: [] },
      { ...decision, delivery: "wake" },
      { ...decision, when: { changedFiles: true } },
      { ...decision, next: [{ after: "any", action: "off" }] },
    ];
    for (const rule of refusals) {
      expect(yield* call({ action: "upsert", rule })).toMatchObject({ code: "invalid_request" });
    }
    expect(yield* call({ action: "upsert", rule: decision })).toMatchObject({
      rule: { id: "decide", action: "decision" },
    });
    const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings;
    expect(settings.lifecycleHooks.decisions.map(({ id }) => id)).toEqual(["decide"]);
    // Apps from before decisions read `rules` strictly.
    expect(settings.lifecycleHooks.rules.map(({ id }) => id)).toEqual(["on-own", "on-other"]);
  }).pipe(Effect.provide(environment())),
);

it.effect("a subagent or a thread a hook started gets no hooks tool access, reads included", () =>
  Effect.gen(function* () {
    for (const options of [{ subagent: true }, { hookOrigin: true }]) {
      const results = yield* Effect.all([
        call({ action: "list" }),
        call({ action: "delete", ruleId: "on-other" }),
        call({ action: "notify", title: "Hi", text: "Hi", idempotencyKey: "one" }),
      ]).pipe(Effect.provide(environment(options)));
      for (const result of results) {
        expect(result).toMatchObject({ code: "capability_denied" });
      }
    }
  }),
);

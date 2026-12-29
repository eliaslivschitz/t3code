import {
  AuthOrchestrationOperateScope,
  AuthProvidersManageScope,
  type AuthSessionState,
  AuthSettingsWriteScope,
} from "@t3tools/contracts/auth";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { LifecycleHookRule } from "@t3tools/contracts/lifecycleHooks";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import { setupProjectScript } from "@t3tools/shared/projectScripts";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import {
  parseProjectUserSettingKey,
  takeNewerUserSettings,
  timeUserSettings,
} from "@t3tools/shared/userSettings";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentPresentation } from "../connection/presentation.ts";
import type { EnvironmentProject } from "./models.ts";
import { createUserSettingsSync } from "./userSettingsSync.ts";

const pc = EnvironmentId.make("pc");
const vps = EnvironmentId.make("vps");
const onPc = ProjectId.make("app-on-pc");
const onVps = ProjectId.make("app-on-vps");
const claude = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "opus" };

const project = (environmentId: EnvironmentId, id: ProjectId) =>
  ({
    environmentId,
    id,
    workspaceRoot: `/${environmentId}/app`,
    repositoryIdentity: {
      canonicalKey: "github.com/me/app",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://github.com/me/app.git",
      },
      rootPath: `/${environmentId}/app`,
    },
  }) as unknown as EnvironmentProject;

const claudeProvider = {
  instanceId: claude.instanceId,
  enabled: true,
  models: [{ slug: "opus" }],
} as unknown as ServerProvider;

const mcpServer = (url: string, enabled: boolean) => ({
  enabled,
  transport: { type: "http" as const, url, headers: [] },
});

/** Two computers whose servers time an edit and take in a sync, as the real ones do. */
function twoComputers(
  capabilitiesFor: (environmentId: EnvironmentId) => Record<string, unknown> = () => ({
    userSettingsSync: true,
    magicComposerProjectSync: true,
  }),
) {
  const presentationsAtom = Atom.make<ReadonlyMap<EnvironmentId, EnvironmentPresentation>>(
    new Map(),
  );
  const providersValueAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make<ReadonlyArray<ServerProvider> | null>(environmentId === pc ? [claudeProvider] : []),
  );
  const settings = new Map([
    [pc, DEFAULT_SERVER_SETTINGS],
    [vps, DEFAULT_SERVER_SETTINGS],
  ]);
  const off = new Set<EnvironmentId>();
  const syncs: Array<
    readonly [EnvironmentId, NonNullable<ServerSettingsPatch["syncUserSettings"]>]
  > = [];
  const registry = AtomRegistry.make();
  const publish = () =>
    registry.set(
      presentationsAtom,
      new Map(
        [...settings].map(([environmentId, current]) => [
          environmentId,
          {
            connection: { phase: off.has(environmentId) ? "offline" : "connected" },
            serverConfig: {
              environment: { capabilities: capabilitiesFor(environmentId) },
              settings: current,
            },
          } as unknown as EnvironmentPresentation,
        ]),
      ),
    );
  createUserSettingsSync({
    presentationsAtom,
    providersValueAtom,
    projectsAtom: Atom.make([project(pc, onPc), project(vps, onVps)]),
    sessionStateAtom: Atom.family((_: EnvironmentId) =>
      Atom.make(
        AsyncResult.success({
          authenticated: true,
          permissions: [
            AuthSettingsWriteScope,
            AuthProvidersManageScope,
            AuthOrchestrationOperateScope,
          ],
        } as unknown as AuthSessionState),
      ),
    ),
    updateSettings: {
      label: "test-update-settings",
      run: (_registry, { environmentId, input }) =>
        Effect.sync(() => {
          const entries = input.patch.syncUserSettings ?? [];
          syncs.push([environmentId, entries]);
          const next = takeNewerUserSettings(settings.get(environmentId)!, entries);
          if (next !== null) settings.set(environmentId, next);
        }),
    },
  }).start(registry);
  return {
    registry,
    providersValueAtom,
    syncs,
    on: (environmentId: EnvironmentId): ServerSettings => settings.get(environmentId)!,
    /** As it was before changes were timed. */
    had(environmentId: EnvironmentId, patch: ServerSettingsPatch) {
      const current = settings.get(environmentId)!;
      settings.set(environmentId, applyServerSettingsPatch(current, patch));
    },
    edit(environmentId: EnvironmentId, patch: ServerSettingsPatch, now: number) {
      const current = settings.get(environmentId)!;
      settings.set(
        environmentId,
        timeUserSettings(current, applyServerSettingsPatch(current, patch), now),
      );
      publish();
      publish();
    },
    turn(environmentId: EnvironmentId, state: "on" | "off") {
      if (state === "off") off.add(environmentId);
      else off.delete(environmentId);
      publish();
      publish();
    },
  };
}

it("carries both computers' changes across while one was off, and an edit beats a clock ahead", () => {
  const { edit, on, syncs, turn } = twoComputers();
  turn(vps, "off");
  edit(pc, { stallWatchdog: { maxNudges: 4 }, workflowsEnabled: true }, 9_000_000);
  edit(vps, { stallWatchdog: { quietMinutes: 25 }, speechEngine: "hex" }, 1_000);
  assert.lengthOf(syncs, 0);

  turn(vps, "on");
  for (const environmentId of [pc, vps]) {
    const { stallWatchdog, workflowsEnabled } = on(environmentId);
    assert.deepInclude(stallWatchdog, { maxNudges: 4, quietMinutes: 25 });
    assert.isTrue(workflowsEnabled);
  }
  assert.strictEqual(on(pc).speechEngine, DEFAULT_SERVER_SETTINGS.speechEngine);

  // The PC's clock ran far ahead when it made the change that the VPS now undoes.
  edit(vps, { workflowsEnabled: false }, 2_000);
  assert.isFalse(on(pc).workflowsEnabled);
  const sent = syncs.length;
  edit(pc, { speechEngine: "hex" }, 3_000);
  assert.lengthOf(syncs, sent);
});

const rule: LifecycleHookRule = {
  id: "review",
  name: "Review",
  enabled: true,
  scope: { type: "global" },
  on: "run_settled",
  outcomes: ["completed"],
  action: "off",
};

it("loses nothing of what two computers had before changes were timed", () => {
  const { edit, had, on, turn } = twoComputers();
  const rules = (...ids: string[]) => ({ rules: ids.map((id) => ({ ...rule, id })) });
  had(pc, { lifecycleHooks: rules("review", "old"), threadTitleInstructions: "Short titles" });
  had(vps, { lifecycleHooks: rules("tests", "old"), threadTitleInstructions: "Titles in Hebrew" });
  // While they are apart each gets a rule more, and a rule that both have is deleted on one.
  turn(pc, "off");
  edit(pc, { lifecycleHooks: rules("review", "on-pc") }, 500);
  edit(vps, { lifecycleHooks: rules("tests", "old", "on-vps") }, 600);
  turn(pc, "on");
  for (const environmentId of [pc, vps]) {
    const ids = on(environmentId).lifecycleHooks.rules.map(({ id }) => id);
    assert.sameMembers(ids, ["on-pc", "on-vps", "review", "tests"]);
  }
  assert.strictEqual(on(pc).threadTitleInstructions, "Short titles");
  assert.strictEqual(on(vps).threadTitleInstructions, "Titles in Hebrew");

  edit(vps, { threadTitleInstructions: "Titles with an emoji" }, 1_000);
  assert.strictEqual(on(pc).threadTitleInstructions, "Titles with an emoji");
});

it("keeps the newest version of a rule whole when it moves to the other list", () => {
  const { edit, on, turn } = twoComputers();
  const judged = { ...rule, judge: { question: "Is it done?", confidence: 0.7 } };
  edit(pc, { lifecycleHooks: { rules: [rule] } }, 1_000);
  turn(vps, "off");
  edit(vps, { lifecycleHooks: { rules: [{ ...rule, name: "Renamed" }] } }, 2_000);
  edit(pc, { lifecycleHooks: { rules: [], flows: [judged] } }, 3_000);
  turn(vps, "on");
  for (const environmentId of [pc, vps]) {
    assert.deepInclude(on(environmentId).lifecycleHooks, { rules: [], flows: [judged] });
  }
});

it("lets a word take the place of its own alias", () => {
  const { edit, on } = twoComputers();
  edit(pc, { speechProjectCustomWords: [{ term: "Quantis", aliases: ["Kvantis"] }] }, 1_000);
  const swapped = [{ term: "Kvantis", aliases: ["Quantis"] }];
  edit(pc, { speechProjectCustomWords: swapped }, 2_000);
  assert.deepEqual(on(vps).speechProjectCustomWords, swapped);

  const words = (first: string, second: string) => [
    { term: "Kvantis", aliases: [first] },
    { term: "Convex", aliases: [second] },
  ];
  edit(pc, { speechProjectCustomWords: words("Quantis", "Konvex") }, 3_000);
  edit(pc, { speechProjectCustomWords: words("Konvex", "Quantis") }, 4_000);
  assert.sameDeepMembers([...on(vps).speechProjectCustomWords], [...words("Konvex", "Quantis")]);
});

it("keeps the newest version of every action of a project, in the order that was set last", () => {
  const { edit, had, on, turn } = twoComputers();
  const own = (id: ProjectId, ...commands: string[]): ServerSettingsPatch => ({
    projectSettingsOverrides: {
      [id]: {
        defaultProjectScripts: commands.map((command) => ({
          id: command.split(" ")[0]!,
          name: command,
          command,
          icon: "play" as const,
          runOnWorktreeCreate: true,
        })),
      },
    },
  });
  const commands = () =>
    [on(pc).projectSettingsOverrides[onPc], on(vps).projectSettingsOverrides[onVps]].map((of) =>
      of?.defaultProjectScripts?.map(({ command }) => command),
    );
  had(pc, own(onPc, "build", "test"));
  had(vps, own(onVps, "test", "deploy"));
  turn(pc, "off");
  edit(vps, own(onVps, "test --all", "deploy"), 1_000);
  edit(pc, own(onPc, "test"), 2_000);
  turn(pc, "on");
  assert.deepEqual(commands(), [
    ["test --all", "deploy"],
    ["test --all", "deploy"],
  ]);

  // The first one runs by itself, so all computers need the same order.
  edit(vps, own(onVps, "deploy", "test --all"), 3_000);
  assert.deepEqual(commands()[0], ["deploy", "test --all"]);

  edit(pc, { projectSettingsOverrides: { [onPc]: null } }, 4_000);
  assert.deepEqual(on(vps).projectSettingsOverrides, {});
});

it("goes on running its own setup when an order arrives that does not know it", () => {
  const { edit, had, on, turn } = twoComputers();
  const list = (...ids: string[]): ServerSettingsPatch => ({
    defaultProjectScripts: ids.map((id) => ({
      id,
      name: id,
      command: id,
      icon: "play" as const,
      runOnWorktreeCreate: true,
    })),
  });
  had(pc, list("install"));
  turn(pc, "off");
  edit(vps, list("build", "test"), 1_000);
  edit(vps, list("test", "build"), 2_000);
  turn(pc, "on");
  assert.strictEqual(setupProjectScript(on(pc).defaultProjectScripts)?.id, "install");
  assert.strictEqual(setupProjectScript(on(vps).defaultProjectScripts)?.id, "test");
  // It ran by itself on the PC since before settings travelled, which says nothing about the VPS.
  const { runOnWorktreeCreate } = on(vps).defaultProjectScripts.find(({ id }) => id === "install")!;
  assert.isFalse(runOnWorktreeCreate);
});

it("names a project by its repository, and never sends the definition of a server", () => {
  const { edit, on, syncs } = twoComputers();
  const ofProject = { ...rule, scope: { type: "project" as const, projectId: onPc } };
  edit(vps, { mcpServers: { github: mcpServer("https://vps.example", true) } }, 1_000);
  edit(pc, { mcpServers: { github: mcpServer("https://pc.example", true) } }, 2_000);
  edit(pc, { mcpServers: { github: mcpServer("https://pc.example", false) } }, 3_000);
  assert.deepEqual(on(vps).mcpServers.github, mcpServer("https://vps.example", false));

  const switches = { mcpServers: { github: { enabled: true } }, disabledSkills: { deploy: true } };
  edit(pc, { projectSettingsOverrides: { [onPc]: switches } }, 4_000);
  assert.deepEqual(on(vps).projectSettingsOverrides, { [onVps]: switches });
  edit(vps, { projectSettingsOverrides: { [onVps]: null } }, 5_000);
  assert.deepEqual(on(pc).projectSettingsOverrides, {});

  edit(pc, { lifecycleHooks: { rules: [ofProject] } }, 6_000);
  assert.deepEqual(on(vps).lifecycleHooks.rules, [
    {
      ...rule,
      scope: { type: "project", projectId: ProjectId.make("repository:github.com/me/app") },
    },
  ]);
  assert.deepEqual(on(pc).lifecycleHooks.rules, [ofProject]);
  assert.notInclude(JSON.stringify(syncs), "example");
});

it("merges Magic Composer rules per project on reconnect and syncs a return to inheritance", () => {
  const { edit, had, on, turn } = twoComputers();
  turn(vps, "off");
  had(pc, { projectSettingsOverrides: { [onPc]: { magicComposer: { instructions: "old" } } } });
  had(vps, {
    projectSettingsOverrides: { [onVps]: { magicComposer: { instructions: "existing" } } },
  });
  edit(
    pc,
    {
      projectSettingsOverrides: {
        [onPc]: {
          defaultAutoPull: false,
          magicComposer: { instructions: "old", enabled: true, agentModelSelection: claude },
        },
      },
    },
    1000,
  );
  edit(
    vps,
    {
      projectSettingsOverrides: {
        [onVps]: {
          magicComposer: { instructions: "existing", undoMs: 2000, flow: null },
        },
      },
    },
    2000,
  );
  turn(vps, "on");
  // Pre-existing untimed conflicting instructions wait for an explicit edit rather than overwriting.
  assert.deepEqual(on(pc).projectSettingsOverrides, {
    [onPc]: {
      defaultAutoPull: false,
      magicComposer: {
        instructions: "old",
        enabled: true,
        agentModelSelection: claude,
        undoMs: 2000,
        flow: null,
      },
    },
  });
  assert.deepEqual(on(vps).projectSettingsOverrides, {
    [onVps]: {
      magicComposer: {
        instructions: "existing",
        enabled: true,
        agentModelSelection: claude,
        undoMs: 2000,
        flow: null,
      },
    },
  });
  // An explicit timed edit breaks the tie and syncs to both machines.
  edit(
    vps,
    {
      projectSettingsOverrides: {
        [onVps]: {
          magicComposer: {
            instructions: "chosen",
            enabled: true,
            agentModelSelection: claude,
            undoMs: 2000,
            flow: null,
          },
        },
      },
    },
    2500,
  );
  const rules = {
    instructions: "chosen",
    enabled: true,
    agentModelSelection: claude,
    undoMs: 2000,
    flow: null,
  };
  assert.deepEqual(on(pc).projectSettingsOverrides, {
    [onPc]: { defaultAutoPull: false, magicComposer: rules },
  });
  assert.deepEqual(on(vps).projectSettingsOverrides, { [onVps]: { magicComposer: rules } });
  edit(vps, { projectSettingsOverrides: { [onVps]: null } }, 3000);
  assert.deepEqual(on(pc).projectSettingsOverrides, { [onPc]: { defaultAutoPull: false } });
  assert.deepEqual(on(pc).magicComposer, DEFAULT_SERVER_SETTINGS.magicComposer);
});

it("skips project Magic Composer sync for older servers without magicComposerProjectSync", () => {
  const { edit, on, syncs } = twoComputers((environmentId) => ({
    userSettingsSync: true,
    ...(environmentId === pc ? { magicComposerProjectSync: true } : {}),
  }));
  edit(
    pc,
    { projectSettingsOverrides: { [onPc]: { magicComposer: { instructions: "new" } } } },
    1000,
  );
  assert.deepEqual(on(vps).projectSettingsOverrides, {});
  assert.lengthOf(syncs, 0);
  assert.deepEqual(
    parseProjectUserSettingKey(
      "project.repository:github.com/me/app.magicComposer.fork.magicComposer.instructions",
    ),
    {
      project: "repository:github.com/me/app.magicComposer.fork",
      kind: "magicComposer",
      name: "instructions",
    },
  );
});

it("keeps a model back until the other computer has it", () => {
  const { edit, on, providersValueAtom, registry } = twoComputers();
  const agent = { prompt: "Summarize", modelSelection: claude };
  edit(pc, { defaultModelSelection: claude, cameraTakes: { agent, title: false } }, 1_000);
  assert.isNull(on(vps).defaultModelSelection);
  assert.isNull(on(vps).cameraTakes.agent);
  assert.isFalse(on(vps).cameraTakes.title);

  registry.set(providersValueAtom(vps), [claudeProvider]);
  assert.deepEqual(on(vps).defaultModelSelection, claude);
  assert.deepEqual(on(vps).cameraTakes.agent, agent);
});

it("keeps both computers' changes to saved prompts, and one that was deleted stays away", () => {
  const { edit, on, turn } = twoComputers();
  const prompt = (id: string, body = "Text") => ({ id, title: id, category: "Group", body });
  const library = (environmentId: EnvironmentId) =>
    Object.fromEntries(on(environmentId).savedPrompts.map(({ id, body }) => [id, body]));
  edit(pc, { updateSavedPrompts: { upsert: ["a", "b", "c"].map((id) => prompt(id)) } }, 1_000);
  assert.deepEqual(library(vps), { a: "Text", b: "Text", c: "Text" });

  turn(vps, "off");
  edit(
    pc,
    { updateSavedPrompts: { remove: ["a"], upsert: [prompt("b", "PC"), prompt("d")] } },
    2_000,
  );
  edit(vps, { updateSavedPrompts: { upsert: [prompt("c", "VPS"), prompt("e")] } }, 3_000);
  turn(vps, "on");
  for (const environmentId of [pc, vps]) {
    assert.deepEqual(library(environmentId), { b: "PC", c: "VPS", d: "Text", e: "Text" });
  }
});

it("ignores what it does not know or cannot read", () => {
  const changedAt = "2026-12-23T00:00:00.000Z";
  const take = (key: string, value: unknown) =>
    takeNewerUserSettings(DEFAULT_SERVER_SETTINGS, [{ key, changedAt, value }]);
  for (const [key, value] of [
    ["fromALaterVersion", true],
    ["speechEngine", "whisper"],
    ["beads.binaryPath", "/tmp/bd"],
    ["beads.judgeConfidence", 7],
    ["disabledSkills", ["deploy"]],
    ["disabledSkills.deploy", "other"],
    ["cameraTakes.transcribe", { language: "martian" }],
    ["workflowsEnabled", undefined],
    ["mcpServers.github", "always"],
    ["project. .disabledSkills.deploy", true],
    ["project.app.mcpServers.Not A Name", "off"],
    ["project.app.magicComposer.enabled", "no"],
    ["project.app.magicComposer.future", true],
  ] as const) {
    assert.isNull(take(key, value), key);
  }
});

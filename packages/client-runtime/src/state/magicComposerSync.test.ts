import {
  AuthOrchestrationReadScope,
  type AuthSessionState,
  AuthSettingsWriteScope,
} from "@t3tools/contracts/auth";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { MagicComposerSettingsPatch } from "@t3tools/contracts/magicComposer";
import { DEFAULT_SERVER_SETTINGS, type ServerSettingsPatch } from "@t3tools/contracts/settings";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentPresentation } from "../connection/presentation.ts";
import {
  createMagicComposerSync,
  summarizeMagicComposerShadow,
  toggleMagicComposerSystemProject,
} from "./magicComposerSync.ts";

const laptop = EnvironmentId.make("laptop");
const server = EnvironmentId.make("server");
const shared = EnvironmentId.make("shared");
const outdated = EnvironmentId.make("outdated");

const sessionStateAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    AsyncResult.success({
      authenticated: true,
      permissions: [
        AuthOrchestrationReadScope,
        ...(environmentId === shared ? [] : [AuthSettingsWriteScope]),
      ],
    } as unknown as AuthSessionState),
  ),
);

const machine = (
  rules: MagicComposerSettingsPatch,
  now: number,
  { phase = "connected", magicComposerSync = true } = {},
) =>
  ({
    connection: { phase },
    serverConfig: {
      environment: { capabilities: { magicComposerSync } },
      settings: applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, { magicComposer: rules }, now),
    },
  }) as unknown as EnvironmentPresentation;

it("brings a machine that was off up to date, and asks one that refuses once per connection", () => {
  const presentationsAtom = Atom.make<ReadonlyMap<EnvironmentId, EnvironmentPresentation>>(
    new Map([
      [laptop, machine({ enabled: true, instructions: "new" }, 2_000)],
      [server, machine({ instructions: "old", autoConfidence: 0.5 }, 1_000, { phase: "offline" })],
      // Somebody else's machine, and one from before the sync: neither gives or takes rules.
      [shared, machine({ instructions: "theirs" }, 3_000)],
      [outdated, machine({ instructions: "undated" }, 3_000, { magicComposerSync: false })],
    ]),
  );
  const writes: Array<readonly [EnvironmentId, ServerSettingsPatch]> = [];
  const registry = AtomRegistry.make();
  const sync = createMagicComposerSync({
    presentationsAtom,
    sessionStateAtom,
    updateSettings: {
      label: "test-update-settings",
      run: (_registry, { environmentId, input }) =>
        Effect.sync(() => void writes.push([environmentId, input.patch])),
    },
    localEnvironmentIdAtom: Atom.make<EnvironmentId | null>(server),
  });
  const stop = sync.start(registry);
  const set = (environmentId: EnvironmentId, presentation: EnvironmentPresentation) =>
    registry.update(presentationsAtom, (current) =>
      new Map(current).set(environmentId, presentation),
    );
  assert.deepEqual(writes, []);

  const old = { instructions: "old", autoConfidence: 0.5 };
  set(server, machine(old, 1_000));
  assert.deepEqual(
    writes.map(([environmentId, { syncMagicComposer }]) => [
      environmentId,
      syncMagicComposer?.magicComposer.enabled,
      syncMagicComposer?.magicComposer.instructions,
      syncMagicComposer?.magicComposer.autoConfidence,
    ]),
    [
      [server, true, "new", 0.5],
      [laptop, true, "new", 0.5],
    ],
  );

  // The server kept its old rules: another push of the same state does not ask it again.
  set(server, machine(old, 1_000));
  assert.lengthOf(writes, 2);
  set(server, machine(old, 1_000, { phase: "offline" }));
  set(server, machine(old, 1_000));
  assert.deepEqual(
    writes.slice(2).map(([environmentId]) => environmentId),
    [server],
  );

  // A page skips the old rules of the machine it runs on. A save there reaches the outdated machine
  // directly and the others through the sync.
  set(laptop, machine({ enabled: true, instructions: "new", autoConfidence: 0.5 }, 2_000));
  assert.strictEqual(registry.get(sync.shownMachineAtom), laptop);
  assert.deepEqual(sync.saveTargets(registry, laptop), [laptop, outdated]);
  assert.deepEqual(sync.saveTargets(registry, server), [server, outdated]);
  stop();
});

it("names a system project once for all of its machines", () => {
  const project = (environmentId: EnvironmentId, name: string) => ({
    environmentId,
    id: ProjectId.make(`${name}-on-${environmentId}`),
    workspaceRoot: `/${environmentId}/${name}`,
    repositoryIdentity: {
      canonicalKey: `github.com/me/${name}`,
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: `https://github.com/me/${name}.git`,
      },
      rootPath: `/${environmentId}/${name}`,
    },
  });
  const members = [project(laptop, "app"), project(server, "app"), project(outdated, "app")];
  const machines = [laptop, server, outdated].map((environmentId) => ({
    environmentId,
    synced: environmentId !== outdated,
    copy: DEFAULT_SERVER_SETTINGS,
  }));
  const toggle = (systemProjectIds: ReadonlyArray<string>, selected: boolean) =>
    toggleMagicComposerSystemProject({ systemProjectIds, members, selected, machines });

  // A machine from before the sync knows only its own id.
  const all = ["gone", "repository:github.com/me/app", "app-on-outdated"];
  assert.deepEqual(toggle(["gone"], true), all);
  assert.deepEqual(toggle(all, false), ["gone"]);
  // Saved before projects were named by their repository: one id for each machine.
  assert.deepEqual(toggle(["app-on-laptop", "gone", "app-on-server"], false), ["gone"]);
  assert.isNull(
    toggle(
      Array.from({ length: 7 }, (_, index) => `project-${index}`),
      true,
    ),
  );
});

it("summarizes Shadow Mode history entries without counting active entries", () => {
  const project = ProjectId.make("p1");
  const summary = summarizeMagicComposerShadow([
    { latencyMs: 120, taskCount: 1 },
    { latencyMs: 200, taskCount: 1, shadow: { actualProjectId: project, agreement: "agree" } },
    { latencyMs: 400, taskCount: 2, shadow: { actualProjectId: project, agreement: "diverge" } },
    { latencyMs: 600, taskCount: 1, shadow: { actualProjectId: project, agreement: "agree" } },
    { latencyMs: 900, taskCount: 0, shadow: { actualProjectId: project, agreement: "error" } },
  ]);
  assert.deepEqual(summary, {
    total: 4,
    agreed: 2,
    diverged: 1,
    errors: 1,
    agreementRate: 2 / 3,
    medianLatencyMs: 500,
    multiTaskCount: 1,
  });
});

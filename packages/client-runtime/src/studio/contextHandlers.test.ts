import {
  AuthOrchestrationOperateScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  EnvironmentId,
  ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import { toolOps, toolTopics } from "./contextHandlers.ts";
import { coreOps, coreTopics } from "./coreHandlers.ts";
import type { StudioChange } from "./coreProtocol.ts";
import type { StudioHost } from "./host.ts";

const decodeSettings = Schema.decodeUnknownSync(ServerSettings);
const PRIVATE = ["run-this", "--in-the-args", "plain-value", "SECRET_NAME", "mine.example.com"];
const redacted = (name: string) => ({ name, value: "", sensitive: true, valueRedacted: true });
const general = {
  enabled: false,
  onDemand: true,
  transport: {
    type: "stdio",
    command: "run-this",
    args: ["--in-the-args"],
    env: [redacted("SECRET_NAME"), { name: "PLAIN", value: "plain-value", sensitive: false }],
  },
};
const mine = {
  enabled: true,
  transport: {
    type: "http",
    url: "https://mine.example.com/mcp",
    headers: [redacted("SECRET_NAME")],
  },
};
const entry = {
  defaultAutoPull: false,
  disabledSkills: { pdf: true },
  mcpServers: { search: { enabled: true }, mine },
};

function setup(projects: readonly unknown[] = [], systemProjectIds: readonly string[] = []) {
  const environmentId = EnvironmentId.make("computer"),
    registry = AtomRegistry.make(),
    patches: ServerSettingsPatch[] = [],
    settings = Atom.make(
      decodeSettings({
        mcpServers: { search: general },
        projectSettingsOverrides: { app: entry },
        magicComposer: { systemProjectIds },
      }),
    ).pipe(Atom.keepAlive),
    host = {
      registry,
      presentations: { presentationsAtom: Atom.make(new Map()) },
      projects: { projectsAtom: Atom.make([{ environmentId, id: "app" }, ...projects]) },
      magicComposerSync: { machinesAtom: Atom.make([]), saveTargets: () => [environmentId] },
      session: {
        sessionStateAtom: () =>
          Atom.make(
            AsyncResult.success({
              authenticated: true,
              permissions: [
                AuthOrchestrationOperateScope,
                AuthProvidersManageScope,
                AuthSettingsWriteScope,
              ],
            }),
          ),
      },
      server: {
        settingsValueAtom: () => settings,
        providersValueAtom: () => Atom.make([]),
        updateSettings: {
          label: "settings",
          run: (_: unknown, { input }: { input: { patch: ServerSettingsPatch } }) =>
            Effect.sync(() => {
              patches.push(input.patch);
              registry.set(settings, applyServerSettingsPatch(registry.get(settings), input.patch));
              return registry.get(settings);
            }),
        },
      },
    } as unknown as StudioHost,
    call = { host, environmentId, signal: new AbortController().signal };
  return {
    call,
    patches,
    saved: () => registry.get(settings),
    save: (...changes: StudioChange[]) => toolOps["tools.save"].run(call, { changes }),
  };
}

describe("tools of the studio", () => {
  it("tells the page how each server is used, and nothing of its definition", () => {
    const { call } = setup(),
      told: unknown[] = [],
      emit = Object.assign((data: unknown) => void told.push(data), { lose: () => undefined });
    toolTopics.tools.watch(call, { paths: ["servers", "project.app.servers"] }, emit);
    toolTopics["tools.about"].watch(call, null, emit);
    expect(told).toEqual([
      {
        servers: [{ id: "search", use: "on-demand" }],
        "project.app.servers": [
          { id: "search", use: "always" },
          { id: "mine", use: "always", own: true },
        ],
      },
      {
        servers: [{ id: "search", kind: "program", others: 1 }],
        projects: [
          { id: "app", choices: 3, servers: [{ id: "mine", kind: "address", others: 0 }] },
        ],
        locked: [],
        failed: [],
      },
    ]);
    for (const text of PRIVATE) expect(JSON.stringify(told)).not.toContain(text);
  });

  it("changes how servers are used without losing anything of a definition", async () => {
    const { save, saved, patches } = setup();
    await save(
      {
        path: "servers",
        base: [{ id: "search", use: "on-demand" }],
        next: [{ id: "search", use: "off" }],
      },
      {
        path: "project.app.servers",
        base: [
          { id: "search", use: "always" },
          { id: "mine", use: "always", own: true },
        ],
        next: [{ id: "mine", use: "on-demand", own: true }],
      },
    );
    expect(patches).toHaveLength(1);
    expect(saved().mcpServers).toEqual({
      search: { enabled: false, transport: general.transport },
    });
    expect(saved().projectSettingsOverrides).toEqual({
      app: { ...entry, mcpServers: { mine: { ...mine, enabled: false, onDemand: true } } },
    });
  });

  it.each([
    ["servers", [{ id: "search", use: "on-demand" }], []],
    [
      "project.app.servers",
      [
        { id: "search", use: "always" },
        { id: "mine", use: "always", own: true },
      ],
      [{ id: "search", use: "always" }],
    ],
  ])("refuses to delete a definition through %s", async (path, base, next) => {
    const { save, patches } = setup();
    await expect(save({ path, base, next })).rejects.toMatchObject({ code: "failed" });
    expect(patches).toEqual([]);
  });
});

describe("Magic Composer in the studio", () => {
  it("shows the system projects of its computer, and saves them without losing the others", async () => {
    const path = "magicComposer.systemProjectIds",
      project = (environmentId: string, name: string) => ({
        environmentId,
        id: `${name}-${environmentId}`,
        workspaceRoot: `/${environmentId}/${name}`,
        repositoryIdentity: { canonicalKey: name, rootPath: `/${environmentId}/${name}` },
      }),
      { call, patches } = setup(
        ["computer", "other"].flatMap((id) => [project(id, "t3"), project(id, "notes")]),
        ["t3-computer", "t3-other", "repository:only-there"],
      ),
      told: unknown[] = [],
      emit = Object.assign((data: unknown) => void told.push(data), { lose: () => undefined });
    coreTopics.settings.watch(call, { paths: [path] }, emit);
    const answer = await coreOps["settings.save"].run(call, {
      changes: [{ path, base: ["t3-computer"], next: ["notes-computer"] }],
    });
    expect(patches).toEqual([
      { magicComposer: { systemProjectIds: ["repository:only-there", "repository:notes"] } },
    ]);
    expect(answer).toEqual({ [path]: ["notes-computer"] });
    expect(told).toEqual([{ [path]: ["t3-computer"] }, answer]);
  });
});

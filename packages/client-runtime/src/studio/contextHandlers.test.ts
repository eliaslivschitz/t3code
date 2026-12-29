import {
  AuthOrchestrationOperateScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
} from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ServerSettings, type ServerSettingsPatch } from "@t3tools/contracts/settings";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import { toolOps, toolTopics } from "./contextHandlers.ts";
import { coreTopics } from "./coreHandlers.ts";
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

function setup(projects: readonly unknown[] = [], machines: readonly unknown[] = []) {
  const environmentId = EnvironmentId.make("computer"),
    registry = AtomRegistry.make(),
    patches: ServerSettingsPatch[] = [],
    settings = Atom.make(
      decodeSettings({
        mcpServers: { search: general },
        projectSettingsOverrides: { app: entry },
      }),
    ).pipe(Atom.keepAlive),
    host = {
      registry,
      presentations: { presentationsAtom: Atom.make(new Map()) },
      projects: {
        projectsAtom: Atom.make([
          { environmentId, id: "app", title: "App", workspaceRoot: "/app" },
          ...projects,
        ]),
      },
      magicComposerSync: {
        machinesAtom: Atom.make(machines),
        saveTargets: () => [environmentId],
      },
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
  it("offers to keep out only a server that an agent would really start without", () => {
    const { call } = setup(),
      from = (driver: string, disabled = false) => ({ agent: driver, driver, file: "~", disabled }),
      servers = [
        { name: "claude's", sources: [from("cursor"), from("claudeAgent")] },
        { name: "cursor's", sources: [from("cursor")] },
        { name: "already off", sources: [from("codex", true)] },
        // T3 Code gives this one too, so the switch would do nothing.
        { name: "search", sources: [from("codex")] },
      ],
      host = {
        ...call.host,
        server: {
          ...call.host.server,
          agentMcpServers: () => Atom.make(AsyncResult.success({ servers })),
        },
      } as unknown as StudioHost,
      told: unknown[] = [];
    toolTopics["tools.agents"].watch(
      { ...call, host },
      null,
      Object.assign((data: unknown) => void told.push(data), { lose: () => undefined }),
    );
    expect(told).toEqual([["claude's"]]);
  });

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

describe("projects in the studio", () => {
  it("are one thing on all computers, and an id on a computer that knows no names", () => {
    const project = (environmentId: string) => ({
        environmentId,
        id: `notes-${environmentId}`,
        title: "Notes",
        workspaceRoot: `/${environmentId}/notes`,
        repositoryIdentity: { canonicalKey: "acme/notes", rootPath: `/${environmentId}/notes` },
      }),
      { call } = setup(
        [project("new"), project("old")],
        [
          { environmentId: "new", synced: true },
          { environmentId: "old", synced: false },
        ],
      ),
      told: { readonly name: string }[][] = [];
    coreTopics["projects.all"].watch(
      call,
      null,
      Object.assign((data: unknown) => void told.push(data as (typeof told)[number]), {
        lose: () => undefined,
      }),
    );
    expect(told[0]?.find(({ name }) => name === "repository:acme/notes")).toMatchObject({
      ids: ["repository:acme/notes", "notes-new", "notes-old"],
      chosen: ["repository:acme/notes", "notes-old"],
    });
  });
});

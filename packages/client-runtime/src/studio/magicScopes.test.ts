import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MagicComposerOverride } from "@t3tools/contracts/magicComposer";
import { ServerSettings, type ServerSettingsPatch } from "@t3tools/contracts/settings";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import type { StudioHost } from "./host.ts";
import { magicScopeOps, magicScopeTopics } from "./magicScopes.ts";

const ON = "magicComposer.enabled",
  UNDO = "magicComposer.undoMs",
  decodeSettings = Schema.decodeSync(ServerSettings);

function setup(able = true, projectSync = true) {
  const environmentId = EnvironmentId.make("computer"),
    registry = AtomRegistry.make(),
    settings = Atom.make(
      decodeSettings({
        magicComposer: { undoMs: 2000 },
        projectSettingsOverrides: { app: { defaultAutoPull: false } },
      }),
    ).pipe(Atom.keepAlive),
    thread = (id: string, updatedAt: string) => ({
      environmentId,
      id,
      projectId: "app",
      title: id,
      archivedAt: null,
      updatedAt,
      magicComposerOverride: undefined as MagicComposerOverride | undefined,
    }),
    threads = Atom.make([thread("old", "2026-01-01"), thread("new", "2026-01-02")]).pipe(
      Atom.keepAlive,
    ),
    host = {
      registry,
      presentations: {
        presentationsAtom: Atom.make(
          new Map([
            [
              environmentId,
              {
                serverConfig: {
                  environment: {
                    capabilities: able
                      ? {
                          magicComposerScopes: true,
                          ...(projectSync ? { magicComposerProjectSync: true } : {}),
                        }
                      : {},
                  },
                },
              },
            ],
          ]),
        ),
      },
      projects: {
        projectsAtom: Atom.make([
          {
            environmentId,
            id: "app",
            title: "App",
            workspaceRoot: "/pc/app",
            repositoryIdentity: {
              canonicalKey: "github.com/me/app",
              locator: {
                source: "git-remote",
                remoteName: "origin",
                remoteUrl: "https://github.com/me/app.git",
              },
              rootPath: "/pc/app",
            },
          },
        ]),
      },
      threads: {
        threadShellsAtom: threads,
        commands: {
          setMagicComposerOverride: {
            label: "chat",
            run: (
              _: unknown,
              { input }: { input: { threadId: string; override: MagicComposerOverride | null } },
            ) =>
              Effect.sync(() =>
                registry.set(
                  threads,
                  registry
                    .get(threads)
                    .map((item) =>
                      item.id === input.threadId
                        ? { ...item, magicComposerOverride: input.override ?? undefined }
                        : item,
                    ),
                ),
              ),
          },
        },
      },
      session: {
        sessionStateAtom: () =>
          Atom.make(
            AsyncResult.success({
              authenticated: true,
              permissions: [AuthOrchestrationOperateScope, AuthSettingsWriteScope],
            }),
          ),
      },
      server: {
        settingsValueAtom: () => settings,
        updateSettings: {
          label: "settings",
          run: (_: unknown, { input }: { input: { patch: ServerSettingsPatch } }) =>
            Effect.sync(() => {
              registry.set(settings, applyServerSettingsPatch(registry.get(settings), input.patch));
              return registry.get(settings);
            }),
        },
      },
    } as unknown as StudioHost,
    call = { host, environmentId, signal: new AbortController().signal };
  return {
    settings: () => registry.get(settings),
    save: (about: string, path: string, base: unknown, next: unknown) =>
      magicScopeOps["magic.save"].run(call, {
        about,
        changes: [{ path, base: base as never, next: next as never }],
      }),
    hear(topic: "magic.rules" | "magic.scopes", input: unknown) {
      const told: unknown[] = [];
      (magicScopeTopics[topic].watch as (...args: unknown[]) => void)(
        call,
        input,
        Object.assign((data: unknown) => void told.push(data), { lose: () => undefined }),
      );
      return told;
    },
  };
}

describe("Magic Composer rules of one project or chat", () => {
  it("saves a rule only where it was chosen, and drops it once it follows again", async () => {
    const { save, hear, settings } = setup(),
      input = (about: string) => ({ about, paths: [ON, UNDO, "own", "name"] }),
      ofChat = hear("magic.rules", input("thread:new"));
    await save("project:app", ON, false, true);
    expect(settings().magicComposer.enabled).toBe(false);
    expect(settings().projectSettingsOverrides).toEqual({
      app: { defaultAutoPull: false, magicComposer: { enabled: true } },
    });
    expect(ofChat.at(-1)).toEqual({ [ON]: true, [UNDO]: 2000, own: [], name: "new" });

    await save("thread:new", UNDO, 2000, 0);
    expect(ofChat.at(-1)).toEqual({ [ON]: true, [UNDO]: 0, own: ["undoMs"], name: "new" });
    expect(hear("magic.scopes", null).at(-1)).toMatchObject({
      projects: [{ id: "app", own: 1 }],
      threads: [
        { id: "new", own: 1 },
        { id: "old", own: 0 },
      ],
    });

    expect(await save("project:app", ON, true, false)).toEqual({ [ON]: false, own: [] });
    expect(settings().projectSettingsOverrides).toEqual({ app: { defaultAutoPull: false } });
    await save("thread:new", "own", ["undoMs"], []);
    expect(ofChat.at(-1)).toEqual({ [ON]: false, [UNDO]: 2000, own: [], name: "new" });
  });

  it("refuses where the rules would be dropped or someone else changed them", async () => {
    await expect(setup(false).save("project:app", ON, false, true)).rejects.toMatchObject({
      code: "outdated",
    });
    await expect(setup().save("thread:gone", ON, false, true)).rejects.toMatchObject({
      code: "failed",
    });
    await expect(setup().save("thread:new", UNDO, 1000, 0)).rejects.toMatchObject({
      code: "conflict",
    });
    expect(setup().hear("magic.rules", { about: "thread:gone", paths: ["own", "name"] })).toEqual([
      { own: null, name: null },
    ]);
    const syncedScopes = setup(true, true).hear("magic.scopes", null).at(-1) as {
      projects: Array<{ id: string; key?: string }>;
    };
    expect(syncedScopes.projects[0]?.key).toBe("repository:github.com/me/app");
    const legacyScopes = setup(true, false).hear("magic.scopes", null).at(-1) as {
      projects: Array<{ id: string; key?: string }>;
    };
    expect(legacyScopes.projects[0]?.key).toBeUndefined();
  });
});

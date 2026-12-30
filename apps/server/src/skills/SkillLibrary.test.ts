import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import { it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { describe, expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SkillLibrary from "./SkillLibrary.ts";

const makeLayer = (home: string, role: "primary" | "secondary" = "primary") => {
  const host = Layer.mergeAll(
    NodeFileSystem.layer,
    NodePath.layer,
    Layer.succeed(HostProcess.HomeDirectory, home),
    ServerConfig.layerTest(home, { prefix: "t3-skill-state-" }).pipe(
      Layer.provideMerge(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
    ),
    ProviderRegistry.layerEmpty,
    ServerSettings.layerTest({ skillLibrarySyncRole: role }),
  );
  return SkillLibrary.layer.pipe(Layer.provideMerge(host));
};

const writeSkill = (root: string, name: string, body: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.join(root, name);
    yield* fs.makeDirectory(dir, { recursive: true });
    yield* fs.writeFileString(path.join(dir, "SKILL.md"), body);
  });

describe("SkillLibrary", () => {
  it.effect(
    "consolidates personal skills into ~/.t3/skills, links them back, and keeps differing copies untouched",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-skill-home-" });

          yield* writeSkill(
            path.join(home, ".agents", "skills"),
            "alpha",
            "---\ndescription: Alpha skill\n---\n# Alpha\n",
          );
          yield* writeSkill(
            path.join(home, ".claude", "skills"),
            "alpha",
            "---\ndescription: Alpha skill\n---\n# Alpha\n",
          );
          yield* writeSkill(
            path.join(home, ".codex", "skills"),
            "alpha",
            "---\ndescription: Different alpha\n---\n# Different\n",
          );

          const result = yield* Effect.flatMap(
            SkillLibrary.SkillLibrary,
            (s) => s.consolidate,
          ).pipe(Effect.provide(makeLayer(home)));

          expect(result.moved).toBe(1);
          expect(result.linked).toBe(1);
          expect(result.conflicts).toEqual(["alpha"]);
          expect(yield* fs.exists(path.join(home, ".t3", "skills", "alpha", "SKILL.md"))).toBe(
            true,
          );
          const agentsStat = yield* fs.lstat(path.join(home, ".agents", "skills", "alpha"));
          expect(agentsStat.type).toBe("SymbolicLink");
          const claudeStat = yield* fs.lstat(path.join(home, ".claude", "skills", "alpha"));
          expect(claudeStat.type).toBe("SymbolicLink");
          const codexStat = yield* fs.lstat(path.join(home, ".codex", "skills", "alpha"));
          expect(codexStat.type).toBe("Directory");
        }),
      ).pipe(Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer))),
  );

  it.effect("exports, imports, rejects stale updates, and syncs state-only trash moves", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const homeA = yield* fs.makeTempDirectoryScoped({ prefix: "t3-skill-a-" });
        const homeB = yield* fs.makeTempDirectoryScoped({ prefix: "t3-skill-b-" });

        yield* writeSkill(
          path.join(homeA, ".t3", "skills"),
          "shared",
          "---\ndescription: Shared skill\n---\n# Shared v1\n",
        );

        const layerA = makeLayer(homeA, "primary");
        const layerB = makeLayer(homeB, "secondary");

        const exported = yield* Effect.flatMap(SkillLibrary.SkillLibrary, (s) =>
          s.syncExport({ name: "shared" }),
        ).pipe(Effect.provide(layerA));

        const imported = yield* Effect.flatMap(SkillLibrary.SkillLibrary, (s) =>
          s.syncImport({ entry: exported.entry, files: exported.files }),
        ).pipe(Effect.provide(layerB));
        expect(imported.applied).toBe(true);
        expect(yield* fs.exists(path.join(homeB, ".t3", "skills", "shared", "SKILL.md"))).toBe(
          true,
        );

        yield* Effect.flatMap(SkillLibrary.SkillLibrary, (s) =>
          s.remove({ path: path.join(homeA, ".t3", "skills", "shared", "SKILL.md") }),
        ).pipe(Effect.provide(layerA));

        const manifestA = yield* Effect.flatMap(
          SkillLibrary.SkillLibrary,
          (s) => s.syncManifest,
        ).pipe(Effect.provide(layerA));
        const trashed = manifestA.entries.find((e) => e.name === "shared")!;
        expect(trashed.state).toBe("trash");

        const movedB = yield* Effect.flatMap(SkillLibrary.SkillLibrary, (s) =>
          s.syncImport({ entry: trashed, stateOnly: true }),
        ).pipe(Effect.provide(layerB));
        expect(movedB.applied).toBe(true);
        expect(
          yield* fs.exists(path.join(homeB, ".t3", "skills-trash", "shared", "SKILL.md")),
        ).toBe(true);
        expect(yield* fs.exists(path.join(homeB, ".t3", "skills", "shared", "SKILL.md"))).toBe(
          false,
        );

        const stale = yield* Effect.flatMap(SkillLibrary.SkillLibrary, (s) =>
          s.syncImport({ entry: exported.entry, files: exported.files }),
        ).pipe(Effect.provide(layerB));
        expect(stale.applied).toBe(false);
      }),
    ).pipe(Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer))),
  );

  it("adds a scanned folder's skills once, and only for that folder", () => {
    const instanceId = ProviderInstanceId.make("codex");
    const skill = (name: string, folder: string) => ({
      name,
      path: `${folder}/.agents/skills/${name}/SKILL.md`,
      enabled: true,
    });
    const machine = skill("machine", "/home/me");
    const list = { providers: [{ instanceId, skills: [machine] }] };
    const provider = {
      instanceId,
      workspaceSnapshots: [
        {
          cwd: "/repo",
          checkedAt: "2026-12-30T00:00:00.000Z",
          slashCommands: [],
          skills: [
            machine,
            skill("repo", "/repo"),
            { ...skill("tagged", "/repo"), scope: "repo" },
            skill("shared", "/repo-shared"),
          ],
        },
      ],
    };
    expect(SkillLibrary.withFolderSkills(list, provider, "/repo").providers).toEqual([
      ...list.providers,
      {
        instanceId,
        skills: [
          // Marked as the repository's, so clients never offer to delete it.
          { ...skill("repo", "/repo"), scope: "project" },
          { ...skill("tagged", "/repo"), scope: "repo" },
          skill("shared", "/repo-shared"),
        ],
      },
    ]);
    // Windows agents spell one folder with different casing and slashes.
    const cased = skill("deploy", "c:/repo");
    const windows = {
      instanceId,
      workspaceSnapshots: [
        {
          cwd: String.raw`C:\Repo`,
          checkedAt: "2026-12-30T00:00:00.000Z",
          slashCommands: [],
          skills: [cased],
        },
      ],
    };
    expect(
      SkillLibrary.withFolderSkills(list, windows, String.raw`C:\Repo`).providers.at(-1)?.skills,
    ).toEqual([{ ...cased, scope: "project" }]);
    expect(SkillLibrary.withFolderSkills(list, provider, "/other")).toBe(list);
    expect(SkillLibrary.withFolderSkills(list, undefined, "/repo")).toBe(list);
  });
});

import {
  SkillLibraryError,
  type SkillDeleteInput,
  type SkillDeleteResult,
  type SkillFileEntry,
  type SkillRead,
  type SkillReadInput,
} from "@t3tools/contracts/agentTools";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderSkill, SkillList } from "@t3tools/contracts/server";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";

const MAX_CONTENT_BYTES = 256 * 1024;
const MAX_LISTED_FILES = 200;
const MAX_LIST_DEPTH = 3;
const SKIPPED_FOLDERS = new Set([".git", "node_modules"]);

export class SkillLibrary extends Context.Service<
  SkillLibrary,
  {
    /** The machine-wide skills each provider reports. */
    readonly list: Effect.Effect<SkillList>;
    /** One file of a skill (its `SKILL.md` by default) and the folder's file list. */
    readonly read: (input: SkillReadInput) => Effect.Effect<SkillRead, SkillLibraryError>;
    /** Moves a skill to trash or recovers it into the disabled library. */
    readonly remove: (
      input: SkillDeleteInput,
    ) => Effect.Effect<SkillDeleteResult, SkillLibraryError>;
  }
>()("t3/skills/SkillLibrary") {}

const fail = (message: string, cause?: unknown) =>
  new SkillLibraryError({ message, ...(cause === undefined ? {} : { cause }) });

const make = Effect.gen(function* () {
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;

  const normalize = (value: string) => {
    const resolved = path.resolve(value);
    return platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  const isInside = (parent: string, child: string) => {
    const relative = path.relative(parent, child);
    return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
  };

  const home = yield* HostProcess.HomeDirectory;
  const personal = path.join(home, ".t3", "skills");
  const disabled = path.join(home, ".t3", "skills-disabled");
  const trash = path.join(home, ".t3", "skills-trash");
  const roots = [
    disabled,
    trash,
    ...[".t3", ".agents", ".claude", ".codex"].map((dir) => path.join(home, dir, "skills")),
  ];
  const stored = Effect.fn("SkillLibrary.stored")(function* (root: string) {
    const entries = yield* fs.readDirectoryEntries(root).pipe(Effect.orElseSucceed(() => []));
    const skills: ServerProviderSkill[] = [];
    for (const entry of entries) {
      if (entry.type !== "Directory" || entry.name.startsWith(".")) continue;
      const file = path.join(root, entry.name, "SKILL.md");
      if (!(yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false)))) continue;
      skills.push({
        name: entry.name,
        path: file,
        scope: root === trash ? "trash" : root === disabled ? "disabled" : "user",
        enabled: false,
      });
    }
    return skills;
  });

  const knownSkill = Effect.fn("SkillLibrary.knownSkill")(function* (skillPath: string) {
    const wanted = normalize(skillPath);
    const root = path.dirname(path.dirname(wanted));
    for (const directory of [personal, disabled, trash]) {
      if (normalize(directory) !== root) continue;
      const folder = path.dirname(path.resolve(skillPath));
      const name = path.basename(folder);
      if (name.startsWith(".") || path.basename(skillPath) !== "SKILL.md") break;
      const file = path.join(directory, name, "SKILL.md");
      if (yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false))) {
        return { name, path: file };
      }
    }
    for (const provider of yield* registry.getProviders) {
      const scans = [provider.skills, ...(provider.workspaceSnapshots ?? []).map((s) => s.skills)];
      for (const skills of scans) {
        const skill = skills.find((candidate) => normalize(candidate.path) === wanted);
        if (skill !== undefined) return skill;
      }
    }
    return yield* fail("That skill isn't one the agents report.");
  });

  const listFiles = Effect.fn("SkillLibrary.listFiles")(function* (root: string) {
    const found: Array<SkillFileEntry> = [];
    const walk: (directory: string, depth: number) => Effect.Effect<void> = Effect.fn(
      "SkillLibrary.walk",
    )(function* (directory: string, depth: number) {
      const entries = yield* fs
        .readDirectoryEntries(directory)
        .pipe(Effect.orElseSucceed(() => []));
      for (const entry of entries.toSorted((left, right) => left.name.localeCompare(right.name))) {
        if (found.length >= MAX_LISTED_FILES) return;
        const full = path.join(directory, entry.name);
        if (entry.type === "Directory") {
          if (depth < MAX_LIST_DEPTH && !SKIPPED_FOLDERS.has(entry.name)) {
            yield* walk(full, depth + 1);
          }
          continue;
        }
        const info = yield* fs.stat(full).pipe(Effect.option);
        if (Option.isNone(info) || info.value.type !== "File") continue;
        found.push({
          path: path.relative(root, full).split(path.sep).join("/"),
          bytes: Number(info.value.size),
        });
      }
    });
    yield* walk(root, 0);
    return found;
  });

  const read = Effect.fn("SkillLibrary.read")(function* (input: SkillReadInput) {
    yield* knownSkill(input.path);
    const folder = path.dirname(path.resolve(input.path));
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const realFolder = yield* fs.realPath(folder);
        const target = yield* fs.realPath(
          path.resolve(realFolder, input.file ?? path.basename(input.path)),
        );
        if (!isInside(realFolder, target)) return yield* fail("That file is outside the skill.");
        const file = yield* fs.open(target, { flag: "r" });
        const info = yield* file.stat;
        if (info.type !== "File") return yield* fail("That isn't a file.");
        const size = Number(info.size);
        const bytes = Option.getOrElse(
          yield* file.readAlloc(Math.min(size, MAX_CONTENT_BYTES)),
          () => new Uint8Array(),
        );
        const binary = bytes.subarray(0, 8192).includes(0);
        return {
          file: path.relative(realFolder, target).split(path.sep).join("/"),
          content: binary ? "" : new TextDecoder().decode(bytes),
          binary,
          truncated: !binary && size > MAX_CONTENT_BYTES,
          files: yield* listFiles(realFolder),
        } satisfies SkillRead;
      }),
    ).pipe(
      Effect.catchTags({
        PlatformError: (cause) => fail("Couldn't read the skill.", cause),
      }),
    );
  });

  const move = Effect.fn("SkillLibrary.move")(function* (input: SkillDeleteInput) {
    const skill = yield* knownSkill(input.path);
    const folder = path.dirname(skill.path);
    const root = path.dirname(folder);
    const name = path.basename(folder);
    const restore = normalize(root) === normalize(trash);
    if (
      skill.name.includes(":") ||
      name.startsWith(".") ||
      path.basename(skill.path) !== "SKILL.md" ||
      !roots.some((candidate) => normalize(candidate) === normalize(root))
    ) {
      return yield* fail("Only personal skills can move to trash.");
    }
    const destination = restore ? disabled : trash;
    const target = path.join(destination, name);
    yield* fs.makeDirectory(destination, { recursive: true });
    const realHome = yield* fs.realPath(home);
    const expected = (value: string) => normalize(path.join(realHome, path.relative(home, value)));
    const realRoot = yield* fs.realPath(root);
    const source = path.join(realRoot, name);
    const shared = expected(personal);
    if (
      normalize(yield* fs.realPath(destination)) !== expected(destination) ||
      (normalize(realRoot) !== expected(root) &&
        (path.basename(root) !== "skills" || normalize(realRoot) !== shared)) ||
      normalize(yield* fs.realPath(skill.path)) !== normalize(path.join(source, "SKILL.md"))
    ) {
      return yield* fail("This folder is linked. Manage the original skill instead.");
    }
    if (
      (yield* fs.readDirectory(destination)).some(
        (other) => normalize(path.join(destination, other)) === normalize(target),
      )
    ) {
      return yield* fail("A skill with that name is already there.");
    }
    yield* fs.rename(source, target);
    yield* registry.refresh().pipe(Effect.ignore);
    return {};
  });

  const remove = (input: SkillDeleteInput) =>
    move(input).pipe(
      Effect.catchTags({
        PlatformError: (cause) => fail("Couldn't move the skill.", cause),
      }),
    );

  const list = Effect.gen(function* () {
    const providers = yield* registry.getProviders;
    return {
      providers: [
        ...providers.map((provider) => ({
          instanceId: provider.instanceId,
          skills: provider.skills,
        })),
        {
          instanceId: ProviderInstanceId.make("t3-library"),
          skills: [
            ...(yield* stored(personal)),
            ...(yield* stored(disabled)),
            ...(yield* stored(trash)),
          ],
        },
      ],
    } satisfies SkillList;
  });

  return SkillLibrary.of({ list, read, remove });
});

export const layer = Layer.effect(SkillLibrary, make);

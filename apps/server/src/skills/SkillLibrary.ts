// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's symlink has no type argument, and Windows needs a junction to link without elevation.
import * as NodeFSP from "node:fs/promises";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Content digests for skill sync reuse Node's built-in SHA-256.
import * as NodeCrypto from "node:crypto";

import {
  MAX_SYNC_SKILL_BYTES,
  MAX_SYNC_SKILL_FILES,
  SkillLibraryError,
  type SkillConsolidateResult,
  type SkillDeleteInput,
  type SkillDeleteResult,
  type SkillFileEntry,
  type SkillLibraryEntry,
  type SkillLibraryState,
  type SkillRead,
  type SkillReadInput,
  type SkillSyncExportInput,
  type SkillSyncExportResult,
  type SkillSyncFile,
  type SkillSyncImportInput,
  type SkillSyncImportResult,
  type SkillSyncManifest,
} from "@t3tools/contracts/agentTools";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider, ServerProviderSkill, SkillList } from "@t3tools/contracts/server";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isSameOrInsideProjectPath } from "@t3tools/shared/path";
import {
  isNewerSkillEntry,
  isValidPersonalSkillName,
  isValidSkillRelativePath,
  skillSyncKey,
} from "@t3tools/shared/skillLibrarySync";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";

const MAX_CONTENT_BYTES = 256 * 1024;
const MAX_LISTED_FILES = 200;
const MAX_LIST_DEPTH = 3;
const MAX_FRONTMATTER_BYTES = 4096;
const SKIPPED_FOLDERS = new Set([".git", "node_modules"]);
const SKIPPED_PERSONAL_NAMES = new Set(["synced", "plugins", "skills-cursor"]);

/** Provider personal folders eligible for automatic consolidation (excludes ~/.fx/skills because fx skips symlinks there). */
const PROVIDER_PERSONAL_SKILL_SUBDIRS = [
  [".agents", "skills"],
  [".claude", "skills"],
  [".codex", "skills"],
  [".cursor", "skills"],
  [".gemini", "config", "skills"],
  [".gemini", "antigravity-cli", "skills"],
  [".config", "opencode", "skills"],
] as const;

/** Standard shared roots linked from active central skills so agents discover them without duplicating files. */
const ACTIVE_LINK_SUBDIRS = [
  [".agents", "skills"],
  [".claude", "skills"],
] as const;

const ManifestFile = Schema.fromJsonString(
  Schema.Struct({
    entries: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        state: Schema.Literals(["active", "disabled", "trash"]),
        updatedAt: Schema.String,
        digest: Schema.String,
        totalBytes: Schema.Number,
        fileCount: Schema.Number,
        syncable: Schema.Boolean,
        description: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
);
const decodeManifestFile = Schema.decodeUnknownOption(ManifestFile);
const encodeManifestFile = Schema.encodeEffect(ManifestFile);

/** Adds the skills one agent found in a scanned folder, except those its machine list already has. */
export function withFolderSkills(
  list: SkillList,
  provider: Pick<ServerProvider, "instanceId" | "workspaceSnapshots"> | undefined,
  cwd: string,
): SkillList {
  const scan = provider?.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd);
  if (provider === undefined || scan === undefined) return list;
  const listed = new Set(list.providers.flatMap(({ skills }) => skills.map(({ path }) => path)));
  const folders = [cwd, scan.fallbackCwd ?? cwd];
  const skills = scan.skills
    .filter(({ path }) => !listed.has(path))
    // Not every agent says a skill is the repository's own, and clients offer to delete the others.
    .map((skill) =>
      skill.scope === undefined &&
      folders.some((folder) => isSameOrInsideProjectPath(folder, skill.path))
        ? { ...skill, scope: "project" }
        : skill,
    );
  return skills.length === 0
    ? list
    : { ...list, providers: [...list.providers, { instanceId: provider.instanceId, skills }] };
}

export class SkillLibrary extends Context.Service<
  SkillLibrary,
  {
    /** The machine-wide skills each provider reports plus T3's central library. */
    readonly list: Effect.Effect<SkillList>;
    /** One file of a skill (its `SKILL.md` by default) and the folder's file list. */
    readonly read: (input: SkillReadInput) => Effect.Effect<SkillRead, SkillLibraryError>;
    /** Moves a skill to trash or recovers it into the disabled library. */
    readonly remove: (
      input: SkillDeleteInput,
    ) => Effect.Effect<SkillDeleteResult, SkillLibraryError>;
    /** This machine's sync role and manifest of central personal skills. */
    readonly syncManifest: Effect.Effect<SkillSyncManifest, SkillLibraryError>;
    /** Exports all files of a syncable central personal skill. */
    readonly syncExport: (
      input: SkillSyncExportInput,
    ) => Effect.Effect<SkillSyncExportResult, SkillLibraryError>;
    /** Imports a newer central personal skill (or applies a state-only move when digests match). */
    readonly syncImport: (
      input: SkillSyncImportInput,
    ) => Effect.Effect<SkillSyncImportResult, SkillLibraryError>;
    /** Moves personal skills from provider folders into `~/.t3/skills` and links them back. */
    readonly consolidate: Effect.Effect<SkillConsolidateResult, SkillLibraryError>;
  }
>()("t3/skills/SkillLibrary") {}

const fail = (message: string, cause?: unknown) =>
  new SkillLibraryError({ message, ...(cause === undefined ? {} : { cause }) });

function computeDigest(
  files: ReadonlyArray<{ readonly path: string; readonly bytes: Uint8Array }>,
): string {
  const hash = NodeCrypto.createHash("sha256");
  const sorted = files.toSorted((left, right) => left.path.localeCompare(right.path));
  for (const file of sorted) {
    hash.update(file.path, "utf8");
    hash.update("\0");
    hash.update(String(file.bytes.byteLength), "utf8");
    hash.update("\0");
    hash.update(file.bytes);
    hash.update("\0");
  }
  return hash.digest("hex");
}

function parseDescription(markdown: string): string | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(markdown);
  if (match === null) return undefined;
  const line = match[1]?.split(/\r?\n/).find((candidate) => /^description\s*:/i.test(candidate));
  if (line === undefined) return undefined;
  const raw = line
    .replace(/^description\s*:\s*/i, "")
    .trim()
    .replace(/^['"]|['"]$/g, "")
    .trim();
  return raw.length > 0 && raw !== "|" && raw !== ">" && raw !== ">-" ? raw : undefined;
}

const make = Effect.gen(function* () {
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const home = yield* HostProcess.HomeDirectory;
  const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const lock = yield* Semaphore.make(1);

  const normalize = (value: string) => {
    const resolved = path.resolve(value);
    return platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  const isInside = (parent: string, child: string) => {
    const relative = path.relative(parent, child);
    return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
  };

  /** Two paths can be one folder through a link. Unreadable paths count as the same, so callers never delete on a guess. */
  const isSameFolder = (left: string, right: string) =>
    Effect.all([fs.realPath(left), fs.realPath(right)]).pipe(
      Effect.map(([realLeft, realRight]) => normalize(realLeft) === normalize(realRight)),
      Effect.orElseSucceed(() => true),
    );

  const personal = path.join(home, ".t3", "skills");
  const disabled = path.join(home, ".t3", "skills-disabled");
  const trash = path.join(home, ".t3", "skills-trash");
  const manifestPath = path.join(config.stateDir, "skill-library-manifest.json");
  const stateDirs: Record<SkillLibraryState, string> = {
    active: personal,
    disabled,
    trash,
  };
  const roots = [
    disabled,
    trash,
    ...[".t3", ".agents", ".claude", ".codex"].map((dir) => path.join(home, dir, "skills")),
  ];

  const readManifest = Effect.fn("SkillLibrary.readManifest")(function* () {
    const map = new Map<string, SkillLibraryEntry>();
    if (!(yield* fs.exists(manifestPath).pipe(Effect.orElseSucceed(() => false)))) return map;
    const raw = yield* fs.readFileString(manifestPath).pipe(Effect.orElseSucceed(() => ""));
    const parsed = decodeManifestFile(raw);
    if (Option.isNone(parsed)) return map;
    for (const entry of parsed.value.entries) {
      map.set(skillSyncKey(entry.name), entry);
    }
    return map;
  });

  const writeManifest = Effect.fn("SkillLibrary.writeManifest")(function* (
    entries: ReadonlyMap<string, SkillLibraryEntry>,
  ) {
    const sorted = [...entries.values()].toSorted((left, right) =>
      left.name.localeCompare(right.name),
    );
    const json = yield* encodeManifestFile({ entries: sorted }).pipe(
      Effect.mapError((cause) => fail("Couldn't save the skill library manifest.", cause)),
    );
    yield* fs.makeDirectory(config.stateDir, { recursive: true });
    yield* writeFileStringAtomically({ filePath: manifestPath, contents: json }).pipe(
      Effect.provideContext(services),
      Effect.provideService(HostProcess.Platform, platform),
    );
  });

  const readDescription = Effect.fnUntraced(function* (skillFile: string) {
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const file = yield* fs.open(skillFile, { flag: "r" });
        const bytes = Option.getOrElse(
          yield* file.readAlloc(MAX_FRONTMATTER_BYTES),
          () => new Uint8Array(),
        );
        return parseDescription(new TextDecoder().decode(bytes));
      }),
    ).pipe(Effect.orElseSucceed(() => undefined));
  });

  const stored = Effect.fn("SkillLibrary.stored")(function* (root: string) {
    const entries = yield* fs.readDirectoryEntries(root).pipe(Effect.orElseSucceed(() => []));
    const skills: ServerProviderSkill[] = [];
    for (const entry of entries) {
      if (entry.type !== "Directory" || entry.name.startsWith(".")) continue;
      const file = path.join(root, entry.name, "SKILL.md");
      if (!(yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false)))) continue;
      const description = yield* readDescription(file);
      skills.push({
        name: entry.name,
        ...(description === undefined ? {} : { description }),
        path: file,
        scope: root === trash ? "trash" : root === disabled ? "disabled" : "user",
        enabled: false,
      });
    }
    return skills;
  });

  const inspectSkillFolder = Effect.fn("SkillLibrary.inspectFolder")(function* (
    folder: string,
    options?: { readonly includeBytes?: boolean },
  ) {
    let totalBytes = 0;
    let fileCount = 0;
    let withinSyncLimit = true;
    const files: Array<{ readonly path: string; readonly bytes: Uint8Array }> = [];

    const walk: (directory: string, depth: number) => Effect.Effect<void> = Effect.fnUntraced(
      function* (directory: string, depth: number) {
        const entries = yield* fs
          .readDirectoryEntries(directory)
          .pipe(Effect.orElseSucceed(() => []));
        for (const entry of entries.toSorted((left, right) =>
          left.name.localeCompare(right.name),
        )) {
          if (SKIPPED_FOLDERS.has(entry.name)) continue;
          const full = path.join(directory, entry.name);
          if (entry.type === "Directory") {
            if (depth < MAX_LIST_DEPTH + 2) yield* walk(full, depth + 1);
            continue;
          }
          const info = yield* fs.stat(full).pipe(Effect.option);
          if (Option.isNone(info) || info.value.type !== "File") continue;
          const size = Number(info.value.size);
          totalBytes += size;
          fileCount += 1;
          if (totalBytes > MAX_SYNC_SKILL_BYTES || fileCount > MAX_SYNC_SKILL_FILES) {
            withinSyncLimit = false;
          }
          if (withinSyncLimit) {
            const rel = path.relative(folder, full).split(path.sep).join("/");
            if (!isValidSkillRelativePath(rel)) continue;
            const bytes = yield* fs.readFile(full).pipe(Effect.orElseSucceed(() => undefined));
            if (bytes !== undefined) files.push({ path: rel, bytes });
          }
        }
      },
    );

    yield* walk(folder, 0);
    const description = yield* readDescription(path.join(folder, "SKILL.md"));
    const digest = withinSyncLimit ? computeDigest(files) : `local:${totalBytes}:${fileCount}`;
    return {
      digest,
      totalBytes,
      fileCount,
      syncable: withinSyncLimit,
      description,
      files: options?.includeBytes ? files : [],
    };
  });

  const nextTimestamp = (previous: SkillLibraryEntry | undefined, nowMs: number) => {
    const prevMs = previous === undefined ? -Infinity : Date.parse(previous.updatedAt);
    const safePrev = Number.isFinite(prevMs) ? prevMs : -Infinity;
    return DateTime.formatIso(DateTime.makeUnsafe(Math.max(nowMs, safePrev + 1)));
  };

  /** Scans ~/.t3/skills, skills-disabled, and skills-trash and updates the manifest for any local changes. */
  const refreshManifestLocked = Effect.fn("SkillLibrary.refreshManifest")(function* () {
    const existing = yield* readManifest();
    const next = new Map<string, SkillLibraryEntry>();
    const nowMs = yield* Clock.currentTimeMillis;
    let changed = false;

    const states: ReadonlyArray<SkillLibraryState> = ["active", "disabled", "trash"];
    for (const state of states) {
      const root = stateDirs[state];
      const entries = yield* fs.readDirectoryEntries(root).pipe(Effect.orElseSucceed(() => []));
      for (const entry of entries) {
        if (entry.type !== "Directory" || !isValidPersonalSkillName(entry.name)) continue;
        const folder = path.join(root, entry.name);
        if (
          !(yield* fs.exists(path.join(folder, "SKILL.md")).pipe(Effect.orElseSucceed(() => false)))
        ) {
          continue;
        }
        const key = skillSyncKey(entry.name);
        if (next.has(key)) continue;
        const inspected = yield* inspectSkillFolder(folder);
        const prev = existing.get(key);
        const unchanged =
          prev !== undefined &&
          prev.name === entry.name &&
          prev.state === state &&
          prev.digest === inspected.digest &&
          prev.syncable === inspected.syncable;
        if (unchanged) {
          next.set(key, prev);
          continue;
        }
        changed = true;
        next.set(key, {
          name: entry.name,
          state,
          updatedAt: nextTimestamp(prev, nowMs),
          digest: inspected.digest,
          totalBytes: inspected.totalBytes,
          fileCount: inspected.fileCount,
          syncable: inspected.syncable,
          ...(inspected.description === undefined ? {} : { description: inspected.description }),
        });
      }
    }

    if (next.size !== existing.size) changed = true;
    if (changed) yield* writeManifest(next);
    return next;
  });

  const linkDir = (target: string, linkPath: string) =>
    Effect.tryPromise({
      try: () => NodeFSP.symlink(target, linkPath, platform === "win32" ? "junction" : "dir"),
      catch: (cause) => fail(`Couldn't link skill at ${linkPath}.`, cause),
    });

  /** Links an active central skill into standard provider roots without overwriting user-owned folders. */
  const ensureProviderLinks = Effect.fn("SkillLibrary.ensureProviderLinks")(function* (
    name: string,
  ) {
    const target = path.join(personal, name);
    for (const segments of ACTIVE_LINK_SUBDIRS) {
      const root = path.join(home, ...segments);
      if (!(yield* fs.exists(root).pipe(Effect.orElseSucceed(() => false)))) continue;
      const linkPath = path.join(root, name);
      const stat = yield* fs.lstat(linkPath).pipe(Effect.option);
      if (Option.isSome(stat)) continue;
      yield* linkDir(target, linkPath).pipe(Effect.ignore);
    }
  });

  /** Removes symlinks from standard provider roots only when they point into `~/.t3/skills/<name>`. */
  const removeProviderLinks = Effect.fn("SkillLibrary.removeProviderLinks")(function* (
    name: string,
  ) {
    const expected = normalize(path.join(personal, name));
    for (const segments of PROVIDER_PERSONAL_SKILL_SUBDIRS) {
      const linkPath = path.join(home, ...segments, name);
      const stat = yield* fs.lstat(linkPath).pipe(Effect.option);
      if (Option.isNone(stat) || stat.value.type !== "SymbolicLink") continue;
      const rawTarget = yield* fs.readLink(linkPath).pipe(Effect.orElseSucceed(() => undefined));
      if (rawTarget === undefined) continue;
      const resolved = normalize(path.resolve(path.dirname(linkPath), rawTarget));
      if (resolved === expected) {
        yield* fs.remove(linkPath).pipe(Effect.ignore);
      }
    }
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
    if (!restore) yield* removeProviderLinks(name);
    yield* refreshManifestLocked();
    yield* registry.refresh().pipe(Effect.ignore);
    return {};
  });

  const remove = (input: SkillDeleteInput) =>
    lock.withPermits(1)(
      move(input).pipe(
        Effect.catchTags({
          PlatformError: (cause) => fail("Couldn't move the skill.", cause),
        }),
      ),
    );

  const findSkillLocation = Effect.fnUntraced(function* (name: string) {
    for (const state of ["active", "disabled", "trash"] as const) {
      const folder = path.join(stateDirs[state], name);
      if (yield* fs.exists(path.join(folder, "SKILL.md")).pipe(Effect.orElseSucceed(() => false))) {
        return { state, folder };
      }
    }
    return undefined;
  });

  const syncManifest = lock.withPermits(1)(
    Effect.gen(function* () {
      const role = yield* serverSettings.getSettings.pipe(
        Effect.map((settings) => settings.skillLibrarySyncRole),
        Effect.orElseSucceed(() => "secondary" as const),
      );
      const manifest = yield* refreshManifestLocked();
      return {
        role,
        entries: [...manifest.values()].toSorted((left, right) =>
          left.name.localeCompare(right.name),
        ),
      } satisfies SkillSyncManifest;
    }).pipe(
      Effect.catchTags({
        PlatformError: (cause) => fail("Couldn't inspect the skill library.", cause),
      }),
    ),
  );

  const syncExport = (input: SkillSyncExportInput) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        if (!isValidPersonalSkillName(input.name)) {
          return yield* fail("Invalid personal skill name.");
        }
        const manifest = yield* refreshManifestLocked();
        const entry = manifest.get(skillSyncKey(input.name));
        if (entry === undefined) return yield* fail("That skill isn't in the central library.");
        if (!entry.syncable) {
          return yield* fail("That skill is too large to sync automatically.");
        }
        const folder = path.join(stateDirs[entry.state], entry.name);
        const inspected = yield* inspectSkillFolder(folder, { includeBytes: true });
        if (!inspected.syncable) {
          return yield* fail("That skill is too large to sync automatically.");
        }
        const files: SkillSyncFile[] = inspected.files.map((file) => ({
          path: file.path,
          contentBase64: Buffer.from(file.bytes).toString("base64"),
        }));
        return {
          entry: { ...entry, digest: inspected.digest },
          files,
        } satisfies SkillSyncExportResult;
      }).pipe(
        Effect.catchTags({
          PlatformError: (cause) => fail("Couldn't export the skill.", cause),
        }),
      ),
    );

  const syncImport = (input: SkillSyncImportInput) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const incoming = input.entry;
        if (!isValidPersonalSkillName(incoming.name)) {
          return yield* fail("Invalid personal skill name.");
        }
        if (!incoming.syncable) {
          return yield* fail("That skill is marked local-only and can't be imported.");
        }
        const manifest = yield* refreshManifestLocked();
        const key = skillSyncKey(incoming.name);
        const existing = manifest.get(key);
        if (!isNewerSkillEntry(incoming, existing)) {
          return {
            applied: false,
            entry: existing ?? incoming,
          } satisfies SkillSyncImportResult;
        }

        const destinationRoot = stateDirs[incoming.state];
        yield* fs.makeDirectory(destinationRoot, { recursive: true });
        const destination = path.join(destinationRoot, incoming.name);

        if (input.stateOnly === true) {
          if (existing === undefined || existing.digest !== incoming.digest) {
            return yield* fail("Cannot apply a state-only update without matching content.");
          }
          const located = yield* findSkillLocation(existing.name);
          if (located === undefined) return yield* fail("Local skill folder is missing.");
          if (normalize(located.folder) !== normalize(destination)) {
            if (yield* fs.exists(destination).pipe(Effect.orElseSucceed(() => false))) {
              if (yield* isSameFolder(located.folder, destination)) {
                return yield* fail("This folder is linked. Manage the original skill instead.");
              }
              yield* fs.remove(destination, { recursive: true });
            }
            yield* fs.rename(located.folder, destination);
          }
        } else {
          const supplied = input.files;
          if (supplied === undefined || supplied.length === 0) {
            return yield* fail("Missing files for skill import.");
          }
          if (supplied.length > MAX_SYNC_SKILL_FILES) {
            return yield* fail("That skill has too many files to sync.");
          }
          let totalBytes = 0;
          const decoded: Array<{ readonly path: string; readonly bytes: Uint8Array }> = [];
          for (const file of supplied) {
            if (!isValidSkillRelativePath(file.path)) {
              return yield* fail(`Invalid file path in skill: ${file.path}`);
            }
            const bytes = Buffer.from(file.contentBase64, "base64");
            totalBytes += bytes.byteLength;
            if (totalBytes > MAX_SYNC_SKILL_BYTES) {
              return yield* fail("That skill exceeds the sync size limit.");
            }
            decoded.push({ path: file.path, bytes });
          }
          const computed = computeDigest(decoded);
          if (computed !== incoming.digest) {
            return yield* fail("Skill content digest didn't match.");
          }

          const staging = path.join(
            destinationRoot,
            `.sync-${incoming.name}-${NodeCrypto.randomUUID()}`,
          );
          yield* fs.makeDirectory(staging, { recursive: true });
          yield* Effect.gen(function* () {
            for (const file of decoded) {
              const target = path.join(staging, ...file.path.split("/"));
              yield* fs.makeDirectory(path.dirname(target), { recursive: true });
              yield* fs.writeFile(target, file.bytes);
            }
            for (const otherState of ["active", "disabled", "trash"] as const) {
              if (otherState === incoming.state) continue;
              const stale = path.join(stateDirs[otherState], existing?.name ?? incoming.name);
              if (yield* fs.exists(stale).pipe(Effect.orElseSucceed(() => false))) {
                yield* fs.remove(stale, { recursive: true }).pipe(Effect.ignore);
              }
            }
            if (yield* fs.exists(destination).pipe(Effect.orElseSucceed(() => false))) {
              yield* fs.remove(destination, { recursive: true });
            }
            yield* fs.rename(staging, destination);
          }).pipe(
            Effect.onError(() => fs.remove(staging, { recursive: true }).pipe(Effect.ignore)),
          );
        }

        if (incoming.state === "active") {
          yield* ensureProviderLinks(incoming.name);
        } else {
          yield* removeProviderLinks(incoming.name);
        }

        manifest.set(key, incoming);
        yield* writeManifest(manifest);
        yield* registry.refresh().pipe(Effect.ignore);
        return { applied: true, entry: incoming } satisfies SkillSyncImportResult;
      }).pipe(
        Effect.catchTags({
          PlatformError: (cause) => fail("Couldn't import the skill.", cause),
        }),
      ),
    );

  const consolidate = lock.withPermits(1)(
    Effect.gen(function* () {
      let moved = 0;
      let linked = 0;
      let skipped = 0;
      const conflicts: string[] = [];

      yield* fs.makeDirectory(personal, { recursive: true });
      for (const segments of PROVIDER_PERSONAL_SKILL_SUBDIRS) {
        const root = path.join(home, ...segments);
        const entries = yield* fs.readDirectoryEntries(root).pipe(Effect.orElseSucceed(() => []));
        for (const entry of entries) {
          if (SKIPPED_PERSONAL_NAMES.has(entry.name) || !isValidPersonalSkillName(entry.name)) {
            continue;
          }
          const source = path.join(root, entry.name);
          const stat = yield* fs.lstat(source).pipe(Effect.option);
          if (Option.isNone(stat) || stat.value.type !== "Directory") {
            skipped += 1;
            continue;
          }
          const skillFile = path.join(source, "SKILL.md");
          if (!(yield* fs.exists(skillFile).pipe(Effect.orElseSucceed(() => false)))) {
            skipped += 1;
            continue;
          }

          const located = yield* findSkillLocation(entry.name);
          if (located === undefined) {
            const target = path.join(personal, entry.name);
            const renamed = yield* fs.rename(source, target).pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            );
            if (!renamed) {
              // A dead link can hold the name; the other skills still need their turn.
              conflicts.push(entry.name);
              continue;
            }
            const linkedOk = yield* linkDir(target, source).pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            );
            if (!linkedOk) {
              // Restore the original folder so the agent never loses access to the skill.
              yield* fs.rename(target, source).pipe(Effect.ignore);
              conflicts.push(entry.name);
              continue;
            }
            moved += 1;
            continue;
          }

          if (yield* isSameFolder(source, located.folder)) {
            skipped += 1;
            continue;
          }

          if (located.state === "active") {
            const sourceInfo = yield* inspectSkillFolder(source);
            const centralInfo = yield* inspectSkillFolder(located.folder);
            if (
              sourceInfo.syncable &&
              centralInfo.syncable &&
              sourceInfo.digest === centralInfo.digest
            ) {
              yield* fs.remove(source, { recursive: true });
              const linkedOk = yield* linkDir(located.folder, source).pipe(
                Effect.as(true),
                Effect.orElseSucceed(() => false),
              );
              if (linkedOk) {
                linked += 1;
                continue;
              }
            }
          }
          conflicts.push(entry.name);
        }
      }

      if (moved > 0 || linked > 0) {
        yield* refreshManifestLocked();
        yield* registry.refresh().pipe(Effect.ignore);
      }
      return {
        moved,
        linked,
        skipped,
        conflicts: [...new Set(conflicts)].toSorted(),
      } satisfies SkillConsolidateResult;
    }).pipe(
      Effect.catchTags({
        PlatformError: (cause) => fail("Couldn't consolidate personal skills.", cause),
      }),
    ),
  );

  const list = Effect.gen(function* () {
    const providers = yield* registry.getProviders;
    const libraryRole = yield* serverSettings.getSettings.pipe(
      Effect.map((settings) => settings.skillLibrarySyncRole),
      Effect.orElseSucceed(() => "secondary" as const),
    );
    return {
      libraryRole,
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

  return SkillLibrary.of({
    list,
    read,
    remove,
    syncManifest,
    syncExport,
    syncImport,
    consolidate,
  });
});

export const layer = Layer.effect(SkillLibrary, make);

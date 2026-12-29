import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  MagicComposerSettingsPatch,
  type MagicComposerOverride,
} from "@t3tools/contracts/magicComposer";
import type { ServerSettings } from "@t3tools/contracts/settings";
import {
  editMagicComposerOverride,
  resolveEffectiveMagicComposerForScope,
} from "@t3tools/shared/magicComposer";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";

import { projectSyncKeys } from "../state/userSettingsSync.ts";
import { applyChanges, nestPaths } from "./changes.ts";
import {
  Changes,
  command,
  first,
  follow,
  patchSettings,
  Paths,
  pick,
  walks,
} from "./coreHandlers.ts";
import type { StudioChange } from "./coreProtocol.ts";
import { StudioError, type OpHandlers, type StudioCall, type TopicHandlers } from "./host.ts";
import type { StudioMagicOps, StudioMagicTopics } from "./magicProtocol.ts";

type Where = Pick<StudioCall, "host" | "environmentId">;
const RULE = "magicComposer.",
  OWN = "own",
  NAME = "name",
  /** The chats to choose from, next to the ones that have rules of their own. */
  RECENT = 20;
const decodeRules = Schema.decodeUnknownSync(MagicComposerSettingsPatch);
const sizeOf = (override: MagicComposerOverride | null | undefined) =>
  Object.keys(override ?? {}).length;

function placeOf(about: string) {
  const colon = about.indexOf(":"),
    kind = about.slice(0, colon),
    id = about.slice(colon + 1);
  if ((kind !== "project" && kind !== "thread") || !id)
    throw new StudioError("unsupported", `Magic Composer has no rules for ${about}`);
  return { kind, id } as const;
}
type Place = ReturnType<typeof placeOf>;

/** An older computer drops these rules, or does not know the command, without a word. */
const keepsScopes = (
  computer: Pick<NonNullable<ReturnType<typeof computerIn>>, "environment"> | null | undefined,
) => computer?.environment.capabilities.magicComposerScopes === true;
const computerIn = ({ host, environmentId }: Where, get: Atom.AtomContext) =>
  get(host.presentations.presentationsAtom).get(environmentId)?.serverConfig;

/** What holds in one place, what it follows, and what it chose. `null` until all of it is known. */
const savedAtom = (call: Where, { kind, id }: Place) =>
  Atom.make((get) => {
    const { host, environmentId } = call,
      settings = get(host.server.settingsValueAtom(environmentId)),
      computer = computerIn(call, get),
      ofHere = <T extends { readonly environmentId: string }>(list: ReadonlyArray<T>) =>
        list.filter((item) => item.environmentId === environmentId),
      list =
        kind === "thread"
          ? ofHere(get(host.threads.threadShellsAtom))
          : ofHere(get(host.projects.projectsAtom));
    // None at all says that they did not arrive yet, and not that this one is gone.
    if (!settings || !computer || !list.length) return null;
    const thread =
        kind === "thread"
          ? get(host.threads.threadShellsAtom).find(
              (item) => item.environmentId === environmentId && item.id === id,
            )
          : undefined,
      place = thread ?? list.find((item) => item.id === id),
      projectId = kind === "project" ? ProjectId.make(id) : thread?.projectId,
      ofProject = projectId && settings.projectSettingsOverrides[projectId]?.magicComposer,
      override = kind === "project" ? ofProject : thread?.magicComposerOverride,
      resolved = (locked: ReadonlyArray<string> | undefined, own: boolean) =>
        resolveEffectiveMagicComposerForScope(settings, {
          projectId: kind === "project" && !own ? undefined : projectId,
          threadOverride: own ? thread?.magicComposerOverride : undefined,
          lockedPaths: locked,
        }).settings;
    return {
      settings,
      able: keepsScopes(computer),
      name: place?.title ?? null,
      override,
      rules: resolved(computer.managedPolicy?.lockedSettings, true),
      inherited: resolved(undefined, false),
    };
  });
type Saved = NonNullable<Atom.Type<ReturnType<typeof savedAtom>>>;
const valuesAt = (
  { name, override, rules }: Pick<Saved, "name" | "override" | "rules">,
  paths: readonly string[],
) => ({
  ...pick(
    { magicComposer: rules },
    paths.filter((path) => path !== OWN && path !== NAME),
  ),
  ...(paths.includes(OWN) ? { [OWN]: name === null ? null : Object.keys(override ?? {}) } : {}),
  ...(paths.includes(NAME) ? { [NAME]: name } : {}),
});
function checkPaths(paths: readonly string[]) {
  const closed = paths.find((path) => path !== OWN && path !== NAME && !path.startsWith(RULE));
  if (closed !== undefined)
    throw new StudioError("unsupported", `Magic Composer has no rule ${closed}`);
}

/** What the place keeps for itself after an edit of the rules that hold there. */
function edited({ inherited, override }: Saved, values: Readonly<Record<string, unknown>>) {
  try {
    const { magicComposer } = nestPaths(values as Parameters<typeof nestPaths>[0]);
    return editMagicComposerOverride({
      inherited,
      override,
      changes: decodeRules(magicComposer ?? {}),
    });
  } catch (error) {
    throw new StudioError("failed", error instanceof Error ? error.message : String(error));
  }
}

async function saveRules(call: StudioCall, about: string, changes: readonly StudioChange[]) {
  const place = placeOf(about),
    paths = changes.map((change) => change.path);
  checkPaths(paths);
  const saved = await first(call, savedAtom(call, place), (value) => value),
    current = valuesAt(saved, paths),
    merged = applyChanges(current, changes);
  if (!saved.able)
    throw new StudioError("outdated", "That computer has only one set of Magic Composer rules");
  if (saved.name === null) throw new StudioError("failed", "It is not there any more");
  if (merged.conflicts)
    throw new StudioError("conflict", "Someone changed this meanwhile", current);
  const { [OWN]: own, [NAME]: _name, ...rules } = merged.values,
    cleared = Array.isArray(own) && !own.length && sizeOf(saved.override) > 0,
    override = cleared ? undefined : edited(saved, rules);
  if (override?.flow && !walks(call))
    throw new StudioError("outdated", "That computer cannot follow a way that was drawn");
  await (place.kind === "project"
    ? patchSettings(call, {
        projectSettingsOverrides: { [place.id]: projectWith(saved.settings, place.id, override) },
      })
    : command(call, call.host.threads.commands!.setMagicComposerOverride, {
        threadId: place.id as never,
        override: override ?? null,
      }));
  const { settings } = resolvedWith(saved, override);
  return valuesAt({ name: saved.name, override, rules: settings }, [...paths, OWN]);
}
const resolvedWith = (
  { inherited, settings }: Saved,
  override: MagicComposerOverride | undefined,
) =>
  resolveEffectiveMagicComposerForScope(
    { ...settings, magicComposer: inherited },
    { threadOverride: override },
  );
/** The whole entry of a project, because that is how it is saved. The rest of it goes back as it is. */
function projectWith(
  settings: ServerSettings,
  id: string,
  magicComposer: MagicComposerOverride | undefined,
) {
  const {
    magicComposer: _was,
    // Left out, the server keeps its own copy of this one.
    providerInstances: _kept,
    ...rest
  } = settings.projectSettingsOverrides[ProjectId.make(id)] ?? {};
  return { ...rest, ...(magicComposer ? { magicComposer } : {}) };
}

export const magicScopeOps: OpHandlers<Pick<StudioMagicOps, "magic.save">> = {
  "magic.save": {
    input: Schema.Struct({ about: Schema.String, ...Changes.fields }),
    run: (call, { about, changes }) => {
      if (placeOf(about).kind === "thread" && !call.host.threads.commands)
        throw new StudioError("unsupported", "The rules of a chat are not changed from here");
      return saveRules(call, about, changes);
    },
  },
};
export const magicScopeTopics: TopicHandlers<
  Pick<StudioMagicTopics, "magic.rules" | "magic.scopes">
> = {
  "magic.rules": {
    input: Schema.Struct({ about: Schema.String, ...Paths.fields }),
    watch: (call, { about, paths }, emit) => {
      checkPaths(paths);
      let told = "";
      return follow(call.host, savedAtom(call, placeOf(about)), emit, (saved) => {
        if (!saved) return null;
        // The list of chats changes all the time while agents work, and the rules hardly ever.
        const values = valuesAt(saved, paths),
          text = JSON.stringify(values);
        if (text === told) return null;
        told = text;
        return values;
      });
    },
  },
  "magic.scopes": {
    input: Schema.Null,
    watch: (call, _input, emit) => {
      const { host, environmentId } = call;
      let told = "";
      return follow(
        host,
        Atom.make((get) => {
          const settings = get(host.server.settingsValueAtom(environmentId)),
            computer = computerIn(call, get);
          if (!settings || !computer) return null;
          if (!keepsScopes(computer)) return { projects: [], threads: [] };
          const projects = get(host.projects.projectsAtom).filter(
              (project) => project.environmentId === environmentId,
            ),
            { names, ids } = projectSyncKeys(projects),
            threads = host.threads.commands
              ? get(host.threads.threadShellsAtom).filter(
                  (item) => item.environmentId === environmentId && item.archivedAt === null,
                )
              : [],
            has = threads.filter((item) => sizeOf(item.magicComposerOverride) > 0),
            newest = threads
              .filter((item) => !has.includes(item))
              .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
              .slice(0, RECENT);
          const syncsProjectRules =
            computer.environment.capabilities.magicComposerProjectSync === true;
          return {
            projects: projects.map((project) => {
              const key = syncsProjectRules ? names.get(project.id) : undefined;
              return {
                id: project.id,
                title: project.title,
                ...(key && key !== project.id && ids.get(key) === project.id ? { key } : {}),
                own: sizeOf(settings.projectSettingsOverrides[project.id]?.magicComposer),
              };
            }),
            threads: [...has, ...newest].map(({ id, title, projectId, magicComposerOverride }) => ({
              id,
              title,
              projectId,
              own: sizeOf(magicComposerOverride),
            })),
          };
        }),
        emit,
        (scopes) => {
          const text = JSON.stringify(scopes);
          if (!scopes || text === told) return null;
          told = text;
          return scopes;
        },
      );
    },
  },
};

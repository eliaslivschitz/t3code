import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { ProjectScript } from "@t3tools/contracts/project";
import type { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts/settings";
import { parseKeybindingShortcut } from "@t3tools/shared/keybindings";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import { clearProjectSettingsOverrides } from "@t3tools/shared/projectSettings";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";

import {
  commandForProjectScript,
  isProjectScriptElsewhere,
  keybindingRulesForCommand,
  keybindingValueForCommand,
} from "../projectScriptKeybindings.ts";
import type { EnvironmentProject } from "../state/models.ts";
import type { StudioActionOps, StudioActionTopics } from "./actionsProtocol.ts";
import { applyChanges, equalJson } from "./changes.ts";
import { Changes, command, first, follow, patchSettings, Paths } from "./coreHandlers.ts";
import type { StudioChange, StudioValues } from "./coreProtocol.ts";
import { othersAtom } from "./environments.ts";
import { StudioError, type OpHandlers, type StudioCall, type TopicHandlers } from "./host.ts";
import type { Json } from "./protocol.ts";

type Scripts = readonly ProjectScript[];
type Target =
  | { readonly part: "general" }
  | { readonly part: "shortcuts" }
  | { readonly part: "actions" | "title"; readonly project: ProjectId };
/** The id of a project can hold dots, so it is what lies between the two known ends. */
function targetOf(path: string): Target {
  if (path === "general" || path === "shortcuts") return { part: path };
  const [, id, part] = /^project\.(.+)\.(actions|title)$/.exec(path) ?? [];
  if (!id) throw new StudioError("unsupported", `The studio does not open ${path}`);
  return { part: part === "title" ? "title" : "actions", project: ProjectId.make(id) };
}

/** What the paths are read from. */
interface Saved {
  readonly settings: ServerSettings;
  readonly projects: readonly EnvironmentProject[];
  /** `undefined` where the app around the page cannot tell them. */
  readonly keybindings: ResolvedKeybindingsConfig | undefined;
}
const keybindingsAtom = ({ host, environmentId }: Pick<StudioCall, "host" | "environmentId">) =>
  Atom.make((get) =>
    host.server.upsertKeybinding
      ? get(host.presentations.presentationsAtom).get(environmentId)?.serverConfig?.keybindings
      : undefined,
  );
const savedAtom = (call: Pick<StudioCall, "host" | "environmentId">) =>
  Atom.make((get): Saved | null => {
    const { host, environmentId } = call,
      settings = get(host.server.settingsValueAtom(environmentId));
    return (
      settings && {
        settings,
        projects: get(host.projects.projectsAtom).filter(
          (project) => project.environmentId === environmentId,
        ),
        keybindings: get(keybindingsAtom(call)),
      }
    );
  });

const listOf = (scripts: Scripts) => scripts as unknown as Json;
/** The list of a project that does not follow the general one. */
function ownOf(settings: ServerSettings, project: EnvironmentProject | undefined): Scripts | null {
  const scripts = project && resolveProjectScripts(settings, project);
  return scripts && scripts !== settings.defaultProjectScripts ? scripts : null;
}
function shortcutsOf({ settings, projects, keybindings }: Saved): Json {
  if (!keybindings) return null;
  const all = [
    settings.defaultProjectScripts,
    ...projects.map((project) => resolveProjectScripts(settings, project)),
  ].flat();
  return [...new Set(all.map((script) => script.id))].flatMap((id) => {
    const keys = keybindingValueForCommand(keybindings, commandForProjectScript(id));
    return keys === null ? [] : [{ id, keys }];
  });
}
function valueAt(saved: Saved, target: Target): Json {
  if (target.part === "general") return listOf(saved.settings.defaultProjectScripts);
  if (target.part === "shortcuts") return shortcutsOf(saved);
  const project = saved.projects.find(({ id }) => id === target.project);
  if (target.part === "title") return project?.title ?? null;
  const own = ownOf(saved.settings, project);
  return own && listOf(own);
}
const valuesAt = (saved: Saved, paths: readonly string[]): StudioValues =>
  JSON.parse(
    JSON.stringify(Object.fromEntries(paths.map((path) => [path, valueAt(saved, targetOf(path))]))),
  ) as StudioValues;

const refuse = (message: string) => new StudioError("failed", message);
const isScripts = Schema.is(Schema.Array(ProjectScript));
const isShortcuts = Schema.is(
  Schema.Array(Schema.Struct({ id: Schema.String, keys: Schema.String })),
);
function scriptsIn(value: Json): Scripts {
  if (!isScripts(value) || new Set(value.map(({ id }) => id)).size !== value.length)
    throw refuse("This is not a list of actions");
  return value;
}

/** The keys that each action gets, or `null` where its shortcut goes away. */
function shortcutsIn(now: Json, next: Json) {
  if (!isShortcuts(now) || !isShortcuts(next)) throw refuse("This is not a list of shortcuts");
  const keysOf = (list: typeof now, id: string) =>
    list.find((item) => item.id === id)?.keys ?? null;
  return new Map(
    [...now, ...next].flatMap(({ id }) => {
      const keys = keysOf(next, id);
      if (keys === keysOf(now, id)) return [];
      if (keys !== null && !(commandForProjectScript(id) && parseKeybindingShortcut(keys)))
        throw refuse(`${keys} cannot be the shortcut of ${id}`);
      return [[id, keys] as const];
    }),
  );
}
/** Sets the shortcut of an action or takes it away, and answers all shortcuts as they are then. */
async function saveShortcut(
  call: StudioCall,
  id: string,
  keys: string | null,
  keybindings: ResolvedKeybindingsConfig,
) {
  const { upsertKeybinding, removeKeybinding } = call.host.server,
    action = commandForProjectScript(id),
    rules = keybindingRulesForCommand(keybindings, action),
    last = rules.at(-1);
  if (!action || !upsertKeybinding || !removeKeybinding) return keybindings;
  if (keys !== null && rules.length === 1 && last?.key === keys) return keybindings;
  let after = keybindings;
  for (const rule of keys === null ? rules : rules.slice(0, -1))
    after = (await command(call, removeKeybinding, rule)).keybindings;
  if (keys !== null)
    after = (
      await command(call, upsertKeybinding, {
        key: keys,
        command: action,
        ...(last && last.key !== keys ? { replace: last } : {}),
      })
    ).keybindings;
  return after;
}

/** `null` stands for the general list, and as the list of a project for following it. */
type Lists = ReadonlyMap<ProjectId | null, Scripts | null>;
function patchOf(settings: ServerSettings, lists: Lists): ServerSettingsPatch {
  const general = lists.get(null),
    projects = [...lists].flatMap(([id, scripts]) => (id === null ? [] : [{ id, scripts }]));
  return {
    ...(general ? { defaultProjectScripts: general } : {}),
    ...(projects.length
      ? {
          // The whole entry of a project, because that is how it is saved.
          projectSettingsOverrides: Object.fromEntries(
            projects.map(({ id, scripts }) => [
              id,
              scripts
                ? { ...settings.projectSettingsOverrides[id], defaultProjectScripts: scripts }
                : clearProjectSettingsOverrides(settings, id, ["defaultProjectScripts"]),
            ]),
          ),
        }
      : {}),
  };
}

/** Each computer keeps shortcuts of its own, so the others that are there get them from here. */
const saveShortcutsElsewhere = (call: StudioCall, shortcuts: ReadonlyMap<string, string | null>) =>
  Promise.allSettled(
    call.host.registry.get(othersAtom(call)).map(async (environmentId) => {
      const there = { ...call, environmentId };
      let keybindings = call.host.registry.get(keybindingsAtom(there));
      for (const [id, keys] of shortcuts)
        if (keybindings) keybindings = await saveShortcut(there, id, keys, keybindings);
    }),
  );

async function saveActions(call: StudioCall, changes: readonly StudioChange[]) {
  const paths = changes.map((change) => change.path),
    saved = await first(call, savedAtom(call), (value) => value),
    now = valuesAt(saved, paths),
    merged = applyChanges(now, changes);
  if (merged.conflicts) throw new StudioError("conflict", "Someone changed this meanwhile", now);
  const { settings, projects } = saved,
    lists = new Map<ProjectId | null, Scripts | null>(),
    listAt = (from: ServerSettings, projectId: ProjectId | null) => {
      const project = projects.find(({ id }) => id === projectId);
      return project ? resolveProjectScripts(from, project) : from.defaultProjectScripts;
    };
  let shortcuts = new Map<string, string | null>(),
    { keybindings } = saved;
  for (const path of paths) {
    const next = merged.values[path] ?? null,
      target = targetOf(path);
    if (equalJson(now[path] ?? null, next)) continue;
    if (target.part === "shortcuts") shortcuts = shortcutsIn(now[path] ?? null, next);
    else if (target.part === "general") lists.set(null, scriptsIn(next));
    else if (target.part === "actions" && projects.some(({ id }) => id === target.project))
      lists.set(target.project, next === null ? null : scriptsIn(next));
    else throw refuse(`${path} cannot be changed there`);
  }
  const after = lists.size ? await patchSettings(call, patchOf(settings, lists)) : settings;
  if (keybindings) {
    const gone = [...lists.keys()].flatMap((projectId) =>
      listAt(settings, projectId).flatMap(({ id }) =>
        listAt(after, projectId).some((script) => script.id === id) ||
        isProjectScriptElsewhere({ scriptId: id, projectId, settings: after, projects })
          ? []
          : [[id, null] as const],
      ),
    );
    for (const [id, keys] of new Map([...shortcuts, ...gone]))
      keybindings = await saveShortcut(call, id, keys, keybindings);
    await saveShortcutsElsewhere(call, shortcuts);
  }
  return valuesAt({ settings: after, projects, keybindings }, paths);
}

export const actionOps: OpHandlers<StudioActionOps> = {
  "actions.save": { input: Changes, run: (call, { changes }) => saveActions(call, changes) },
};

export const actionTopics: TopicHandlers<StudioActionTopics> = {
  actions: {
    input: Paths,
    watch: (call, { paths }, emit) => {
      for (const path of paths) targetOf(path);
      return follow(call.host, savedAtom(call), emit, (saved) => saved && valuesAt(saved, paths));
    },
  },
  "actions.projects": {
    input: Schema.Null,
    watch: (call, _input, emit) =>
      follow(
        call.host,
        savedAtom(call),
        emit,
        (saved) =>
          saved &&
          saved.projects.map((project) => ({
            id: project.id,
            own: ownOf(saved.settings, project)?.length ?? null,
          })),
      ),
  },
};

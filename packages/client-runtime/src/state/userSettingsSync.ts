// The settings the studio shows belong to the user, but agents work with them while no app is open,
// so every machine keeps a copy. The user's apps keep those copies the same: the newest change of
// each setting goes to the machines that lack it, also to one that was off when it was made.

import { type AuthSessionState, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { type EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { LifecycleHookFlow } from "@t3tools/contracts/lifecycleHooks";
import type { ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  requiredScopesForServerSettingsPatch,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import { USER_HOOK_RULE_KEY, type UserSettingEntry } from "@t3tools/contracts/userSettings";
import { magicComposerProjectKey } from "@t3tools/shared/magicComposer";
import {
  isLockedUserSetting,
  isNewerUserSetting,
  parseProjectUserSettingKey,
  projectUserSettingKey,
  userSettingEntries,
} from "@t3tools/shared/userSettings";
import * as Equal from "effect/Equal";
import * as Predicate from "effect/Predicate";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentPresentation } from "../connection/presentation.ts";
import type { EnvironmentProject } from "./models.ts";
import { type AtomCommand, runAtomCommand } from "./runtime.ts";
import { sessionHasScope } from "./session.ts";

interface Machine {
  readonly environmentId: EnvironmentId;
  readonly settings: ServerSettings;
  readonly managedPolicy: ManagedPolicySummary | undefined;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly session: AsyncResult.AsyncResult<AuthSessionState, unknown>;
  /** True only on servers that read and time `project.*.magicComposer.*` in `syncUserSettings`. */
  readonly magicComposerProjectSync: boolean;
}

/**
 * The machine's settings under keys that mean the same on every machine: its projects go by their
 * repository. Two projects with one repository each keep their own switches, so those stay here.
 */
export function projectSyncKeys(projects: ReadonlyArray<EnvironmentProject>) {
  const names = new Map<string, string>();
  const ids = new Map<string, ProjectId | null>();
  for (const project of projects) {
    const name = magicComposerProjectKey(project);
    names.set(project.id, name);
    ids.set(name, ids.has(name) ? null : project.id);
  }
  return { names, ids };
}

function sharedEntries(machine: Machine) {
  const { names, ids } = projectSyncKeys(machine.projects);
  const entries = new Map<string, UserSettingEntry>();
  for (const entry of userSettingEntries(machine.settings).values()) {
    if (isLockedUserSetting(machine.managedPolicy, entry.key)) continue;
    const project = parseProjectUserSettingKey(entry.key);
    if (project !== null) {
      if (project.kind === "magicComposer" && !machine.magicComposerProjectSync) continue;
      const name = names.get(project.project);
      if (name === undefined || ids.get(name) == null) continue;
      // An id alone can also name an unrelated project on another server.
      if (project.kind === "magicComposer" && name === project.project) continue;
      const key = projectUserSettingKey({ ...project, project: name });
      entries.set(key, { ...entry, key });
    } else if (entry.key.startsWith(`${USER_HOOK_RULE_KEY}.`) && entry.value !== undefined) {
      const value = withSharedScope(entry.value as LifecycleHookFlow, names);
      entries.set(entry.key, { ...entry, value });
    } else {
      entries.set(entry.key, entry);
    }
  }
  return { machine, ids, entries };
}

function withSharedScope(
  rule: LifecycleHookFlow,
  names: ReadonlyMap<string, string>,
): LifecycleHookFlow {
  if (rule.scope.type !== "project") return rule;
  const name = names.get(rule.scope.projectId);
  return name === undefined
    ? rule
    : { ...rule, scope: { type: "project" as const, projectId: ProjectId.make(name) } };
}

/** Whether the machine can run the model this value chooses, if it chooses one. */
function hasChosenModel({ providers }: Machine, value: unknown): boolean {
  if (!Predicate.isObject(value)) return true;
  const selection = Predicate.isObject(value.modelSelection) ? value.modelSelection : value;
  if (typeof selection.instanceId !== "string") return true;
  return providers.some(
    ({ enabled, instanceId, models }) =>
      enabled &&
      instanceId === selection.instanceId &&
      models.some(
        ({ slug, aliases }) =>
          slug === selection.model || aliases?.some((alias) => alias === selection.model),
      ),
  );
}

/** The entry as `machine` names it, or null when it has no place for it or may not get it. */
function entryFor(
  { machine, ids }: ReturnType<typeof sharedEntries>,
  shared: UserSettingEntry,
): UserSettingEntry | null {
  const project = parseProjectUserSettingKey(shared.key);
  const server =
    project === null
      ? shared.key.match(/^mcpServers\.(.+)$/)?.[1]
      : project.kind === "mcpServers"
        ? project.name
        : undefined;
  if (server !== undefined && !Object.hasOwn(machine.settings.mcpServers, server)) return null;
  const id = project === null ? null : ids.get(project.project);
  if (project !== null && id == null) return null;
  if (
    project?.kind === "magicComposer" &&
    (!machine.magicComposerProjectSync || id === project.project)
  ) {
    return null;
  }
  const entry =
    project === null || id == null
      ? shared
      : { ...shared, key: projectUserSettingKey({ ...project, project: id }) };
  if (
    isLockedUserSetting(machine.managedPolicy, entry.key) ||
    (project?.kind !== "magicComposer" && !hasChosenModel(machine, entry.value))
  ) {
    return null;
  }
  return requiredScopesForServerSettingsPatch({ syncUserSettings: [entry] }).every((scope) =>
    sessionHasScope(machine.session, scope),
  )
    ? entry
    : null;
}

/** For each machine the newest changes that it lacks and can take. */
function planUserSettingsSync(machines: ReadonlyArray<Machine>) {
  const copies = machines.map(sharedEntries);
  const newest = new Map<string, UserSettingEntry>();
  if (copies.length > 1) {
    for (const { entries } of copies) {
      for (const [key, entry] of entries) {
        if (isNewerUserSetting(entry, newest.get(key))) newest.set(key, entry);
      }
    }
  }
  return copies.map((copy) => ({
    environmentId: copy.machine.environmentId,
    entries: [...newest].flatMap(([key, shared]) => {
      if (!isNewerUserSetting(shared, copy.entries.get(key))) return [];
      const entry = entryFor(copy, shared);
      return entry === null ? [] : [entry];
    }),
  }));
}

export function createUserSettingsSync(input: {
  readonly presentationsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, EnvironmentPresentation>>;
  readonly sessionStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<AuthSessionState, unknown>>;
  readonly providersValueAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<ReadonlyArray<ServerProvider> | null>;
  readonly projectsAtom: Atom.Atom<ReadonlyArray<EnvironmentProject>>;
  /** Its `permissionAtom` is no use here: clients do not guard this call, so it always allows. */
  readonly updateSettings: AtomCommand<
    {
      readonly environmentId: EnvironmentId;
      readonly input: { readonly patch: ServerSettingsPatch };
    },
    unknown,
    unknown
  >;
}) {
  /** A machine this client may only read belongs to somebody else, so it neither gives nor takes. */
  const planAtom = Atom.make((get) => {
    const projects = get(input.projectsAtom);
    return planUserSettingsSync(
      [...get(input.presentationsAtom)].flatMap(([environmentId, { connection, serverConfig }]) => {
        if (
          connection.phase !== "connected" ||
          serverConfig?.environment.capabilities.userSettingsSync !== true
        ) {
          return [];
        }
        const session = get(input.sessionStateAtom(environmentId));
        if (!sessionHasScope(session, AuthSettingsWriteScope)) return [];
        return [
          {
            environmentId,
            settings: serverConfig.settings,
            managedPolicy: serverConfig.managedPolicy,
            providers: get(input.providersValueAtom(environmentId)) ?? [],
            projects: projects.filter((project) => project.environmentId === environmentId),
            session,
            magicComposerProjectSync:
              serverConfig.environment.capabilities.magicComposerProjectSync === true,
          },
        ];
      }),
    );
  }).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("user-settings-sync-plan"));

  return {
    /** Whether a change of the user's settings reaches another machine than the one it is made on. */
    sharedAtom: Atom.make((get) => get(planAtom).length > 1),

    start(registry: AtomRegistry.AtomRegistry): () => void {
      // One try per connection: a machine that refuses a change is not asked again in a loop.
      const tried = new Map<EnvironmentId, Map<string, UserSettingEntry>>();
      return registry.subscribe(
        planAtom,
        (plan) => {
          const connected = new Set(plan.map(({ environmentId }) => environmentId));
          for (const environmentId of tried.keys()) {
            if (!connected.has(environmentId)) tried.delete(environmentId);
          }
          for (const { environmentId, entries } of plan) {
            const sent = tried.get(environmentId) ?? new Map<string, UserSettingEntry>();
            const untried = entries.filter((entry) => !Equal.equals(sent.get(entry.key), entry));
            if (untried.length === 0) continue;
            for (const entry of untried) sent.set(entry.key, entry);
            tried.set(environmentId, sent);
            void runAtomCommand(
              registry,
              input.updateSettings,
              { environmentId, input: { patch: { syncUserSettings: untried } } },
              { reportFailure: false },
            );
          }
        },
        { immediate: true },
      );
    },
  };
}

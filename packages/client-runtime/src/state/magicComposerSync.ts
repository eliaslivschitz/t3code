// Magic Composer's rules belong to the user, but agents route with them while no app is open, so
// every machine keeps a copy. The user's apps keep those copies the same: the newest change of each
// rule wins, also on a machine that was off when the user made it.

import { type AuthSessionState, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  MAGIC_COMPOSER_MAX_SYSTEM_PROJECTS,
  type MagicComposerCopy,
  type MagicComposerHistoryEntry,
  type MagicComposerHistoryResult,
} from "@t3tools/contracts/magicComposer";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts/settings";
import { isSecretReference } from "@t3tools/contracts/settingsSecretValue";
import { magicComposerProjectKey, namesMagicComposerProject } from "@t3tools/shared/magicComposer";
import { takeNewerMagicComposerRules } from "@t3tools/shared/serverSettings";
import * as Equal from "effect/Equal";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentPresentation } from "../connection/presentation.ts";
import { scopedProjectKey, scopeProjectRef } from "../environment/scoped.ts";
import type { EnvironmentProject } from "./models.ts";
import { type AtomCommand, type AtomCommandResult, runAtomCommand } from "./runtime.ts";
import { sessionHasScope } from "./session.ts";

export interface MagicComposerMachine {
  readonly environmentId: EnvironmentId;
  /** False on a version from before the sync, which only gets the changes a page saves to it. */
  readonly synced: boolean;
  readonly copy: MagicComposerCopy;
}

/** The synced machines that lack a change, with the newest change of every rule. */
function planMagicComposerSync(machines: ReadonlyArray<MagicComposerMachine>) {
  const synced = machines.filter((machine) => machine.synced);
  const [first, ...others] = synced;
  if (first === undefined) return [];
  const newest = others.reduce(
    (rules, { copy }) => takeNewerMagicComposerRules(rules, copy) ?? rules,
    first.copy,
  );
  return synced.flatMap(({ environmentId, copy }) =>
    takeNewerMagicComposerRules(copy, newest) === null ? [] : [{ environmentId, copy: newest }],
  );
}

export function createMagicComposerSync(input: {
  readonly presentationsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, EnvironmentPresentation>>;
  readonly sessionStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<AuthSessionState, unknown>>;
  /** Its `permissionAtom` is no use here: clients do not guard this call, so it always allows. */
  readonly updateSettings: AtomCommand<
    {
      readonly environmentId: EnvironmentId;
      readonly input: { readonly patch: ServerSettingsPatch };
    },
    unknown,
    unknown
  >;
  /** The machine this app runs on, on clients that have one. */
  readonly localEnvironmentIdAtom?: Atom.Atom<EnvironmentId | null>;
}) {
  /**
   * The connected machines this client may change, the one it runs on first. A machine it may only
   * read belongs to somebody else, and a policy's locked rules are not the user's, so neither gives
   * or takes rules.
   */
  const machinesAtom = Atom.make((get): ReadonlyArray<MagicComposerMachine> => {
    const local = input.localEnvironmentIdAtom ? get(input.localEnvironmentIdAtom) : null;
    return [...get(input.presentationsAtom)]
      .sort(([left], [right]) => Number(right === local) - Number(left === local))
      .flatMap(([environmentId, { connection, serverConfig }]) => {
        if (
          connection.phase !== "connected" ||
          serverConfig === null ||
          isManagedSettingPath(serverConfig.managedPolicy, "magicComposer") ||
          !sessionHasScope(get(input.sessionStateAtom(environmentId)), AuthSettingsWriteScope)
        ) {
          return [];
        }
        const { magicComposer, magicComposerChangedAt } = serverConfig.settings;
        return [
          {
            environmentId,
            synced: serverConfig.environment.capabilities.magicComposerSync === true,
            copy: {
              magicComposer,
              ...(magicComposerChangedAt === undefined ? {} : { magicComposerChangedAt }),
            },
          },
        ];
      });
  }).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("magic-composer-machines"));

  /**
   * The machine whose copy a settings page shows: one with every newest change, so a machine that
   * was off waits until it caught up. Null when this client may change none.
   */
  const shownMachineAtom = Atom.make((get): EnvironmentId | null => {
    const machines = get(machinesAtom);
    const behind = new Set(planMagicComposerSync(machines).map((machine) => machine.environmentId));
    const synced = machines.filter((machine) => machine.synced);
    const current = synced.filter((machine) => !behind.has(machine.environmentId));
    const [shown] = [current, synced, machines].find((group) => group.length > 0) ?? [];
    return shown?.environmentId ?? null;
  }).pipe(Atom.withLabel("magic-composer-shown-machine"));

  return {
    machinesAtom,
    shownMachineAtom,

    /**
     * Where to save a change made on the copy of `shown`: one synced machine, which the sync takes
     * it from, and every older one.
     */
    saveTargets(
      registry: AtomRegistry.AtomRegistry,
      shown: EnvironmentId | null,
    ): ReadonlyArray<EnvironmentId> {
      const machines = registry.get(machinesAtom);
      const source = machines.some((machine) => machine.synced && machine.environmentId === shown)
        ? shown
        : registry.get(shownMachineAtom);
      return machines.flatMap(({ environmentId, synced }) =>
        synced && environmentId !== source ? [] : [environmentId],
      );
    },

    start(registry: AtomRegistry.AtomRegistry): () => void {
      // One try per connection: a machine that refuses a copy is not asked again in a loop.
      const tried = new Map<EnvironmentId, MagicComposerCopy>();
      return registry.subscribe(
        machinesAtom,
        (machines) => {
          const connected = new Set(machines.map(({ environmentId }) => environmentId));
          for (const environmentId of tried.keys()) {
            if (!connected.has(environmentId)) tried.delete(environmentId);
          }
          for (const { environmentId, copy } of planMagicComposerSync(machines)) {
            if (Equal.equals(tried.get(environmentId), copy)) continue;
            tried.set(environmentId, copy);
            void runAtomCommand(
              registry,
              input.updateSettings,
              { environmentId, input: { patch: { syncMagicComposer: copy } } },
              { reportFailure: false },
            );
          }
        },
        { immediate: true },
      );
    },
  };
}

/** Every provider of the user's machines once, with each model that one of them can run. */
export function mergeMagicComposerProviders(
  machines: Iterable<ReadonlyArray<ServerProvider>>,
): ReadonlyArray<ServerProvider> {
  const merged = new Map<ProviderInstanceId, ServerProvider>();
  for (const provider of [...machines].flat()) {
    const known = merged.get(provider.instanceId);
    if (known === undefined || (provider.enabled && !known.enabled)) {
      merged.set(provider.instanceId, provider);
      continue;
    }
    if (!provider.enabled) continue;
    const slugs = new Set(known.models.map((model) => model.slug));
    const models = provider.models.filter((model) => !slugs.has(model.slug));
    if (models.length > 0) {
      merged.set(provider.instanceId, { ...known, models: [...known.models, ...models] });
    }
  }
  return [...merged.values()];
}

type RuleProject = Pick<
  EnvironmentProject,
  "id" | "environmentId" | "workspaceRoot" | "repositoryIdentity"
>;

/** Whether a project is a system project on all of its machines, on some of them or on none. */
export function magicComposerSystemProjectState(
  systemProjectIds: ReadonlyArray<string>,
  members: ReadonlyArray<RuleProject>,
): "all" | "some" | "none" {
  const selected = members.filter((project) =>
    namesMagicComposerProject(systemProjectIds, project),
  ).length;
  return selected === 0 ? "none" : selected === members.length ? "all" : "some";
}

const withoutMagicComposerSystemProjects = (
  systemProjectIds: ReadonlyArray<string>,
  projects: ReadonlyArray<RuleProject>,
) =>
  systemProjectIds.filter(
    (name) => !projects.some((project) => namesMagicComposerProject([name], project)),
  );

/** The system projects that are none of `projects`, such as one on a machine that is gone. */
export const missingMagicComposerSystemProjects = (
  systemProjectIds: ReadonlyArray<string>,
  projects: ReadonlyArray<RuleProject>,
) =>
  withoutMagicComposerSystemProjects(systemProjectIds, projects).map((name) => ({
    name,
    label: name.replace(/^repository:/, ""),
    remaining: systemProjectIds.filter((other) => other !== name),
  }));

/**
 * The list with a project added or removed on all of its machines, or null when it has no room.
 * A machine from before the sync knows its projects only by their ids.
 */
export function toggleMagicComposerSystemProject(input: {
  readonly systemProjectIds: ReadonlyArray<string>;
  readonly members: ReadonlyArray<RuleProject>;
  readonly selected: boolean;
  readonly machines: ReadonlyArray<MagicComposerMachine>;
}): ReadonlyArray<string> | null {
  const others = withoutMagicComposerSystemProjects(input.systemProjectIds, input.members);
  if (!input.selected) return others;
  const names = input.members.map((project) =>
    input.machines.some(
      (machine) => machine.environmentId === project.environmentId && !machine.synced,
    )
      ? project.id
      : magicComposerProjectKey(project),
  );
  const next = [...new Set([...others, ...names])];
  return next.length > MAGIC_COMPOSER_MAX_SYSTEM_PROJECTS ? null : next;
}

/**
 * Every machine decides with its own key for the engine chosen there. The other engine only steps
 * in once that one is over its quota.
 */
export function hasDecisionEngineKey({
  engine,
  geminiKey,
  jevKey,
}: ServerSettings["decisionEngine"]): boolean {
  const key = engine === "jev" ? jevKey : geminiKey;
  return isSecretReference(key) || key !== "";
}

/**
 * The projects of all machines a test message can be written in, and the one it is written in: a
 * working project until the user picks one, so system projects show up as places to send work.
 */
export function magicComposerTestProjects(input: {
  readonly machines: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  readonly projects: ReadonlyArray<RuleProject & Pick<EnvironmentProject, "title">>;
  readonly systemProjectIds: ReadonlyArray<string>;
  readonly pickedKey: string | null;
}) {
  const projects = input.machines.flatMap(({ environmentId, label }) =>
    input.projects
      .filter((project) => project.environmentId === environmentId)
      .map((project) => ({
        id: project.id,
        environmentId,
        key: scopedProjectKey(scopeProjectRef(environmentId, project.id)),
        label: input.machines.length > 1 ? `${project.title} · ${label}` : project.title,
        isSystem: namesMagicComposerProject(input.systemProjectIds, project),
      })),
  );
  return {
    projects,
    project:
      projects.find((project) => project.key === input.pickedKey) ??
      projects.find((project) => !project.isSystem) ??
      projects[0],
  };
}

export interface MagicComposerShadowSummary {
  readonly total: number;
  readonly agreed: number;
  readonly diverged: number;
  readonly errors: number;
  readonly agreementRate: number | null;
  readonly medianLatencyMs: number | null;
  readonly multiTaskCount: number;
}

/** Summarizes Shadow Mode history entries so Web and Mobile display the exact same numbers. */
export function summarizeMagicComposerShadow(
  entries: ReadonlyArray<Pick<MagicComposerHistoryEntry, "shadow" | "latencyMs" | "taskCount">>,
): MagicComposerShadowSummary {
  const shadow = entries.filter((entry) => entry.shadow !== undefined);
  let agreed = 0;
  let diverged = 0;
  let errors = 0;
  let multiTaskCount = 0;
  for (const entry of shadow) {
    if (entry.taskCount > 1) multiTaskCount += 1;
    switch (entry.shadow!.agreement) {
      case "agree":
        agreed += 1;
        break;
      case "diverge":
        diverged += 1;
        break;
      case "error":
        errors += 1;
        break;
    }
  }
  const answered = agreed + diverged;
  const latencies = shadow.map((entry) => entry.latencyMs).sort((a, b) => a - b);
  const middle = Math.floor(latencies.length / 2);
  const medianLatencyMs =
    latencies.length === 0
      ? null
      : latencies.length % 2 === 1
        ? latencies[middle]!
        : Math.round((latencies[middle - 1]! + latencies[middle]!) / 2);
  return {
    total: shadow.length,
    agreed,
    diverged,
    errors,
    agreementRate: answered === 0 ? null : agreed / answered,
    medianLatencyMs,
    multiTaskCount,
  };
}

const HISTORY_LIMIT = 50;

/** The newest decisions of all machines, each with the machine that made it. */
export async function loadMagicComposerHistory<E>(
  machineIds: ReadonlyArray<EnvironmentId>,
  load: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly limit: number };
  }) => Promise<AtomCommandResult<MagicComposerHistoryResult, E>>,
) {
  const results = await Promise.all(
    machineIds.map(async (environmentId) => ({
      environmentId,
      outcome: await load({ environmentId, input: { limit: HISTORY_LIMIT } }),
    })),
  );
  return {
    decisions: results
      .flatMap(({ environmentId, outcome }) =>
        outcome._tag === "Success"
          ? outcome.value.entries.map((entry) => ({ environmentId, entry }))
          : [],
      )
      .sort((left, right) => right.entry.recordedAt.localeCompare(left.entry.recordedAt))
      .slice(0, HISTORY_LIMIT),
    failures: results.flatMap(({ environmentId, outcome }) =>
      outcome._tag === "Success" ? [] : [{ environmentId, cause: outcome.cause }],
    ),
  };
}

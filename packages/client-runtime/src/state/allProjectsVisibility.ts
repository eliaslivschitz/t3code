// The projects the user left out of the thread list's "All projects". It is a user setting, so every
// computer keeps a copy; a project goes by its repository so the choice holds on all of them.
// Choosing a project in the list's filter still shows it.

import { type AuthSessionState, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { magicComposerProjectKey } from "@t3tools/shared/magicComposer";
import * as Equal from "effect/Equal";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { EnvironmentPresentation } from "../connection/presentation.ts";
import type { EnvironmentProject } from "./models.ts";
import { sessionHasScope } from "./session.ts";

type HiddenSettings = Pick<ServerSettings, "allProjectsHidden" | "userSettingsChangedAt">;

/** The machines' copies as one list: for each project the machine that changed it last decides. */
export function mergeHiddenProjectKeys(
  machines: ReadonlyArray<HiddenSettings>,
): ReadonlyArray<string> {
  const newest = new Map<string, { readonly hidden: boolean; readonly changedAt: string }>();
  const names = new Set(machines.flatMap((settings) => settings.allProjectsHidden));
  const prefix = "allProjectsHidden.";
  for (const settings of machines) {
    for (const key of Object.keys(settings.userSettingsChangedAt ?? {})) {
      if (key.startsWith(prefix)) names.add(key.slice(prefix.length));
    }
  }
  for (const settings of machines) {
    for (const name of names) {
      const hidden = settings.allProjectsHidden.includes(name);
      const changedAt = settings.userSettingsChangedAt?.[`${prefix}${name}`] ?? "";
      // A copy that never heard of the project says nothing about it.
      if (!hidden && changedAt === "") continue;
      const known = newest.get(name);
      if (known === undefined || changedAt > known.changedAt) {
        newest.set(name, { hidden, changedAt });
      }
    }
  }
  return [...newest].flatMap(([name, { hidden }]) => (hidden ? [name] : [])).sort();
}

export const isHiddenFromAllProjects = (
  hidden: ReadonlySet<string>,
  project: Parameters<typeof magicComposerProjectKey>[0],
) => hidden.has(magicComposerProjectKey(project));

/** The list with these projects left out of "All projects", or back in it. */
export function withProjectsHidden(
  hidden: ReadonlyArray<string>,
  projects: ReadonlyArray<Parameters<typeof magicComposerProjectKey>[0]>,
  hide: boolean,
): ReadonlyArray<string> {
  const next = new Set(hidden);
  for (const project of projects) {
    const key = magicComposerProjectKey(project);
    if (hide) next.add(key);
    else next.delete(key);
  }
  return [...next].sort();
}

/**
 * The projects "All projects" lists, for a thread list to filter by; null when it leaves none out,
 * which is also what lists a thread whose project has not loaded.
 */
export function allProjectsRefs(
  projects: ReadonlyArray<EnvironmentProject>,
  hidden: ReadonlySet<string>,
): ReadonlyArray<ScopedProjectRef> | null {
  if (hidden.size === 0) return null;
  const listed = projects.filter((project) => !isHiddenFromAllProjects(hidden, project));
  return listed.length === projects.length
    ? null
    : listed.map(({ environmentId, id }) => ({ environmentId, projectId: id }));
}

export function createAllProjectsVisibilityAtom(input: {
  readonly presentationsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, EnvironmentPresentation>>;
  readonly sessionStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<AuthSessionState, unknown>>;
}) {
  return Atom.make((get) => {
    const copies: HiddenSettings[] = [];
    const writable: EnvironmentId[] = [];
    for (const [environmentId, { connection, serverConfig }] of get(input.presentationsAtom)) {
      if (serverConfig?.environment.capabilities.allProjectsHidden !== true) continue;
      copies.push(serverConfig.settings);
      if (
        connection.phase === "connected" &&
        sessionHasScope(get(input.sessionStateAtom(environmentId)), AuthSettingsWriteScope)
      ) {
        writable.push(environmentId);
      }
    }
    return { hidden: mergeHiddenProjectKeys(copies), writable };
  }).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("all-projects-visibility"));
}

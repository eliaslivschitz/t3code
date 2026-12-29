import { buildProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import { createProjectEnvironmentAtoms } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { m as mNow } from "../i18n/messages.ts";
import { preferencesAtom } from "./preferences.ts";
import { waitForValue } from "./registry.ts";
import { environmentProjects } from "./threads.ts";

export const projectEnvironment = createProjectEnvironmentAtoms(connectionAtomRuntime, {
  projectAtom: environmentProjects.projectAtom,
});

/** Projects across environments, grouped the way Settings → General says. */
export const projectGroupsAtom = Atom.make((get) =>
  buildProjectGroups(
    {
      projects: get(environmentProjects.projectsAtom),
      settings: {
        sidebarProjectGroupingMode: get(preferencesAtom).projectGroupingMode,
        sidebarProjectGroupingOverrides: {},
      },
    },
    mNow,
  ),
).pipe(Atom.withLabel("nitro:project-groups"));

/**
 * Resolves the project once it reaches this device: a create command can succeed before its
 * project arrives in the client store. Null after `timeoutMs`.
 */
export function waitForProject(
  ref: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId },
  timeoutMs = 15_000,
): Promise<EnvironmentProject | null> {
  return waitForValue(environmentProjects.projectAtom(ref), timeoutMs);
}

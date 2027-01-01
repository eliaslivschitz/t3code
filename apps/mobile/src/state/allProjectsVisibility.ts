import { useAtomValue } from "@effect/atom-react";
import {
  allProjectsRefs,
  createAllProjectsVisibilityAtom,
  withProjectsHidden,
} from "@t3tools/client-runtime/state/all-projects-visibility";
import type { HomeProjectScope } from "@t3tools/client-runtime/state/home-project-scopes";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { useMemo, useState } from "react";

import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";
import { environmentSession } from "./session";
import { useAtomCommand } from "./use-atom-command";

const visibilityAtom = createAllProjectsVisibilityAtom({
  presentationsAtom: environmentPresentations.presentationsAtom,
  sessionStateAtom: environmentSession.sessionStateAtom,
});

/** The projects left out of "All projects", and the way to change them on every computer. */
export function useAllProjectsVisibility() {
  const { hidden, writable } = useAtomValue(visibilityAtom);
  // A change shows at once: the next one builds on it before the computers answer.
  const [saving, setSaving] = useState<ReadonlyArray<string> | null>(null);
  const shown = saving ?? hidden;
  const hiddenKeys = useMemo(() => new Set(shown), [shown]);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, "All projects list");
  const setHidden = (projects: Parameters<typeof withProjectsHidden>[1], hide: boolean): void => {
    const next = withProjectsHidden(shown, projects, hide);
    setSaving(next);
    void Promise.all(
      writable.map((environmentId) =>
        updateSettings({ environmentId, input: { patch: { allProjectsHidden: next } } }),
      ),
    ).finally(() => setSaving((current) => (current === next ? null : current)));
  };
  return { hiddenKeys, canEdit: writable.length > 0, setHidden };
}

/**
 * What a thread list shows while its filter is on "All projects": the projects to list, null for
 * every one, and the project folders left with something in them.
 */
export function useAllProjectsThreadScope(
  projects: ReadonlyArray<EnvironmentProject>,
  projectScopes: ReadonlyArray<HomeProjectScope>,
) {
  const { hidden } = useAtomValue(visibilityAtom);
  return useMemo(() => {
    const projectRefs = allProjectsRefs(projects, new Set(hidden));
    if (projectRefs === null) return { projectRefs, projectScopes };
    const listed = new Set(projectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`));
    return {
      projectRefs,
      projectScopes: projectScopes.filter((scope) =>
        scope.projectRefs.some((ref) => listed.has(`${ref.environmentId}:${ref.projectId}`)),
      ),
    };
  }, [hidden, projects, projectScopes]);
}

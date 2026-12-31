import { useAtomValue, useAtomSet } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import * as Atom from "effect/reactivity/Atom";
import { useEffect } from "react";

import { resetRootStack } from "../../lib/root-stack-reset";
import { useProjects } from "../../state/entities";

type OpenedProject = Pick<EnvironmentProject, "environmentId" | "id"> & {
  readonly restoreFilter: (() => void) | undefined;
};

const openedProjectAtom = Atom.make<OpenedProject | null>(null).pipe(
  Atom.withLabel("mobile:project-pane:opened"),
);

/**
 * The projects pane beside the thread list: every machine's projects, or the one opened in it.
 * Back undoes the automatic filter only if the user left it in place.
 */
export function useProjectPane() {
  const projects = useProjects();
  const opened = useAtomValue(openedProjectAtom);
  const setOpened = useAtomSet(openedProjectAtom);
  const drilled =
    opened === null
      ? undefined
      : projects.find(
          (project) => project.environmentId === opened.environmentId && project.id === opened.id,
        );
  return {
    projects,
    /** What the directory lists; archived projects are in Settings. */
    directory: projects.filter((project) => project.archivedAt == null),
    drilled,
    /** Back to the directory; unset there. */
    exit: drilled
      ? () => {
          opened?.restoreFilter?.();
          setOpened(null);
        }
      : undefined,
    enter: ({ environmentId, id }: EnvironmentProject, restoreFilter?: () => void) =>
      setOpened({ environmentId, id, restoreFilter }),
    /** Another checkout of the open project, under the same thread filter. */
    switchCheckout: ({ environmentId, id }: Pick<EnvironmentProject, "environmentId" | "id">) =>
      setOpened({ environmentId, id, restoreFilter: opened?.restoreFilter }),
  };
}

/**
 * One column has no pane, so a fold moves the project open there to a page of its own, where a
 * narrow window opens one. The other tabs show no project, so there it only closes.
 */
export function useProjectPaneFold(input: {
  readonly usesSplitView: boolean;
  readonly threadsTabSelected: boolean;
}) {
  const { usesSplitView, threadsTabSelected } = input;
  const navigation = useNavigation();
  const { drilled, exit } = useProjectPane();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the window folds outside React, and the page belongs to React Navigation's stack
  useEffect(() => {
    if (usesSplitView || !drilled || !exit) return;
    if (threadsTabSelected) {
      const page = {
        name: "ProjectDashboard",
        params: { environmentId: drilled.environmentId, projectId: drilled.id },
      };
      // Directly above Home, so it is under a thread opened from it.
      resetRootStack(navigation, (state) => {
        const above = state.routes.findIndex((route) => route.name === "Home") + 1;
        const routes = [...state.routes.slice(0, above), page, ...state.routes.slice(above)];
        return { ...state, index: routes.length - 1, routes };
      });
    }
    exit();
  }, [usesSplitView, threadsTabSelected, drilled, exit, navigation]);
}

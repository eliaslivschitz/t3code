import { useAtomSet, useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { projectDashboardLabels, projectCountLabels } from "@t3tools/shared/projectDashboardCopy";
import { Atom } from "effect/reactivity";
import { useMessages } from "gt-react-native";
import { useEffect } from "react";

import type { AppBarAction } from "../../components/ui/AppBar.types";
import { uuidv4 } from "../../lib/uuid";
import { useEnvironmentQuery } from "../../state/query";
import { vcsEnvironment } from "../../state/vcs";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import {
  formatProjectHeaderSubtitle,
  openProjectPullRequests,
  projectWorktreeCount,
} from "./project-pulse-data";

/**
 * The project header both the standalone page and the embedded pane show: a one-line subtitle
 * (`Legion7i · main ↑2 · 3 worktrees`) read from the passive VCS status and the project's threads.
 */
export function useProjectHeaderData(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly workspaceRoot: string | null;
  readonly environmentLabel: string;
  readonly connected: boolean;
  readonly shells: ReadonlyArray<EnvironmentThreadShell>;
}) {
  const { environmentId, projectId, workspaceRoot, environmentLabel, connected, shells } = input;
  const counts = projectCountLabels(useMessages());
  const status = useEnvironmentQuery(
    connected && workspaceRoot
      ? vcsEnvironment.status({
          environmentId,
          input: { cwd: workspaceRoot, includeRemote: false, omitWorkingTreeFiles: true },
        })
      : null,
  ).data;
  const openPullRequests = openProjectPullRequests(shells, environmentId, projectId);
  const worktreeCount = projectWorktreeCount(shells, environmentId, projectId, workspaceRoot);
  const repo = {
    branch: status?.isRepo ? status.refName : null,
    aheadCount: status?.aheadCount,
    behindCount: status?.behindCount,
    dirtyFileCount: status?.workingTree.fileCount ?? status?.workingTree.files.length,
    worktreeCount,
  };
  return {
    repo,
    openPullRequests,
    worktreeCount,
    subtitle: formatProjectHeaderSubtitle({
      environmentLabel,
      ...repo,
      labels: counts,
    }),
  };
}

/** Where a drilled project in the embedded pane tells the app bar what to show. */
type EmbeddedProjectHeader = {
  readonly environmentId: string;
  readonly projectId: string;
  readonly subtitle: string | null;
};

const embeddedHeaderAtom = Atom.make<EmbeddedProjectHeader | null>(null);
/** The bar's settings button asks the embedded dashboard to open its sheet. */
export const embeddedProjectSettingsOpenAtom = Atom.make(false);

export function usePublishEmbeddedProjectHeader(
  header: EmbeddedProjectHeader | null,
  publish: boolean,
) {
  const set = useAtomSet(embeddedHeaderAtom);
  const setSettingsOpen = useAtomSet(embeddedProjectSettingsOpenAtom);
  const environmentId = header?.environmentId;
  const projectId = header?.projectId;
  const subtitle = header?.subtitle ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the drilled project to the app bar outside this tree and clears it on leave
  useEffect(() => {
    if (!publish || environmentId === undefined || projectId === undefined) return;
    set({ environmentId, projectId, subtitle });
  }, [publish, environmentId, projectId, subtitle, set]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the published bar entry and sheet only when this dashboard leaves
  useEffect(() => {
    if (!publish || environmentId === undefined || projectId === undefined) return;
    return () => {
      set((current) =>
        current?.environmentId === environmentId && current.projectId === projectId
          ? null
          : current,
      );
      setSettingsOpen(false);
    };
  }, [publish, environmentId, projectId, set, setSettingsOpen]);
}

export function useNewProjectThread(environmentId: string, projectId: string) {
  const selectDetail = useSelectWorkspaceDetail();
  return () =>
    selectDetail({
      name: "Thread",
      params: { draft: { requestId: uuidv4(), environmentId, projectId } },
    });
}

export function projectHeaderActions(
  labels: Pick<ReturnType<typeof projectDashboardLabels>, "newThread" | "projectSettings">,
  onNewThread: () => void,
  onSettings: () => void,
): ReadonlyArray<AppBarAction> {
  return [
    { icon: "plus", accessibilityLabel: labels.newThread, onPress: onNewThread },
    { icon: "gearshape", accessibilityLabel: labels.projectSettings, onPress: onSettings },
  ];
}

/** What the bar over a drilled project shows, or null while no dashboard is mounted. */
export function useEmbeddedProjectHeader() {
  const header = useAtomValue(embeddedHeaderAtom);
  const openSettings = useAtomSet(embeddedProjectSettingsOpenAtom);
  const labels = projectDashboardLabels(useMessages());
  const newThread = useNewProjectThread(header?.environmentId ?? "", header?.projectId ?? "");
  if (header === null) return null;
  return {
    subtitle: header.subtitle,
    actions: projectHeaderActions(labels, newThread, () => openSettings(true)),
  };
}

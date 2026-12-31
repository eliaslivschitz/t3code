import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation } from "@react-navigation/native";
import {
  buildHomeProjectScopes,
  resolveHomeProjectFilterScope,
} from "@t3tools/client-runtime/state/home-project-scopes";
import {
  buildProjectGroups,
  isPickableProjectMember,
  pickableProjectGroups,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { projectDashboardLabels, projectCountLabels } from "@t3tools/shared/projectDashboardCopy";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react-native";
import { useEffect } from "react";

import type { AppBarAction } from "../../components/ui/AppBar.types";
import { uuidv4 } from "../../lib/uuid";
import { useProjects } from "../../state/entities";
import { useMobileProjectGroupingSettings } from "../../state/project-grouping";
import { useEnvironmentQuery } from "../../state/query";
import { vcsEnvironment } from "../../state/vcs";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { useHomeListOptions } from "../home/home-list-options";
import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import { useProjectPane } from "../layout/useProjectPane";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { workspaceListFilterIcon } from "../layout/workspace/WorkspaceListHeader.types";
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
  const resolve = useMessages();
  const counts = projectCountLabels(resolve);
  const projects = useProjects();
  const settings = useMobileProjectGroupingSettings();
  const environments = useWorkspaceEnvironments();
  const group = buildProjectGroups(
    { projects, settings, groupScratchProjects: true },
    resolve,
  ).find((candidate) =>
    candidate.memberProjectRefs.some(
      (ref) => ref.environmentId === environmentId && ref.projectId === projectId,
    ),
  );
  const members = (group?.members ?? [])
    .map(({ project }) => project)
    .filter(isPickableProjectMember);
  const hosts = new Set(members.map((project) => project.environmentId));
  hosts.delete(environmentId);
  const machineLabels = [
    environmentLabel,
    ...environments
      .filter((entry) => hosts.has(entry.environmentId))
      .map((entry) => entry.environmentLabel),
  ];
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
    /** Every checkout of the project, with its machine's name. */
    checkouts: members.map((project) => ({
      environmentId: project.environmentId,
      id: project.id,
      workspaceRoot: project.workspaceRoot,
      machine:
        environments.find((entry) => entry.environmentId === project.environmentId)
          ?.environmentLabel ?? project.environmentId,
    })),
    repo,
    openPullRequests,
    worktreeCount,
    subtitle: formatProjectHeaderSubtitle({
      environmentLabel: machineLabels.join(" · "),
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

/**
 * Opens a thread or a draft from a project. From the project's own page it opens above it, so Back
 * returns to the project. In Home's pane it opens as its row in the list beside it does; the pane
 * keeps the project for Back.
 */
export function useOpenProjectThread(embedded: boolean) {
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  return (params: ReactNavigation.RootParamList["Thread"]) => {
    if (embedded) selectDetail({ name: "Thread", params });
    else navigation.dispatch(StackActions.push("Thread", params));
  };
}

/** Opens another checkout of the project: in place in Home's pane, above this page elsewhere. */
export function useOpenProjectCheckout(embedded: boolean) {
  const navigation = useNavigation();
  const { switchCheckout } = useProjectPane();
  return (checkout: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId }) => {
    const { environmentId, projectId } = checkout;
    if (embedded) switchCheckout({ environmentId, id: projectId });
    else navigation.dispatch(StackActions.push("ProjectDashboard", { environmentId, projectId }));
  };
}

export function useNewProjectThread(environmentId: string, projectId: string, embedded: boolean) {
  const openThread = useOpenProjectThread(embedded);
  return () => openThread({ draft: { requestId: uuidv4(), environmentId, projectId } });
}

/**
 * Turns the thread list's own project filter on or off for this project.
 * Null for an archived project, which the list has no filter for.
 */
export function useProjectThreadFilter(
  environmentId: string,
  projectId: string,
): AppBarAction | null {
  const gt = useGT();
  const projects = useProjects();
  const environments = useWorkspaceEnvironments();
  const { layout, revealPrimarySidebar } = useAdaptiveWorkspaceLayout();
  const selectTab = useSelectWorkspaceTab();
  const { options, setSelectedEnvironmentId, setSelectedProjectKey } = useHomeListOptions(
    new Set(environments.filter(({ isEnabled }) => isEnabled).map((entry) => entry.environmentId)),
  );
  const { selectedEnvironmentId, projectGroupingMode } = options;
  const scopes = buildHomeProjectScopes({ projects, environmentId: null, projectGroupingMode });
  const scope = pickableProjectGroups(scopes).find((candidate) =>
    candidate.projectRefs.some(
      (ref) => ref.environmentId === environmentId && ref.projectId === projectId,
    ),
  );
  if (scope === undefined) return null;
  const listsMachine = selectedEnvironmentId === null || selectedEnvironmentId === environmentId;
  const active =
    listsMachine && resolveHomeProjectFilterScope(scopes, projects, options)?.key === scope.key;
  return {
    icon: workspaceListFilterIcon(active),
    accessibilityLabel: gt`Filter threads to this project`,
    selected: active,
    pinned: true,
    onPress: () => {
      if (active) {
        setSelectedProjectKey(null);
        return;
      }
      // A machine filter left on would hide the project's threads on other machines.
      setSelectedEnvironmentId(null);
      setSelectedProjectKey(scope.key);
      if (layout.usesSplitView) revealPrimarySidebar();
      else selectTab("threads");
    },
  };
}

export function projectHeaderActions(
  labels: Pick<ReturnType<typeof projectDashboardLabels>, "newThread" | "projectSettings">,
  onNewThread: () => void,
  onSettings: () => void,
  threadFilter: AppBarAction | null,
): ReadonlyArray<AppBarAction> {
  // Pinned: an overflow menu for two of the three would take the room of the one it saves.
  return [
    ...(threadFilter ? [threadFilter] : []),
    { icon: "plus", accessibilityLabel: labels.newThread, onPress: onNewThread, pinned: true },
    {
      icon: "gearshape",
      accessibilityLabel: labels.projectSettings,
      onPress: onSettings,
      pinned: true,
    },
  ];
}

/** What the bar over a drilled project shows, or null while no dashboard is mounted. */
export function useEmbeddedProjectHeader() {
  const header = useAtomValue(embeddedHeaderAtom);
  const openSettings = useAtomSet(embeddedProjectSettingsOpenAtom);
  const labels = projectDashboardLabels(useMessages());
  const newThread = useNewProjectThread(header?.environmentId ?? "", header?.projectId ?? "", true);
  const threadFilter = useProjectThreadFilter(header?.environmentId ?? "", header?.projectId ?? "");
  if (header === null) return null;
  return {
    subtitle: header.subtitle,
    actions: projectHeaderActions(labels, newThread, () => openSettings(true), threadFilter),
  };
}

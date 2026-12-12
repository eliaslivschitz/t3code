import { useAtomValue } from "@effect/atom-react";
import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import { useGT, useMessages } from "gt-react-native";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { useProjects } from "../../state/entities";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { useWorkspaceState } from "../../state/workspace";
import { homeListFilterEnvironments } from "../home/home-list-filter-menu";
import { useHomeListOptions } from "../home/home-list-options";
import {
  buildHomeProjectScopes,
  resolveHomeProjectFilterScope,
  sortHomeProjectScopes,
} from "../home/homeThreadList";
import { Dashboard, ProjectPickerDirectory } from "../projects/ProjectDashboardScreen";
import { UsageLimitsStrip } from "../usage/UsageLimitsStrip";

const NATURAL_DIRECTION = { writingDirection: "auto" } as const;

/** Project list for the empty thread pane. Choosing one filters the thread list beside it. */

export function ThreadHomeProjects(props: { readonly fallback: ReactNode }) {
  const gt = useGT();
  const m = useMessages();
  const projects = useProjects();
  const { environments, state } = useWorkspaceState();
  const { machineByEnvironmentId } = useAtomValue(threadListEnvironmentsAtom);
  const environmentIds = new Set(
    homeListFilterEnvironments(environments, machineByEnvironmentId).map(
      (environment) => environment.environmentId,
    ),
  );
  const { options, setSelectedProjectKey } = useHomeListOptions(environmentIds);
  const scopes = buildHomeProjectScopes(
    {
      projects,
      environmentId: options.selectedEnvironmentId,
      projectGroupingMode: options.projectGroupingMode,
    },
    m,
  );
  const pickable = pickableProjectGroups(
    sortHomeProjectScopes({
      scopes,
      threads: [],
      pendingTasks: [],
      projectSortOrder: options.projectSortOrder,
    }),
  );
  const selected = resolveHomeProjectFilterScope(scopes, projects, options);

  if (pickable.length === 0) {
    if (
      state.isLoadingConnections ||
      state.hasPendingShellSnapshot ||
      state.hasSyncingConnectedEnvironment
    ) {
      return <View className="flex-1 bg-screen" />;
    }
    return (
      <View className="flex-1 bg-screen">
        <UsageLimitsStrip />
        <View className="flex-1 items-center justify-center px-10">{props.fallback}</View>
      </View>
    );
  }

  const chosen =
    selected === null ? undefined : pickable.find((scope) => scope.key === selected.key);
  const drilled = chosen ?? (pickable.length === 1 ? pickable[0] : undefined);
  const showBack = chosen !== undefined && pickable.length > 1;
  const labelFor = (environmentId: string) =>
    environments.find((environment) => environment.environmentId === environmentId)
      ?.environmentLabel ?? environmentId;

  return (
    <View className="flex-1 bg-screen">
      <UsageLimitsStrip />
      {drilled && showBack ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => setSelectedProjectKey(null)}
          className="flex-row items-center gap-2 px-4 py-3 active:opacity-70"
        >
          <Text className="text-sm text-foreground-muted">{gt`All projects`}</Text>
          <Text className="text-sm text-foreground-muted">/</Text>
          <Text className="min-w-0 flex-1 text-sm text-foreground" style={NATURAL_DIRECTION}>
            {drilled.title}
          </Text>
        </Pressable>
      ) : null}
      <View className="min-h-0 flex-1">
        {drilled ? (
          <Dashboard
            environmentId={drilled.representative.environmentId}
            projectId={drilled.representative.id}
            title={drilled.title}
            embedded
          />
        ) : (
          <ProjectPickerDirectory
            rows={pickable.map((scope) => ({
              project: scope.representative,
              title: scope.title,
              environmentLabel: labelFor(scope.representative.environmentId),
            }))}
            disabled={false}
            onSelect={(project) => {
              const scope = pickable.find(
                (candidate) =>
                  candidate.representative.environmentId === project.environmentId &&
                  candidate.representative.id === project.id,
              );
              if (scope) setSelectedProjectKey(scope.key);
            }}
          />
        )}
      </View>
    </View>
  );
}

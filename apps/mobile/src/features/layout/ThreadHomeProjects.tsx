import { useAtomValue } from "@effect/atom-react";
import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import { useNavigation } from "@react-navigation/native";
import { projectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState, type ReactNode } from "react";
import { Pressable, View, type TextInputInstance } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SearchField } from "../../components/ui/SearchField";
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
import { Dashboard, ProjectDirectoryList } from "../projects/ProjectDashboardScreen";
import { UsageLimitsStrip } from "../usage/UsageLimitsStrip";

const NATURAL_DIRECTION = { writingDirection: "auto" } as const;

/**
 * The project directory for the empty thread pane, the same list the Projects route shows. Choosing
 * a project filters the thread list beside it; one outside any filter group opens its own dashboard.
 */
export function ThreadHomeProjects(props: { readonly fallback: ReactNode }) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const projects = useProjects();
  const { environments, state } = useWorkspaceState();
  const { machineByEnvironmentId } = useAtomValue(threadListEnvironmentsAtom);
  const environmentIds = new Set(
    homeListFilterEnvironments(environments, machineByEnvironmentId).map(
      (environment) => environment.environmentId,
    ),
  );
  const { options, setSelectedEnvironmentId, setSelectedProjectKey } =
    useHomeListOptions(environmentIds);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<{ environmentId: string; projectId: string } | null>(null);
  const searchRef = useRef<TextInputInstance>(null);
  const labels = projectDashboardLabels(m);
  const scopeInput = { projects, projectGroupingMode: options.projectGroupingMode };
  const pickable = pickableProjectGroups(
    sortHomeProjectScopes({
      scopes: buildHomeProjectScopes({ ...scopeInput, environmentId: null }, m),
      threads: [],
      pendingTasks: [],
      projectSortOrder: options.projectSortOrder,
    }),
  );
  const selected = resolveHomeProjectFilterScope(
    buildHomeProjectScopes({ ...scopeInput, environmentId: options.selectedEnvironmentId }, m),
    projects,
    options,
  );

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
  const target =
    drilled &&
    (drilled.projects.find(
      (project) =>
        project.environmentId === picked?.environmentId && project.id === picked.projectId,
    ) ??
      drilled.representative);

  const select = (project: (typeof projects)[number]) => {
    const scope = pickable.find((candidate) =>
      candidate.projectRefs.some(
        (ref) => ref.environmentId === project.environmentId && ref.projectId === project.id,
      ),
    );
    if (!scope) {
      navigation.navigate("ProjectDashboard", {
        environmentId: project.environmentId,
        projectId: project.id,
      });
      return;
    }
    if (
      options.selectedEnvironmentId !== null &&
      !scope.projects.some((member) => member.environmentId === options.selectedEnvironmentId)
    ) {
      setSelectedEnvironmentId(null);
    }
    setPicked({ environmentId: project.environmentId, projectId: project.id });
    setSelectedProjectKey(scope.key);
  };

  return (
    <View className="flex-1 bg-screen">
      <UsageLimitsStrip />
      {drilled && target && showBack ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            setPicked(null);
            setSelectedProjectKey(null);
          }}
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
        {drilled && target ? (
          <Dashboard
            key={JSON.stringify([target.environmentId, target.id])}
            environmentId={target.environmentId}
            projectId={target.id}
            title={drilled.title}
            embedded
          />
        ) : (
          <>
            <View className="flex-row px-4 pt-2">
              <SearchField
                autoFocus={false}
                inputRef={searchRef}
                value={query}
                onChangeText={setQuery}
                placeholder={labels.projectSearch}
                accessibilityLabel={labels.projectSearch}
                clearAccessibilityLabel={gt`Clear search`}
              />
            </View>
            <ProjectDirectoryList
              projects={projects}
              query={query}
              sort="recent"
              onSelect={select}
            />
          </>
        )}
      </View>
    </View>
  );
}

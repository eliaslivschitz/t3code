import { useNavigation } from "@react-navigation/native";
import { projectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, View, type TextInputInstance } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SearchField } from "../../components/ui/SearchField";
import { useWorkspaceState } from "../../state/workspace";
import { Dashboard, ProjectDirectoryList } from "../projects/ProjectDashboardScreen";
import { useProjectPane } from "./useProjectPane";

const NATURAL_DIRECTION = { writingDirection: "auto" } as const;

/**
 * The project directory for the empty thread pane, the same list the Projects route shows. Choosing
 * a project filters the thread list beside it; one outside any filter group opens its own dashboard.
 */
export function ThreadHomeProjects(props: { readonly fallback: ReactNode }) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const { state } = useWorkspaceState();
  const { projects, groups, drilled, exit, enter } = useProjectPane();
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<{ environmentId: string; projectId: string } | null>(null);
  // Leaving the group by any way (Back, the bar, the list's filter) forgets the member picked in it.
  if (picked !== null && drilled === undefined) setPicked(null);
  const searchRef = useRef<TextInputInstance>(null);
  const labels = projectDashboardLabels(m);

  if (groups.length === 0) {
    if (
      state.isLoadingConnections ||
      state.hasPendingInitialShellSnapshot === true ||
      (!state.hasLoadedShellSnapshot && state.hasPendingShellSnapshot)
    ) {
      return <View className="flex-1 bg-screen" />;
    }
    return (
      <View className="flex-1 items-center justify-center bg-screen px-10">{props.fallback}</View>
    );
  }

  const target =
    drilled &&
    (drilled.projects.find(
      (project) =>
        project.environmentId === picked?.environmentId && project.id === picked.projectId,
    ) ??
      drilled.representative);

  const select = (project: (typeof projects)[number]) => {
    const group = groups.find((candidate) =>
      candidate.projectRefs.some(
        (ref) => ref.environmentId === project.environmentId && ref.projectId === project.id,
      ),
    );
    if (!group) {
      navigation.navigate("ProjectDashboard", {
        environmentId: project.environmentId,
        projectId: project.id,
      });
      return;
    }
    setPicked({ environmentId: project.environmentId, projectId: project.id });
    enter(group);
  };

  return (
    <View className="flex-1 bg-screen">
      {/* Android puts this in the pane's bar; iOS draws no bar here. */}
      {Platform.OS === "ios" && drilled && exit ? (
        <Pressable
          accessibilityRole="button"
          onPress={exit}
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

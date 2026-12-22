import { useNavigation } from "@react-navigation/native";
import { projectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { useGT, useMessages } from "gt-react-native";
import { useRef, useState, type ReactNode } from "react";
import { Keyboard, Platform, Pressable, View, type TextInputInstance } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { IconButton } from "../../components/ui/IconButton";
import { SearchField } from "../../components/ui/SearchField";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { useHardwareBack } from "../../lib/backHandler";
import { useWorkspaceState } from "../../state/workspace";
import { Dashboard, ProjectDirectoryList } from "../projects/ProjectDashboardScreen";
import { useProjectDirectoryLayout } from "../projects/useProjectDirectoryLayout";
import { useAdaptiveWorkspaceLayout, useWorkspacePaneState } from "./adaptive-workspace-context";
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
  const { density, collapseSearch, projectHeader } = useProjectDirectoryLayout();
  const { setPrimarySidebarVisible, revealPrimarySidebar } = useAdaptiveWorkspaceLayout();
  const { panes, sidebarToggleable } = useWorkspacePaneState();
  const { scale, mediumIconSize } = useAndroidControlSizing();
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<{ environmentId: string; projectId: string } | null>(null);
  const [expandedSearch, setExpandedSearch] = useState(false);
  const [searchHidSidebar, setSearchHidSidebar] = useState(false);
  // Leaving the group by any way (Back, the bar, the list's filter) forgets the member picked in it.
  if (picked !== null && drilled === undefined) setPicked(null);
  if (searchHidSidebar && panes.primarySidebarVisible) {
    setSearchHidSidebar(false);
    setExpandedSearch(false);
  }
  if (expandedSearch && !searchHidSidebar && !collapseSearch) {
    setExpandedSearch(false);
  }
  if (drilled !== undefined && (expandedSearch || searchHidSidebar)) {
    setExpandedSearch(false);
    setSearchHidSidebar(false);
  }
  const searchRef = useRef<TextInputInstance>(null);
  const labels = projectDashboardLabels(m);

  const openSearch = () => {
    setExpandedSearch(true);
    if (sidebarToggleable && panes.primarySidebarVisible) {
      setSearchHidSidebar(true);
      setPrimarySidebarVisible(false);
    }
  };

  const closeSearch = () => {
    Keyboard.dismiss();
    setQuery("");
    setExpandedSearch(false);
    setSearchHidSidebar(false);
    if (searchHidSidebar) {
      setPrimarySidebarVisible(true);
    }
  };

  const maximized = sidebarToggleable && !panes.primarySidebarVisible;
  useHardwareBack(exit === undefined && (expandedSearch || maximized), () => {
    if (expandedSearch) closeSearch();
    else revealPrimarySidebar();
    return true;
  });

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
    if (expandedSearch) {
      Keyboard.dismiss();
      setQuery("");
      setExpandedSearch(false);
      setSearchHidSidebar(false);
    }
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

  const hasQuery = query.trim().length > 0;
  const searchButtonSize = Math.max(48, 42 * scale);

  return (
    <View className="flex-1 bg-screen">
      {drilled && exit && projectHeader === "rail" ? (
        <View className="items-center pt-2">
          <IconButton accessibilityLabel={gt`All projects`} icon="arrow.left" onPress={exit} />
        </View>
      ) : null}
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
            {collapseSearch && !expandedSearch ? (
              <View className="items-center pt-2">
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={labels.projectSearch}
                  onPress={openSearch}
                  className={
                    hasQuery
                      ? "items-center justify-center rounded-full border border-primary bg-primary/10 active:opacity-70"
                      : "items-center justify-center rounded-full border border-input-border bg-input active:opacity-70"
                  }
                  style={{ width: searchButtonSize, height: searchButtonSize }}
                >
                  <SymbolView
                    name="magnifyingglass"
                    size={mediumIconSize}
                    tintColorClassName={hasQuery ? "accent-primary" : "accent-foreground-muted"}
                  />
                </Pressable>
              </View>
            ) : (
              <View
                className={
                  expandedSearch
                    ? "flex-row items-center gap-1 pl-1 pr-4 pt-2"
                    : density === "compact"
                      ? "flex-row items-center gap-1 px-2.5 pt-2"
                      : "flex-row items-center gap-1 px-4 pt-2"
                }
              >
                {expandedSearch ? (
                  <IconButton
                    accessibilityLabel={gt`Close search`}
                    icon="arrow.left"
                    onPress={closeSearch}
                  />
                ) : null}
                <SearchField
                  autoFocus={expandedSearch}
                  inputRef={searchRef}
                  value={query}
                  onChangeText={setQuery}
                  placeholder={labels.projectSearch}
                  accessibilityLabel={labels.projectSearch}
                  clearAccessibilityLabel={gt`Clear search`}
                />
              </View>
            )}
            <ProjectDirectoryList
              projects={projects}
              query={query}
              sort="recent"
              density={density}
              onSelect={select}
            />
          </>
        )}
      </View>
    </View>
  );
}

import { useNavigation } from "@react-navigation/native";
import { resolveProjectDirectoryDensity } from "@t3tools/client-runtime/semantic-zoom";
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
import { ProjectsFleetStrip } from "../projects/ProjectsFleetStrip";
import { useProjectDirectoryDensityPreference } from "../projects/useProjectDirectoryDensity";
import { useProjectDirectoryLayout } from "../projects/useProjectDirectoryLayout";
import { useAdaptiveWorkspaceLayout, useWorkspacePaneState } from "./adaptive-workspace-context";
import { useProjectPane } from "./useProjectPane";

const NATURAL_DIRECTION = { writingDirection: "auto" } as const;

/**
 * Every machine's projects, for the empty thread pane and the narrow Projects route. Choosing one
 * opens that machine's copy: in place in the pane, as its own page from the route.
 */
export function ThreadHomeProjects(props: {
  readonly fallback: ReactNode;
  readonly mode?: "pane" | "route";
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const { state } = useWorkspaceState();
  const { directory, drilled, exit, enter } = useProjectPane();
  const { density: paneDensity, collapseSearch, projectHeader } = useProjectDirectoryLayout();
  const [preferredDensity, setPreferredDensity] = useProjectDirectoryDensityPreference();
  const rail = paneDensity === "icon";
  const density = resolveProjectDirectoryDensity(
    preferredDensity,
    paneDensity === "full" ? "expanded" : paneDensity,
  );
  const { setPrimarySidebarVisible, revealPrimarySidebar } = useAdaptiveWorkspaceLayout();
  const { panes, sidebarToggleable } = useWorkspacePaneState();
  const { scale, mediumIconSize } = useAndroidControlSizing();
  const [query, setQuery] = useState("");
  const [expandedSearch, setExpandedSearch] = useState(false);
  const [searchHidSidebar, setSearchHidSidebar] = useState(false);
  const isRoute = props.mode === "route";
  const activeDrilled = isRoute ? undefined : drilled;
  if (searchHidSidebar && panes.primarySidebarVisible) {
    setSearchHidSidebar(false);
    setExpandedSearch(false);
  }
  if (expandedSearch && !searchHidSidebar && !collapseSearch) {
    setExpandedSearch(false);
  }
  if (activeDrilled !== undefined && (expandedSearch || searchHidSidebar)) {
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

  // The route's own Back leaves its page, whatever the sidebar beside it shows.
  const maximized = !isRoute && sidebarToggleable && !panes.primarySidebarVisible;
  useHardwareBack(activeDrilled === undefined && (expandedSearch || maximized), () => {
    if (expandedSearch) closeSearch();
    else revealPrimarySidebar();
    return true;
  });

  // Where the search field no longer fits, neither does a device card.
  const devices = collapseSearch ? undefined : (
    <ProjectsFleetStrip compact={density === "compact"} />
  );
  if (directory.length === 0) {
    if (
      state.isLoadingConnections ||
      state.hasPendingInitialShellSnapshot === true ||
      (!state.hasLoadedShellSnapshot && state.hasPendingShellSnapshot)
    ) {
      return <View className="flex-1 bg-screen" />;
    }
    return (
      <View className="flex-1 bg-screen">
        {devices}
        <View className="flex-1 items-center justify-center px-10">{props.fallback}</View>
      </View>
    );
  }

  const select = (project: (typeof directory)[number], restoreFilter?: () => void) => {
    if (expandedSearch) {
      Keyboard.dismiss();
      setQuery("");
      setExpandedSearch(false);
      setSearchHidSidebar(false);
    }
    if (isRoute) {
      navigation.navigate("ProjectDashboard", {
        environmentId: project.environmentId,
        projectId: project.id,
      });
      return;
    }
    enter(project, restoreFilter);
  };

  const hasQuery = query.trim().length > 0;
  const searchButtonSize = Math.max(48, 42 * scale);

  return (
    <View className="flex-1 bg-screen">
      {activeDrilled && exit && projectHeader === "rail" ? (
        <View className="items-center pt-2">
          <IconButton accessibilityLabel={gt`All projects`} icon="arrow.left" onPress={exit} />
        </View>
      ) : null}
      {/* Android puts this in the pane's bar; iOS draws no bar here. */}
      {Platform.OS === "ios" && activeDrilled && exit ? (
        <Pressable
          accessibilityRole="button"
          onPress={exit}
          className="flex-row items-center gap-2 px-4 py-3 active:opacity-70"
        >
          <Text className="text-sm text-foreground-muted">{gt`All projects`}</Text>
          <Text className="text-sm text-foreground-muted">/</Text>
          <Text className="min-w-0 flex-1 text-sm text-foreground" style={NATURAL_DIRECTION}>
            {activeDrilled.title}
          </Text>
        </Pressable>
      ) : null}
      <View className="min-h-0 flex-1">
        {activeDrilled ? (
          <Dashboard
            key={JSON.stringify([activeDrilled.environmentId, activeDrilled.id])}
            environmentId={activeDrilled.environmentId}
            projectId={activeDrilled.id}
            title={activeDrilled.title}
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
                {/* The Projects route has this in its bar. */}
                {isRoute || expandedSearch ? null : (
                  <IconButton
                    accessibilityLabel={gt`Projects settings`}
                    icon="gearshape"
                    onPress={() => navigation.navigate("SettingsAllProjects")}
                  />
                )}
              </View>
            )}
            <ProjectDirectoryList
              // A search is typed over the keyboard, which leaves room for its results only.
              header={hasQuery ? undefined : devices}
              projects={directory}
              query={query}
              sort="recent"
              density={density}
              rail={rail}
              onDensityChange={rail ? undefined : setPreferredDensity}
              onSelect={select}
            />
          </>
        )}
      </View>
    </View>
  );
}

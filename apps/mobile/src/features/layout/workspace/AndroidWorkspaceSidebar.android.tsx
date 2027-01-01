import { useAndroidFloatingTabs } from "../../settings/appearance/AppearancePreferencesProvider";
import { WorkspaceNoTabs } from "./WorkspaceNoTabs";
import { useEnabledNavigationTabs } from "./navigation-tabs";
import { NAVIGATION_TAB_ORDER } from "./navigation-tab-order";
import { isWorkspacePageTab, workspaceUsesColumns } from "./workspace-tabs-state";
import { useNavigationState } from "@react-navigation/native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAndroidControlSizing } from "../../../components/ui/useAndroidControlSizing";
import { FLOATING_TABS } from "./floating-workspace-tabs";
import { View } from "react-native";
import { ScreenContent } from "../../../components/ui/ScreenContent";
import { PullRequestsScreen } from "../../pull-requests/PullRequestsScreen";
import { ListSearchToolbar } from "./ListSearchToolbar.android";
import { IssuesScreen } from "../../issues/IssuesScreen";
import { QuickDictationFeedScreen } from "../../notifications/QuickDictationFeedScreen";
import { selectedIssueKey } from "../../issues/issueParams";
import { selectedPullRequestKey } from "../../pull-requests/pullRequestSelection";
import { AndroidHomeFabLayout } from "../../home/AndroidHomeFab";
import { useAdaptiveWorkspaceLayout } from "../adaptive-workspace-context";
import { useAndroidWorkspaceRoot } from "./AndroidWorkspaceTabsProvider";
import {
  WorkspaceTabsContext,
  useWorkspaceTabControls,
  useWorkspaceTabsSelector,
} from "./WorkspaceTabsContext";
import { WorkspaceTabPanes } from "./WorkspaceTabPanes";
import { WorkspaceStudioList } from "../../threads/StudioBrowserSheet";
import { useStudioSidebarActive } from "./studio-sidebar";
import { WorkspaceThreadSidebar } from "./WorkspaceThreadSidebar";
import { WorkspaceAppBarScope } from "../../../components/ui/WorkspaceAppBar.android";

/** The Home route in the sidebar column: the selected tab's list. */
export function AndroidWorkspaceSidebar() {
  const floatingTabsEnabled = useAndroidFloatingTabs();
  const controls = useWorkspaceTabControls()!;
  const selectedTab = useWorkspaceTabsSelector((state) => state.selectedTab)!;
  const studio = useStudioSidebarActive();
  const enabled = useEnabledNavigationTabs();
  const insets = useSafeAreaInsets();
  const { fabSize } = useAndroidControlSizing();
  const { revealPrimarySidebar, startNewTask } = useAdaptiveWorkspaceLayout();
  const selectedPullRequest = useNavigationState(selectedPullRequestKey);
  const selectedIssue = useNavigationState(selectedIssueKey);
  // Settings and the one-page tabs cover the sidebar.
  const coveredByPage =
    (useAndroidWorkspaceRoot()?.settingsOpen ?? false) || !workspaceUsesColumns(selectedTab);
  const bottomClearance = floatingTabsEnabled
    ? insets.bottom + FLOATING_TABS.bottom + FLOATING_TABS.edge + fabSize
    : 16;
  const context = { ...controls, bottomClearance };
  if (enabled.length === 0) return <WorkspaceNoTabs />;
  return (
    <AndroidHomeFabLayout sidebar disabled={coveredByPage} onStartNewTask={startNewTask}>
      <WorkspaceAppBarScope>
        <WorkspaceTabPanes
          tabs={[...NAVIGATION_TAB_ORDER, "studio"] as const}
          selected={studio ? "studio" : selectedTab}
          renderTab={(tab) =>
            tab === "studio" ? (
              <WorkspaceStudioList bottomClearance={bottomClearance} />
            ) : tab === "threads" ? (
              <WorkspaceThreadSidebar />
            ) : tab === "notifications" ? (
              <WorkspaceTabsContext value={context}>
                <QuickDictationFeedScreen sidebar />
              </WorkspaceTabsContext>
            ) : isWorkspacePageTab(tab) ? (
              <View className="flex-1 bg-screen" />
            ) : tab === "issues" ? (
              <WorkspaceTabsContext value={context}>
                <IssuesScreen
                  sidebar
                  selectedIssueKey={selectedIssue}
                  renderFrame={(filters, list) => (
                    <View className="flex-1 bg-header">
                      <ListSearchToolbar
                        tab="issues"
                        filters={filters}
                        onRequestVisibility={revealPrimarySidebar}
                      />
                      <ScreenContent insetHorizontal>{list}</ScreenContent>
                    </View>
                  )}
                />
              </WorkspaceTabsContext>
            ) : (
              <WorkspaceTabsContext value={context}>
                <PullRequestsScreen
                  sidebar
                  selectedPullRequestKey={selectedPullRequest}
                  renderFrame={(filters, list) => (
                    <View className="flex-1 bg-header">
                      <ListSearchToolbar
                        tab="pullRequests"
                        filters={filters}
                        onRequestVisibility={revealPrimarySidebar}
                      />
                      <ScreenContent insetHorizontal>{list}</ScreenContent>
                    </View>
                  )}
                />
              </WorkspaceTabsContext>
            )
          }
        />
      </WorkspaceAppBarScope>
    </AndroidHomeFabLayout>
  );
}

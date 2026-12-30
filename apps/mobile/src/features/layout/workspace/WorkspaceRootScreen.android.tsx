import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { AndroidHomeFabLayout } from "../../home/AndroidHomeFab";
import { QuickDictationFeedScreen } from "../../notifications/QuickDictationFeedScreen";
import { openSettings } from "../../settings/settings-navigation";
import { useWorkspaceState } from "../../../state/workspace";
import { WorkspaceListEmptyDetail } from "./WorkspaceListEmptyDetail";
import { useAndroidFloatingTabs } from "../../settings/appearance/AppearancePreferencesProvider";
import { WorkspaceNoTabs } from "./WorkspaceNoTabs";
import { useEnabledNavigationTabs } from "./navigation-tabs";
import { NAVIGATION_TAB_ORDER } from "./navigation-tab-order";
import { WorkspaceExtraTab } from "./WorkspaceExtraTab";
import { useMemo, type ReactNode } from "react";
import { View } from "react-native";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { NativeStackScreenOptions } from "../../../native/StackHeader";
import { AppBar } from "../../../components/ui/AppBar";
import { WorkspaceEmptyDetail } from "../WorkspaceEmptyDetail";
import { ScreenContent } from "../../../components/ui/ScreenContent";
import { useAndroidControlSizing } from "../../../components/ui/useAndroidControlSizing";
import { HomeRouteScreen } from "../../home/HomeRouteScreen";
import { PullRequestsScreen } from "../../pull-requests/PullRequestsScreen";
import { ListSearchToolbar } from "./ListSearchToolbar.android";
import { IssuesScreen } from "../../issues/IssuesScreen";
import { useAdaptiveWorkspaceLayout } from "../AdaptiveWorkspaceLayout";
import { WorkspaceSettledContentWidthContext } from "../workspace-content-width";
import {
  AndroidWorkspaceNavigation,
  FloatingWorkspaceTabs,
  workspaceTabsHeight,
} from "./AndroidWorkspaceNavigation";
import { FLOATING_TABS } from "./floating-workspace-tabs";
import { FixedChrome } from "../ScrollChrome";
import { ClearOfBars, ScrollLinkedChrome } from "../ScrollLinkedChrome";
import {
  WorkspaceTabsContext,
  useWorkspaceTabControls,
  useWorkspaceTabsSelector,
} from "./WorkspaceTabsContext";
import { WorkspaceTabPanes } from "./WorkspaceTabPanes";
import { WorkspaceAppBarScope } from "../../../components/ui/WorkspaceAppBar.android";
import { usePaneRole } from "../../../components/ui/Pane";
import { AndroidWorkspaceSidebar } from "./AndroidWorkspaceSidebar.android";
import {
  isWorkspacePageTab,
  workspaceUsesColumns,
  type WorkspaceTab,
} from "./workspace-tabs-state";
import { useSelectWorkspaceTab } from "./useSelectWorkspaceTab";
import { useHardwareBack } from "../../../lib/backHandler";

const TABS: readonly WorkspaceTab[] = NAVIGATION_TAB_ORDER;

export function WorkspaceRootScreen() {
  return usePaneRole() === "sidebar" ? <AndroidWorkspaceSidebar /> : <WorkspaceRoot />;
}

function WorkspaceRoot() {
  const gt = useGT();
  const navigation = useNavigation();
  const { state: catalogState } = useWorkspaceState();
  const floatingTabsEnabled = useAndroidFloatingTabs();
  const { layout, startNewTask, workspacePageWidth } = useAdaptiveWorkspaceLayout();
  const controls = useWorkspaceTabControls()!;
  const tab = useWorkspaceTabsSelector((state) => state.selectedTab)!;
  const conversationOpen = useWorkspaceTabsSelector((state) => state.whatsAppConversationOpen);
  const searchResting = useWorkspaceTabsSelector(
    (state) => state.tabs[state.selectedTab].searchMode === "resting",
  );
  const enabled = useEnabledNavigationTabs();
  const insets = useSafeAreaInsets();
  const { fabClearance, fabSize, scale } = useAndroidControlSizing();
  const conversationShown = tab === "whatsapp" && conversationOpen === true;
  const tabsShown = !layout.usesSplitView && !conversationShown;
  // A Material bar lies over the lists and beside the pages; the floating tabs lie over both.
  const barHeight = tabsShown && !floatingTabsEnabled ? workspaceTabsHeight(scale) : 0;
  const pageInsets = useMemo(
    () => (layout.usesSplitView || floatingTabsEnabled ? insets : { ...insets, bottom: 0 }),
    [layout.usesSplitView, floatingTabsEnabled, insets],
  );
  const listInsets = useMemo(
    () => (barHeight === 0 ? insets : { ...insets, bottom: insets.bottom + barHeight }),
    [barHeight, insets],
  );
  // Keep context references stable across tab switches so hidden panes do not re-render.
  const pageContext = useMemo(() => {
    const bottomClearance = layout.usesSplitView
      ? controls.bottomClearance
      : floatingTabsEnabled
        ? insets.bottom + FLOATING_TABS.bottom + FLOATING_TABS.edge + fabSize
        : fabClearance + 16;
    return { ...controls, bottomClearance };
  }, [controls, layout.usesSplitView, floatingTabsEnabled, insets.bottom, fabClearance, fabSize]);
  const listContext = useMemo(
    () =>
      barHeight === 0
        ? pageContext
        : {
            ...pageContext,
            bottomClearance: pageContext.bottomClearance + barHeight + insets.bottom,
          },
    [pageContext, barHeight, insets.bottom],
  );
  const selectTab = useSelectWorkspaceTab();
  // Tabs are panes of Home, not routes, so Back has nothing to pop and would leave the app.
  // An open search keeps Back for itself.
  useHardwareBack(
    tab !== "threads" &&
      !(tab === "whatsapp" && conversationOpen) &&
      enabled.includes("threads") &&
      searchResting === true,
    () => {
      selectTab("threads");
      return true;
    },
  );

  const renderPane = (tab: WorkspaceTab) =>
    tab === "threads" ? (
      <HomeRouteScreen />
    ) : tab === "notifications" ? (
      layout.usesSplitView ? (
        <WorkspaceListEmptyDetail
          hasConnections={catalogState.hasConnections}
          onAddConnection={() => openSettings(navigation, "SettingsEnvironmentNew")}
          onStartNewTask={startNewTask}
        />
      ) : (
        <QuickDictationFeedScreen />
      )
    ) : isWorkspacePageTab(tab) ? (
      <WorkspacePageFrame width={tab === "whatsapp" ? null : (workspacePageWidth ?? null)}>
        <WorkspaceExtraTab tab={tab} />
      </WorkspacePageFrame>
    ) : layout.usesSplitView ? (
      <>
        <NativeStackScreenOptions options={{ headerShown: false }} />
        <AppBar
          embedded
          title={
            tab === "issues"
              ? gt({ context: "screen title, list of issues" })`Issues`
              : gt`Pull requests`
          }
        />
        <WorkspaceEmptyDetail tab={tab} />
      </>
    ) : tab === "issues" ? (
      <IssuesScreen
        renderFrame={(filters, list) => (
          <>
            <ListSearchToolbar tab="issues" filters={filters} />
            <ScreenContent>{list}</ScreenContent>
          </>
        )}
      />
    ) : (
      <PullRequestsScreen
        renderFrame={(filters, list) => (
          <>
            <ListSearchToolbar tab="pullRequests" filters={filters} />
            <ScreenContent>{list}</ScreenContent>
          </>
        )}
      />
    );

  const renderTab = (tab: WorkspaceTab) => {
    // The notification feed is not wired to the bars either, so it keeps clear of them like a page.
    const page = isWorkspacePageTab(tab) || tab === "notifications";
    const pane = (
      <SafeAreaInsetsContext value={page ? pageInsets : listInsets}>
        <WorkspaceTabsContext value={page ? pageContext : listContext}>
          <AndroidHomeFabLayout
            disabled={layout.usesSplitView || (tab === "whatsapp" && conversationOpen)}
            reserveSafeAreaBottom={!workspaceUsesColumns(tab)}
            onStartNewTask={startNewTask}
          >
            {tab === "whatsapp" && conversationOpen ? (
              <SafeAreaInsetsContext value={insets}>{renderPane(tab)}</SafeAreaInsetsContext>
            ) : (
              renderPane(tab)
            )}
          </AndroidHomeFabLayout>
        </WorkspaceTabsContext>
      </SafeAreaInsetsContext>
    );
    // The lists run under the bars and move them with the finger. A page keeps beside them.
    return page ? <ClearOfBars>{pane}</ClearOfBars> : <FixedChrome>{pane}</FixedChrome>;
  };

  return (
    <WorkspaceTabsContext value={pageContext}>
      <View className={layout.usesSplitView ? "flex-1 bg-screen" : "flex-1 bg-header"}>
        {!layout.usesSplitView || tab === "whatsapp" ? (
          <NativeStackScreenOptions options={{ headerShown: false }} />
        ) : null}
        <WorkspaceAppBarScope
          enabled={enabled.length > 0 && !layout.usesSplitView && tab !== "whatsapp"}
          renderFrame={(bar, panes) => (
            <ScrollLinkedChrome
              header={bar}
              resetKey={tab}
              bottomBarHeight={barHeight || fabSize + FLOATING_TABS.bottom}
              bottomBarFloats={floatingTabsEnabled}
              bottomBar={
                !tabsShown ? undefined : floatingTabsEnabled ? (
                  <FloatingWorkspaceTabs linked fillWidth onNewThread={startNewTask} />
                ) : (
                  <AndroidWorkspaceNavigation linked onNewThread={startNewTask} />
                )
              }
            >
              {panes}
            </ScrollLinkedChrome>
          )}
        >
          {enabled.length === 0 ? (
            <ClearOfBars>
              <SafeAreaInsetsContext value={pageInsets}>
                {layout.usesSplitView ? <View className="flex-1 bg-screen" /> : <WorkspaceNoTabs />}
              </SafeAreaInsetsContext>
            </ClearOfBars>
          ) : (
            <WorkspaceTabPanes tabs={TABS} selected={tab} renderTab={renderTab} />
          )}
        </WorkspaceAppBarScope>
      </View>
    </WorkspaceTabsContext>
  );
}

// Hidden, the page sits in the narrower pane beside the list; laying it out at the width it opens
// at keeps measured bars and breakpoints from catching up a frame after it appears.
function WorkspacePageFrame(props: {
  readonly width: number | null;
  readonly children: ReactNode;
}) {
  if (props.width === null) return props.children;
  return (
    <WorkspaceSettledContentWidthContext value={props.width}>
      <View style={{ flex: 1, width: props.width }}>{props.children}</View>
    </WorkspaceSettledContentWidthContext>
  );
}

import {
  WORKSPACE_DOCK_TABS,
  enabledNavigationTabs,
} from "../layout/workspace/navigation-tab-order";
import {
  NAVIGATION_TAB_ICONS,
  WORKSPACE_TAB_LABELS,
  useNavigationTabOrder,
  useHiddenNavigationTabs,
} from "../layout/workspace/navigation-tabs";
import { currentWorkspaceSelections } from "../layout/workspace/workspace-selection-store";
import { rememberedSettingsPage } from "../layout/workspace/workspace-tab-navigation";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import {
  buildWorkspaceAppMenuActions,
  isWorkspaceAppId,
  isWorkspaceRouteApp,
  workspaceAppRoute,
} from "../layout/workspace/workspace-apps-menu";
import { nativeCamera } from "../camera/nativeCamera";
import { openStudio } from "../studio/openStudio";
import {
  useWorkspaceTabControls,
  useWorkspaceTabsSelector,
} from "../layout/workspace/WorkspaceTabsContext";
import { Menu } from "../../components/ui/Menu";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { EmptyState } from "../../components/ui/EmptyState";
import { useAuth, useUser } from "@clerk/expo";
import { useAtomValue } from "@effect/atom-react";
import { useFocusEffect, useNavigation, useNavigationState } from "@react-navigation/native";
import { use, useCallback, useState, useSyncExternalStore, type ComponentProps } from "react";
import { Platform, View } from "react-native";
import {
  getAndroidBridgeConnectedCount,
  subscribeAndroidBridgeState,
} from "../../connection/android-bridge";
import {
  getAndroidMailboxStatus,
  isAndroidControlAvailable,
  isAndroidUpdateMailboxAvailable,
  openAndroidControlScreen,
} from "../../lib/native/android-control";
import { useNativeColumnLayoutMetrics } from "../../native/native-layout-metrics";
import { deriveProjectGroupLabel } from "@t3tools/client-runtime/state/project-grouping";
import { hasToolsSettings } from "@t3tools/client-runtime/tools-settings";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { useProjectsPaneBesideList } from "../layout/adaptive-workspace-context";
import { mcpFailuresByEnvironmentAtom } from "../../state/presentation";
import { useSavedRemoteConnections } from "../../state/use-remote-environment-registry";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsSection, SettingsSidebarContext } from "./components/SettingsSection";
import { SettingsScreen } from "./components/SettingsScreen";
import type { SettingsPageTarget } from "./components/settings-page-targets";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import { filterSettingsSections, type SettingsSearchRow } from "./settings-search";
import { usePaneRole } from "../../components/ui/Pane";
import { msg, useGT, useMessages } from "gt-react-native";
import { openAccount } from "../layout/account-presentation";

export function SettingsRouteScreen() {
  const list = useSettingsListPlacement();
  return <SettingsListScreen sidebar={list.sidebar} selected={list.selected} />;
}

/** The Settings list inside a workspace shell that draws its bar, title and search itself. */
export function WorkspaceSettingsList() {
  const list = useSettingsListPlacement();
  return (
    <SettingsSidebarContext value={list.sidebar ? { selected: list.selected } : null}>
      <View className="flex-1 bg-screen">
        <SettingsListContent />
      </View>
    </SettingsSidebarContext>
  );
}

function useSettingsListPlacement() {
  const sidebar = usePaneRole() === "sidebar";
  // The page open beside the list: the route right above the Settings tab's route. While
  // another tab is open this list stays mounted, hidden, and must keep showing the page Settings
  // reopens on; otherwise returning shows it unselected for a frame before the page arrives.
  const selected = useNavigationState((state) => {
    const list = state.routes.findIndex((route) => route.name === "Settings");
    return list < 0
      ? rememberedSettingsPage(currentWorkspaceSelections())
      : (state.routes[list + 1]?.name ?? null);
  });
  return { sidebar, selected };
}

function SettingsListContent() {
  return hasCloudPublicConfig() ? <ConfiguredSettingsRouteScreen /> : <LocalSettingsRouteScreen />;
}

export function SettingsListScreen(props: {
  readonly sidebar: boolean;
  readonly selected: string | null;
}) {
  const gt = useGT();
  const workspace = useWorkspaceTabControls();
  const settingsQuery = useWorkspaceTabsSelector((state) => state.tabs.settings.query);
  const environmentMenu = useSettingsEnvironmentMenu();
  return (
    <SettingsSidebarContext value={props.sidebar ? { selected: props.selected } : null}>
      <View className="flex-1 bg-screen">
        <SettingsScreen
          title={gt`Settings`}
          workspaceRoot={props.sidebar}
          menus={[environmentMenu]}
          search={
            workspace
              ? {
                  value: settingsQuery ?? "",
                  onChangeText: (query) =>
                    workspace.dispatch({ type: "query", tab: "settings", query }),
                  placeholder: gt`Search settings`,
                }
              : undefined
          }
        >
          <SettingsListContent />
        </SettingsScreen>
      </View>
    </SettingsSidebarContext>
  );
}

type SettingsListRow = ComponentProps<typeof SettingsRow> & SettingsSearchRow;

interface SettingsListSection {
  readonly title?: string;
  readonly rows: readonly SettingsListRow[];
}

function ConfiguredSettingsRouteScreen() {
  const gt = useGT();
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  const { user } = useUser();
  const { savedConnectionsById } = useSavedRemoteConnections();
  const accountLabel = !isLoaded
    ? gt`Checking`
    : !isSignedIn
      ? gt`Sign in`
      : (user?.primaryEmailAddress?.emailAddress ?? gt`Signed in`);

  return (
    <SettingsList
      connections={[
        {
          id: "account",
          icon: "person.crop.circle",
          label: gt`T3 Account`,
          value: accountLabel,
          disabled: !isLoaded,
          onPress: openAccount,
        },
        environmentsRow(gt`Environments`, Object.keys(savedConnectionsById).length),
        {
          id: "SettingsNotifications",
          icon: "bell.badge",
          label: gt`Notifications`,
          target: "SettingsNotifications",
        },
      ]}
    />
  );
}

function LocalSettingsRouteScreen() {
  const gt = useGT();
  const { savedConnectionsById } = useSavedRemoteConnections();
  return (
    <SettingsList
      connections={[environmentsRow(gt`Environments`, Object.keys(savedConnectionsById).length)]}
    />
  );
}

function environmentsRow(label: string, count: number): SettingsListRow {
  return {
    id: "SettingsEnvironments",
    icon: "desktopcomputer",
    label,
    value: `${count}`,
    valuePosition: "trailing",
    target: "SettingsEnvironments",
  };
}

function SettingsList(props: { readonly connections: readonly SettingsListRow[] }) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const selectTab = useSelectWorkspaceTab();
  const projectsBesideList = useProjectsPaneBesideList();
  // UIKit's scroll-edge material takes the scroll view's own color; like the chat list, match
  // the sidebar's surface so the bar doesn't darken over content at rest.
  // Grouped cards only lift off the screen surface; the drawer is as dark as they are.
  const listSurface = use(SettingsSidebarContext) ? "bg-drawer" : "bg-screen";
  const insets = useSafeAreaInsets();
  // UIKit insets the scroll view by its column's safe area, which this context can report as 0.
  const bottomSafeArea = useNativeColumnLayoutMetrics()?.safeArea.bottom ?? insets.bottom;
  const workspace = useWorkspaceTabControls();
  const selectedTab = useWorkspaceTabsSelector((state) => state.selectedTab) ?? "threads";
  const query = useWorkspaceTabsSelector((state) => state.tabs.settings.query) ?? "";
  const overflowRows = useOverflowRows();
  const indexSections = useSettingsIndexSections();
  const androidIntegrationRow = useAndroidIntegrationRow();
  const connectionRows = androidIntegrationRow
    ? [...props.connections, androidIntegrationRow]
    : props.connections;
  const sections = filterSettingsSections(
    [{ rows: overflowRows }, { title: gt`Connections`, rows: connectionRows }, ...indexSections],
    query,
    m,
  );
  const appsMenuActions = buildWorkspaceAppMenuActions({
    labels: {
      projects: Platform.OS === "android" || projectsBesideList ? undefined : gt`Projects`,
      beads: gt`Beads`,
      usage: Platform.OS === "android" ? undefined : gt`Usage limits`,
      // desktop-only: the native camera module is Android-only; iOS has no T3Camera build yet.
      camera: Platform.OS === "android" && nativeCamera ? gt`Camera` : undefined,
      sound: gt`Studio`,
      webapps: Platform.OS === "android" && isAndroidControlAvailable() ? gt`Web apps` : undefined,
    },
    selectedTab,
    settingsOpen: true,
    nativeIosMenu: Platform.OS === "ios",
  });

  return (
    <View collapsable={false} className="flex-1">
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        className={`flex-1 ${listSurface}`}
        contentContainerClassName="gap-4 px-5 pt-4"
        contentContainerStyle={{
          // The workspace's clearance keeps the last row above its search field and keyboard.
          paddingBottom:
            Platform.OS === "ios"
              ? Math.max(Math.max(bottomSafeArea, 18) + 18, workspace?.bottomClearance ?? 0) -
                bottomSafeArea
              : Math.max(Math.max(insets.bottom, 18) + 18, workspace?.bottomClearance ?? 0),
        }}
      >
        {sections.length ? (
          sections.map((section, index) => (
            <SettingsSection key={section.title ?? `untitled-${index}`} title={section.title}>
              {section.rows.map(({ id, ...row }) =>
                id === "apps" ? (
                  <Menu
                    key={id}
                    actions={appsMenuActions}
                    onPressAction={({ nativeEvent }) => {
                      if (!isWorkspaceAppId(nativeEvent.event)) return;
                      if (nativeEvent.event === "sound") {
                        openStudio();
                      } else if (nativeEvent.event === "webapps") {
                        openAndroidControlScreen("webapps");
                      } else if (isWorkspaceRouteApp(nativeEvent.event)) {
                        navigation.navigate(workspaceAppRoute(nativeEvent.event));
                      } else {
                        selectTab(nativeEvent.event);
                      }
                    }}
                  >
                    <SettingsRow {...row} />
                  </Menu>
                ) : (
                  <SettingsRow key={id} {...row} />
                ),
              )}
            </SettingsSection>
          ))
        ) : (
          <EmptyState
            variant="plain"
            title={gt`No results`}
            detail={gt`No settings match “${{ query: query.trim() }}”.`}
          />
        )}
      </ScrollView>
    </View>
  );
}

function useSettingsIndexSections(): SettingsListSection[] {
  const gt = useGT();
  const { availableTargets, selectedTargets, projectGroups, selectedProjectKey } =
    useSettingsEnvironmentFilter();
  const mcpFailures = useAtomValue(mcpFailuresByEnvironmentAtom);
  const noServerTargets = selectedTargets.length === 0;
  const hasStallWatchdog = selectedTargets.some(
    (target) => target.serverConfig.environment.capabilities.stallWatchdog === true,
  );
  const selectedProject = projectGroups.find((group) => group.key === selectedProjectKey);
  const scopedProjectMembers =
    selectedProject?.members
      .map((member) => member.project)
      .filter((project) =>
        selectedTargets.some((target) => target.environmentId === project.environmentId),
      ) ?? [];
  const projectLabel =
    selectedProject && scopedProjectMembers.length > 0
      ? deriveProjectGroupLabel({
          groupKey: selectedProject.key,
          representative: scopedProjectMembers[0]!,
          members: scopedProjectMembers,
        })
      : (selectedProject?.label ?? gt`Unavailable project`);
  const page = (
    target: SettingsPageTarget,
    icon: SettingsListRow["icon"],
    label: string,
    extra?: Pick<SettingsListRow, "disabled" | "value">,
  ): SettingsListRow => ({ id: target, icon, label, target, ...extra });
  const serverPage = (target: SettingsPageTarget, icon: SettingsListRow["icon"], label: string) =>
    page(target, icon, label, { disabled: noServerTargets });
  // The same pages and groups as Settings on web, minus what mobile has no setting for.
  return [
    {
      rows: [
        page("SettingsOrganization", "gearshape", gt`General`),
        page("SettingsAppearance", "paintbrush", gt`Appearance`),
        page("SettingsThreadRows", "text.alignleft", gt`Thread rows`),
        page("SettingsFollowUp", "bubble.left.and.bubble.right", gt`Chat`),
        page("SettingsNavigation", "line.3.horizontal", gt`Navigation tabs`),
        page("SettingsKeyboard", "keyboard", gt`Keyboard`),
        page("SettingsVoice", "mic", gt`Dictation`),
      ],
    },
    {
      title: gt`Agents`,
      rows: [
        serverPage("SettingsProviderAccounts", "person.crop.circle", gt`Providers`),
        serverPage("SettingsThreads", "text.bubble", gt`Threads`),
        page("SettingsScheduledTasks", "clock", gt`Scheduled tasks`),
        // As on web, only once an environment has MCP servers, one that failed, or the gateway on.
        ...(selectedTargets.some(
          (target) =>
            hasToolsSettings(target.serverConfig.settings) ||
            mcpFailures.some((entry) => entry.environmentId === target.environmentId),
        )
          ? [serverPage("SettingsTools", "wrench.and.screwdriver", gt`Tools`)]
          : []),
      ],
    },
    {
      title: gt`T3+`,
      rows: [
        serverPage("SettingsApiKeys", "key", gt`API keys`),
        serverPage("SettingsDecisionEngine", "slider.horizontal.3", gt`Decision Engine`),
        // The user's own rules, so the page ignores the selected environments.
        page("SettingsMagicComposer", "bolt.circle", gt`Magic Composer`, {
          disabled: availableTargets.length === 0,
        }),
        serverPage("SettingsBeads", "circle.inset.filled", gt`Beads`),
        serverPage("SettingsMemory", "brain", gt`Memory`),
        ...(hasStallWatchdog
          ? [serverPage("SettingsStallWatchdog", "stethoscope", gt`Stall watchdog`)]
          : []),
        serverPage("SettingsHooks", "link", gt`Hooks`),
        serverPage("SettingsMcpServers", "wrench.and.screwdriver", gt`MCP servers`),
        serverPage("SettingsSkills", "wand.and.stars", gt`Skills`),
        serverPage("SettingsGeminiLive", "phone", gt`Live voice`),
        serverPage("SettingsOpenWa", "bubble.left", "OpenWA"),
      ],
    },
    {
      title: gt`Code`,
      rows: [
        page(
          "SettingsProjectOverview",
          "folder",
          gt`Projects`,
          selectedProjectKey !== null ? { value: projectLabel } : undefined,
        ),
        serverPage(
          "SettingsEnvironmentSourceControl",
          "arrow.triangle.branch",
          gt`Source control & issues`,
        ),
        serverPage("SettingsWorktrees", "square.on.square", gt`Worktrees`),
      ],
    },
    {
      rows: [
        {
          ...serverPage("SettingsEnvironmentMaintenance", "arrow.clockwise", gt`Maintenance`),
          terms:
            selectedProjectKey === null &&
            selectedTargets.some(
              (target) => target.serverConfig.environment.capabilities.agentFeedback,
            )
              ? [msg({ context: "settings search keyword" })`agent feedback`]
              : [],
        },
        page("SettingsLabs", "flask", gt`Labs`),
        page("SettingsAbout", "info.circle", gt`About`),
        page("SettingsArchive", "archivebox", gt`Archive`),
      ],
    },
  ];
}

function useAndroidIntegrationRow(): SettingsListRow | null {
  const gt = useGT();
  const available = isAndroidControlAvailable();
  const [mailboxStatus, setMailboxStatus] =
    useState<Awaited<ReturnType<typeof getAndroidMailboxStatus>>>(null);
  const bridgeConnectedCount = useSyncExternalStore(
    subscribeAndroidBridgeState,
    getAndroidBridgeConnectedCount,
    () => 0,
  );

  const refreshStatus = useCallback(() => {
    if (!available) return;
    let active = true;
    void (async () => {
      if (isAndroidUpdateMailboxAvailable()) {
        const mailbox = await getAndroidMailboxStatus().catch(() => null);
        if (active) setMailboxStatus(mailbox);
      }
    })();
    return () => {
      active = false;
    };
  }, [available]);
  useFocusEffect(refreshStatus);

  const bridgeSubtitle =
    bridgeConnectedCount === 0
      ? gt`Waiting for T3 Connect`
      : bridgeConnectedCount === 1
        ? gt`1 environment live`
        : gt`${{ count: bridgeConnectedCount }} environments live`;

  const updateSubtitle =
    mailboxStatus?.stagedApks && mailboxStatus.stagedApks.length > 0 ? gt`Update ready` : undefined;

  if (!available) return null;

  return {
    id: "SettingsAndroid",
    icon: "iphone",
    label: gt`Android integration`,
    value: [bridgeSubtitle, updateSubtitle].filter(Boolean).join(" · "),
    target: "SettingsAndroid",
  };
}

const DOCK_AND_APPS_TABS: ReadonlySet<string> = new Set([
  ...WORKSPACE_DOCK_TABS,
  "whatsapp",
  "beads",
  "usage",
]);

function useOverflowRows(): SettingsListRow[] {
  const m = useMessages();
  const order = useNavigationTabOrder();
  const hidden = useHiddenNavigationTabs();
  const tabs = enabledNavigationTabs(order, hidden).filter((tab) => !DOCK_AND_APPS_TABS.has(tab));
  const selectTab = useSelectWorkspaceTab();
  return tabs.map((tab) => ({
    id: tab,
    icon: NAVIGATION_TAB_ICONS[tab],
    label: m(WORKSPACE_TAB_LABELS[tab]),
    onPress: () => selectTab(tab),
  }));
}

import { AssistantButton } from "../../voice-input/AssistantButton";
import { WORKSPACE_DOCK_TABS, selectedWorkspaceDockTab } from "./navigation-tab-order";
import { requireNativeView } from "expo";
import { useNavigation } from "@react-navigation/native";
import { useMessages } from "gt-react-native";
import { useRef } from "react";
import {
  I18nManager,
  View,
  useWindowDimensions,
  type NativeSyntheticEvent,
  type ViewInstance,
  type ViewProps,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useControlTheme } from "../../../components/ui/useControlTheme";
import { nativeSidebarColumnWidth } from "../../../lib/layout";
import { useDeviceType } from "../../../native/native-layout-metrics";
import { WORKSPACE_TAB_LABELS } from "./navigation-tabs";
import { useWorkspaceTabs } from "./WorkspaceTabsContext";
import { useSelectWorkspaceTab } from "./useSelectWorkspaceTab";
import { useFloatingWorkspaceTabs, useSidebarWorkspaceTabs } from "./useSystemWorkspaceTabBar";
import { useWorkspaceCompose } from "./useWorkspaceCompose";
import { useChromeHidden } from "../ScrollChrome";
import { openStudio } from "../../studio/openStudio";
import { useQuickDictationUnreadCount } from "../../notifications/useQuickDictationFeed";
import { useAdaptiveWorkspaceLayout } from "../adaptive-workspace-context";
import { WorkspaceAppsMenu } from "./WorkspaceAppsMenu";
import { useWorkspaceAppsMenuAnchor } from "./useWorkspaceAppsMenuAnchor";
import {
  deriveWorkspaceTabAnchorRect,
  isWorkspaceRouteApp,
  workspaceAppRoute,
  type WorkspaceAppId,
} from "./workspace-apps-menu";

const IOS_TAB_BAR_HEIGHT = 49;

const NativeSidebarTabBar = requireNativeView<
  ViewProps & {
    tabs: readonly string[];
    selectedTab: string;
    tabLabels: Readonly<Record<string, string>>;
    badgeCounts?: Readonly<Record<string, number>>;
    selectedColor: string;
    appearance: string;
    showsCompose: boolean;
    composeLabel: string;
    composeHint: string;
    compact?: boolean;
    onSelectionChange: (event: NativeSyntheticEvent<{ tab: string }>) => void;
    onCompose: () => void;
    onComposeLongPress: () => void;
  }
>("T3NativeControls", "SidebarTabBar");

/**
 * The workspace tab bar wherever it's drawn. A sidebar column hosts it so it slides with the
 * column. A page uses that same width, or the whole window when the split is collapsed.
 */
export function WorkspaceTabDock(props: { readonly placement: "column" | "window" }) {
  const workspace = useWorkspaceTabs()!;
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { layout } = useAdaptiveWorkspaceLayout();
  const deviceType = useDeviceType();
  const { width: windowWidth } = useWindowDimensions();
  const tabs = WORKSPACE_DOCK_TABS;
  const selectTab = useSelectWorkspaceTab();
  const m = useMessages();
  const tabLabels = Object.fromEntries(tabs.map((tab) => [tab, m(WORKSPACE_TAB_LABELS[tab])]));
  const notificationsUnread = useQuickDictationUnreadCount();
  const { colors, colorScheme } = useControlTheme();
  const compose = useWorkspaceCompose();
  const barHostRef = useRef<ViewInstance>(null);
  // Floating tabs carry compose beside them, and keep its room when it's gone so the tabs hold still.
  const compact = useFloatingWorkspaceTabs();
  // A split view keeps compose in its sidebar, beside the tabs, and never in the detail column.
  const sidebarPicker = useSidebarWorkspaceTabs() === "picker";
  const sidebarCompose = sidebarPicker || (deviceType === "pad" && layout.usesSplitView);
  const onCompose = compact || sidebarCompose ? compose?.onPress : undefined;
  const width =
    props.placement === "column"
      ? undefined
      : layout.usesSplitView
        ? nativeSidebarColumnWidth(layout)
        : windowWidth;
  const appsMenu = useWorkspaceAppsMenuAnchor(
    `${props.placement}:${width ?? "auto"}:${compact}:${onCompose !== undefined}`,
  );
  const resolvedSelectedTab = selectedWorkspaceDockTab(
    workspace.state.selectedTab,
    workspace.settingsOpen,
  );
  const handleSelectApp = (app: WorkspaceAppId) => {
    if (isWorkspaceRouteApp(app)) {
      navigation.navigate(workspaceAppRoute(app));
      return;
    }
    if (app === "sound") openStudio();
    // Web apps is Android-only (backed by T3Code+'s native WebAppsActivity).
    else if (app !== "webapps") selectTab(app);
  };
  const openAppsMenu = () => {
    if (appsMenu.anchor !== null) {
      appsMenu.close();
      return;
    }
    barHostRef.current?.measureInWindow((x, y, hostWidth, hostHeight) => {
      if (hostWidth <= 0 || hostHeight <= 0) return;
      const trailingCompose = onCompose !== undefined ? (compact ? 64 : 74) : 0;
      const barWidth = Math.max(0, hostWidth - trailingCompose);
      const barX = I18nManager.isRTL ? x + trailingCompose : x;
      const barY = Math.max(0, y + hostHeight - insets.bottom - IOS_TAB_BAR_HEIGHT);
      appsMenu.open(
        deriveWorkspaceTabAnchorRect({
          frame: { x: barX, y: barY, width: barWidth, height: IOS_TAB_BAR_HEIGHT },
          mode: "bar",
          tabs,
          tab: "apps",
          isRTL: I18nManager.isRTL,
        }),
        "bar",
      );
    });
  };
  // UIKit loses accessible names when updating nil-titled items in place.
  const tabBarKey = tabs.map((tab) => `${tab}=${tabLabels[tab]}`).join(":");
  if (useChromeHidden()) return null;
  return (
    <View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        left: 0,
        bottom: 0,
        height: Math.max(128, insets.bottom + IOS_TAB_BAR_HEIGHT + 60),
        ...(width === undefined ? { right: 0 } : { width }),
      }}
    >
      <View
        ref={barHostRef}
        collapsable={false}
        pointerEvents="box-none"
        style={{
          position: "absolute",
          bottom: 0,
          left: compact ? 8 : 0,
          maxWidth: layout.variant === "medium" && !sidebarCompose ? 280 : undefined,
          right: compact ? 12 + (onCompose ? 0 : 64) : sidebarCompose && !onCompose ? 74 : 0,
          height: 128,
        }}
      >
        <NativeSidebarTabBar
          key={tabBarKey}
          tabs={tabs}
          selectedTab={appsMenu.anchor !== null ? "apps" : resolvedSelectedTab}
          tabLabels={tabLabels}
          badgeCounts={notificationsUnread > 0 ? { notifications: notificationsUnread } : {}}
          selectedColor={colors["--color-primary"]}
          appearance={colorScheme}
          showsCompose={onCompose !== undefined}
          composeLabel={compose?.label ?? ""}
          composeHint={compose?.hint ?? ""}
          compact={compact}
          onCompose={() => {
            if (appsMenu.anchor !== null) appsMenu.close();
            onCompose?.();
          }}
          onComposeLongPress={() => {
            if (appsMenu.anchor !== null) appsMenu.close();
            compose?.onLongPress();
          }}
          onSelectionChange={({ nativeEvent }) => {
            const tab = tabs.find((candidate) => candidate === nativeEvent.tab);
            if (tab === "apps") {
              openAppsMenu();
              return;
            }
            if (appsMenu.anchor !== null) appsMenu.close();
            if (tab) selectTab(tab);
          }}
          // Keep the host stable while UIKit updates the bars' intrinsic size and safe area together.
          style={{ flex: 1 }}
        />
      </View>
      {onCompose ? (
        <AssistantButton
          size={44}
          style={{ right: 18, bottom: insets.bottom + IOS_TAB_BAR_HEIGHT + 8 }}
        />
      ) : null}
      <WorkspaceAppsMenu
        anchor={appsMenu.anchor}
        selectedTab={workspace.state.selectedTab}
        settingsOpen={workspace.settingsOpen}
        onSelect={handleSelectApp}
        onClose={appsMenu.close}
      />
    </View>
  );
}

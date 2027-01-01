import { useChromeHidden } from "../ScrollChrome";
import {
  NAVIGATION_TAB_LABELS,
  WORKSPACE_DOCK_TABS,
  selectedWorkspaceDockTab,
} from "./navigation-tab-order";
import { requireNativeView } from "expo";
import { msg, useGT, useMessages } from "gt-react-native";
import { CommonActions, useNavigation } from "@react-navigation/native";
import { use, useRef } from "react";
import {
  I18nManager,
  Keyboard,
  processColor,
  useWindowDimensions,
  View,
  type NativeSyntheticEvent,
  type ViewInstance,
  type ViewProps,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useAndroidControlSizing } from "../../../components/ui/useAndroidControlSizing";
import { useToolbarLayout } from "../../../components/ui/useToolbarLayout";
import { openAndroidControlScreen } from "../../../lib/native/android-control";
import { WindowNavigationContext } from "../../../lib/rootNavigation";
import { useWorkspaceConnectionState } from "../../../state/workspace";
import { androidWorkspaceNavigationColors } from "./android-workspace-navigation-colors";
import {
  androidWorkspaceTabNavigationState,
  type AndroidWorkspaceNavigationTab,
} from "./android-workspace-tabs";
import { useAppearancePreferences } from "../../settings/appearance/AppearancePreferencesProvider";
import { useSoftKeyboardShowing } from "../../keyboard/useSoftKeyboardShowing";
import { openStudio } from "../../studio/openStudio";
import { useQuickDictationUnreadCount } from "../../notifications/useQuickDictationFeed";
import { useStartQuickDictation } from "../../voice-input/useQuickDictation";
import { useAdaptiveWorkspaceLayout } from "../adaptive-workspace-context";
import { useAndroidWorkspaceRoot } from "./AndroidWorkspaceTabsProvider";
import { useStudioSidebar } from "./studio-sidebar";
import { useWorkspaceTabs } from "./WorkspaceTabsContext";
import {
  FLOATING_TABS,
  floatingTabsBarWidth,
  floatingTabsMetrics,
} from "./floating-workspace-tabs";
import { WorkspaceAppsMenu } from "./WorkspaceAppsMenu";
import { useWorkspaceAppsMenuAnchor } from "./useWorkspaceAppsMenuAnchor";
import {
  deriveWorkspaceTabAnchorRect,
  isWorkspaceRouteApp,
  workspaceAppRoute,
  type WorkspaceAppId,
} from "./workspace-apps-menu";

// Matches RAIL_WIDTH in the native rail.
export const ANDROID_WORKSPACE_RAIL_WIDTH = 72;

/** Material's navigation bar, and its short form for under a composer. */
export function workspaceTabsHeight(scale: number, short = false) {
  return (short ? 64 : 80) * Math.max(1, scale);
}

interface NativeNavigationProps extends ViewProps {
  readonly rail: boolean;
  readonly floating: boolean;
  readonly tabs: readonly string[];
  readonly tabTitles: Readonly<Record<string, string>>;
  readonly badgeCounts: Readonly<Record<string, number>>;
  readonly expandedTabTitles: Readonly<Record<string, string>>;
  readonly newThreadTitle: string;
  readonly selectedTab: AndroidWorkspaceNavigationTab;
  readonly dark: boolean;
  readonly textScale: number;
  readonly newEnabled: boolean;
  readonly safeAreaTop: number;
  readonly safeAreaBottom: number;
  readonly headerHeight: number;
  readonly containerColor: number;
  readonly selectedColor: number;
  readonly indicatorColor: number;
  readonly unselectedColor: number;
  readonly actionColor: number;
  readonly actionContentColor: number;
  readonly onTabSelected: (
    event: NativeSyntheticEvent<{ readonly tab: AndroidWorkspaceNavigationTab }>,
  ) => void;
  readonly onAssistant: () => void;
  readonly assistantTitle: string;
  readonly onAssistantLongPress: () => void;
  readonly onNewThread: () => void;
  readonly onNewThreadLongPress: () => void;
  readonly holdTitle: string;
  readonly onOverlayChange: (event: NativeSyntheticEvent<{ readonly overlay: boolean }>) => void;
}

const TAB_TITLES = {
  ...NAVIGATION_TAB_LABELS,
  threads: msg({ context: "navigation tab, list of chat threads" })`Chats`,
  settings: msg("Settings"),
};

const NativeNavigation = requireNativeView<NativeNavigationProps>("T3WorkspaceNavigation");

function nativeColor(value: string) {
  const color = processColor(value);
  return typeof color === "number" ? color : 0;
}

export function AndroidWorkspaceNavigation(props: {
  readonly onNewThread: () => void;
  readonly onAssistant?: () => void;
  readonly rail?: boolean;
  readonly floating?: boolean;
  readonly short?: boolean;
  /** The screen moves the tabs with its scroll. They wait behind the keyboard instead of unmounting. */
  readonly linked?: boolean;
  readonly fillWidth?: boolean;
  readonly paneWidth?: number;
  readonly onSelect?: () => void;
  /** The rail needs the whole workspace while it widens over the list. */
  readonly onOverlayChange?: (overlay: boolean) => void;
}) {
  const workspace = useWorkspaceTabs()!;
  const studio = useStudioSidebar();
  const gt = useGT();
  const m = useMessages();
  const root = useAndroidWorkspaceRoot();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const toolbar = useToolbarLayout();
  const connectionState = useWorkspaceConnectionState();
  const windowNavigation = use(WindowNavigationContext);
  const keyboardVisible = useSoftKeyboardShowing();
  const chromeHidden = useChromeHidden();
  const hidden = !props.linked && (chromeHidden || keyboardVisible);
  const { layout, dictateNewThread } = useAdaptiveWorkspaceLayout();
  const dictate = useStartQuickDictation();
  const notificationsUnread = useQuickDictationUnreadCount();
  const { themeAppearance, themeVariables: colors } = useAppearancePreferences();
  const { scale, fabSize } = useAndroidControlSizing();
  const window = useWindowDimensions();
  const rail = Boolean(props.rail);
  const floating = !rail && Boolean(props.floating);
  const navRef = useRef<ViewInstance>(null);
  const tabs = WORKSPACE_DOCK_TABS;
  // FloatingWorkspaceTabs starts the bar at the left inset, so a cutout narrows the room.
  const barWidth = floatingTabsBarWidth(props.paneWidth ?? window.width, insets.left);
  const metrics = floatingTabsMetrics(tabs.length, scale, fabSize, barWidth, props.fillWidth);
  const appsMenu = useWorkspaceAppsMenuAnchor(
    `${rail ? "rail" : floating ? "floating" : "bar"}:${barWidth}:${metrics.pill}:${metrics.height}`,
  );
  const { containerColor, indicatorColor, selectedColor, unselectedColor } =
    androidWorkspaceNavigationColors(colors, rail, floating);
  const resolvedSelectedTab = selectedWorkspaceDockTab(
    workspace.state.selectedTab,
    root?.settingsOpen ?? false,
  );
  if (!rail && hidden && appsMenu.anchor !== null) {
    appsMenu.close();
  }
  const selectedTab = appsMenu.anchor !== null ? "apps" : resolvedSelectedTab;
  if (!rail && hidden) return null;

  const selectTab = (tab: AndroidWorkspaceNavigationTab) => {
    Keyboard.dismiss();
    if (tab === "threads" && studio) {
      workspace.dispatch({ type: "select", tab });
      studio.showChat();
      props.onSelect?.();
      return;
    }
    if (tab !== "settings") workspace.dispatch({ type: "select", tab });
    // Reset the root stack even when a nested settings navigator has focus.
    // The provider renders inside the root stack's layout, so the container's root state is
    // that stack's current state.
    const rootState = windowNavigation.getRootState();
    // Between list tabs over Home alone the reset changes nothing, but its new state object
    // still re-renders every screen that reads focus.
    const alreadyHome =
      tab !== "settings" && rootState?.routes.length === 1 && rootState.routes[0]?.name === "Home";
    if (root && rootState && !alreadyHome) {
      navigation.dispatch({
        ...CommonActions.reset(
          androidWorkspaceTabNavigationState(rootState, tab, layout.usesSplitView),
        ),
        target: root.key,
      });
    }
    props.onSelect?.();
  };

  const handleSelectApp = (app: WorkspaceAppId) => {
    if (app === "sound") {
      Keyboard.dismiss();
      openStudio();
      return;
    }
    if (app === "webapps") {
      Keyboard.dismiss();
      openAndroidControlScreen("webapps");
      return;
    }
    if (isWorkspaceRouteApp(app)) {
      const route = workspaceAppRoute(app);
      Keyboard.dismiss();
      if (root) {
        navigation.dispatch({
          ...CommonActions.navigate(route),
          target: root.key,
        });
      } else {
        navigation.navigate(route);
      }
      return;
    }
    selectTab(app);
  };

  const openAppsMenu = () => {
    Keyboard.dismiss();
    if (appsMenu.anchor !== null) {
      appsMenu.close();
      return;
    }
    const mode = rail ? "rail" : floating ? "floating" : "bar";
    navRef.current?.measureInWindow((x, y, width, height) => {
      if (width <= 0 || height <= 0) return;
      appsMenu.open(
        deriveWorkspaceTabAnchorRect({
          frame: { x, y, width, height },
          mode,
          tabs,
          tab: "apps",
          isRTL: I18nManager.isRTL,
          floatingInset: FLOATING_TABS.shadow,
          railWidth: ANDROID_WORKSPACE_RAIL_WIDTH,
          railLayout: {
            safeAreaTop: toolbar.paddingTop,
            safeAreaBottom: insets.bottom,
            headerHeight: toolbar.height,
          },
        }),
        mode,
      );
    });
  };

  return (
    <View
      style={
        // The rail draws its own surface and pads the system bars; while open it spans the
        // workspace, so the rest of it must stay transparent.
        rail
          ? { flex: 1 }
          : floating
            ? undefined
            : { backgroundColor: containerColor, paddingBottom: insets.bottom }
      }
    >
      <View ref={navRef} collapsable={false} style={rail ? { flex: 1 } : undefined}>
        <NativeNavigation
          rail={rail}
          floating={floating}
          tabs={tabs}
          tabTitles={Object.fromEntries(tabs.map((tab) => [tab, m(TAB_TITLES[tab])]))}
          badgeCounts={notificationsUnread > 0 ? { notifications: notificationsUnread } : {}}
          expandedTabTitles={{ pullRequests: gt`Pull requests` }}
          assistantTitle={props.onAssistant ? gt`T3 Assistant` : ""}
          onAssistant={() => {
            Keyboard.dismiss();
            if (appsMenu.anchor !== null) appsMenu.close();
            props.onAssistant?.();
          }}
          onAssistantLongPress={() => {
            Keyboard.dismiss();
            if (appsMenu.anchor !== null) appsMenu.close();
            dictate({ kind: "assistant" });
          }}
          newThreadTitle={gt`New thread`}
          holdTitle={gt`Dictate`}
          selectedTab={selectedTab}
          dark={themeAppearance === "dark"}
          textScale={scale}
          newEnabled={connectionState.hasConnections}
          safeAreaTop={toolbar.paddingTop}
          safeAreaBottom={insets.bottom}
          headerHeight={toolbar.height}
          containerColor={nativeColor(containerColor)}
          selectedColor={nativeColor(selectedColor)}
          indicatorColor={nativeColor(indicatorColor)}
          unselectedColor={nativeColor(unselectedColor)}
          actionColor={nativeColor(colors["--color-primary"])}
          actionContentColor={nativeColor(colors["--color-primary-foreground"])}
          onTabSelected={(event) => {
            const tab = event.nativeEvent.tab;
            if (tab === "apps") {
              openAppsMenu();
              return;
            }
            if (appsMenu.anchor !== null) appsMenu.close();
            selectTab(tab);
          }}
          onNewThread={() => {
            Keyboard.dismiss();
            if (appsMenu.anchor !== null) appsMenu.close();
            props.onNewThread();
          }}
          onNewThreadLongPress={() => {
            Keyboard.dismiss();
            if (appsMenu.anchor !== null) appsMenu.close();
            dictateNewThread();
          }}
          onOverlayChange={(event) => props.onOverlayChange?.(event.nativeEvent.overlay)}
          style={
            rail
              ? { flex: 1 }
              : floating
                ? {
                    width: metrics.pill + 2 * FLOATING_TABS.shadow,
                    height: metrics.height + 2 * FLOATING_TABS.shadow,
                  }
                : { height: workspaceTabsHeight(scale, props.short) }
          }
        />
      </View>
      <WorkspaceAppsMenu
        anchor={appsMenu.anchor}
        selectedTab={workspace.state.selectedTab}
        settingsOpen={root?.settingsOpen ?? false}
        onSelect={handleSelectApp}
        onClose={appsMenu.close}
      />
    </View>
  );
}

export function FloatingWorkspaceTabs(props: {
  readonly fillWidth?: boolean;
  readonly linked?: boolean;
  readonly onNewThread: () => void;
  readonly paneWidth?: number;
  readonly onSelect?: () => void;
}) {
  const insets = useSafeAreaInsets();
  return (
    <View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        left: Math.max(insets.left, FLOATING_TABS.edge) - FLOATING_TABS.shadow,
        right: 0,
        bottom: insets.bottom + FLOATING_TABS.bottom - FLOATING_TABS.shadow,
        alignItems: "flex-start",
      }}
    >
      <AndroidWorkspaceNavigation {...props} floating />
    </View>
  );
}

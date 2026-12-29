import { useMessages } from "gt-react-native";
import { useChromeHidden } from "../ScrollChrome";
import { WORKSPACE_TAB_LABELS, NAVIGATION_TAB_ICONS } from "./navigation-tabs";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { useNavigation } from "@react-navigation/native";
import { I18nManager, useWindowDimensions, View, type NativeSyntheticEvent } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Tabs, type TabSelectedEvent, type TabSelectionRejectedEvent } from "react-native-screens";

import { WorkspaceTabsContext, useWorkspaceTabs } from "./WorkspaceTabsContext";
import { WORKSPACE_DOCK_TABS, type NavigationTab } from "./navigation-tab-order";
import { pinnedWorkspaceTabsAtom, workspaceUsesColumns } from "./workspace-tabs-state";
import {
  NativeWorkspaceTabActivityContext,
  WorkspaceColumnMetricsContext,
  WorkspaceSlotOptionsContext,
} from "../../../native/v5-workspace-context";
import type { NativeLayoutMetrics } from "../../../lib/reserved-regions";
import { useCompactWorkspaceTabs, useSystemWorkspaceTabBar } from "./useSystemWorkspaceTabBar";
import { useControlTheme } from "../../../components/ui/useControlTheme";
import { useDeviceType } from "../../../native/native-layout-metrics";
import { WorkspaceTabDock } from "./WorkspaceTabDock";
import { openStudio } from "../../studio/openStudio";
import { useQuickDictationUnreadCount } from "../../notifications/useQuickDictationFeed";
import { useAdaptiveWorkspaceLayout, useWorkspacePaneState } from "../AdaptiveWorkspaceLayout";
import { useSelectWorkspaceTab } from "./useSelectWorkspaceTab";
import { WorkspaceAppsMenu } from "./WorkspaceAppsMenu";
import { useWorkspaceAppsMenuAnchor } from "./useWorkspaceAppsMenuAnchor";
import {
  deriveWorkspaceTabAnchorRect,
  isWorkspaceRouteApp,
  workspaceAppRoute,
  type WorkspaceAppId,
} from "./workspace-apps-menu";

const IOS_TAB_BAR_HEIGHT = 49;
const NATIVE_DOCK_SLOTS = ["first", "notifications", "settings"] as const;

/** Retain each native controller tree; removing its root can leave RNS's stack empty. */
function RetainedWorkspaceTab(props: {
  readonly slot: string;
  readonly tab: NavigationTab;
  readonly active: boolean;
  /** Render a slot that hasn't been shown yet: its header, and the page it opens with. */
  readonly prewarm: boolean;
  readonly setMountedSlots: Dispatch<SetStateAction<ReadonlySet<string>>>;
  readonly setPrewarmRequests: Dispatch<SetStateAction<ReadonlyMap<string, number>>>;
  readonly children: (workspace: SlotWorkspace, headerOnly: boolean) => ReactNode;
}) {
  const workspace = useWorkspaceTabs()!;
  // Whether this slot is the visible one, read by cleanups after the switch has committed.
  const activeRef = useRef(props.active);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the committed active flag to a ref that header cleanups read after the tab switch commits
  useLayoutEffect(() => {
    activeRef.current = props.active;
  }, [props.active]);
  const isActive = () => activeRef.current;
  // Bound to this slot's tab, so a hidden slot keeps the page it showed while its search state
  // stays live.
  const slotAtom = useMemo(
    () => pinnedWorkspaceTabsAtom(workspace.stateAtom, props.tab),
    [workspace.stateAtom, props.tab],
  );
  const slotWorkspace = {
    ...workspace,
    // The settings slot also shows an overflow tab, which it does without Settings open.
    settingsOpen: props.active ? workspace.settingsOpen : props.slot === "settings",
    state: { ...workspace.state, selectedTab: props.tab },
    stateAtom: slotAtom,
  };
  const [content, setContent] = useState(
    props.active
      ? { source: workspace, workspace: slotWorkspace, children: props.children, headerOnly: false }
      : null,
  );
  const stale = content?.source !== workspace || content?.children !== props.children;
  if (props.active && (content?.headerOnly !== false || stale))
    setContent({
      source: workspace,
      workspace: slotWorkspace,
      children: props.children,
      headerOnly: false,
    });
  // A slot not shown yet follows the workspace, so the page it opens with stays current.
  else if (!props.active && props.prewarm && (content === null || (content.headerOnly && stale)))
    setContent({
      source: workspace,
      workspace: slotWorkspace,
      children: props.children,
      headerOnly: true,
    });
  const activity = {
    active: props.active,
    isActive,
    headerOnly: content?.headerOnly === true,
  };
  const [optionsByRoute, setOptionsByRoute] = useState<ReadonlyMap<string, object>>(new Map());
  // Stable, so writers and the cleanups that depend on them don't re-run on every write.
  const setRouteOptions = (routeKey: string, options: object) =>
    setOptionsByRoute((current) =>
      new Map(current).set(routeKey, { ...current.get(routeKey), ...options }),
    );
  const slotOptions = { byRoute: optionsByRoute, set: setRouteOptions };
  const mounted = content !== null && !content.headerOnly;
  const headerOnly = content?.headerOnly === true;
  const { slot, setMountedSlots, setPrewarmRequests } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports the slot's mount to the host, which uncovers the tab then
  useEffect(() => {
    if (!mounted) return;
    // Each header write commits in the render after it; the slot is ready once a frame passes
    // without one, which is when its native header and content are in place.
    const frame = requestAnimationFrame(() =>
      setMountedSlots((current) => (current.has(slot) ? current : new Set(current).add(slot))),
    );
    return () => cancelAnimationFrame(frame);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- each header write re-arms the frame
  }, [mounted, optionsByRoute, slot, setMountedSlots]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a replacement slot (e.g. a re-enabled fourth tab) must report its own mount
  useEffect(
    () => () =>
      setMountedSlots((current) => {
        if (!current.has(slot)) return current;
        const next = new Set(current);
        next.delete(slot);
        return next;
      }),
    [slot, setMountedSlots],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks UIKit to prewarm a hidden header after each write, since bar items it rebuilds fade in on their own first entry
  useEffect(() => {
    if (!headerOnly || optionsByRoute.size === 0) return;
    const frame = requestAnimationFrame(() =>
      setPrewarmRequests((current) => new Map(current).set(slot, (current.get(slot) ?? 0) + 1)),
    );
    return () => cancelAnimationFrame(frame);
  }, [headerOnly, optionsByRoute, slot, setPrewarmRequests]);
  // Built apart from the providers: a header option write re-renders their readers, not the tab.
  const body = content ? content.children(content.workspace, content.headerOnly) : null;
  return content ? (
    <NativeWorkspaceTabActivityContext value={activity}>
      <WorkspaceSlotOptionsContext value={slotOptions}>
        <WorkspaceTabsContext value={content.workspace}>{body}</WorkspaceTabsContext>
      </WorkspaceSlotOptionsContext>
    </NativeWorkspaceTabActivityContext>
  ) : null;
}

type SlotWorkspace = NonNullable<ReturnType<typeof useWorkspaceTabs>>;

export function WorkspaceNativeTabs(props: {
  /** Renders a slot's tree for its own tab, which can lay out differently from the shown one. */
  readonly children: (workspace: SlotWorkspace, headerOnly: boolean) => ReactNode;
  readonly hidden: boolean;
  /** The sidebar column draws the tabs itself, so they leave with it. */
  readonly tabsInSidebarColumn?: boolean;
}) {
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const workspace = useWorkspaceTabs()!;
  const selectTab = useSelectWorkspaceTab();
  const notificationsUnread = useQuickDictationUnreadCount();
  const appsMenu = useWorkspaceAppsMenuAnchor();
  const [provenance, setProvenance] = useState(0);
  const systemTabBar = useSystemWorkspaceTabBar();
  const chromeHidden = useChromeHidden();
  const deviceType = useDeviceType();
  const compactTabs = useCompactWorkspaceTabs();
  const { layout } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  // The tabs belong to the sidebar; over a page with the sidebar hidden they'd cover the composer.
  const hiddenWithSidebar =
    deviceType === "pad" &&
    layout.usesSplitView &&
    workspaceUsesColumns(workspace.state.selectedTab, workspace.settingsOpen) &&
    !panes.primarySidebarVisible;
  const { colors } = useControlTheme();
  const selectedTab = workspace.state.selectedTab;
  const selectedScreenKey =
    !workspace.settingsOpen && selectedTab === "threads"
      ? "first"
      : !workspace.settingsOpen && selectedTab === "notifications"
        ? "notifications"
        : "settings";
  // A slot renders its body the first time it's selected. Until it has, UIKit keeps the last
  // tab's snapshot over it, so the switch never shows a half-built tab.
  const [mountedSlots, setMountedSlots] = useState<ReadonlySet<string>>(() => new Set());
  // Once the first tab is up, the others mount their headers for UIKit to put in the window
  // once: iOS 26 fades bar items in the first time they enter it, which a first visit would show.
  const [prewarm, setPrewarm] = useState(false);
  const [columnMetrics, setColumnMetrics] = useState<ReadonlyMap<string, NativeLayoutMetrics>>(
    () => new Map(),
  );
  const sharedColumnMetrics = {
    byColumn: columnMetrics,
    publish: (column: string, metrics: NativeLayoutMetrics) =>
      setColumnMetrics((current) =>
        JSON.stringify(current.get(column)) === JSON.stringify(metrics)
          ? current
          : new Map(current).set(column, metrics),
      ),
  };
  const [prewarmRequests, setPrewarmRequests] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const prewarmReady = mountedSlots.size > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- waits for the JS thread to go idle after the first tab mounts
  useEffect(() => {
    if (!prewarmReady || prewarm) return;
    const handle = requestIdleCallback(() => setPrewarm(true), { timeout: 2_000 });
    return () => cancelIdleCallback(handle);
  }, [prewarmReady, prewarm]);
  const handleSelectApp = (app: WorkspaceAppId) => {
    if (isWorkspaceRouteApp(app)) {
      navigation.navigate(workspaceAppRoute(app));
      return;
    }
    if (app === "sound") openStudio();
    // Web apps is Android-only (backed by T3Code+'s native WebAppsActivity).
    else if (app !== "webapps") selectTab(app);
  };
  const request = { selectedScreenKey, baseProvenance: provenance };
  return (
    <View style={{ flex: 1 }}>
      <WorkspaceColumnMetricsContext value={sharedColumnMetrics}>
        <Tabs.Host
          navStateRequest={request}
          tabBarHidden={props.hidden || !systemTabBar || chromeHidden}
          ios={{
            tabBarControllerMode: "tabBar",
            tabBarMinimizeBehavior: "never",
            tabBarTintColor: colors["--color-primary"],
          }}
          onTabSelectionRejected={({
            nativeEvent,
          }: NativeSyntheticEvent<TabSelectionRejectedEvent>) =>
            setProvenance(nativeEvent.provenance)
          }
          onTabSelected={({ nativeEvent }: NativeSyntheticEvent<TabSelectedEvent>) => {
            setProvenance(nativeEvent.provenance);
            if (nativeEvent.actionOrigin === "programmaticJs") return;
            if (nativeEvent.selectedScreenKey === "settings") {
              if (appsMenu.anchor !== null) {
                appsMenu.close();
                return;
              }
              appsMenu.open(
                deriveWorkspaceTabAnchorRect({
                  frame: {
                    x: 0,
                    y: Math.max(0, window.height - insets.bottom - IOS_TAB_BAR_HEIGHT),
                    width: window.width,
                    height: IOS_TAB_BAR_HEIGHT,
                  },
                  mode: "bar",
                  tabs: WORKSPACE_DOCK_TABS,
                  tab: "apps",
                  isRTL: I18nManager.isRTL,
                }),
                "bar",
              );
              return;
            }
            if (nativeEvent.selectedScreenKey === "notifications") {
              if (appsMenu.anchor !== null) appsMenu.close();
              selectTab("notifications");
              return;
            }
            if (appsMenu.anchor !== null) appsMenu.close();
            selectTab("threads");
          }}
        >
          {NATIVE_DOCK_SLOTS.map((slot) => {
            const appsSlot = slot === "settings";
            const notificationsSlot = slot === "notifications";
            const tab: NavigationTab = notificationsSlot
              ? "notifications"
              : appsSlot
                ? selectedTab === "threads" || selectedTab === "notifications"
                  ? "whatsapp"
                  : selectedTab
                : "threads";
            return (
              <Tabs.Screen
                // Stable slot controllers keep UIKit's stacks attached across destination switches.
                key={slot}
                screenKey={slot}
                title=""
                badgeValue={
                  notificationsSlot && notificationsUnread > 0
                    ? notificationsUnread > 99
                      ? "99+"
                      : String(notificationsUnread)
                    : undefined
                }
                tabBarItemAccessibilityLabel={
                  notificationsSlot
                    ? m(WORKSPACE_TAB_LABELS.notifications)
                    : appsSlot
                      ? m(WORKSPACE_TAB_LABELS.apps)
                      : m(WORKSPACE_TAB_LABELS.threads)
                }
                ios={{
                  prewarmRequest: prewarmRequests.get(slot) ?? 0,
                  contentReady: mountedSlots.has(slot),
                  icon: {
                    type: "sfSymbol",
                    name: notificationsSlot
                      ? NAVIGATION_TAB_ICONS.notifications
                      : appsSlot
                        ? NAVIGATION_TAB_ICONS.apps
                        : NAVIGATION_TAB_ICONS.threads,
                  },
                  selectedIcon: notificationsSlot
                    ? { type: "sfSymbol", name: "bell.badge.fill" }
                    : !appsSlot
                      ? { type: "sfSymbol", name: "text.bubble.fill" }
                      : undefined,
                  overrideScrollViewContentInsetAdjustmentBehavior: false,
                }}
              >
                <RetainedWorkspaceTab
                  slot={slot}
                  tab={tab}
                  prewarm={prewarm}
                  setMountedSlots={setMountedSlots}
                  setPrewarmRequests={setPrewarmRequests}
                  active={selectedScreenKey === slot}
                >
                  {props.children}
                </RetainedWorkspaceTab>
              </Tabs.Screen>
            );
          })}
        </Tabs.Host>
      </WorkspaceColumnMetricsContext>
      {(deviceType === "pad" ||
        compactTabs ||
        (layout.variant === "medium" &&
          !workspaceUsesColumns(selectedTab, workspace.settingsOpen))) &&
      !props.hidden &&
      !props.tabsInSidebarColumn &&
      !hiddenWithSidebar ? (
        <WorkspaceTabDock placement="window" />
      ) : null}
      <WorkspaceAppsMenu
        anchor={appsMenu.anchor}
        selectedTab={selectedTab}
        settingsOpen={workspace.settingsOpen}
        onSelect={handleSelectApp}
        onClose={appsMenu.close}
      />
    </View>
  );
}

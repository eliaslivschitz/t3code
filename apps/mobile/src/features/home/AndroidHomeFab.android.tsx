import { use, useCallback, useRef, useState, type ComponentProps } from "react";
import {
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import Animated from "react-native-reanimated";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { AssistantButton } from "../voice-input/AssistantButton";
import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import { useLinkedBottomMotion } from "../layout/ScrollLinkedChrome";
import { ScrollComposeButton } from "../../components/ScrollComposeButton.android";
import {
  androidHomeFabPosition,
  type AndroidHomeFabLayout as SharedAndroidHomeFabLayout,
} from "./AndroidHomeFab.shared";
import { useWorkspaceState } from "../../state/workspace";
import { FabScrollContext, FabSuppressionContext, FabTopContext } from "./FabScrollContext";
import { updateFabScroll } from "./fab-scroll";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import {
  WorkspaceTabsContext,
  useWorkspaceTabControls,
} from "../layout/workspace/WorkspaceTabsContext";
import {
  FLOATING_TABS,
  floatingTabsBarWidth,
  floatingTabsComposePosition,
  floatingTabsMetrics,
} from "../layout/workspace/floating-workspace-tabs";
import { WORKSPACE_DOCK_TABS } from "../layout/workspace/navigation-tab-order";
import { useSoftKeyboardShowing } from "../keyboard/useSoftKeyboardShowing";
import {
  useAppearancePreferences,
  useAndroidFloatingTabs,
} from "../settings/appearance/AppearancePreferencesProvider";

export function AndroidHomeFabLayout(props: ComponentProps<typeof SharedAndroidHomeFabLayout>) {
  const floatingTabsEnabled = useAndroidFloatingTabs();
  const insets = useSafeAreaInsets();
  const { appearance } = useAppearancePreferences();
  const { fontScale } = useWindowDimensions();
  const [layoutWidth, setLayoutWidth] = useState<number | null>(null);
  const { state } = useWorkspaceState();
  const [expanded, setExpanded] = useState(true);
  const { scale, fabSize } = useAndroidControlSizing();
  const floatingWidth = props.paneWidth ?? layoutWidth;
  const barWidth =
    floatingWidth === null ? undefined : floatingTabsBarWidth(floatingWidth, insets.left);
  const size = floatingTabsEnabled
    ? floatingTabsMetrics(WORKSPACE_DOCK_TABS.length, scale, fabSize, barWidth).height
    : fabSize;
  const workspace = useWorkspaceTabControls();
  const { dictateNewThread } = useAdaptiveWorkspaceLayout();
  const keyboardVisible = useSoftKeyboardShowing();
  const scrollState = useRef({ anchor: 0, expanded: true });
  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const next = updateFabScroll(
      scrollState.current,
      contentOffset.y,
      contentSize.height - layoutMeasurement.height,
    );
    if (next.expanded !== scrollState.current.expanded) setExpanded(next.expanded);
    scrollState.current = next;
  };

  const parentAcquireSuppression = use(FabSuppressionContext);
  const [suppressedCount, setSuppressedCount] = useState(0);
  const acquireSuppression = useCallback(() => {
    let released = false;
    setSuppressedCount((count) => count + 1);
    return () => {
      if (released) return;
      released = true;
      setSuppressedCount((count) => Math.max(0, count - 1));
    };
  }, []);
  const suppressionContext = props.disabled ? parentAcquireSuppression : acquireSuppression;

  const active = !props.disabled;
  const fabActive =
    active &&
    suppressedCount === 0 &&
    (!props.sidebar || floatingTabsEnabled) &&
    state.hasConnections;
  const showFab = fabActive && !keyboardVisible && floatingWidth !== null;
  // The floating tabs lie beside the buttons; only a bar under them leaves room to move into.
  const bottomMotion = useLinkedBottomMotion();
  const fabPosition = androidHomeFabPosition(insets.bottom, props.sidebar);
  const assistantSize = Math.max(44, Math.round(size * 0.86));
  const assistantGap = 10;
  const assistantBottom =
    size +
    assistantGap +
    (floatingTabsEnabled ? insets.bottom + FLOATING_TABS.bottom : fabPosition.bottom);
  const bottomClearance = floatingTabsEnabled
    ? insets.bottom + FLOATING_TABS.bottom + FLOATING_TABS.edge + size
    : Math.max(workspace?.bottomClearance ?? 0, fabPosition.bottom + size + 16);
  const context =
    active && (floatingTabsEnabled || fabActive) && workspace
      ? { ...workspace, bottomClearance }
      : workspace;
  // Include the floating Assistant button sitting above the navigation row.
  const fabTop = fabActive ? assistantBottom + assistantSize : undefined;
  const contentInsets =
    active && props.reserveSafeAreaBottom
      ? floatingTabsEnabled
        ? { ...insets, bottom: bottomClearance }
        : fabActive
          ? { ...insets, bottom: Math.max(insets.bottom, fabPosition.bottom + size) }
          : insets
      : insets;

  // Remount only the FAB when its font or pane changes to clear the cached expanded width.
  // Floating navigation shares this row; Material split views put New thread in the rail.
  return (
    <View className="flex-1" onLayout={(event) => setLayoutWidth(event.nativeEvent.layout.width)}>
      <WorkspaceTabsContext value={context}>
        <FabScrollContext value={onScroll}>
          <FabTopContext value={fabTop}>
            <FabSuppressionContext value={suppressionContext}>
              <SafeAreaInsetsContext value={contentInsets}>{props.children}</SafeAreaInsetsContext>
            </FabSuppressionContext>
          </FabTopContext>
        </FabScrollContext>
      </WorkspaceTabsContext>
      {showFab ? (
        <Animated.View
          pointerEvents="box-none"
          className="absolute inset-0"
          style={floatingTabsEnabled ? undefined : bottomMotion}
        >
          <AssistantButton
            size={assistantSize}
            style={{
              bottom: assistantBottom,
              ...(floatingTabsEnabled && props.paneWidth !== undefined
                ? { left: props.paneWidth - FLOATING_TABS.edge - (size + assistantSize) / 2 }
                : {
                    right:
                      (floatingTabsEnabled ? FLOATING_TABS.edge : fabPosition.right) +
                      (size - assistantSize) / 2,
                  }),
            }}
          />
          <ScrollComposeButton
            key={`${appearance.baseFontSize}:${fontScale}:${floatingWidth}`}
            size={size}
            expanded={floatingTabsEnabled ? false : expanded}
            onPress={props.onStartNewTask}
            onLongPress={dictateNewThread}
            className="absolute"
            style={
              floatingTabsEnabled
                ? floatingTabsComposePosition(insets.bottom, size, props.paneWidth)
                : fabPosition
            }
          />
        </Animated.View>
      ) : null}
    </View>
  );
}

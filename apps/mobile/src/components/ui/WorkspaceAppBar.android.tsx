import { QUICK_DICTATION_HOLD_MS } from "@t3tools/client-runtime/voice-input";
import { useGT } from "gt-react-native";
import { Box, Icon, RNHostView } from "@expo/ui/jetpack-compose";
import { size } from "@expo/ui/jetpack-compose/modifiers";
import type { MenuAction } from "@react-native-menu/menu";
import {
  createContext,
  use,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Pressable, View } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";

import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { AndroidAnchoredMenu } from "./AndroidAnchoredMenu.android";
import { AndroidHeaderIconButton } from "./AndroidScreenHeader.android";
import { AppText } from "./AppText";
import { NativeAppBar } from "./NativeAppBar.android";
import { usePaneRole } from "./Pane";
import { useControlTheme } from "./useControlTheme";
import { useToolbarLayout } from "./useToolbarLayout";
import { useChromeCollapseProgress, useChromeHidden } from "../../features/layout/ScrollChrome";
import { LinkedHeader, useHeaderBars } from "../../features/layout/ScrollLinkedChrome.android";

const SEARCH_ICON = require("../../../assets/icons/search.xml");
const FOLDER_ICON = require("../../../assets/icons/folder.xml");
const FILTER_ICON = require("../../../assets/icons/filter.xml");
const FILTER_FILLED_ICON = require("../../../assets/icons/filter-filled.xml");
// Material TopAppBar: 48dp icon buttons, the last one 4dp from the end.
const ACTION_SIZE = 48;
const ACTION_END_INSET = 4;

export interface WorkspaceAppBarProps {
  readonly title: string;
  readonly titleContent?: ReactNode;
  readonly search?: {
    readonly accessibilityLabel: string;
    readonly active: boolean;
    readonly field: ReactNode;
    readonly onOpen: () => void;
    readonly onClose: () => void;
    readonly onLongPress?: () => void;
    readonly longPressHint?: string;
    readonly longPressActionLabel?: string;
  };
  /** Opens Projects; omitted when the projects pane already sits beside the list. */
  readonly projects?: {
    readonly accessibilityLabel: string;
    readonly onPress: () => void;
  };
  /** Stays trailing while searching, so it never moves and still narrows the results. */
  readonly filter?: {
    readonly accessibilityLabel: string;
    readonly customized: boolean;
    readonly actions: MenuAction[];
    readonly onSelect: (id: string) => void;
  };
}

function createWorkspaceAppBarStore() {
  let owner: object | null = null;
  let content: WorkspaceAppBarProps | null = null;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get: () => content,
    set: (nextOwner: object, next: WorkspaceAppBarProps) => {
      owner = nextOwner;
      content = next;
      emit();
    },
    clear: (previousOwner: object) => {
      if (owner !== previousOwner) return;
      owner = null;
      content = null;
      emit();
    },
  };
}

const WorkspaceAppBarStoreContext = createContext<ReturnType<
  typeof createWorkspaceAppBarStore
> | null>(null);

/**
 * Hosts one app bar above a set of workspace tab panes, so a tab switch swaps the bar's contents
 * instead of mounting a Compose bar per pane. The shown tab projects its contents into it.
 */
export function WorkspaceAppBarScope(props: {
  readonly children: ReactNode;
  /** Off, panes draw their own bars; the children keep their place so toggling keeps their state. */
  readonly enabled?: boolean;
  /** Places the bar and the panes; by default the bar sits above them. */
  readonly renderFrame?: (bar: ReactNode, panes: ReactNode) => ReactNode;
}) {
  const [store] = useState(createWorkspaceAppBarStore);
  const enabled = props.enabled ?? true;
  const bar = enabled ? <WorkspaceAppBarHost /> : null;
  return (
    <WorkspaceAppBarStoreContext value={enabled ? store : null}>
      {props.renderFrame ? (
        props.renderFrame(bar, props.children)
      ) : (
        <>
          {bar}
          {props.children}
        </>
      )}
    </WorkspaceAppBarStoreContext>
  );
}

function WorkspaceAppBarHost() {
  const store = use(WorkspaceAppBarStoreContext)!;
  const content = useSyncExternalStore(store.subscribe, store.get, store.get);
  return <WorkspaceAppBarView {...(content ?? { title: "" })} />;
}

export function useHasWorkspaceAppBar() {
  return use(WorkspaceAppBarStoreContext) !== null;
}

/** Shows a tab's header in the enclosing scope's bar, or inline outside one. */
export function WorkspaceAppBar(props: WorkspaceAppBarProps) {
  const store = use(WorkspaceAppBarStoreContext);
  const [owner] = useState(() => ({}));
  // A retained tab stays mounted while hidden and still re-renders, so only the shown tab writes.
  const tabActive = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- projects this tab's header into the out-of-tree workspace bar after every commit
  useLayoutEffect(() => {
    if (tabActive) store?.set(owner, props);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the workspace bar when this tab hides or unmounts
  useLayoutEffect(
    () => (store && tabActive ? () => store.clear(owner) : undefined),
    [store, owner, tabActive],
  );
  return store ? null : <WorkspaceAppBarView {...props} />;
}

/**
 * Every tab draws the same bar, so a switch only changes its contents. The actions are Compose nodes
 * and the title host keeps one height: React Native content hosted in Compose lags Compose's layout
 * by a frame whenever its size changes, which showed as the filter jumping between tabs.
 */
function WorkspaceAppBarView(props: WorkspaceAppBarProps) {
  const gt = useGT();
  const { search, projects, filter } = props;
  const projectsSlot = usePaneRole() === "sidebar" && !projects ? 0 : ACTION_SIZE;
  const searching = search?.active === true;
  const { colors } = useControlTheme();
  const tint = colors["--color-header-foreground"];
  const { height, paddingTop, paddingBottom } = useToolbarLayout();
  const headerBars = useHeaderBars();
  const hidden = useChromeHidden() && !searching && headerBars === null;
  const collapse = useChromeCollapseProgress(hidden);
  const barMotion = useAnimatedStyle(
    () => ({
      height: (height + paddingBottom) * (1 - collapse.get()),
      opacity: 1 - collapse.get(),
    }),
    [height, paddingBottom, collapse],
  );
  const projectsButton = projects ? (
    searching ? (
      <AndroidHeaderIconButton
        accessibilityLabel={projects.accessibilityLabel}
        icon="folder"
        onPress={projects.onPress}
      />
    ) : (
      <Pressable
        accessibilityLabel={projects.accessibilityLabel}
        accessibilityRole="button"
        android_ripple={{ borderless: true, radius: 20 }}
        onPress={projects.onPress}
        style={{ width: ACTION_SIZE, height: ACTION_SIZE }}
      />
    )
  ) : null;
  const filterMenu = filter ? (
    <AndroidAnchoredMenu
      actions={filter.actions}
      onPressAction={({ nativeEvent }) => filter.onSelect(nativeEvent.event)}
    >
      {(open) =>
        searching ? (
          <AndroidHeaderIconButton
            accessibilityLabel={filter.accessibilityLabel}
            icon={
              filter.customized
                ? "line.3.horizontal.decrease.circle.fill"
                : "line.3.horizontal.decrease.circle"
            }
            onPress={open}
          />
        ) : (
          // The bar draws the icon; this takes the touch so the menu can anchor to the slot.
          <Pressable
            accessibilityLabel={filter.accessibilityLabel}
            accessibilityRole="button"
            android_ripple={{ borderless: true, radius: 20 }}
            onPress={open}
            style={{ width: ACTION_SIZE, height: ACTION_SIZE }}
          />
        )
      }
    </AndroidAnchoredMenu>
  ) : null;
  const trailingCount = (projects ? 1 : 0) + (filter ? 1 : 0);
  const bar = (
    <>
      {searching ? (
        <View
          className="flex-row items-center gap-1"
          style={{
            height,
            marginBottom: paddingBottom,
            paddingStart: ACTION_END_INSET,
            paddingEnd: trailingCount > 0 ? ACTION_END_INSET : 16,
          }}
        >
          <AndroidHeaderIconButton
            accessibilityLabel={gt`Close search`}
            icon="arrow.left"
            onPress={search.onClose}
          />
          {search.field}
          {projectsButton}
          {filterMenu}
        </View>
      ) : (
        <Animated.View
          className="overflow-hidden"
          style={barMotion}
          pointerEvents={hidden ? "none" : "auto"}
          importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
        >
          <NativeAppBar
            title={
              <RNHostView matchContents={{ vertical: true }}>
                <View
                  collapsable={false}
                  className="justify-center"
                  style={{ height: ACTION_SIZE }}
                >
                  {props.titleContent ?? (
                    <AppText textRole="title" numberOfLines={1} className="text-header-foreground">
                      {props.title}
                    </AppText>
                  )}
                </View>
              </RNHostView>
            }
            // Three slots always exist: Expo UI applies a child insert or removal a frame before the
            // other children's new props, so changing the slot count drew the wrong glyph mid-switch.
            nativeActions={
              <>
                {/* Not a Compose button: a disabled one would stay in the accessibility tree unnamed. */}
                <Box contentAlignment="center" modifiers={[size(ACTION_SIZE, ACTION_SIZE)]}>
                  <Icon source={SEARCH_ICON} size={24} tint={search ? tint : "transparent"} />
                </Box>
                <Box contentAlignment="center" modifiers={[size(projectsSlot, ACTION_SIZE)]}>
                  <Icon source={FOLDER_ICON} size={24} tint={projects ? tint : "transparent"} />
                </Box>
                <Box contentAlignment="center" modifiers={[size(ACTION_SIZE, ACTION_SIZE)]}>
                  <Icon
                    source={filter?.customized ? FILTER_FILLED_ICON : FILTER_ICON}
                    size={24}
                    tint={filter ? tint : "transparent"}
                  />
                </Box>
              </>
            }
          />
          {search ? (
            <Pressable
              accessibilityLabel={search.accessibilityLabel}
              accessibilityHint={search.longPressHint}
              accessibilityRole="button"
              accessibilityActions={
                search.onLongPress
                  ? [
                      {
                        name: "longpress",
                        label: search.longPressActionLabel ?? search.longPressHint,
                      },
                    ]
                  : undefined
              }
              onAccessibilityAction={
                search.onLongPress
                  ? (event) => {
                      if (event.nativeEvent.actionName === "longpress") {
                        search.onLongPress?.();
                      }
                    }
                  : undefined
              }
              android_ripple={{ borderless: true, radius: 20 }}
              delayLongPress={search.onLongPress ? QUICK_DICTATION_HOLD_MS : undefined}
              onLongPress={search.onLongPress}
              onPress={search.onOpen}
              className="absolute"
              style={{
                right: ACTION_END_INSET + ACTION_SIZE + projectsSlot,
                top: (height - ACTION_SIZE) / 2,
                width: ACTION_SIZE,
                height: ACTION_SIZE,
              }}
            />
          ) : null}
          {trailingCount > 0 ? (
            <View
              className="absolute flex-row"
              style={{
                right: ACTION_END_INSET + (filter ? 0 : ACTION_SIZE),
                top: (height - ACTION_SIZE) / 2,
              }}
            >
              {projectsButton}
              {filterMenu}
            </View>
          ) : null}
        </Animated.View>
      )}
    </>
  );
  // The row pads its own bottom, so the frame adds none.
  return headerBars ? (
    <LinkedHeader
      bars={headerBars}
      paddingTop={paddingTop}
      paddingBottom={0}
      stays={searching}
      hideBottomBorder
    >
      {bar}
    </LinkedHeader>
  ) : (
    <View className="bg-header" style={{ paddingTop }}>
      {bar}
    </View>
  );
}

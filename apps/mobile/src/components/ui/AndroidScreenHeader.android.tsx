import { AppActivityIndicator } from "./AppActivityIndicator";
import { Column, Text as NativeText, RNHostView } from "@expo/ui/jetpack-compose";
import {
  POP_DIRECTIONAL_ISOLATE,
  textDirection,
  textDirectionIsolate,
} from "@t3tools/shared/textDirection";
import { useGT } from "gt-react-native";
import { use, useState, type ReactNode } from "react";
import { View } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";

import type { AppSymbolName } from "./AppSymbol";
import { NativeAppBar } from "./NativeAppBar.android";
import { IconButton } from "./IconButton";
import { AndroidAnchoredMenu } from "./AndroidAnchoredMenu.android";
import { splitAndroidHeaderActions } from "./headerMenu.android";
import { useScaledTextRole } from "../../features/settings/appearance/useScaledTextRole";
import { useAndroidControlSizing } from "./useAndroidControlSizing";
import { useToolbarLayout } from "./useToolbarLayout";
import { useControlTheme } from "./useControlTheme";
import { RoutedFormSheetContext } from "./RoutedFormSheetContext";
import { useChromeCollapseProgress, useChromeHidden } from "../../features/layout/ScrollChrome";
import { LinkedHeader, useHeaderBars } from "../../features/layout/ScrollLinkedChrome.android";

export interface AndroidHeaderAction {
  readonly accessibilityLabel: string;
  readonly icon: AppSymbolName;
  readonly onPress: () => void;
  readonly onLongPress?: () => void;
  readonly longPressHint?: string;
  readonly longPressActionLabel?: string;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly selected?: boolean;
  readonly badge?: number;
  readonly subtitle?: string;
  readonly destructive?: boolean;
  readonly iconScale?: number;
  readonly overflowOnly?: boolean;
  readonly pinned?: boolean;
}

export function AndroidHeaderIconButton(props: {
  readonly accessibilityLabel: string;
  readonly icon: AppSymbolName;
  readonly onPress?: () => void;
  readonly onLongPress?: () => void;
  readonly longPressHint?: string;
  readonly longPressActionLabel?: string;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly badge?: number;
  readonly iconScale?: number;
}) {
  return <IconButton {...props} tintColorClassName="accent-header-foreground" />;
}

const MIN_TITLE_WIDTH = 56;

export function AndroidScreenHeader(props: {
  readonly title: string;
  readonly titleContent?: ReactNode;
  readonly subtitle?: string | null;
  readonly subtitleAccent?: boolean;
  readonly actions?: ReadonlyArray<AndroidHeaderAction>;
  readonly leading?: ReactNode;
  readonly trailing?: ReactNode;
  /** How many buttons `trailing` holds. */
  readonly trailingCount?: number;
  readonly onBack?: () => void;
  readonly embedded?: boolean;
  readonly hideBottomBorder?: boolean;
}) {
  const gt = useGT();
  // Compose text has no direction prop and can follow the screen's layout, not its first letter.
  const title =
    textDirection(props.title) === "rtl"
      ? textDirectionIsolate(props.title) + props.title + POP_DIRECTIONAL_ISOLATE
      : props.title;
  const { colors } = useControlTheme();
  const titleTypography = useScaledTextRole("title");
  const subtitleTypography = useScaledTextRole("label");
  const inFormSheet = use(RoutedFormSheetContext);
  const hidden = useChromeHidden() && !inFormSheet && !props.embedded;
  const { paddingTop, paddingBottom } = useToolbarLayout(props.embedded || inFormSheet);
  const [headerWidth, setHeaderWidth] = useState(0);
  const { buttonSize } = useAndroidControlSizing();
  const sideButtons = (props.onBack || props.leading ? 1 : 0) + (props.trailingCount ?? 0);
  const { visibleActions, overflowActions } = splitAndroidHeaderActions(
    props.actions ?? [],
    headerWidth >= 600,
    headerWidth === 0
      ? undefined
      : Math.floor((headerWidth - MIN_TITLE_WIDTH) / buttonSize) - sideButtons,
  );

  const headerBars = useHeaderBars();
  const [barHeight, setBarHeight] = useState(0);
  const collapse = useChromeCollapseProgress(hidden);
  const barMotion = useAnimatedStyle(() => ({
    marginTop: -barHeight * collapse.get(),
    opacity: 1 - collapse.get(),
  }));
  const bar = (
    <NativeAppBar
      navigationIcon={
        props.onBack || props.leading ? (
          <View collapsable={false} className="flex-row items-center">
            {props.onBack ? (
              <IconButton
                accessibilityLabel={gt`Navigate up`}
                icon="arrow.left"
                tintColorClassName="accent-header-foreground"
                onPress={props.onBack}
              />
            ) : null}

            {props.leading}
          </View>
        ) : undefined
      }
      title={
        props.titleContent ? (
          <RNHostView matchContents={{ vertical: true }}>
            <View collapsable={false}>{props.titleContent}</View>
          </RNHostView>
        ) : !props.subtitle ? (
          <NativeText
            color={colors["--color-header-foreground"]}
            maxLines={1}
            overflow="ellipsis"
            style={titleTypography}
          >
            {title}
          </NativeText>
        ) : (
          <Column>
            <NativeText
              color={colors["--color-header-foreground"]}
              maxLines={1}
              overflow="ellipsis"
              style={titleTypography}
            >
              {title}
            </NativeText>
            {props.subtitle ? (
              <NativeText
                color={
                  props.subtitleAccent
                    ? colors["--color-primary-text"]
                    : colors["--color-foreground-muted"]
                }
                maxLines={1}
                overflow="ellipsis"
                style={subtitleTypography}
              >
                {props.subtitle}
              </NativeText>
            ) : null}
          </Column>
        )
      }
      actions={
        visibleActions.length > 0 || overflowActions.length > 0 || props.trailing ? (
          <View collapsable={false} className="flex-row items-center">
            {visibleActions.map((action) =>
              action.loading ? (
                <View
                  key={action.accessibilityLabel}
                  accessibilityLabel={action.accessibilityLabel}
                  className="size-12 items-center justify-center"
                >
                  <AppActivityIndicator colorClassName="accent-header-foreground" />
                </View>
              ) : (
                <AndroidHeaderIconButton
                  key={action.accessibilityLabel}
                  accessibilityLabel={action.accessibilityLabel}
                  disabled={action.disabled}
                  selected={action.selected}
                  badge={action.badge}
                  icon={action.icon}
                  iconScale={action.iconScale}
                  onPress={action.onPress}
                  onLongPress={action.onLongPress}
                  longPressHint={action.longPressHint}
                  longPressActionLabel={action.longPressActionLabel}
                />
              ),
            )}
            {overflowActions.length > 0 ? (
              <AndroidAnchoredMenu
                actions={overflowActions.map((action, index) => ({
                  id: String(index),
                  title: action.accessibilityLabel,
                  subtitle: action.subtitle,
                  state: action.selected ? "on" : undefined,
                  attributes: {
                    disabled: Boolean(action.disabled),
                    destructive: action.destructive,
                  },
                }))}
                onPressAction={({ nativeEvent }) =>
                  overflowActions[Number(nativeEvent.event)]?.onPress()
                }
              >
                {(open) => (
                  <IconButton
                    accessibilityLabel={gt`More actions`}
                    icon="ellipsis"
                    tintColorClassName="accent-header-foreground"
                    onPress={open}
                  />
                )}
              </AndroidAnchoredMenu>
            ) : null}
            {props.trailing}
          </View>
        ) : undefined
      }
    />
  );
  if (headerBars && !inFormSheet && !props.embedded) {
    return (
      <LinkedHeader
        bars={headerBars}
        paddingTop={paddingTop}
        paddingBottom={paddingBottom}
        hideBottomBorder={props.hideBottomBorder}
        onWidthChange={setHeaderWidth}
      >
        {bar}
      </LinkedHeader>
    );
  }
  return (
    <View
      className="overflow-hidden bg-header"
      style={{ paddingTop }}
      pointerEvents={hidden ? "none" : "auto"}
      accessibilityElementsHidden={hidden}
      importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
    >
      <Animated.View
        onLayout={(event) => {
          setHeaderWidth(event.nativeEvent.layout.width);
          setBarHeight(event.nativeEvent.layout.height);
        }}
        className="border-b border-header-border bg-header"
        style={[
          { paddingBottom, borderBottomWidth: props.hideBottomBorder ? 0 : undefined },
          barMotion,
        ]}
      >
        {inFormSheet ? (
          <View
            pointerEvents="none"
            className="absolute top-1 h-1 w-8 self-center rounded-full bg-header-foreground/40"
          />
        ) : null}
        {bar}
      </Animated.View>
    </View>
  );
}

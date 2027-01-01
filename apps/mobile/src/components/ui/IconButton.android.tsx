import { QUICK_DICTATION_HOLD_MS } from "@t3tools/client-runtime/voice-input";
import type { IconButtonProps } from "./IconButton.types";
import { NativeThemeHost } from "./NativeThemeHost.android";
import {
  FilledIconButton,
  FilledTonalIconButton,
  IconButton as ComposeIconButton,
} from "@expo/ui/jetpack-compose";
import { semantics, size } from "@expo/ui/jetpack-compose/modifiers";
import { Pressable, View } from "react-native";

import { useControlTheme } from "./useControlTheme";
import { useAndroidControlSizing } from "./useAndroidControlSizing";
import { SymbolView } from "./AppSymbol";
import { IconBadge } from "./IconBadge";

export function IconButton(props: IconButtonProps) {
  const { colors } = useControlTheme();
  const { iconSize, buttonSize } = useAndroidControlSizing();
  const variant = props.variant ?? (props.selected ? "tonal" : "standard");
  const Component =
    variant === "standard"
      ? ComposeIconButton
      : variant === "tonal"
        ? FilledTonalIconButton
        : FilledIconButton;
  const containerColor =
    variant === "primary"
      ? colors["--color-primary"]
      : variant === "danger"
        ? colors["--color-danger"]
        : props.variant === undefined
          ? colors["--color-subtle-strong"]
          : colors["--color-secondary"];
  const iconTint = props.disabled
    ? "accent-icon-subtle"
    : variant === "primary"
      ? "accent-primary-foreground"
      : variant === "danger"
        ? "accent-danger-foreground"
        : variant === "tonal"
          ? "accent-secondary-foreground"
          : (props.tintColorClassName ?? "accent-foreground");
  // Compose IconButton reports only clicks, so a button with a long-press handler uses Pressable.
  if (props.onLongPress) {
    return (
      <Pressable
        disabled={props.disabled}
        onPress={props.onPress}
        delayLongPress={QUICK_DICTATION_HOLD_MS}
        onLongPress={props.onLongPress}
        android_ripple={{ borderless: true, radius: 20 }}
        accessibilityLabel={props.accessibilityLabel}
        accessibilityHint={props.longPressHint}
        accessibilityRole="button"
        accessibilityState={{ disabled: Boolean(props.disabled), selected: props.selected }}
        accessibilityActions={[
          { name: "longpress", label: props.longPressActionLabel ?? props.longPressHint },
        ]}
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === "longpress" && !props.disabled) {
            props.onLongPress?.();
          }
        }}
        className="items-center justify-center"
        style={{ width: buttonSize, height: buttonSize }}
      >
        <SymbolView
          name={props.icon === "ellipsis" ? { ios: "ellipsis", android: "more_vert" } : props.icon}
          size={iconSize * (props.iconScale ?? 1)}
          tintColorClassName={iconTint}
          type="monochrome"
        />
        <IconBadge count={props.badge} />
      </Pressable>
    );
  }
  // Expo's semantics modifier has no selected state, so React Native labels toggles.
  const toggle = props.selected !== undefined;
  const dimensions = size(buttonSize, buttonSize);
  return (
    <View
      {...(toggle && {
        accessible: true,
        accessibilityLabel: props.accessibilityLabel,
        accessibilityRole: "button",
        accessibilityState: { disabled: Boolean(props.disabled), selected: props.selected },
        accessibilityActions: [{ name: "activate" }],
        onAccessibilityAction: () => {
          if (!props.disabled) props.onPress?.();
        },
      })}
      style={{ width: buttonSize, height: buttonSize }}
    >
      <View importantForAccessibility={toggle ? "no-hide-descendants" : "auto"}>
        <NativeThemeHost
          ignoreSafeAreaKeyboardInsets
          style={{ width: buttonSize, height: buttonSize }}
        >
          <Component
            onClick={props.onPress}
            enabled={!props.disabled}
            modifiers={
              toggle
                ? [dimensions]
                : [dimensions, semantics({ contentDescription: props.accessibilityLabel })]
            }
            colors={
              variant === "standard"
                ? undefined
                : { containerColor, disabledContainerColor: colors["--color-subtle-strong"] }
            }
          >
            {null}
          </Component>
        </NativeThemeHost>
      </View>
      {/* Keep RN SVG measurement outside Compose; the native button owns touch and ripple. */}
      <View
        importantForAccessibility="no-hide-descendants"
        pointerEvents="none"
        className="absolute inset-0 items-center justify-center"
      >
        <SymbolView
          name={props.icon === "ellipsis" ? { ios: "ellipsis", android: "more_vert" } : props.icon}
          size={iconSize * (props.iconScale ?? 1)}
          tintColorClassName={iconTint}
          type="monochrome"
        />
        <IconBadge count={props.badge} />
      </View>
    </View>
  );
}

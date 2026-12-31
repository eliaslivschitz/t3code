import { QUICK_DICTATION_HOLD_MS } from "@t3tools/client-runtime/voice-input";
import type { IconButtonProps } from "./IconButton.types";
import { cn } from "../../lib/cn";
import { Pressable } from "react-native";

import { SymbolView } from "./AppSymbol";
import { IconBadge } from "./IconBadge";

const VARIANT_CLASS_NAMES = {
  standard: ["", "accent-foreground"],
  primary: ["rounded-full bg-primary", "accent-primary-foreground"],
  danger: ["rounded-full bg-danger", "accent-danger-foreground"],
  tonal: ["rounded-full bg-secondary", "accent-secondary-foreground"],
} as const;

export function IconButton(props: IconButtonProps) {
  const variant = props.variant ?? "standard";
  const [containerClassName, iconTintClassName] = VARIANT_CLASS_NAMES[variant];
  return (
    <Pressable
      onPress={props.onPress}
      delayLongPress={props.onLongPress ? QUICK_DICTATION_HOLD_MS : undefined}
      onLongPress={props.onLongPress}
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityHint={props.longPressHint}
      accessibilityActions={
        props.onLongPress
          ? [{ name: "longpress", label: props.longPressActionLabel ?? props.longPressHint }]
          : undefined
      }
      onAccessibilityAction={
        props.onLongPress
          ? (event) => {
              if (event.nativeEvent.actionName === "longpress" && !props.disabled) {
                props.onLongPress?.();
              }
            }
          : undefined
      }
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(props.disabled), selected: props.selected }}
      className={cn(
        "size-12 items-center justify-center",
        props.disabled && variant !== "standard"
          ? "rounded-full bg-subtle-strong"
          : containerClassName,
      )}
    >
      <SymbolView
        name={props.icon}
        size={24}
        tintColorClassName={
          props.disabled
            ? "accent-icon-subtle"
            : variant === "standard"
              ? (props.tintColorClassName ?? iconTintClassName)
              : iconTintClassName
        }
      />
      <IconBadge count={props.badge} />
    </Pressable>
  );
}

import { useEffect, useEffectEvent, type ReactNode } from "react";
import { BackHandler, Pressable, ScrollView, View } from "react-native";
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  ReduceMotion,
  SlideInDown,
  SlideOutDown,
} from "react-native-reanimated";

import { SymbolView as AppSymbol } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { CAMERA_COLORS } from "./CameraControls";

const SHEET_EASING = Easing.bezier(0.32, 0.72, 0, 1);
const SHEET_ENTERING = SlideInDown.duration(280)
  .easing(SHEET_EASING)
  .reduceMotion(ReduceMotion.System);
const SHEET_EXITING = SlideOutDown.duration(200)
  .easing(SHEET_EASING)
  .reduceMotion(ReduceMotion.System);
const SCRIM_ENTERING = FadeIn.duration(200);
const SCRIM_EXITING = FadeOut.duration(160);

/** A dark sheet over the viewfinder. The preview keeps running behind it. */
export function CameraSheet(props: {
  readonly title: string;
  readonly closeLabel: string;
  readonly bottomInset: number;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const close = useEffectEvent(() => props.onClose());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Android back closes the sheet before it leaves the camera
  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      close();
      return true;
    });
    return () => subscription.remove();
  }, []);

  return (
    <View className="absolute inset-0 justify-end" pointerEvents="box-none">
      <Animated.View entering={SCRIM_ENTERING} exiting={SCRIM_EXITING} className="absolute inset-0">
        <Pressable
          accessibilityLabel={props.closeLabel}
          onPress={props.onClose}
          className="flex-1 bg-black/40"
        />
      </Animated.View>
      <Animated.View
        entering={SHEET_ENTERING}
        exiting={SHEET_EXITING}
        className="w-full max-w-[560px] self-center rounded-t-3xl"
        style={{ backgroundColor: "rgba(16,16,16,0.97)", maxHeight: "78%" }}
      >
        <View className="items-center pt-2">
          <View className="h-1 w-9 rounded-full bg-white/25" />
        </View>
        <View className="flex-row items-center px-5 pb-1 pt-2">
          <AppText className="flex-1 text-lg font-semibold text-white">{props.title}</AppText>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={props.closeLabel}
            onPress={props.onClose}
            hitSlop={10}
            className="h-8 w-8 items-center justify-center rounded-full bg-white/10 active:opacity-70"
          >
            <AppSymbol name="xmark" size={14} tintColor="white" />
          </Pressable>
        </View>
        <ScrollView
          contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: props.bottomInset + 20 }}
        >
          {props.children}
        </ScrollView>
      </Animated.View>
    </View>
  );
}

export function SheetSection(props: {
  readonly title: string;
  readonly detail?: string | null;
  readonly children: ReactNode;
}) {
  return (
    <View className="gap-2 pt-5">
      <View className="flex-row items-baseline">
        <AppText className="flex-1 text-xs font-semibold uppercase tracking-wide text-white/50">
          {props.title}
        </AppText>
        {props.detail ? (
          <AppText className="text-sm text-white/70" style={{ fontVariant: ["tabular-nums"] }}>
            {props.detail}
          </AppText>
        ) : null}
      </View>
      {props.children}
    </View>
  );
}

export function Segmented<T extends string | number>(props: {
  readonly options: ReadonlyArray<{ readonly value: T; readonly label: string }>;
  readonly value: T | undefined;
  readonly disabled?: boolean;
  readonly onChange: (value: T) => void;
}) {
  return (
    <View
      accessibilityRole="radiogroup"
      className="flex-row rounded-xl bg-white/10 p-1"
      style={{ opacity: props.disabled ? 0.45 : 1 }}
    >
      {props.options.map((option) => {
        const selected = option.value === props.value;
        return (
          <Pressable
            key={String(option.value)}
            accessibilityRole="radio"
            accessibilityState={{ selected, disabled: props.disabled }}
            disabled={props.disabled}
            onPress={() => props.onChange(option.value)}
            className="h-9 flex-1 items-center justify-center rounded-lg active:opacity-70"
            style={selected ? { backgroundColor: "rgba(255,255,255,0.92)" } : undefined}
          >
            <AppText
              className={selected ? "font-semibold text-black" : "text-white"}
              style={{ fontVariant: ["tabular-nums"] }}
            >
              {option.label}
            </AppText>
          </Pressable>
        );
      })}
    </View>
  );
}

export function SheetChoice(props: {
  readonly label: string;
  readonly detail?: string | null;
  readonly selected?: boolean;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected: props.selected, disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      className="min-h-12 flex-row items-center gap-3 rounded-xl px-3 active:bg-white/10"
      style={{ opacity: props.disabled ? 0.45 : 1 }}
    >
      <View className="flex-1">
        <AppText className="text-white" numberOfLines={1}>
          {props.label}
        </AppText>
        {props.detail ? (
          <AppText className="text-sm text-white/55" numberOfLines={1}>
            {props.detail}
          </AppText>
        ) : null}
      </View>
      {props.selected ? (
        <AppSymbol name="checkmark" size={18} tintColor={CAMERA_COLORS.active} />
      ) : null}
    </Pressable>
  );
}

export function SheetToggle(props: {
  readonly label: string;
  readonly detail?: string;
  readonly value: boolean;
  readonly disabled?: boolean;
  readonly onChange: (value: boolean) => void;
}) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: props.value, disabled: props.disabled }}
      disabled={props.disabled}
      onPress={() => props.onChange(!props.value)}
      className="min-h-12 flex-row items-center gap-3 rounded-xl px-3 active:bg-white/10"
      style={{ opacity: props.disabled ? 0.45 : 1 }}
    >
      <View className="flex-1">
        <AppText className="text-white">{props.label}</AppText>
        {props.detail ? <AppText className="text-sm text-white/55">{props.detail}</AppText> : null}
      </View>
      <View
        className="h-7 w-12 justify-center rounded-full px-0.5"
        style={{ backgroundColor: props.value ? CAMERA_COLORS.ok : "rgba(255,255,255,0.2)" }}
      >
        <View
          className="h-6 w-6 rounded-full bg-white"
          style={{ alignSelf: props.value ? "flex-end" : "flex-start" }}
        />
      </View>
    </Pressable>
  );
}

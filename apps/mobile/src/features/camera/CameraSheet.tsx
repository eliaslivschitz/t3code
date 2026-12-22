import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useState, type ReactNode, type Ref } from "react";
import {
  BackHandler,
  Pressable,
  ScrollView,
  View,
  useWindowDimensions,
  type ScrollViewInstance,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useKeyboardState } from "react-native-keyboard-controller";
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  ReduceMotion,
  SlideInDown,
  SlideOutDown,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView as AppSymbol, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { CAMERA_COLORS } from "./CameraControls";

const SHEET_EASING = Easing.bezier(0.32, 0.72, 0, 1);
const BOTTOM_ENTERING = SlideInDown.duration(280)
  .easing(SHEET_EASING)
  .reduceMotion(ReduceMotion.System);
const BOTTOM_EXITING = SlideOutDown.duration(200)
  .easing(SHEET_EASING)
  .reduceMotion(ReduceMotion.System);
const SIDE_ENTERING = FadeIn.duration(180).reduceMotion(ReduceMotion.System);
const SIDE_EXITING = FadeOut.duration(140).reduceMotion(ReduceMotion.System);

const HALF = 0.46;
const EXPANDED = 0.78;
/** The picture keeps at least this much height, whatever the keyboard takes. */
const MIN_PICTURE = 140;
/** Its title and tabs. */
const MIN_PANEL = 120;

/** Where a panel sits. The viewfinder takes the rest of the window, so nothing covers the picture. */
export interface CameraDock {
  readonly side: "bottom" | "left";
  readonly left: number;
  readonly bottom: number;
  readonly keyboard: number;
  readonly expanded: boolean;
  readonly setExpanded: (expanded: boolean) => void;
}

export function useCameraDock(wide: boolean): CameraDock {
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardState((state) => (state.isVisible ? state.height : 0));
  const [expanded, setExpanded] = useState(false);
  if (wide) {
    const left = insets.left + Math.min(420, Math.round(window.width * 0.45));
    return { side: "left", left, bottom: keyboard, keyboard, expanded: false, setExpanded };
  }
  const height = Math.max(
    MIN_PANEL,
    Math.min(
      Math.round(window.height * (expanded ? EXPANDED : HALF)),
      window.height - keyboard - insets.top - MIN_PICTURE,
    ),
  );
  return { side: "bottom", left: 0, bottom: keyboard + height, keyboard, expanded, setExpanded };
}

/** A dark panel docked beside or below the viewfinder, which stays usable. */
export function CameraSheet(props: {
  readonly title: string;
  readonly closeLabel: string;
  readonly dock: CameraDock;
  readonly onClose: () => void;
  /** A button beside the title. */
  readonly action?: ReactNode;
  /** Stays above the scrolling content. */
  readonly tabs?: ReactNode;
  readonly contentRef?: Ref<ScrollViewInstance>;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { dock, contentRef } = props;
  const docked = dock.side === "bottom";
  const close = useEffectEvent(() => props.onClose());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Android back closes the panel before it leaves the camera
  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      close();
      return true;
    });
    return () => subscription.remove();
  }, []);

  const dragged = useEffectEvent((distance: number) => {
    if (Math.abs(distance) < 32) return;
    if (distance < 0) dock.setExpanded(true);
    else if (dock.expanded) dock.setExpanded(false);
    else props.onClose();
  });
  const [drag] = useState(() =>
    Gesture.Pan()
      .activeOffsetY([-12, 12])
      .runOnJS(true)
      .onEnd((event) => dragged(event.translationY)),
  );

  const header = (
    <View collapsable={false}>
      {docked ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            dock.expanded ? gt`Show more of the picture` : gt`Make the panel taller`
          }
          accessibilityState={{ expanded: dock.expanded }}
          onPress={() => dock.setExpanded(!dock.expanded)}
          className="h-6 items-center justify-center"
        >
          <View className="h-1 w-9 rounded-full bg-white/35" />
        </Pressable>
      ) : null}
      <View className="flex-row items-center gap-2 px-4 pb-2">
        <AppText className="flex-1 text-base font-semibold text-white" numberOfLines={1}>
          {props.title}
        </AppText>
        {props.action}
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
    </View>
  );

  return (
    <Animated.View
      entering={docked ? BOTTOM_ENTERING : SIDE_ENTERING}
      exiting={docked ? BOTTOM_EXITING : SIDE_EXITING}
      className={docked ? "absolute left-0 right-0 rounded-t-3xl" : "absolute left-0 top-0"}
      style={{
        backgroundColor: "#101010",
        bottom: dock.keyboard,
        ...(docked
          ? { height: dock.bottom - dock.keyboard }
          : { width: dock.left, paddingLeft: insets.left, paddingTop: insets.top + 12 }),
      }}
    >
      {docked ? <GestureDetector gesture={drag}>{header}</GestureDetector> : header}
      {props.tabs}
      <ScrollView
        ref={contentRef}
        className="flex-1"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingBottom: 20 + (dock.keyboard > 0 ? 0 : insets.bottom),
        }}
      >
        {props.children}
      </ScrollView>
    </Animated.View>
  );
}

/** One row of choices that scrolls sideways when it does not fit. */
export function SheetTabs<T extends string>(props: {
  readonly tabs: ReadonlyArray<{
    readonly value: T;
    readonly label: string;
    readonly on?: boolean;
    readonly alert?: boolean;
  }>;
  readonly value: T;
  readonly onChange: (value: T) => void;
}) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      style={{ flexGrow: 0, flexShrink: 0 }}
      contentContainerStyle={{ gap: 6, paddingHorizontal: 16, paddingBottom: 4 }}
    >
      {props.tabs.map((tab) => {
        const selected = tab.value === props.value;
        return (
          <Pressable
            key={tab.value}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            onPress={() => props.onChange(tab.value)}
            className="h-9 flex-row items-center gap-1.5 rounded-full px-3.5 active:opacity-70"
            style={{
              backgroundColor: selected ? "rgba(255,255,255,0.92)" : "rgba(255,255,255,0.1)",
            }}
          >
            {tab.on || tab.alert ? (
              <View
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: tab.alert ? CAMERA_COLORS.record : CAMERA_COLORS.ok }}
              />
            ) : null}
            <AppText className={selected ? "font-semibold text-black" : "text-white"}>
              {tab.label}
            </AppText>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

/** A small pill for the panel's header and rows of actions. */
export function SheetButton(props: {
  readonly label: string;
  readonly icon?: AppSymbolName;
  readonly tone?: "plain" | "primary" | "danger" | "active";
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const tone = props.tone ?? "plain";
  const color = tone === "danger" ? "#FF8A80" : tone === "plain" ? "white" : "black";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      hitSlop={4}
      className="h-9 flex-row items-center justify-center gap-1.5 rounded-full px-3.5 active:opacity-70"
      style={{ backgroundColor: BUTTON_FILL[tone], opacity: props.disabled ? 0.5 : 1 }}
    >
      {props.icon ? <AppSymbol name={props.icon} size={14} tintColor={color} /> : null}
      <AppText className="text-sm font-semibold" style={{ color }} numberOfLines={1}>
        {props.label}
      </AppText>
    </Pressable>
  );
}

const BUTTON_FILL = {
  plain: "rgba(255,255,255,0.14)",
  primary: "rgba(255,255,255,0.95)",
  danger: "rgba(255,59,48,0.2)",
  active: CAMERA_COLORS.active,
} as const;

/** A named setting above its control. */
export function SheetField(props: { readonly label: string; readonly children: ReactNode }) {
  return (
    <View className="gap-1.5">
      <AppText className="text-xs text-white/60">{props.label}</AppText>
      {props.children}
    </View>
  );
}

export function SheetSection(props: {
  readonly title: string;
  readonly detail?: string | null;
  readonly children: ReactNode;
}) {
  return (
    <View className="gap-2.5 pt-4">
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

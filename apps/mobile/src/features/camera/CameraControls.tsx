import { Image } from "expo-image";
import { useEffect, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import Animated, { cubicBezier, useReducedMotion } from "react-native-reanimated";

import { SymbolView as AppSymbol, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { useStableCallback } from "../../lib/useStableCallback";
import { meterLevel } from "./cameraFormat";

export const CAMERA_COLORS = {
  record: "#FF3B30",
  active: "#FFD60A",
  ok: "#30D158",
  warn: "#FF9F0A",
  glass: "rgba(18,18,18,0.6)",
} as const;

const EASE_OUT = cubicBezier(0.23, 1, 0.32, 1);

/** Circle to rounded square, the way every camera says "recording". */
export function ShutterButton(props: {
  readonly recording: boolean;
  readonly disabled: boolean;
  /** Dims the button without disabling it, so a hold that is starting still sees its release. */
  readonly busy?: boolean;
  readonly label: string;
  readonly hint?: string;
  readonly onPress: () => void;
  readonly onLongPress?: () => void;
  readonly onPressOut?: () => void;
  readonly size?: number;
}) {
  const reducedMotion = useReducedMotion();
  const size = props.size ?? 84;
  const dot = Math.round(size * 0.76);
  const release = useStableCallback(() => props.onPressOut?.());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a held button that goes away with its layout never sees the finger lift
  useEffect(() => release, [release]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityHint={props.hint}
      onPress={props.onPress}
      onLongPress={props.onLongPress}
      onPressOut={release}
      delayLongPress={250}
      disabled={props.disabled}
      hitSlop={8}
      className="items-center justify-center rounded-full border-white"
      style={{
        width: size,
        height: size,
        borderWidth: Math.round(size * 0.06),
        opacity: props.disabled || props.busy ? 0.4 : 1,
      }}
    >
      {({ pressed }) => (
        <Animated.View
          style={{
            width: dot,
            height: dot,
            backgroundColor: CAMERA_COLORS.record,
            borderRadius: props.recording ? dot / 4 : dot / 2,
            transform: [{ scale: props.recording ? 0.5 : pressed ? 0.92 : 1 }],
            transitionProperty: ["transform", "borderRadius"],
            transitionDuration: reducedMotion ? 0 : 220,
            transitionTimingFunction: EASE_OUT,
          }}
        />
      )}
    </Pressable>
  );
}

export function RoundButton(props: {
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly size?: number;
  readonly tint?: string;
}) {
  const size = props.size ?? 48;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      disabled={props.disabled}
      hitSlop={8}
      className="items-center justify-center rounded-full active:scale-95"
      style={{
        width: size,
        height: size,
        backgroundColor: CAMERA_COLORS.glass,
        borderColor: "rgba(255,255,255,0.35)",
        borderWidth: 1,
        opacity: props.disabled ? 0.35 : 1,
      }}
    >
      <AppSymbol
        name={props.icon}
        size={Math.round(size * 0.46)}
        tintColor={props.tint ?? "white"}
      />
    </Pressable>
  );
}

/** The last take's poster frame; the way into the gallery. */
export function GalleryButton(props: {
  readonly thumbnail: string | null;
  readonly label: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      hitSlop={8}
      className="h-14 w-14 items-center justify-center overflow-hidden rounded-full border border-white/40 active:scale-95"
      style={{ backgroundColor: CAMERA_COLORS.glass }}
    >
      {props.thumbnail ? (
        <Image source={{ uri: props.thumbnail }} style={{ width: "100%", height: "100%" }} />
      ) : (
        <AppSymbol name="photo" size={22} tintColor="white" />
      )}
    </Pressable>
  );
}

/** A glass pill for the top bar. */
export function CameraPill(props: {
  readonly children: ReactNode;
  readonly label: string;
  readonly onPress?: () => void;
  readonly disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole={props.onPress ? "button" : "text"}
      accessibilityLabel={props.label}
      onPress={props.onPress}
      disabled={props.disabled || !props.onPress}
      hitSlop={6}
      className="h-10 flex-row items-center gap-1.5 rounded-full px-3 active:opacity-70"
      style={{ backgroundColor: CAMERA_COLORS.glass, opacity: props.disabled ? 0.5 : 1 }}
    >
      {props.children}
    </Pressable>
  );
}

/** Peak level over the -60..0 dBFS range; red near clipping. */
export function AudioMeter(props: { readonly peakDb: number; readonly tone: string }) {
  const reducedMotion = useReducedMotion();
  const level = meterLevel(props.peakDb);
  return (
    <View className="h-1.5 w-14 overflow-hidden rounded-full bg-white/20">
      <Animated.View
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          bottom: 0,
          right: 0,
          transformOrigin: "left",
          transform: [{ scaleX: Math.round(level * 50) / 50 }],
          backgroundColor: props.peakDb > -3 ? CAMERA_COLORS.record : props.tone,
          transitionProperty: "transform",
          transitionDuration: reducedMotion ? 0 : 180,
          transitionTimingFunction: "linear",
        }}
      />
    </View>
  );
}

/** A small badge for a setting that is off its automatic value; tapping it is the way back. */
export function OffAutoBadge(props: {
  readonly icon?: AppSymbolName;
  readonly text: string;
  readonly label: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      hitSlop={8}
      className="h-8 flex-row items-center gap-1 rounded-full px-2.5 active:opacity-70"
      style={{ backgroundColor: CAMERA_COLORS.glass }}
    >
      {props.icon ? (
        <AppSymbol name={props.icon} size={14} tintColor={CAMERA_COLORS.active} />
      ) : null}
      <AppText
        className="text-sm font-semibold"
        style={{ color: CAMERA_COLORS.active, fontVariant: ["tabular-nums"] }}
      >
        {props.text}
      </AppText>
    </Pressable>
  );
}

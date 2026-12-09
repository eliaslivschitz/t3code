import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState } from "react";
import { View, type AccessibilityActionEvent } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { useStableCallback } from "../../lib/useStableCallback";
import { evAtFraction, fractionOfEv } from "./cameraFormat";
import { CAMERA_COLORS } from "./CameraControls";

const THUMB = 28;
const SETTLE = { duration: 300, dampingRatio: 1 } as const;

/**
 * Exposure compensation in the camera's own steps. The thumb follows the finger from where it was
 * grabbed; each step reaches the camera once, with a firmer tick at zero.
 */
export function ExposureSlider(props: {
  readonly ev: number;
  readonly evMin: number;
  readonly evMax: number;
  readonly evStep: number;
  readonly label: string;
  readonly valueText: string;
  readonly onChange: (ev: number) => void;
}) {
  const reducedMotion = useReducedMotion();
  const width = useSharedValue(0);
  const fraction = useSharedValue(fractionOfEv(props.ev, props.evMin, props.evMax));
  const start = useSharedValue(0);
  const committed = useSharedValue(props.ev);
  const dragging = useSharedValue(false);
  const bounds = useSharedValue({ min: props.evMin, max: props.evMax });

  const releasedAt = useRef(0);
  const commit = useStableCallback((ev: number) => {
    props.onChange(ev);
    if (ev === 0) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    else void Haptics.selectionAsync();
  });
  const markReleased = useStableCallback(() => {
    releasedAt.current = Date.now();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the exposure the camera reports while no finger is on the slider
  useEffect(() => {
    bounds.set({ min: props.evMin, max: props.evMax });
    // Status lags the slider by up to 200 ms; a stale value right after release would yank the thumb.
    if (dragging.get() || Date.now() - releasedAt.current < 400) return;
    committed.set(props.ev);
    const target = fractionOfEv(props.ev, props.evMin, props.evMax);
    fraction.set(reducedMotion ? target : withSpring(target, SETTLE));
  }, [props.ev, props.evMin, props.evMax, reducedMotion, bounds, committed, dragging, fraction]);

  const [gesture] = useState(() => {
    const moveTo = (next: number) => {
      "worklet";
      const clamped = Math.min(1, Math.max(0, next));
      fraction.set(clamped);
      const ev = evAtFraction(clamped, bounds.get().min, bounds.get().max);
      if (ev !== committed.get()) {
        committed.set(ev);
        scheduleOnRN(commit, ev);
      }
    };
    const settle = () => {
      "worklet";
      dragging.set(false);
      scheduleOnRN(markReleased);
      fraction.set(
        withSpring(fractionOfEv(committed.get(), bounds.get().min, bounds.get().max), SETTLE),
      );
    };
    const pan = Gesture.Pan()
      .activeOffsetX([-4, 4])
      .failOffsetY([-14, 14])
      .onStart(() => {
        dragging.set(true);
        start.set(fraction.get());
      })
      .onUpdate((event) => {
        if (width.get() > 0) moveTo(start.get() + event.translationX / width.get());
      })
      .onFinalize(settle);
    const tap = Gesture.Tap().onEnd((event) => {
      if (width.get() > 0) moveTo((event.x - THUMB / 2) / width.get());
      settle();
    });
    return Gesture.Race(pan, tap);
  });

  const thumbStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: fraction.get() * width.get() }],
  }));
  const fillStyle = useAnimatedStyle(() => {
    const zero = fractionOfEv(0, bounds.get().min, bounds.get().max) * width.get();
    const at = fraction.get() * width.get();
    return { left: THUMB / 2 + Math.min(zero, at), width: Math.abs(at - zero) };
  });

  const stepsPerStop = Math.max(1, Math.round(1 / props.evStep));
  const stops: number[] = [];
  for (
    let ev = Math.ceil(props.evMin / stepsPerStop) * stepsPerStop;
    ev <= props.evMax;
    ev += stepsPerStop
  ) {
    stops.push(ev);
  }

  const handleAccessibilityAction = (event: AccessibilityActionEvent) => {
    const direction = event.nativeEvent.actionName === "increment" ? 1 : -1;
    const next = Math.min(props.evMax, Math.max(props.evMin, props.ev + direction));
    if (next !== props.ev) props.onChange(next);
  };

  return (
    <GestureDetector gesture={gesture}>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={props.label}
        accessibilityValue={{ text: props.valueText }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={handleAccessibilityAction}
        className="h-12 justify-center"
        onLayout={(event) => width.set(Math.max(0, event.nativeEvent.layout.width - THUMB))}
      >
        <View
          className="absolute h-1 rounded-full bg-white/20"
          style={{ left: THUMB / 2, right: THUMB / 2 }}
        />
        {stops.map((ev) => (
          <View
            key={ev}
            pointerEvents="none"
            className="absolute rounded-full"
            style={{
              left: `${fractionOfEv(ev, props.evMin, props.evMax) * 100}%`,
              marginLeft: ev === 0 ? THUMB / 2 - 1 : THUMB / 2 - 0.5,
              width: ev === 0 ? 2 : 1,
              height: ev === 0 ? 14 : 8,
              backgroundColor: ev === 0 ? "white" : "rgba(255,255,255,0.45)",
              transform: [{ translateX: -fractionOfEv(ev, props.evMin, props.evMax) * THUMB }],
            }}
          />
        ))}
        <Animated.View
          pointerEvents="none"
          className="absolute h-1 rounded-full"
          style={[{ backgroundColor: CAMERA_COLORS.active }, fillStyle]}
        />
        <Animated.View
          pointerEvents="none"
          className="absolute left-0 items-center justify-center rounded-full bg-white"
          style={[{ width: THUMB, height: THUMB }, thumbStyle]}
        />
      </View>
    </GestureDetector>
  );
}

import { useGT } from "gt-react-native";
import { useEffectEvent } from "react";
import { View, type AccessibilityActionEvent } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";

import { WORKSPACE_PANE_TIMING } from "./workspace-pane-animation";

const GRIP_WIDTH = 32;
const GRIP_HEIGHT = 96;
const KEYBOARD_STEP = 24;

function createResizeGesture(input: {
  readonly width: number;
  readonly min: number;
  readonly max: number;
  readonly offset: SharedValue<number>;
  readonly dragging: SharedValue<number>;
  readonly released: SharedValue<number>;
  readonly onResize: (width: number) => void;
  readonly onReset: () => void;
}) {
  const { width, min, max, offset, dragging, released, onResize, onReset } = input;
  const pan = Gesture.Pan()
    .activeOffsetX([-8, 8])
    .failOffsetY([-32, 32])
    .onStart(() => {
      released.set(0);
      dragging.set(withTiming(1, { duration: 120 }));
    })
    .onUpdate((event) => {
      offset.set(Math.min(max, Math.max(min, width + event.translationX)) - width);
    })
    .onEnd((_event, success) => {
      if (!success) return;
      released.set(1);
      runOnJS(onResize)(width + offset.get());
    })
    .onFinalize((_event, success) => {
      dragging.set(withTiming(0, { duration: 120 }));
      // A released drag keeps its offset until the new width lands; a cancelled one springs back.
      if (!success) offset.set(withTiming(0, WORKSPACE_PANE_TIMING));
    });
  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd((_event, success) => {
      if (success) runOnJS(onReset)();
    });
  return Gesture.Race(pan, doubleTap);
}

/**
 * The grip on the sidebar's trailing edge. A drag moves only this handle and a guide line on the UI
 * thread; the layout takes the new width once, on release, through its normal resize animation.
 */
export function SidebarResizeHandle(props: {
  /** Where the sidebar's trailing edge is, in window dp, while it animates. */
  readonly edge: SharedValue<number>;
  readonly width: number;
  readonly min: number;
  readonly max: number;
  readonly onResize: (width: number) => void;
  readonly onReset: () => void;
}) {
  const gt = useGT();
  const { edge, width, min, max } = props;
  const offset = useSharedValue(0);
  const dragging = useSharedValue(0);
  const released = useSharedValue(0);
  const resize = useEffectEvent((next: number) => props.onResize(next));
  const reset = useEffectEvent(() => props.onReset());

  const gesture = createResizeGesture({
    width,
    min,
    max,
    offset,
    dragging,
    released,
    onResize: resize,
    onReset: reset,
  });

  const handleAccessibilityAction = (event: AccessibilityActionEvent) => {
    if (event.nativeEvent.actionName === "increment") {
      props.onResize(Math.min(max, width + KEYBOARD_STEP));
    } else if (event.nativeEvent.actionName === "decrement") {
      props.onResize(Math.max(min, width - KEYBOARD_STEP));
    }
  };

  // A released drag keeps its offset until the sidebar's edge moves to the new width, so the grip
  // never shows at the old edge.
  useAnimatedReaction(
    () => edge.get(),
    (current, previous) => {
      if (released.get() === 1 && previous !== null && Math.abs(current - previous) > 0.5) {
        released.set(0);
        offset.set(0);
      }
    },
  );

  const placement = useAnimatedStyle(() => ({
    transform: [{ translateX: edge.get() + offset.get() - GRIP_WIDTH / 2 }],
  }));
  const guide = useAnimatedStyle(() => ({ opacity: dragging.get() }));

  return (
    <Animated.View
      pointerEvents="box-none"
      className="absolute inset-y-0 left-0 z-[4] justify-center"
      style={[{ width: GRIP_WIDTH, elevation: 9 }, placement]}
    >
      <Animated.View
        pointerEvents="none"
        className="absolute inset-y-0 self-center bg-primary"
        style={[{ width: 2 }, guide]}
      />
      <GestureDetector gesture={gesture}>
        <View
          className="items-center justify-center"
          style={{ width: GRIP_WIDTH, height: GRIP_HEIGHT }}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={gt`Resize sidebar`}
          accessibilityValue={{ now: Math.round(width), min, max }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={handleAccessibilityAction}
        >
          <View className="h-16 w-1.5 rounded-full bg-foreground-muted opacity-60" />
        </View>
      </GestureDetector>
    </Animated.View>
  );
}

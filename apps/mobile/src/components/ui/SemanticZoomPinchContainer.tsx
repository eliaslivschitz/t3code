import type { ReactNode } from "react";
import { View } from "react-native";
import {
  GestureDetector,
  useNativeGesture,
  useSimultaneousGestures,
} from "react-native-gesture-handler";

import { useSemanticPinchGesture } from "../../lib/useSemanticPinchGesture";

/**
 * Wraps a scrollable native container so two-finger pinch steps a semantic zoom level
 * simultaneously with normal native scrolling.
 */
export function SemanticZoomPinchContainer<T extends string>(props: {
  readonly levels: readonly T[];
  readonly current: T;
  readonly enabled?: boolean;
  readonly onChange?: (next: T) => void;
  readonly children: ReactNode;
}) {
  const nativeScroll = useNativeGesture();
  const pinch = useSemanticPinchGesture({
    levels: props.levels,
    current: props.current,
    enabled: props.enabled !== false,
    onChange: props.onChange,
  });
  const gesture = useSimultaneousGestures(nativeScroll, pinch);
  return (
    <GestureDetector gesture={gesture}>
      <View className="flex-1">{props.children}</View>
    </GestureDetector>
  );
}

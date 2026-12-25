import { evaluatePinchZoomStep } from "@t3tools/client-runtime/semantic-zoom";
import { useRef } from "react";
import { usePinchGesture } from "react-native-gesture-handler";

/**
 * Steps a discrete semantic zoom level on two-finger pinch without requiring worklets or
 * interfering with single-finger vertical scrolling.
 */
export function useSemanticPinchGesture<T extends string>(options: {
  readonly levels: readonly T[];
  readonly current: T;
  readonly enabled: boolean;
  readonly onChange: ((next: T) => void) | undefined;
}) {
  const gestureRef = useRef<{ level: T; anchorScale: number } | null>(null);

  return usePinchGesture({
    enabled: options.enabled && Boolean(options.onChange),
    disableReanimated: true,
    runOnJS: true,
    onBegin: () => {
      gestureRef.current = { level: options.current, anchorScale: 1 };
    },
    onUpdate: (event) => {
      const state = gestureRef.current ?? { level: options.current, anchorScale: 1 };
      const result = evaluatePinchZoomStep(
        options.levels,
        state.level,
        event.scale,
        state.anchorScale,
      );
      gestureRef.current = { level: result.level, anchorScale: result.anchorScale };
      if (result.stepped) {
        options.onChange?.(result.level);
      }
    },
    onFinalize: () => {
      gestureRef.current = null;
    },
  });
}

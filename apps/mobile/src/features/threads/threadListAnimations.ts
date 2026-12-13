import { ReduceMotion, withTiming, type LayoutAnimationFunction } from "react-native-reanimated";

const TIMING = { duration: 180, reduceMotion: ReduceMotion.System } as const;

/**
 * Rows glide to their new position and height. Their width is never animated: it follows the pane,
 * and a width transition leaves rows at the old width while the sidebar is dragged narrower.
 */
export const THREAD_LIST_ROW_LAYOUT: LayoutAnimationFunction = (values) => {
  "worklet";
  return {
    initialValues: {
      originX: values.targetOriginX,
      originY: values.currentOriginY,
      width: values.targetWidth,
      height: values.currentHeight,
    },
    animations: {
      originY: withTiming(values.targetOriginY, TIMING),
      height: withTiming(values.targetHeight, TIMING),
    },
  };
};

import { createScrollChromeTracker } from "@t3tools/client-runtime/scroll-chrome";
import { createContext, use, useRef, useState, type ReactNode } from "react";
import { Keyboard, type NativeScrollEvent, type ScrollViewProps } from "react-native";
import { Easing, ReduceMotion, useDerivedValue, withTiming } from "react-native-reanimated";
import { BottomSheetContext } from "../../components/ui/BottomSheetContext";
import { RoutedFormSheetContext } from "../../components/ui/RoutedFormSheetContext";

const Hidden = createContext(false);
const SetHidden = createContext<(hidden: boolean) => void>(() => {});

export function ScrollChromeProvider(props: { route: string; children: ReactNode }) {
  const [route, setRoute] = useState(props.route);
  const [hidden, setHidden] = useState(false);
  if (route !== props.route) {
    setRoute(props.route);
    setHidden(false);
  }
  return (
    <SetHidden value={setHidden}>
      <Hidden value={hidden}>{props.children}</Hidden>
    </SetHidden>
  );
}

export function useChromeHidden() {
  return use(Hidden);
}

// One interruptible UI-thread clock for all layers of a collapsing bar.
export function useChromeCollapseProgress(hidden: boolean) {
  return useDerivedValue(() =>
    withTiming(hidden ? 1 : 0, {
      duration: 260,
      easing: Easing.inOut(Easing.cubic),
      reduceMotion: ReduceMotion.System,
    }),
  );
}

export function useSetChromeHidden() {
  return use(SetHidden);
}

type ScrollHandlers = Pick<ScrollViewProps, "onScroll" | "onScrollBeginDrag" | "onScrollEndDrag">;

function scrollPosition(event: NativeScrollEvent) {
  const top = event.contentInset?.top ?? 0;
  const end = Math.max(
    0,
    event.contentSize.height +
      top +
      (event.contentInset?.bottom ?? 0) -
      event.layoutMeasurement.height,
  );
  return { offset: Math.max(0, Math.min(end, event.contentOffset.y + top)), end };
}

export function useScrollChrome(handlers: ScrollHandlers = {}) {
  const setHidden = useSetChromeHidden();
  const sheet = use(RoutedFormSheetContext);
  const bottomSheet = use(BottomSheetContext);
  const [tracker] = useState(createScrollChromeTracker);
  const drag = useRef<ReturnType<typeof scrollPosition> | null>(null);
  const move = (event: NativeScrollEvent) => {
    const last = drag.current;
    if (!last) return;
    const next = scrollPosition(event);
    drag.current = next;
    // Count travel inside both viewports' scroll ranges. A moving end can clamp
    // the offset during a real reversal, or before the next scroll event.
    const delta = Math.min(next.offset, last.end) - Math.min(last.offset, next.end);
    const hide = next.offset <= 1 ? false : tracker.move(delta);
    if (hide === null) return;
    // Leave room to reverse the drag even when removing both bars makes the viewport taller.
    if (
      hide &&
      (event.contentSize.height - event.layoutMeasurement.height < 160 || Keyboard.isVisible())
    )
      return;
    setHidden(hide);
  };
  return {
    onScrollBeginDrag(event) {
      if (!sheet && !bottomSheet) {
        tracker.reset();
        drag.current = scrollPosition(event.nativeEvent);
      }
      handlers.onScrollBeginDrag?.(event);
    },
    onScroll(event) {
      move(event.nativeEvent);
      handlers.onScroll?.(event);
    },
    onScrollEndDrag(event) {
      move(event.nativeEvent);
      drag.current = null;
      handlers.onScrollEndDrag?.(event);
    },
  } satisfies ScrollHandlers;
}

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
  return Math.max(0, event.contentOffset.y + (event.contentInset?.top ?? 0));
}

export function useScrollChrome(handlers: ScrollHandlers = {}) {
  const setHidden = useSetChromeHidden();
  const sheet = use(RoutedFormSheetContext);
  const bottomSheet = use(BottomSheetContext);
  const [tracker] = useState(createScrollChromeTracker);
  const drag = useRef<{ offset: number; height: number } | null>(null);
  const move = (event: NativeScrollEvent) => {
    const last = drag.current;
    if (!last) return;
    const offset = scrollPosition(event);
    const height = event.layoutMeasurement.height;
    // Hiding an in-flow bar can clamp the list offset under the finger.
    const delta = height === last.height ? offset - last.offset : 0;
    last.offset = offset;
    last.height = height;
    const hide = offset <= 1 ? false : tracker.move(delta);
    if (hide === null) return;
    // Leave room to reverse the drag even when removing both bars makes the viewport taller.
    if (hide && (event.contentSize.height - height < 160 || Keyboard.isVisible())) return;
    setHidden(hide);
  };
  return {
    onScrollBeginDrag(event) {
      if (!sheet && !bottomSheet) {
        tracker.reset();
        drag.current = {
          offset: scrollPosition(event.nativeEvent),
          height: event.nativeEvent.layoutMeasurement.height,
        };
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

import {
  conversationRestsOut,
  readerHeading,
  readerTravel,
  readsHistory,
  restsOut,
  rideConversation,
  rideScroll,
  type ScrollPosition,
} from "@t3tools/client-runtime/scroll-chrome";
import { createContext, use, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { View, type ScrollViewInstance } from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, {
  Easing,
  ReduceMotion,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type ScrollEvent,
  type SharedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";

import { useBarInset } from "../../components/ui/useBarInset";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { flattenThemeColor } from "../../lib/mobileTheme";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { useAdaptiveWorkspaceLayout } from "./adaptive-workspace-context";
import {
  DeferChromeUntilDragEndContext,
  useChromeHidden,
  useSetChromeHidden,
} from "./ScrollChrome";
import type { ScrollLinkedChromeProps } from "./ScrollLinkedChrome";

const SETTLE = {
  duration: 180,
  easing: Easing.out(Easing.cubic),
  reduceMotion: ReduceMotion.System,
};
// Matches the bars of the screens that only hide or show them.
const HIDE = { ...SETTLE, duration: 260, easing: Easing.inOut(Easing.cubic) };

/** `out` values are pixels each bar has left the screen by. */
interface LinkedBars {
  readonly topInset: number;
  readonly topOut: SharedValue<number>;
  /** The part of the header that leaves; its status bar strip stays. */
  readonly topSize: SharedValue<number>;
  readonly bottomInset: number;
  readonly bottomOut: SharedValue<number>;
  readonly bottomSize: number;
  /** What the screen shows, and the same key again while the reader is in its history. */
  readonly resetKey: string | null;
  readonly readingKey: SharedValue<string | null>;
}

const BodyBarsContext = createContext<LinkedBars | null>(null);
// Only the header slot reads this, so a sheet's own header inside the body stays still.
const HeaderBarsContext = createContext<LinkedBars | null>(null);

export function ScrollLinkedChrome(props: ScrollLinkedChromeProps) {
  const insets = useSafeAreaInsets();
  const barInset = useBarInset();
  const [headerHeight, setHeaderHeight] = useState<number | null>(null);
  const topInset = props.header ? (headerHeight ?? barInset) : 0;
  const topOut = useSharedValue(0);
  const topSize = useSharedValue(0);
  const bottomOut = useSharedValue(0);
  const bottomHeight = props.bottomBar ? props.bottomBarHeight : 0;
  const bottomInset = props.bottomBarFloats ? 0 : bottomHeight;
  const bottomSize = props.bottomBarStays ? 0 : bottomHeight;
  const { resetKey } = props;
  const readingKey = useSharedValue<string | null>(null);
  const bars = {
    topInset,
    topOut,
    topSize,
    bottomInset,
    bottomOut,
    bottomSize,
    resetKey,
    readingKey,
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync, react/exhaustive-effect-dependencies -- a conversation opened again starts outside its history, which lives on the UI thread
  useLayoutEffect(() => () => readingKey.set(null), [resetKey, readingKey]);
  const hidden = useChromeHidden();
  const setHidden = useSetChromeHidden();
  // A page tab that scrolled its bars away must not hand that on to the next tab, which may have
  // no list that brings them back.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync, react/exhaustive-effect-dependencies -- the bars' hidden state belongs to the screen being left
  useLayoutEffect(() => setHidden(false), [props.resetKey, setHidden]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves the bars, which live on the UI thread, for a page that hides them and back when the screen shows something else
  useLayoutEffect(() => {
    topOut.set(withTiming(hidden ? topSize.get() : 0, HIDE));
    bottomOut.set(withTiming(hidden ? bottomSize : 0, HIDE));
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new thread or tab brings the bars back.
  }, [props.resetKey, hidden, topOut, topSize, bottomOut, bottomSize]);
  const { progress: keyboard } = useReanimatedKeyboardAnimation();
  useAnimatedReaction(
    () => keyboard.get() > 0,
    (open, wasOpen) => {
      if (!open || wasOpen) return;
      readingKey.set(null);
      topOut.set(withTiming(0, SETTLE));
      bottomOut.set(withTiming(0, SETTLE));
    },
  );
  // It fades as it goes, or its top edge would stay behind the gesture handle.
  const bottomBarMotion = useAnimatedStyle(() => {
    const progress = bottomSize > 0 ? Math.min(1, bottomOut.get() / bottomSize) : 0;
    return {
      opacity: 1 - progress,
      transform: [{ translateY: progress * (bottomSize + insets.bottom) }],
    };
  }, [bottomSize, insets.bottom]);
  return (
    <View className="flex-1">
      {props.header ? (
        <View
          pointerEvents="box-none"
          className="absolute inset-x-0 top-0 z-10"
          onLayout={(event) => {
            const height = event.nativeEvent.layout.height;
            // The estimate leaves out the hairline, which is not worth moving the content for.
            if (Math.abs(height - topInset) > 1) setHeaderHeight(height);
          }}
        >
          <HeaderBarsContext value={bars}>{props.header}</HeaderBarsContext>
        </View>
      ) : null}
      <BodyBarsContext value={bars}>{props.children}</BodyBarsContext>
      {props.bottomBar ? (
        // As tall as the screen: Android delivers no touch outside a parent's bounds.
        <Animated.View
          pointerEvents="box-none"
          className="absolute inset-0 justify-end"
          style={bottomBarMotion}
        >
          {props.bottomBar}
        </Animated.View>
      ) : null}
    </View>
  );
}

/** For content that knows nothing of the bars: it keeps clear of them and gets their room when they hide. */
export function ClearOfBars({
  children,
  active = true,
  topOnly = false,
}: {
  readonly children: ReactNode;
  /** Off, the content runs under the bars as if this were not here, without remounting it. */
  readonly active?: boolean;
  /** For content that already keeps clear of the bottom bar. */
  readonly topOnly?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const bars = use(BodyBarsContext);
  const deferOuter = use(DeferChromeUntilDragEndContext);
  const topInset = active ? (bars?.topInset ?? 0) : 0;
  const bottomInset =
    active && !topOnly && bars?.bottomInset ? bars.bottomInset + insets.bottom : 0;
  const topOut = bars?.topOut;
  const bottomOut = bars?.bottomOut;
  const bottomSize = bars?.bottomSize ?? 0;
  const room = useAnimatedStyle(
    () => ({
      paddingTop: topInset - Math.min(topInset, topOut?.get() ?? 0),
      paddingBottom:
        bottomInset *
        (1 - (bottomSize > 0 ? Math.min(1, (bottomOut?.get() ?? 0) / bottomSize) : 0)),
    }),
    [topInset, bottomInset, topOut, bottomOut, bottomSize],
  );
  return (
    <Animated.View className="flex-1" style={room}>
      <BodyBarsContext value={active ? null : bars}>
        {/* Resizing the page under a held finger sends its list a reverse scroll. */}
        <DeferChromeUntilDragEndContext value={active || deferOuter}>
          {children}
        </DeferChromeUntilDragEndContext>
      </BodyBarsContext>
    </Animated.View>
  );
}

const CARD_RADIUS = 28;

/** The body card runs under the bar, so the bar carries the card's rounded top corners. */
function CardCorners(props: { readonly color: string }) {
  const { layout } = useAdaptiveWorkspaceLayout();
  const side = (layout.usesSplitView ? 4 : 0) - CARD_RADIUS;
  return (
    <View
      pointerEvents="none"
      className="absolute inset-x-0 top-full overflow-hidden"
      style={{ height: CARD_RADIUS }}
    >
      <View
        className="absolute"
        style={{
          top: -CARD_RADIUS,
          left: side,
          right: side,
          height: CARD_RADIUS * 4,
          borderWidth: CARD_RADIUS,
          borderRadius: CARD_RADIUS * 2,
          borderColor: props.color,
        }}
      />
    </View>
  );
}

/** A header that leaves with the scroll. The strip behind the status bar stays. */
export function LinkedHeader(props: {
  readonly bars: LinkedBars;
  readonly paddingTop: number;
  readonly paddingBottom: number;
  /** Keeps the whole header in place, as while its search field is open. */
  readonly stays?: boolean;
  readonly hideBottomBorder?: boolean | undefined;
  readonly onWidthChange?: (width: number) => void;
  readonly children: ReactNode;
}) {
  const { colors } = useControlTheme();
  const { topOut, topSize } = props.bars;
  const [height, setHeight] = useState(0);
  const size = props.stays ? 0 : height;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the UI-thread scroll handler how far this header can leave
  useLayoutEffect(() => {
    topSize.set(size);
    if (size === 0) topOut.set(withTiming(0, SETTLE));
  }, [size, topOut, topSize]);
  const barMotion = useAnimatedStyle(
    () => ({ transform: [{ translateY: -topOut.get() }] }),
    [topOut],
  );
  // The surface stays opaque over the text it slides off; only what is on it fades.
  const contentMotion = useAnimatedStyle(
    () => ({ opacity: height > 0 ? 1 - Math.min(1, topOut.get() / height) : 1 }),
    [topOut, height],
  );
  const surface = flattenThemeColor(colors["--color-header"], colors["--color-screen"]);
  return (
    <View pointerEvents="box-none" style={{ paddingTop: props.paddingTop }}>
      <View
        pointerEvents="none"
        className="absolute inset-x-0 top-0"
        style={{ height: props.paddingTop, backgroundColor: surface }}
      />
      <Animated.View
        onLayout={(event) => {
          setHeight(event.nativeEvent.layout.height);
          props.onWidthChange?.(event.nativeEvent.layout.width);
        }}
        className="border-b border-header-border"
        style={[
          {
            paddingBottom: props.paddingBottom,
            borderBottomWidth: props.hideBottomBorder ? 0 : undefined,
            backgroundColor: surface,
          },
          barMotion,
        ]}
      >
        <CardCorners color={surface} />
        <Animated.View style={contentMotion}>{props.children}</Animated.View>
      </Animated.View>
    </View>
  );
}

export function useHeaderBars() {
  return use(HeaderBarsContext);
}

export function useLinkedTopInset(): number {
  return use(BodyBarsContext)?.topInset ?? 0;
}

export function useLinkedBottomInset(): number {
  return use(BodyBarsContext)?.bottomInset ?? 0;
}

export function useLinkedBottomMotion() {
  const bars = use(BodyBarsContext);
  const bottomOut = bars?.bottomOut;
  const bottomSize = bars?.bottomSize ?? 0;
  const { progress: keyboard } = useReanimatedKeyboardAnimation();
  return useAnimatedStyle(
    () => ({
      transform: [
        { translateY: Math.min(bottomOut?.get() ?? 0, bottomSize) * (1 - keyboard.get()) },
      ],
    }),
    [bottomOut, bottomSize, keyboard],
  );
}

/** Whether the reader is in the history of the conversation on screen. */
export function useReadingHistory(): boolean {
  const bars = use(BodyBarsContext);
  const readingKey = bars?.readingKey;
  const [key, setKey] = useState<string | null>(null);
  useAnimatedReaction(
    () => readingKey?.get() ?? null,
    (next, previous) => {
      if (next !== previous) scheduleOnRN(setKey, next);
    },
    [readingKey],
  );
  return key !== null && key === bars?.resetKey;
}

interface ReaderScroll extends ScrollPosition {
  readonly travel: number;
  readonly heading: number;
}

export function useLinkedScrollRef(
  content: "list" | "conversation",
  endInset?: SharedValue<number>,
) {
  const bars = use(BodyBarsContext);
  // Retained tabs stay mounted; a hidden list may still scroll by itself.
  const active = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  const scrollRef = useAnimatedRef<ScrollViewInstance>();
  const { progress: keyboard } = useReanimatedKeyboardAnimation();
  const last = useSharedValue<ReaderScroll | null>(null);
  const topOut = bars?.topOut;
  const topSize = bars?.topSize;
  const bottomOut = bars?.bottomOut;
  const bottomSize = bars?.bottomSize ?? 0;
  const resetKey = bars?.resetKey ?? null;
  const readingKey = bars?.readingKey;

  const updateReading = (out: number, heading: number, position: ScrollPosition) => {
    "worklet";
    if (content !== "conversation" || !topSize || !readingKey || resetKey === null) return;
    const reading = readingKey.get() === resetKey;
    const size = Math.max(topSize.get(), bottomSize);
    const next = readsHistory(reading, out, size, heading, position);
    if (next !== reading) readingKey.set(next ? resetKey : null);
  };
  const positionOf = (event: ScrollEvent): ScrollPosition => {
    "worklet";
    const end = Math.max(
      0,
      event.contentSize.height + (endInset?.get() ?? 0) - event.layoutMeasurement.height,
    );
    return { offset: Math.max(0, Math.min(end, event.contentOffset.y)), end };
  };
  const follow = (event: ScrollEvent) => {
    "worklet";
    if (!topOut || !topSize || !bottomOut) return;
    const position = positionOf(event);
    const from = last.get();
    // Without a finger or its fling, the list is following new text: only the ends move the bars.
    const travel = from === null ? 0 : readerTravel(from, position, from.travel);
    const ridden = keyboard.get() > 0 ? 0 : travel;
    const heading = from === null ? 0 : readerHeading(from.heading, ridden);
    if (from !== null) last.set({ ...position, travel, heading });
    const ride = content === "conversation" ? rideConversation : rideScroll;
    const top = ride(topOut.get(), topSize.get(), ridden, position);
    const bottom = ride(bottomOut.get(), bottomSize, ridden, position);
    if (top !== topOut.get()) topOut.set(top);
    if (bottom !== bottomOut.get()) bottomOut.set(bottom);
    updateReading(Math.max(top, bottom), heading, position);
  };
  const handler = useAnimatedScrollHandler(
    {
      onBeginDrag: (event) => {
        last.set({ ...positionOf(event), travel: 0, heading: 0 });
      },
      onScroll: follow,
      // Android reports this after every drag, whether or not the finger left a fling behind.
      onMomentumEnd: (event) => {
        if (!topOut || !topSize || !bottomOut) return;
        const heading = last.get()?.heading ?? 0;
        last.set(null);
        const out = Math.max(topOut.get(), bottomOut.get());
        const size = Math.max(topSize.get(), bottomSize);
        const position = positionOf(event);
        const leaves =
          content === "conversation"
            ? keyboard.get() <= 0 && conversationRestsOut(out, size, heading, position)
            : restsOut(out, size, position);
        topOut.set(withTiming(leaves ? topSize.get() : 0, SETTLE));
        bottomOut.set(withTiming(leaves ? bottomSize : 0, SETTLE));
        updateReading(leaves ? size : 0, heading, position);
      },
    },
    [content, topOut, topSize, bottomOut, bottomSize, resetKey, readingKey, endInset, keyboard],
  );
  const linked = bars !== null && active;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes the UI-thread handler to the native list, beside the list's own scroll handlers
  useEffect(() => {
    if (!linked) return;
    // Reanimated types this only for its own hooks (reanimated#5056); useScrollOffset does the same.
    const { workletEventHandler } = handler as unknown as {
      readonly workletEventHandler: {
        readonly registerForEvents: (tag: number) => void;
        readonly unregisterFromEvents: (tag: number) => void;
      };
    };
    return scrollRef.observe((tag) => {
      if (!tag) return;
      workletEventHandler.registerForEvents(tag);
      return () => workletEventHandler.unregisterFromEvents(tag);
    });
  }, [linked, scrollRef, handler]);
  return bars === null ? undefined : scrollRef;
}

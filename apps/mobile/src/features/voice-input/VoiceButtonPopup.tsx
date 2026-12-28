import { useGT } from "gt-react-native";
import { use, useEffect, useRef, useState, type ReactNode } from "react";
import { I18nManager, Pressable, ScrollView, View, type ViewInstance } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import Animated, {
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { OverlayPortal } from "../../components/ui/OverlayPortal";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { useHardwareBack } from "../../lib/backHandler";
import { cn } from "../../lib/cn";
import {
  deriveMenuHorizontalPlacement,
  deriveMenuVerticalPlacement,
} from "../../lib/menu-placement";
import { WindowHingeContext } from "../../native/window-hinge-context";

const SCREEN_MARGIN = 12;
const ANCHOR_GAP = 6;
const BASE_POPUP_WIDTH = 318;
const MIN_POPUP_HEIGHT = 136;

// Pipeline titles and notes often hold Hebrew text inside an English UI or vice versa.
const NATURAL_DIRECTION = { writingDirection: "auto" } as const;

const OPEN_TIMING = {
  duration: 175,
  easing: Easing.out(Easing.cubic),
  reduceMotion: ReduceMotion.System,
} as const;

const PAGE_TIMING = {
  duration: 135,
  easing: Easing.out(Easing.quad),
  reduceMotion: ReduceMotion.System,
} as const;

export type VoicePopupAnchor = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly keyboardWasVisible: boolean;
};

export type VoicePopupControls = {
  readonly close: () => void;
  readonly openMore: () => void;
  readonly backToMain: () => void;
  readonly page: "main" | "more";
};

type OverlayFrame = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

type PopupPlacement = {
  readonly left: number;
  readonly width: number;
  readonly maxHeight: number;
  readonly top?: number;
  readonly bottom?: number;
  readonly opensUp: boolean;
  readonly transformOrigin: string;
};

function VoicePopupCard(props: {
  readonly placement: PopupPlacement;
  readonly title: string;
  readonly expandedTitle?: string | undefined;
  readonly page: "main" | "more";
  readonly footer?: ReactNode;
  readonly onClose: () => void;
  readonly onBack: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const { placement, page } = props;
  const openProgress = useSharedValue(0);
  const pageOffset = useSharedValue(0);
  const pageOpacity = useSharedValue(1);
  const previousPage = useRef<"main" | "more">(page);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs a single-shot entrance animation from the button anchor on mount
  useEffect(() => {
    openProgress.value = withTiming(1, OPEN_TIMING);
  }, [openProgress]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs a single-shot slide/fade when switching between main and sub-menu pages
  useEffect(() => {
    if (previousPage.current === page) return;
    const forward = page === "more";
    previousPage.current = page;
    const direction = (forward ? 1 : -1) * (I18nManager.isRTL ? -1 : 1);
    pageOffset.value = direction * 10;
    pageOpacity.value = 0.4;
    pageOffset.value = withTiming(0, PAGE_TIMING);
    pageOpacity.value = withTiming(1, PAGE_TIMING);
  }, [page, pageOffset, pageOpacity]);

  const cardAnimatedStyle = useAnimatedStyle(() => {
    const t = openProgress.value;
    const shift = (placement.opensUp ? 8 : -8) * (1 - t);
    return {
      opacity: t,
      transform: [{ translateY: shift }, { scale: 0.72 + 0.28 * t }],
    };
  });

  const pageAnimatedStyle = useAnimatedStyle(() => ({
    opacity: pageOpacity.value,
    transform: [{ translateX: pageOffset.value }],
  }));

  const backIcon: AppSymbolName = I18nManager.isRTL ? "arrow.right" : "arrow.left";

  return (
    <Animated.View
      accessibilityViewIsModal
      onAccessibilityEscape={page === "more" ? props.onBack : props.onClose}
      className="absolute overflow-hidden rounded-2xl border border-border bg-card shadow-md"
      style={[
        {
          left: placement.left,
          width: placement.width,
          maxHeight: placement.maxHeight,
          transformOrigin: placement.transformOrigin,
          ...(placement.bottom !== undefined
            ? { bottom: placement.bottom }
            : { top: placement.top }),
        },
        cardAnimatedStyle,
      ]}
    >
      {page === "more" ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Back`}
          className="min-h-[40px] flex-row items-center gap-2 border-b border-border-subtle px-3 py-2 active:bg-row-hover active:opacity-80"
          onPress={props.onBack}
        >
          <SymbolView
            name={backIcon}
            size={15}
            tintColorClassName="accent-icon"
            type="monochrome"
          />
          <Text
            className="min-w-0 flex-1 text-xs font-t3-semibold text-foreground"
            numberOfLines={1}
            style={NATURAL_DIRECTION}
          >
            {props.expandedTitle ?? props.title}
          </Text>
        </Pressable>
      ) : props.title ? (
        <View className="border-b border-border-subtle px-3.5 py-2">
          <Text
            className="text-xs font-t3-medium text-foreground-muted"
            numberOfLines={1}
            style={NATURAL_DIRECTION}
          >
            {props.title}
          </Text>
        </View>
      ) : null}
      <ScrollView
        key={page}
        bounces={false}
        keyboardShouldPersistTaps="always"
        showsVerticalScrollIndicator
        style={{ flexGrow: 0, flexShrink: 1 }}
        contentContainerClassName="p-1.5"
      >
        <Animated.View style={pageAnimatedStyle}>{props.children}</Animated.View>
      </ScrollView>
      {props.footer}
    </Animated.View>
  );
}

export function VoiceButtonPopup(props: {
  readonly anchor: VoicePopupAnchor;
  readonly title: string;
  readonly expandedTitle?: string | undefined;
  readonly onClose: () => void;
  readonly renderMain: (controls: VoicePopupControls) => ReactNode;
  readonly renderMore?: ((controls: VoicePopupControls) => ReactNode) | undefined;
  /** Stays in view below the secondary page while its rows scroll. */
  readonly renderMoreFooter?: ((controls: VoicePopupControls) => ReactNode) | undefined;
}) {
  const gt = useGT();
  const { scale } = useAndroidControlSizing();
  const windowHinge = use(WindowHingeContext);
  const overlayRef = useRef<ViewInstance>(null);
  const [overlay, setOverlay] = useState<OverlayFrame | null>(null);
  const [page, setPage] = useState<"main" | "more">("main");
  const { anchor, onClose } = props;
  const keyboardVisible = useKeyboardState((state) => state.isVisible);
  const keyboardHeight = useKeyboardState((state) => state.height);

  // The anchor was captured above the keyboard; once the keyboard hides, that Y coordinate floats.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dismisses the anchored popup when the keyboard hides and invalidates the captured anchor spot
  useEffect(() => {
    if (anchor.keyboardWasVisible && !keyboardVisible) {
      onClose();
    }
  }, [anchor.keyboardWasVisible, keyboardVisible, onClose]);

  useHardwareBack(true, () => {
    if (page === "more") {
      setPage("main");
      return true;
    }
    props.onClose();
    return true;
  });

  const measureOverlay = () => {
    overlayRef.current?.measureInWindow((x, y, width, height) => {
      setOverlay({ x, y, width, height });
    });
  };

  let placement: PopupPlacement | null = null;
  if (overlay !== null && overlay.width > 0 && overlay.height > 0) {
    const local = {
      x: props.anchor.x - overlay.x,
      y: props.anchor.y - overlay.y,
      width: props.anchor.width,
      height: props.anchor.height,
    };
    const horizontal = deriveMenuHorizontalPlacement({
      anchorX: local.x,
      anchorWidth: local.width,
      overlayWidth: overlay.width,
      desiredWidth: Math.round(BASE_POPUP_WIDTH * scale),
      margin: SCREEN_MARGIN,
      hinge: windowHinge && { x: windowHinge.x - overlay.x, width: windowHinge.width },
    });
    const vertical = deriveMenuVerticalPlacement({
      anchorY: local.y,
      anchorHeight: local.height,
      overlayHeight: overlay.height,
      keyboardInset: keyboardVisible ? keyboardHeight : 0,
      gap: ANCHOR_GAP,
      margin: SCREEN_MARGIN,
      minHeight: Math.round(MIN_POPUP_HEIGHT * scale),
    });
    const opensUp = "bottom" in vertical;
    const originX = Math.round(
      Math.min(horizontal.width, Math.max(0, local.x + local.width / 2 - horizontal.left)),
    );
    const originY = opensUp ? "100%" : "0%";
    placement = {
      left: horizontal.left,
      width: horizontal.width,
      maxHeight: vertical.maxHeight,
      ...("bottom" in vertical ? { bottom: vertical.bottom } : { top: vertical.top }),
      opensUp,
      transformOrigin: `${originX}px ${originY}`,
    };
  }

  const controls: VoicePopupControls = {
    close: props.onClose,
    openMore: () => {
      if (props.renderMore) setPage("more");
    },
    backToMain: () => setPage("main"),
    page,
  };

  return (
    <OverlayPortal>
      <View
        ref={overlayRef}
        collapsable={false}
        className="absolute inset-0"
        onLayout={measureOverlay}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Close`}
          className="absolute inset-0"
          onPress={props.onClose}
        />
        {placement === null ? null : (
          <VoicePopupCard
            placement={placement}
            title={props.title}
            expandedTitle={props.expandedTitle}
            page={page}
            footer={page === "more" ? props.renderMoreFooter?.(controls) : undefined}
            onClose={props.onClose}
            onBack={controls.backToMain}
          >
            {page === "more" && props.renderMore
              ? props.renderMore(controls)
              : props.renderMain(controls)}
          </VoicePopupCard>
        )}
      </View>
    </OverlayPortal>
  );
}

export function PopupDivider() {
  return <View className="mx-2 my-1 border-t border-border-subtle" />;
}

export function PopupSectionLabel(props: {
  readonly children: ReactNode;
  readonly separated?: boolean | undefined;
}) {
  return (
    <>
      {props.separated ? <PopupDivider /> : null}
      <Text
        className="px-2.5 pt-2 pb-1 text-xs font-t3-semibold text-primary-text"
        style={NATURAL_DIRECTION}
      >
        {props.children}
      </Text>
    </>
  );
}

export function PopupChoiceRow(props: {
  readonly label: string;
  readonly description?: string | undefined;
  readonly icon?: AppSymbolName | undefined;
  readonly selected: boolean;
  readonly loading?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly onPress: () => void;
}) {
  const disabled = Boolean(props.disabled);
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={props.label}
      accessibilityHint={props.description}
      accessibilityState={{
        checked: props.selected,
        busy: Boolean(props.loading),
        disabled,
      }}
      disabled={disabled}
      onPress={props.onPress}
      className={cn(
        "min-h-[40px] flex-row items-center gap-2.5 rounded-xl px-2.5 py-2",
        props.selected && "bg-row-hover",
        !disabled && "active:bg-row-hover active:opacity-80",
        disabled && "opacity-50",
      )}
    >
      {props.icon ? (
        <View className="size-5 shrink-0 items-center justify-center">
          <SymbolView
            name={props.icon}
            size={17}
            tintColorClassName="accent-icon"
            type="monochrome"
          />
        </View>
      ) : null}
      <View className="min-w-0 flex-1 gap-0.5">
        <Text
          className={cn("text-sm text-foreground", props.selected && "font-t3-medium")}
          numberOfLines={2}
          style={NATURAL_DIRECTION}
        >
          {props.label}
        </Text>
        {props.description ? (
          <Text
            className="text-2xs text-foreground-muted"
            numberOfLines={2}
            style={NATURAL_DIRECTION}
          >
            {props.description}
          </Text>
        ) : null}
      </View>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        className="size-5 shrink-0 items-center justify-center"
      >
        {props.loading ? (
          <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
        ) : props.selected ? (
          <SymbolView
            name="checkmark"
            size={15}
            tintColorClassName="accent-primary-text"
            type="monochrome"
            weight="semibold"
          />
        ) : null}
      </View>
    </Pressable>
  );
}

export function PopupRow(props: {
  readonly label: string;
  readonly description?: string | undefined;
  readonly icon?: AppSymbolName | undefined;
  readonly disabled?: boolean | undefined;
  readonly destructive?: boolean | undefined;
  readonly trailing?: ReactNode;
  readonly onPress: () => void;
}) {
  const disabled = Boolean(props.disabled);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityHint={props.description}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={props.onPress}
      className={cn(
        "min-h-[40px] flex-row items-center gap-2.5 rounded-xl px-2.5 py-2",
        !disabled && "active:bg-row-hover active:opacity-80",
        disabled && "opacity-50",
      )}
    >
      {props.icon ? (
        <View className="size-5 shrink-0 items-center justify-center">
          <SymbolView
            name={props.icon}
            size={17}
            tintColorClassName={props.destructive ? "accent-danger-foreground" : "accent-icon"}
            type="monochrome"
          />
        </View>
      ) : null}
      <View className="min-w-0 flex-1 gap-0.5">
        <Text
          className={cn(
            "text-sm",
            props.destructive ? "text-danger-foreground" : "text-foreground",
          )}
          numberOfLines={2}
          style={NATURAL_DIRECTION}
        >
          {props.label}
        </Text>
        {props.description ? (
          <Text
            className="text-2xs text-foreground-muted"
            numberOfLines={2}
            style={NATURAL_DIRECTION}
          >
            {props.description}
          </Text>
        ) : null}
      </View>
      {props.trailing}
    </Pressable>
  );
}

/** Opens the popup's secondary page. */
export function PopupMoreRow(props: {
  readonly description?: string | undefined;
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly onPress: () => void;
}) {
  const chevron: AppSymbolName = I18nManager.isRTL ? "chevron.left" : "chevron.right";
  return (
    <PopupRow
      icon={props.icon}
      description={props.description}
      label={props.label}
      onPress={props.onPress}
      trailing={
        <SymbolView
          name={chevron}
          size={14}
          tintColorClassName="accent-chevron"
          type="monochrome"
          weight="semibold"
        />
      }
    />
  );
}

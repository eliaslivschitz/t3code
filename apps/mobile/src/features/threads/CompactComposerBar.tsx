import { draftPromptPreview } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { part, plural, useGT } from "gt-react-native";
import { useEffect, type ReactNode } from "react";
import { Platform, Pressable } from "react-native";
import Animated, {
  ReduceMotion,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { COMPOSER_BOTTOM_GUTTER, ComposerSurface } from "../../components/ComposerSurface";
import { AppText as Text } from "../../components/ui/AppText";
import { useComposerTextRole } from "../settings/appearance/useScaledTextRole";

export const COMPOSER_PADDING_TOP = 6;
const MIN_HEIGHT = 36;
const TIMING = { duration: 180, reduceMotion: ReduceMotion.System };

/**
 * The composer, and over its top edge the one-line bar that stands in for it. Nothing is laid out
 * again between the two: they fade, and the screen sinks the composer by `drop`.
 */
export function CompactComposerBar(props: {
  readonly isCompact: boolean;
  /** Pixels the bar leaves free above it. */
  readonly drop: SharedValue<number> | undefined;
  readonly draft: string;
  readonly attachmentCount: number;
  readonly placeholder: string;
  readonly maxWidth: number | undefined;
  readonly onExpand: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const text = useComposerTextRole();
  const { isCompact, drop, maxWidth } = props;
  const height = Math.max(MIN_HEIGHT, Math.ceil(text.lineHeight) + 12);
  const fullHeight = useSharedValue(0);
  const progress = useDerivedValue(() => withTiming(isCompact ? 1 : 0, TIMING), [isCompact]);
  useAnimatedReaction(
    () => progress.get() * Math.max(0, fullHeight.get() - height),
    (pixels) => drop?.set(pixels),
    [height, drop],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the screen's UI-thread value outlives this composer
  useEffect(() => () => drop?.set(0), [drop]);
  const fullMotion = useAnimatedStyle(() => ({ opacity: 1 - progress.get() }));
  const barMotion = useAnimatedStyle(() => ({ opacity: progress.get() }));
  const draftHint =
    draftPromptPreview(props.draft, (reference) => reference.label) ||
    (props.attachmentCount > 0
      ? gt`${plural(
          { count: props.attachmentCount },
          {
            one: part`${{ count: props.attachmentCount }} attachment`,
            other: part`${{ count: props.attachmentCount }} attachments`,
          },
        )}`
      : "");
  return (
    <>
      <Animated.View
        pointerEvents={isCompact ? "none" : "auto"}
        importantForAccessibility={isCompact ? "no-hide-descendants" : "auto"}
        onLayout={(event) => fullHeight.set(event.nativeEvent.layout.height)}
        className="w-full shrink-0 self-center"
        style={[{ maxWidth }, Platform.OS === "android" ? fullMotion : undefined]}
      >
        {props.children}
      </Animated.View>
      {Platform.OS === "android" ? (
        <Animated.View
          pointerEvents={isCompact ? "auto" : "none"}
          importantForAccessibility={isCompact ? "auto" : "no-hide-descendants"}
          className="absolute inset-x-0 top-0 px-[12px]"
          style={barMotion}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Expand composer`}
            accessibilityValue={draftHint ? { text: draftHint } : undefined}
            className="w-full self-center"
            style={{
              maxWidth,
              paddingTop: COMPOSER_PADDING_TOP,
              paddingBottom: COMPOSER_BOTTOM_GUTTER,
            }}
            onPress={props.onExpand}
          >
            <ComposerSurface
              animateLayout={false}
              style={{
                borderRadius: height / 2,
                height,
                justifyContent: "center",
                paddingHorizontal: 16,
              }}
            >
              <Text
                numberOfLines={1}
                className={draftHint ? "text-foreground" : "text-placeholder"}
                style={{ ...text, writingDirection: "auto" }}
              >
                {draftHint || props.placeholder}
              </Text>
            </ComposerSurface>
          </Pressable>
        </Animated.View>
      ) : null}
    </>
  );
}

import {
  diffFromDraftEdits,
  wrapBidiIsolate,
  type DraftDiffSegment,
} from "@t3tools/client-runtime/voice-input";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import Animated, {
  Easing,
  interpolate,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { ComposerSurface } from "../../components/ComposerSurface";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import type { DraftCorrectionPreview, DraftCorrectionState } from "./scheduleDraftCorrection";

type CorrectionViewMode = "diff" | "after" | "before";

function keySegments(segments: readonly DraftDiffSegment[]) {
  let offset = 0;
  return segments.map((segment) => {
    const key = `${segment.kind}:${offset}:${segment.before.length}:${segment.after.length}`;
    offset += segment.before.length;
    return { key, segment };
  });
}

export function ComposerCorrectionBar(props: {
  readonly state: DraftCorrectionState;
  readonly preview: DraftCorrectionPreview | null;
  readonly onUndo: () => Promise<boolean>;
  readonly onDismiss: () => void;
}) {
  const { state, preview, onUndo, onDismiss } = props;
  const gt = useGT();
  const [mode, setMode] = useState<CorrectionViewMode>("diff");
  const [undoing, setUndoing] = useState(false);

  const highlight = useSharedValue(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- triggers a single finite highlight on mount for each correction id
  useEffect(() => {
    highlight.value = withTiming(1, {
      duration: 700,
      easing: Easing.out(Easing.cubic),
      reduceMotion: ReduceMotion.System,
    });
  }, [highlight]);

  const containerStyle = useAnimatedStyle(() => ({
    opacity: interpolate(highlight.value, [0, 0.35, 1], [0.7, 1, 1]),
    transform: [{ translateY: interpolate(highlight.value, [0, 1], [4, 0]) }],
  }));

  const isApplied = state === "applied" && preview !== null;
  const isError = state === "failed" || state === "cancelled";
  const diff = isApplied && preview ? diffFromDraftEdits(preview.before, preview.edits) : null;

  if (state === "skipped") return null;

  const statusLabel =
    state === "correcting"
      ? gt`Refining dictation…`
      : state === "applied"
        ? diff?.mode === "rewritten"
          ? gt`Phrase refined`
          : gt`Dictation updated`
        : state === "failed"
          ? gt`Dictation correction failed. Your draft is unchanged.`
          : gt`Dictation correction cancelled. Your draft is unchanged.`;

  const modes: readonly { readonly id: CorrectionViewMode; readonly label: string }[] = [
    { id: "diff", label: gt`Changes` },
    { id: "after", label: gt`After` },
    { id: "before", label: gt`Before` },
  ];

  const handleUndo = async () => {
    if (undoing) return;
    setUndoing(true);
    try {
      await onUndo();
    } finally {
      setUndoing(false);
    }
  };

  return (
    <Animated.View style={containerStyle} className="mb-2">
      <ComposerSurface
        animateLayout={false}
        style={{
          borderRadius: 18,
          borderCurve: "circular",
          overflow: "hidden",
          paddingHorizontal: 10,
          paddingVertical: 8,
        }}
      >
        <View
          accessibilityLiveRegion="polite"
          className="flex-row items-center justify-between gap-2"
        >
          <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
            <SymbolView
              name={isError ? "exclamationmark.triangle" : "wand.and.stars"}
              size={13}
              tintColorClassName={
                isError
                  ? "accent-warning-foreground"
                  : isApplied
                    ? "accent-primary"
                    : "accent-icon-muted"
              }
              type="monochrome"
            />
            <AppText
              numberOfLines={1}
              className={cn(
                "min-w-0 shrink text-xs font-medium",
                isError ? "text-warning-foreground" : "text-foreground",
              )}
            >
              {statusLabel}
            </AppText>
            {diff && diff.changedCount > 0 ? (
              <View className="rounded-full bg-secondary px-1.5 py-0.5">
                <AppText className="text-[10px] font-medium text-foreground-muted">
                  {String(diff.changedCount)}
                </AppText>
              </View>
            ) : null}
          </View>

          <View className="flex-row items-center gap-1">
            {isApplied ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Undo`}
                disabled={undoing}
                onPress={() => void handleUndo()}
                className={cn(
                  "flex-row items-center gap-1 rounded-full bg-secondary px-2 py-1",
                  undoing && "opacity-50",
                )}
              >
                <SymbolView
                  name="arrow.uturn.backward"
                  size={12}
                  tintColorClassName="accent-foreground"
                  type="monochrome"
                />
                <AppText className="text-[11px] font-medium text-foreground">{gt`Undo`}</AppText>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Dismiss`}
              onPress={onDismiss}
              className="rounded-full p-1"
            >
              <SymbolView
                name="xmark"
                size={13}
                tintColorClassName="accent-icon-muted"
                type="monochrome"
              />
            </Pressable>
          </View>
        </View>

        {isApplied && diff ? (
          <View className="mt-1.5 gap-1.5">
            <View
              accessibilityRole="tablist"
              className="self-start flex-row items-center rounded-full bg-secondary p-0.5"
            >
              {modes.map((entry) => {
                const selected = mode === entry.id;
                return (
                  <Pressable
                    key={entry.id}
                    accessibilityRole="tab"
                    accessibilityState={{ selected }}
                    onPress={() => setMode(entry.id)}
                    className={cn("rounded-full px-2.5 py-0.5", selected && "bg-card")}
                  >
                    <AppText
                      className={cn(
                        "text-[11px] font-medium",
                        selected ? "text-foreground" : "text-foreground-muted",
                      )}
                    >
                      {entry.label}
                    </AppText>
                  </Pressable>
                );
              })}
            </View>

            <ScrollView style={{ maxHeight: 112 }} nestedScrollEnabled>
              <Text
                style={{ writingDirection: "auto" }}
                className="text-xs leading-5 text-foreground"
              >
                {mode === "after" ? (
                  wrapBidiIsolate(diff.after)
                ) : mode === "before" ? (
                  <Text className="text-foreground-muted">{wrapBidiIsolate(diff.before)}</Text>
                ) : (
                  keySegments(diff.segments).map(({ key, segment }) => {
                    if (segment.kind === "equal") {
                      return <Text key={key}>{segment.after}</Text>;
                    }
                    if (segment.kind === "deleted") {
                      return (
                        <Text key={key} className="bg-danger text-danger-foreground line-through">
                          {wrapBidiIsolate(segment.before)}
                        </Text>
                      );
                    }
                    if (segment.kind === "inserted") {
                      return (
                        <Text
                          key={key}
                          className="bg-adaptive-emerald-500-a12-a16 font-medium text-adaptive-emerald-700-300"
                        >
                          {wrapBidiIsolate(segment.after)}
                        </Text>
                      );
                    }
                    if (segment.kind === "merged") {
                      return (
                        <Text key={key}>
                          <Text className="text-foreground-muted line-through">
                            {wrapBidiIsolate(segment.before)}
                          </Text>
                          <Text className="text-foreground-muted">
                            {segment.direction === "join" ? " → " : " ↔ "}
                          </Text>
                          <Text className="bg-adaptive-indigo-500-a12-a16 font-medium text-adaptive-indigo-700-300">
                            {wrapBidiIsolate(segment.after)}
                          </Text>
                        </Text>
                      );
                    }
                    if (segment.kind === "rewritten") {
                      return (
                        <Text
                          key={key}
                          className="bg-adaptive-blue-500-a20-blue-400-a15 font-medium text-adaptive-blue-600-400"
                        >
                          {wrapBidiIsolate(segment.after)}
                        </Text>
                      );
                    }
                    return (
                      <Text key={key}>
                        <Text className="text-foreground-muted line-through">
                          {wrapBidiIsolate(segment.before)}
                        </Text>{" "}
                        <Text className="bg-adaptive-emerald-500-a12-a16 font-medium text-adaptive-emerald-700-300">
                          {wrapBidiIsolate(segment.after)}
                        </Text>
                      </Text>
                    );
                  })
                )}
              </Text>
            </ScrollView>
          </View>
        ) : null}
      </ComposerSurface>
    </Animated.View>
  );
}

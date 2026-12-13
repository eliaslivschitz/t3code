import type { LocalCameraTake } from "@t3tools/client-runtime/state/camera-takes";
import { useVideoPlayer, VideoView } from "expo-video";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ActivityIndicator, BackHandler, Pressable, View } from "react-native";
import Animated, { FadeIn, FadeOut, ReduceMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView as AppSymbol } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { createAudioPlaybackSession } from "../../lib/audioSession";
import { formatTakeDuration } from "./cameraFormat";
import { CAMERA_COLORS } from "./CameraControls";

const ENTERING = FadeIn.duration(180).reduceMotion(ReduceMotion.System);
const EXITING = FadeOut.duration(140).reduceMotion(ReduceMotion.System);
const TABULAR = { fontVariant: ["tabular-nums"] } as const;

/** The clips played back to back and looped; Keep sends them on, Retake deletes them. */
export function CameraClipReview(props: {
  readonly clips: ReadonlyArray<LocalCameraTake>;
  readonly busy: boolean;
  readonly onKeep: () => void;
  readonly onRetake: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const count = props.clips.length;
  const [index, setIndex] = useState(0);
  const shown = Math.min(index, Math.max(0, count - 1));
  const uri = props.clips[shown]?.uri;
  const totalMs = props.clips.reduce((sum, clip) => sum + (clip.capture.durationMs ?? 0), 0);
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const player = useVideoPlayer(null, (instance) => {
    instance.staysActiveInBackground = false;
  });
  const playbackRef = useRef<ReturnType<typeof createAudioPlaybackSession> | null>(null);
  if (playbackRef.current === null) playbackRef.current = createAudioPlaybackSession(player, true);

  const close = useEffectEvent(() => props.onClose());
  const next = useEffectEvent(() => {
    if (count > 1) {
      setIndex((current) => (current + 1) % count);
      return;
    }
    player.replay();
    void playbackRef.current?.play();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Android back returns to the camera, and the end of each clip starts the next
  useEffect(() => {
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      close();
      return true;
    });
    const ended = player.addListener("playToEnd", () => next());
    return () => {
      back.remove();
      ended.remove();
      playbackRef.current?.pause();
    };
  }, [player]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the current clip into the native player
  useEffect(() => {
    const playback = playbackRef.current;
    if (!playback || !uri) return;
    let alive = true;
    const subscription = player.addListener("statusChange", ({ status }) => {
      if (status === "error") setFailedUri(uri);
    });
    void player
      .replaceAsync({ uri, contentType: "progressive" })
      .then(() => {
        if (alive) return playback.play();
      })
      .catch(() => {
        if (alive) setFailedUri(uri);
      });
    return () => {
      alive = false;
      subscription.remove();
    };
  }, [player, uri]);

  return (
    <Animated.View
      entering={ENTERING}
      exiting={EXITING}
      className="absolute inset-0 gap-3 bg-black"
      style={{ paddingTop: insets.top + 8, paddingBottom: insets.bottom + 16 }}
    >
      <View className="flex-row items-center gap-2 px-3">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Back to the camera`}
          onPress={props.onClose}
          hitSlop={8}
          className="h-10 w-10 items-center justify-center rounded-full active:opacity-70"
          style={{ backgroundColor: CAMERA_COLORS.glass }}
        >
          <AppSymbol name="xmark" size={18} tintColor="white" />
        </Pressable>
        <View className="flex-1">
          <AppText className="font-semibold text-white">{gt`Review`}</AppText>
          <AppText className="text-sm text-white/60" style={TABULAR}>
            {gt`Clips: ${{ count }} · ${{ duration: formatTakeDuration(totalMs) }}`}
          </AppText>
        </View>
        <AppText className="text-sm text-white/60" style={TABULAR}>
          {`${shown + 1} / ${count}`}
        </AppText>
      </View>

      <View collapsable={false} className="flex-1">
        <VideoView
          player={player}
          // The camera preview is a SurfaceView; a second one could draw underneath it.
          surfaceType="textureView"
          style={{ flex: 1 }}
          nativeControls={false}
          contentFit="contain"
        />
        {failedUri === uri ? (
          <View className="absolute inset-0 items-center justify-center bg-black px-6">
            <AppText className="text-center text-white">{gt`Video unavailable`}</AppText>
          </View>
        ) : null}
      </View>

      <View className="flex-row gap-1 px-4">
        {props.clips.map((clip, position) => (
          <View
            key={clip.takeId}
            className="h-1 rounded-full"
            style={{
              flex: Math.max(1, clip.capture.durationMs ?? 0),
              backgroundColor: position === shown ? "white" : "rgba(255,255,255,0.3)",
            }}
          />
        ))}
      </View>

      <View className="flex-row gap-3 px-4">
        <Pressable
          accessibilityRole="button"
          onPress={props.onRetake}
          disabled={props.busy}
          className="h-12 flex-1 flex-row items-center justify-center gap-2 rounded-xl bg-white/10 active:opacity-70"
        >
          <AppSymbol name="trash" size={18} tintColor={CAMERA_COLORS.record} />
          <AppText className="font-semibold" style={{ color: CAMERA_COLORS.record }}>
            {gt`Retake`}
          </AppText>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={props.onKeep}
          disabled={props.busy}
          className="h-12 flex-1 flex-row items-center justify-center gap-2 rounded-xl bg-white active:opacity-80"
        >
          {props.busy ? (
            <ActivityIndicator size="small" color="black" />
          ) : (
            <AppSymbol name="checkmark" size={18} tintColor="black" />
          )}
          <AppText className="font-semibold text-black">{gt`Keep`}</AppText>
        </Pressable>
      </View>
    </Animated.View>
  );
}

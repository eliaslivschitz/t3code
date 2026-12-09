import { useFocusEffect, useNavigation } from "@react-navigation/native";
import type { LocalCameraTake } from "@t3tools/client-runtime/state/camera-takes";
import { useVideoPlayer, VideoView } from "expo-video";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Alert, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { SymbolView as AppSymbol } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useStableCallback } from "../../lib/useStableCallback";
import {
  formatBytes,
  formatMode,
  formatSampleRate,
  formatTakeDuration,
  micLabel,
} from "./cameraFormat";
import {
  uploadPendingTakes,
  type CameraUploadOutcome,
  type CameraUploadReason,
} from "./cameraUploads";
import { nativeCamera } from "./nativeCamera";

/** The phone's take journal: every take, where it lives, and whether the computer has it. */
export function CameraTakesScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const [takes, setTakes] = useState<ReadonlyArray<LocalCameraTake>>([]);
  const [playing, setPlaying] = useState<LocalCameraTake | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [lastSync, setLastSync] = useState<ReadonlyArray<CameraUploadOutcome> | null>(null);
  const [progress, setProgress] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);

  const showError = (cause: unknown) =>
    setError(cause instanceof Error ? cause.message : String(cause));

  const reload = () => {
    nativeCamera?.listTakes().then(setTakes, showError);
  };

  const sync = () => {
    setSyncing(true);
    setError(null);
    void uploadPendingTakes()
      .then(setLastSync)
      .finally(() => {
        setSyncing(false);
        reload();
      });
  };

  // Stable so progress events re-render the list without listing the takes again.
  useFocusEffect(
    useStableCallback(() => {
      reload();
      const subscription = nativeCamera?.addListener("onUploadProgress", (event) =>
        setProgress((current) => ({
          ...current,
          [event.takeId]: event.sentBytes / Math.max(1, event.totalBytes),
        })),
      );
      return () => subscription?.remove();
    }),
  );

  const confirmDelete = (take: LocalCameraTake) => {
    Alert.alert(
      gt`Delete this take from the phone?`,
      take.upload.state === "verified"
        ? gt`The computer already has a verified copy.`
        : gt`The computer does not have this take yet. It will be gone for good.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Delete`,
          style: "destructive",
          onPress: () => {
            if (playing?.takeId === take.takeId) setPlaying(null);
            setError(null);
            nativeCamera?.deleteTake(take.takeId).then(reload, showError);
          },
        },
      ],
    );
  };

  const groups = groupByDay(takes);
  const waiting = takes.filter(
    (take) => take.upload.state !== "verified" && take.state !== "recording",
  ).length;
  const failures = lastSync?.filter((outcome) => outcome.status !== "verified") ?? [];

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <AppBar
        title={gt`Takes`}
        subtitle={
          waiting > 0 ? gt`${{ count: waiting }} waiting for the computer` : gt`All on the computer`
        }
        onBack={() => navigation.goBack()}
        actions={[
          {
            accessibilityLabel: gt`Send takes to the computer`,
            icon: "tray.and.arrow.up",
            loading: syncing,
            disabled: syncing,
            onPress: sync,
          },
        ]}
      />
      {playing?.uri ? <TakePlayer uri={playing.uri} onClose={() => setPlaying(null)} /> : null}
      <ScrollView
        className="flex-1"
        contentContainerStyle={{
          paddingBottom: Math.max(insets.bottom, 18) + 18,
          paddingHorizontal: 16,
          paddingTop: 12,
        }}
      >
        {error ? (
          <View className="mb-3 rounded-xl bg-red-500/15 p-3">
            <AppText className="text-foreground">{error}</AppText>
          </View>
        ) : null}
        {failures.length > 0 ? (
          <View className="mb-3 rounded-xl bg-amber-500/15 p-3">
            <AppText className="text-foreground">
              {failures.some(
                (outcome) => outcome.status === "waiting" && outcome.reason === "offline",
              )
                ? gt`Not connected to the computer. Takes stay on the phone and send when it is back.`
                : gt`Some takes did not send: ${{ reason: failures.map((outcome) => ("reason" in outcome ? uploadReasonText(outcome.reason, gt) : "")).join(" ") }}`}
            </AppText>
          </View>
        ) : null}
        {takes.length === 0 ? (
          <AppText className="mt-12 text-center text-foreground-muted">{gt`No takes yet.`}</AppText>
        ) : null}
        {groups.map(([day, dayTakes]) => (
          <View key={day} className="mb-4 gap-2">
            <AppText className="text-sm font-semibold text-foreground-muted">{day}</AppText>
            {dayTakes.map((take) => (
              <TakeRow
                key={take.takeId}
                take={take}
                progress={progress[take.takeId]}
                selected={playing?.takeId === take.takeId}
                onPlay={() => setPlaying(take)}
                onDelete={() => confirmDelete(take)}
              />
            ))}
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

function TakePlayer({ uri, onClose }: { readonly uri: string; readonly onClose: () => void }) {
  const gt = useGT();
  const player = useVideoPlayer(uri, (instance) => instance.play());
  return (
    <View className="bg-black" style={{ aspectRatio: 16 / 9 }}>
      <VideoView player={player} style={{ flex: 1 }} nativeControls contentFit="contain" />
      <Pressable
        accessibilityLabel={gt`Close player`}
        onPress={onClose}
        className="absolute right-2 top-2 h-9 w-9 items-center justify-center rounded-full bg-black/60"
      >
        <AppSymbol name="xmark" size={18} tintColor="white" />
      </Pressable>
    </View>
  );
}

function TakeRow({
  take,
  progress,
  selected,
  onPlay,
  onDelete,
}: {
  readonly take: LocalCameraTake;
  readonly progress: number | undefined;
  readonly selected: boolean;
  readonly onPlay: () => void;
  readonly onDelete: () => void;
}) {
  const gt = useGT();
  const capture = take.capture;
  const time = new Date(take.capturedAt).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  const details = [
    capture.width && capture.height && capture.fps
      ? formatMode({ width: capture.width, height: capture.height, fps: capture.fps })
      : null,
    capture.videoCodec?.toUpperCase() ?? null,
    formatBytes(take.sizeBytes),
    audioLabel(capture, gt),
  ].filter((part) => part !== null && part !== "");
  const status = uploadLabel(take, progress, gt);
  return (
    <Pressable
      onPress={onPlay}
      onLongPress={onDelete}
      className={
        selected
          ? "flex-row items-center gap-3 rounded-2xl bg-primary/10 p-3"
          : "flex-row items-center gap-3 rounded-2xl bg-card p-3"
      }
    >
      <View className="h-12 w-12 items-center justify-center rounded-xl bg-black">
        <AppSymbol name="play" size={20} tintColor="white" />
      </View>
      <View className="flex-1 gap-0.5">
        <View className="flex-row items-center gap-2">
          <AppText className="font-semibold text-foreground">{time}</AppText>
          <AppText className="text-foreground-muted" style={{ fontVariant: ["tabular-nums"] }}>
            {formatTakeDuration(capture.durationMs ?? 0)}
          </AppText>
          <AppText className="flex-1 text-foreground-muted" numberOfLines={1}>
            {take.projectTitle}
          </AppText>
        </View>
        <AppText className="text-sm text-foreground-muted" numberOfLines={1}>
          {details.join(" · ")}
        </AppText>
        <AppText className="text-sm" style={{ color: status.color }} numberOfLines={2}>
          {status.text}
        </AppText>
      </View>
      <Pressable
        accessibilityLabel={gt`Delete take`}
        onPress={onDelete}
        className="h-10 w-10 items-center justify-center"
      >
        <AppSymbol name="trash" size={18} tintColor="#9ca3af" />
      </Pressable>
    </Pressable>
  );
}

function audioLabel(capture: LocalCameraTake["capture"], gt: ReturnType<typeof useGT>) {
  const mic = micLabel(capture.audioKind, capture.audioDevice, gt);
  return mic ? `${mic} ${formatSampleRate(capture.audioSampleRate)}` : null;
}

function uploadReasonText(reason: CameraUploadReason, gt: ReturnType<typeof useGT>): string {
  if (typeof reason !== "string") return reason.message;
  switch (reason) {
    case "offline":
      return gt`The computer is not connected.`;
    case "project-unavailable":
      return gt`The take's project is not on a connected computer.`;
    case "incomplete":
      return gt`The upload stopped before the end; it resumes on the next send.`;
    case "server-rejected":
      return gt`The computer refused the take.`;
  }
}

function uploadLabel(
  take: LocalCameraTake,
  progress: number | undefined,
  gt: ReturnType<typeof useGT>,
): { readonly text: string; readonly color: string } {
  if (take.state === "recording") return { text: gt`Recording`, color: "#ef4444" };
  if (take.state === "failed")
    return { text: gt`Recording failed; the file is empty`, color: "#ef4444" };
  const recovered = take.state === "recovered" ? gt`Recovered after an interruption. ` : "";
  switch (take.upload.state) {
    case "verified":
      return { text: `${recovered}${gt`On the computer, checksum verified`}`, color: "#16a34a" };
    case "uploading": {
      const fraction = progress ?? take.upload.receivedBytes / Math.max(1, take.sizeBytes);
      return {
        text: `${recovered}${gt`Sending ${{ percent: Math.round(fraction * 100) }}%`}`,
        color: "#2563eb",
      };
    }
    case "failed":
      return {
        text: `${recovered}${gt`Send failed: ${{ reason: take.upload.error ?? "" }}`}`,
        color: "#ef4444",
      };
    case "pending":
      return { text: `${recovered}${gt`On the phone only`}`, color: "#d97706" };
  }
}

function groupByDay(
  takes: ReadonlyArray<LocalCameraTake>,
): ReadonlyArray<readonly [string, ReadonlyArray<LocalCameraTake>]> {
  const groups = new Map<string, LocalCameraTake[]>();
  for (const take of takes) {
    const day = new Date(take.capturedAt).toLocaleDateString([], {
      weekday: "long",
      day: "numeric",
      month: "long",
    });
    const list = groups.get(day) ?? [];
    list.push(take);
    groups.set(day, list);
  }
  return [...groups.entries()];
}

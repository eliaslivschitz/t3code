import { useFocusEffect, useIsFocused, useNavigation } from "@react-navigation/native";
import type { CameraTakeEdit, EnvironmentId } from "@t3tools/contracts";
import { isUnkeptClip, type LocalCameraTake } from "@t3tools/client-runtime/state/camera-takes";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { randomUUID } from "expo-crypto";
import { launchImageLibraryAsync } from "expo-image-picker";
import { cameraImportTakeId, isCameraVideoMimeType } from "../sharing/share-videos-to-camera";
import { Image } from "expo-image";
import { useVideoPlayer, VideoView } from "expo-video";
import { LegendList } from "@legendapp/list/react-native";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  Pressable,
  ScrollView,
  View,
  useWindowDimensions,
} from "react-native";
import Animated, { FadeIn, FadeOut, ReduceMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView as AppSymbol } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { createAudioPlaybackSession } from "../../lib/audioSession";
import { useStableCallback } from "../../lib/useStableCallback";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import {
  formatBytes,
  formatMode,
  formatSampleRate,
  formatTakeDuration,
  micLabel,
} from "./cameraFormat";
import { CAMERA_COLORS } from "./CameraControls";
import {
  cameraTakeEnvironment,
  cameraTakeEnvironmentId,
  notifyCameraTakesChanged,
  onCameraTakesChanged,
  uploadPendingTakes,
  type CameraUploadOutcome,
  type CameraUploadReason,
} from "./cameraUploads";
import { getAndroidBridgeSnapshot } from "../../connection/android-bridge";
import { appAtomRegistry } from "../../state/atom-registry";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import { nativeCamera } from "./nativeCamera";
import { forgetThumbnail, useTakeThumbnail } from "./takeThumbnails";
import { ActionButton, SpecChips, TakeEditSection } from "./TakeEditPanel";

type GT = ReturnType<typeof useGT>;

type GridItem =
  | { readonly kind: "day"; readonly key: string; readonly day: string }
  | { readonly kind: "row"; readonly key: string; readonly takes: ReadonlyArray<LocalCameraTake> };

const VIEWER_ENTERING = FadeIn.duration(180).reduceMotion(ReduceMotion.System);
const VIEWER_EXITING = FadeOut.duration(140).reduceMotion(ReduceMotion.System);
const GAP = 4;

/** The phone's take journal as a camera roll: every take, and whether the computer has it. */
export function CameraTakesScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const [takes, setTakes] = useState<ReadonlyArray<LocalCameraTake>>([]);
  const [viewing, setViewing] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [lastSync, setLastSync] = useState<ReadonlyArray<CameraUploadOutcome> | null>(null);
  const [progress, setProgress] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);

  const showError = (cause: unknown) =>
    setError(cause instanceof Error ? cause.message : String(cause));

  const reload = () =>
    nativeCamera
      ?.listTakes()
      .then(
        (all) => setTakes([...all].sort((left, right) => right.capturedAt - left.capturedAt)),
        showError,
      );

  const sync = () => {
    setSyncing(true);
    setError(null);
    void uploadPendingTakes()
      .then(setLastSync, showError)
      .finally(() => {
        setSyncing(false);
        reload();
      });
  };

  const [importing, setImporting] = useState(false);
  const importVideo = () => {
    if (!nativeCamera || importing) return;
    setImporting(true);
    setError(null);
    void (async () => {
      const picked = await launchImageLibraryAsync({ mediaTypes: ["videos"], quality: 1 });
      if (picked.canceled) return;
      const asset = picked.assets[0];
      if (!asset || (asset.mimeType && !isCameraVideoMimeType(asset.mimeType))) {
        setError(gt`Choose an MP4, MOV, M4V or 3GP video.`);
        return;
      }
      const imported = await nativeCamera.importTake(
        asset.uri,
        cameraImportTakeId(randomUUID(), 0),
        asset.fileName ?? "video.mp4",
      );
      notifyCameraTakesChanged();
      await reload();
      setViewing(imported.takeId);
      sync();
    })()
      .catch(showError)
      .finally(() => {
        setImporting(false);
      });
  };

  // Stable so progress events re-render the grid without listing the takes again.
  useFocusEffect(
    useStableCallback(() => {
      reload();
      const subscription = nativeCamera?.addListener("onUploadProgress", (event) =>
        setProgress((current) => ({
          ...current,
          [event.takeId]: event.sentBytes / Math.max(1, event.totalBytes),
        })),
      );
      const unsubscribe = onCameraTakesChanged(reload);
      return () => {
        subscription?.remove();
        unsubscribe();
      };
    }),
  );

  const remove = (take: LocalCameraTake) => {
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
            setError(null);
            const index = takes.findIndex((candidate) => candidate.takeId === take.takeId);
            const next = takes[index + 1] ?? takes[index - 1];
            void nativeCamera
              ?.deleteTake(take.takeId)
              .then(() => {
                forgetThumbnail(take.takeId);
                return reload();
              })
              .then(
                () =>
                  setViewing((current) =>
                    current === take.takeId ? (next?.takeId ?? null) : current,
                  ),
                showError,
              );
          },
        },
      ],
    );
  };

  const wide = window.width >= 600;
  const columns = wide ? 4 : 2;
  const tileWidth = (window.width - 24 - GAP * (columns - 1)) / columns;
  const items = gridItems(takes, columns);
  const waiting = takes.filter(
    (take) => take.upload.state !== "verified" && take.state !== "recording" && !isUnkeptClip(take),
  ).length;
  const failures = lastSync?.filter((outcome) => outcome.status !== "verified") ?? [];
  const viewed = takes.find((take) => take.takeId === viewing);

  return (
    <View className="flex-1 bg-black">
      <View
        className="flex-row items-center gap-2 px-3 pb-2"
        style={{ paddingTop: insets.top + 8 }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Back`}
          onPress={() => navigation.goBack()}
          hitSlop={8}
          className="h-10 w-10 items-center justify-center rounded-full active:bg-white/10"
        >
          <AppSymbol name="chevron.left" size={20} tintColor="white" />
        </Pressable>
        <View className="flex-1">
          <AppText className="text-xl font-semibold text-white">{gt`Takes`}</AppText>
          <AppText
            className="text-sm"
            style={{ color: waiting > 0 ? CAMERA_COLORS.warn : "rgba(255,255,255,0.55)" }}
          >
            {takes.length === 0
              ? " "
              : waiting > 0
                ? gt`${{ count: waiting }} waiting for the computer`
                : gt`All on the computer`}
          </AppText>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Send takes to the computer`}
          onPress={sync}
          disabled={syncing || waiting === 0}
          className="h-10 flex-row items-center gap-2 rounded-full bg-white/10 px-4 active:opacity-70"
          style={{ opacity: waiting === 0 && !syncing ? 0.4 : 1 }}
        >
          {syncing ? (
            <ActivityIndicator size="small" color="white" />
          ) : (
            <AppSymbol name="tray.and.arrow.up" size={16} tintColor="white" />
          )}
          <AppText className="font-semibold text-white">{gt`Send`}</AppText>
        </Pressable>
      </View>

      <View className="mx-3 mb-3 flex-row">
        <ActionButton
          icon="plus"
          label={gt`Import video`}
          busy={importing}
          onPress={() => void importVideo()}
        />
      </View>
      {error || failures.length > 0 ? (
        <View
          className="mx-3 mb-2 rounded-2xl px-3 py-2.5"
          style={{ backgroundColor: error ? "rgba(180,20,20,0.85)" : "rgba(160,90,0,0.85)" }}
        >
          <AppText className="text-white">
            {error ??
              (failures.some(
                (outcome) => outcome.status === "waiting" && outcome.reason === "offline",
              )
                ? gt`Not connected to the computer. Takes stay on the phone and send when it is back.`
                : gt`Some takes did not send: ${{ reason: failures.map((outcome) => ("reason" in outcome ? uploadReasonText(outcome.reason, gt) : "")).join(" ") }}`)}
          </AppText>
        </View>
      ) : null}

      {takes.length === 0 ? (
        <View className="flex-1 items-center justify-center gap-2 p-8">
          <AppSymbol name="camera" size={36} tintColor="rgba(255,255,255,0.4)" />
          <AppText className="text-lg font-semibold text-white">{gt`No takes yet`}</AppText>
          <AppText className="text-center text-white/55">
            {gt`Takes you record land here and go to the computer on their own.`}
          </AppText>
        </View>
      ) : (
        <LegendList
          renderScrollComponent={NativeScrollView}
          className="flex-1"
          data={items}
          extraData={{ progress, tileWidth }}
          estimatedItemSize={tileWidth * (9 / 16) + GAP}
          getItemType={(item) => item.kind}
          keyExtractor={(item) => item.key}
          contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: insets.bottom + 24 }}
          renderItem={({ item }) =>
            item.kind === "day" ? (
              <AppText className="pb-2 pt-4 text-sm font-semibold text-white/60">
                {item.day}
              </AppText>
            ) : (
              <View className="flex-row" style={{ gap: GAP, marginBottom: GAP }}>
                {item.takes.map((take) => (
                  <TakeTile
                    key={take.takeId}
                    take={take}
                    width={tileWidth}
                    progress={progress[take.takeId]}
                    onPress={() => setViewing(take.takeId)}
                    onLongPress={() => remove(take)}
                  />
                ))}
              </View>
            )
          }
        />
      )}

      {viewed ? (
        <TakeViewer
          takes={takes}
          current={viewed}
          progress={progress[viewed.takeId]}
          onChange={setViewing}
          onClose={() => setViewing(null)}
          onDelete={remove}
          onSend={sync}
          syncing={syncing}
        />
      ) : null}
    </View>
  );
}

function TakeTile(props: {
  readonly take: LocalCameraTake;
  readonly width: number;
  readonly progress: number | undefined;
  readonly onPress: () => void;
  readonly onLongPress: () => void;
}) {
  const gt = useGT();
  const thumbnail = useTakeThumbnail(props.take.takeId, props.take.state !== "recording");
  const status = uploadStatus(props.take, props.progress, gt);
  const time = new Date(props.take.capturedAt).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Take at ${{ time }}, ${{ duration: formatTakeDuration(props.take.capture.durationMs ?? 0) }}. ${{ status: status.text }}`}
      accessibilityHint={gt`Long press to delete`}
      onPress={props.onPress}
      onLongPress={props.onLongPress}
      className="overflow-hidden rounded-lg bg-white/10 active:opacity-80"
      style={{ width: props.width, aspectRatio: 16 / 9 }}
    >
      {thumbnail ? (
        <Image
          source={{ uri: thumbnail }}
          style={{ flex: 1 }}
          contentFit="cover"
          transition={120}
        />
      ) : (
        <View className="flex-1 items-center justify-center">
          <AppSymbol name="play" size={20} tintColor="rgba(255,255,255,0.5)" />
        </View>
      )}
      <View className="absolute right-1.5 top-1.5">
        <StatusDot status={status} />
      </View>
      <View className="absolute bottom-1.5 left-1.5 right-1.5 flex-row items-center">
        <AppText className="flex-1 text-xs font-semibold text-white" style={SHADOW}>
          {time}
        </AppText>
        <AppText className="text-xs font-semibold text-white" style={[SHADOW, TABULAR]}>
          {formatTakeDuration(props.take.capture.durationMs ?? 0)}
        </AppText>
      </View>
    </Pressable>
  );
}

const SHADOW = {
  textShadowColor: "rgba(0,0,0,0.75)",
  textShadowRadius: 3,
  textShadowOffset: { width: 0, height: 1 },
} as const;
const TABULAR = { fontVariant: ["tabular-nums"] } as const;

function StatusDot({ status }: { readonly status: UploadStatus }) {
  return (
    <View
      className="h-6 min-w-6 flex-row items-center justify-center gap-1 rounded-full px-1.5"
      style={{ backgroundColor: "rgba(0,0,0,0.6)" }}
    >
      <AppSymbol name={status.icon} size={12} tintColor={status.color} />
      {status.short ? (
        <AppText className="text-xs font-semibold" style={[{ color: status.color }, TABULAR]}>
          {status.short}
        </AppText>
      ) : null}
    </View>
  );
}

function TakeViewer(props: {
  readonly takes: ReadonlyArray<LocalCameraTake>;
  readonly current: LocalCameraTake;
  readonly progress: number | undefined;
  readonly syncing: boolean;
  readonly onChange: (takeId: string) => void;
  readonly onClose: () => void;
  readonly onDelete: (take: LocalCameraTake) => void;
  readonly onSend: () => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const index = props.takes.findIndex((take) => take.takeId === props.current.takeId);
  const take = props.current;
  const status = uploadStatus(take, props.progress, gt);
  const capture = take.capture;
  const openThread = useOpenThread();
  const focused = useIsFocused();
  const close = useEffectEvent(() => props.onClose());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Android back closes the viewer before it leaves the gallery
  useEffect(() => {
    if (!focused) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      close();
      return true;
    });
    return () => subscription.remove();
  }, [focused]);

  const [stage, setStage] = useState({
    width: window.width,
    height: Math.round(window.width * (9 / 16)),
  });
  const details = [
    capture.width && capture.height && capture.fps
      ? formatMode({ width: capture.width, height: capture.height, fps: capture.fps })
      : null,
    capture.videoCodec?.toUpperCase() ?? null,
    formatBytes(take.sizeBytes),
  ].filter((part) => part !== null);
  const mic = micLabel(capture.audioKind, capture.audioDevice, gt);
  const [edit, setEdit] = useState<(CameraTakeEdit & { environmentId: EnvironmentId }) | null>(
    null,
  );
  const [delivered, setDelivered] = useState<{
    takeId: string;
    phonePath: string;
    revision: string | undefined;
  } | null>(null);
  const [delivering, setDelivering] = useState(false);
  const [editError, setEditError] = useState<{ takeId: string; message: string } | null>(null);
  const phonePath =
    delivered?.takeId === take.takeId && delivered.revision === edit?.revision
      ? delivered.phonePath
      : null;
  const shownError = editError?.takeId === take.takeId ? editError.message : null;
  const shownEdit = edit?.takeId === take.takeId ? edit : null;
  const verified = take.upload.state === "verified";
  const takeId = take.takeId;
  const projectId = take.projectId;
  const pollGeneration = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the computer finishes the edit after this screen opens, so the status is polled while it is open
  useEffect(() => {
    if (!verified || !focused) return;
    const environmentId = cameraTakeEnvironmentId({ projectId });
    if (!environmentId) return;
    const generation = pollGeneration.current + 1;
    pollGeneration.current = generation;
    let pending = false;
    const load = () => {
      if (pending) return;
      pending = true;
      void runAtomCommand(
        appAtomRegistry,
        cameraTakeEnvironment.readEdit,
        { environmentId, input: { takeId } },
        { reportFailure: false },
      ).then((result) => {
        pending = false;
        if (pollGeneration.current !== generation) return;
        if (result._tag === "Failure") return;
        setEdit({ ...result.value, environmentId });
      });
    };
    load();
    const timer = setInterval(load, 4_000);
    return () => {
      pollGeneration.current += 1;
      clearInterval(timer);
    };
  }, [projectId, takeId, verified, focused]);

  const [retrying, setRetrying] = useState(false);
  const retranscribe = () => {
    if (!shownEdit || retrying) return;
    const { environmentId } = shownEdit;
    setRetrying(true);
    setEditError(null);
    void runAtomCommand(
      appAtomRegistry,
      cameraTakeEnvironment.retranscribe,
      { environmentId, input: { takeId } },
      { reportFailure: false },
    )
      .then((result) => {
        if (result._tag === "Failure") {
          setEditError({ takeId, message: gt`Vibe could not transcribe this video.` });
        } else {
          setEdit((current) =>
            current?.takeId === takeId ? { ...result.value, environmentId } : current,
          );
        }
      })
      .finally(() => {
        setRetrying(false);
      });
  };

  const download = () => {
    const environmentId = shownEdit?.environmentId;
    if (!environmentId) {
      setEditError({ takeId: take.takeId, message: gt`Not connected to the computer.` });
      return;
    }
    setDelivering(true);
    setEditError(null);
    const clientId = getAndroidBridgeSnapshot().clientId;
    void runAtomCommand(
      appAtomRegistry,
      cameraTakeEnvironment.deliverEdit,
      {
        environmentId,
        input: {
          takeId: take.takeId,
          ...(clientId ? { clientId } : {}),
        },
      },
      { reportFailure: false },
    )
      .then((result) => {
        if (result._tag === "Failure") {
          const error = squashAtomCommandFailure(result);
          setEditError({
            takeId: take.takeId,
            message: error instanceof Error ? error.message : gt`The download did not finish.`,
          });
          return;
        }
        setDelivered({
          takeId: take.takeId,
          phonePath: result.value.phonePath,
          revision: shownEdit?.revision,
        });
      })
      .finally(() => setDelivering(false));
  };

  const when = new Date(take.capturedAt).toLocaleString([], {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

  return (
    <Animated.View
      entering={VIEWER_ENTERING}
      exiting={VIEWER_EXITING}
      className="absolute inset-0 gap-3 bg-black"
      style={{ paddingTop: insets.top + 8, paddingBottom: insets.bottom + 12 }}
    >
      <View className="flex-row items-center gap-2 px-3">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Close`}
          onPress={props.onClose}
          hitSlop={8}
          className="h-10 w-10 items-center justify-center rounded-full active:opacity-70"
          style={{ backgroundColor: CAMERA_COLORS.glass }}
        >
          <AppSymbol name="xmark" size={18} tintColor="white" />
        </Pressable>
        <View className="flex-1">
          <AppText className="font-semibold text-white">{when}</AppText>
        </View>
        <AppText className="text-sm text-white/60" style={TABULAR}>
          {`${index + 1} / ${props.takes.length}`}
        </AppText>
      </View>
      <View
        style={{ flex: 1 }}
        onLayout={(event) => {
          const { width, height } = event.nativeEvent.layout;
          if (width > 0 && height > 0 && (width !== stage.width || height !== stage.height)) {
            setStage({ width, height });
          }
        }}
      >
        <LegendList
          // Remounts at the right page after a delete or a fold, where the old offset no longer fits.
          key={`${stage.width}:${props.takes.length}`}
          renderScrollComponent={NativeScrollView}
          style={{ width: stage.width, height: stage.height }}
          data={props.takes}
          extraData={take.takeId}
          horizontal
          pagingEnabled
          initialScrollIndex={Math.max(0, index)}
          estimatedItemSize={stage.width}
          showsHorizontalScrollIndicator={false}
          keyExtractor={(item) => item.takeId}
          onMomentumScrollEnd={(event) => {
            const next = props.takes[Math.round(event.nativeEvent.contentOffset.x / stage.width)];
            if (next && next.takeId !== take.takeId) props.onChange(next.takeId);
          }}
          renderItem={({ item }) => (
            <View
              style={{ width: stage.width, height: stage.height }}
              className="items-center justify-center"
            >
              {focused && item.takeId === take.takeId && item.uri && !item.videoRemoved ? (
                <TakePlayer uri={item.uri} width={stage.width} height={stage.height} />
              ) : (
                <PosterFrame take={item} />
              )}
            </View>
          )}
        />
      </View>

      <View
        className="mx-3 rounded-2xl"
        style={{ backgroundColor: "rgba(255,255,255,0.08)", maxHeight: window.height * 0.55 }}
      >
        <ScrollView
          // Hook and caption can run long; the bar shows there is more below.
          persistentScrollbar
          contentContainerClassName="gap-3 p-3"
          showsVerticalScrollIndicator
        >
          <View className="gap-2">
            <View className="flex-row items-center gap-2">
              <AppSymbol name={status.icon} size={16} tintColor={status.color} />
              <AppText className="flex-1 font-semibold" style={{ color: status.color }}>
                {status.text}
              </AppText>
            </View>
            <SpecChips
              parts={[
                ...details,
                ...(mic ? [`${mic} ${formatSampleRate(capture.audioSampleRate)}`.trim()] : []),
              ]}
            />
          </View>
          {verified && shownEdit?.threadId ? (
            <View className="flex-row">
              <ActionButton
                icon="bubble.left.and.bubble.right"
                label={gt`Open thread`}
                onPress={() => {
                  const environmentId = shownEdit?.environmentId;
                  if (!environmentId || !shownEdit.threadId) {
                    setEditError({ takeId, message: gt`Not connected to the computer.` });
                    return;
                  }
                  openThread({ environmentId, threadId: shownEdit.threadId });
                }}
              />
            </View>
          ) : null}
          {verified &&
          shownEdit &&
          (shownEdit.status === "failed" ||
            shownEdit.status === "ready" ||
            shownEdit.status === "transcribed" ||
            retrying) ? (
            <View className="flex-row">
              <ActionButton
                icon="arrow.clockwise"
                label={gt`Transcribe again with Vibe`}
                busy={retrying}
                onPress={() => void retranscribe()}
              />
            </View>
          ) : null}
          {verified && shownEdit ? <TakeEditSection key={takeId} edit={shownEdit} /> : null}
        </ScrollView>
        {shownError || delivering || phonePath ? (
          <View className="gap-2 px-3 pb-3">
            {shownError ? (
              <View
                className="flex-row items-start gap-2 rounded-xl p-3"
                style={{ backgroundColor: "rgba(255,59,48,0.14)" }}
              >
                <AppSymbol
                  name="exclamationmark.triangle"
                  size={16}
                  tintColor={CAMERA_COLORS.record}
                />
                <AppText className="flex-1 text-sm text-white">{shownError}</AppText>
              </View>
            ) : null}
            {delivering ? (
              <AppText className="text-sm text-white/70">
                {gt`The computer is copying the edited video to this phone. It can take a minute or two.`}
              </AppText>
            ) : null}
            {phonePath ? (
              <View className="flex-row items-center gap-2">
                <AppSymbol name="checkmark" size={16} tintColor={CAMERA_COLORS.ok} />
                <AppText className="flex-1 text-sm text-white/80">
                  {gt`Saved on the phone in Downloads, T3 Camera`}
                </AppText>
              </View>
            ) : null}
          </View>
        ) : null}
        <View
          className="flex-row gap-2 px-3 pb-3 pt-3"
          style={{ borderTopWidth: 1, borderTopColor: "rgba(255,255,255,0.08)" }}
        >
          {verified && shownEdit?.status === "ready" && !phonePath ? (
            <ActionButton
              icon="tray.and.arrow.down"
              label={
                delivering
                  ? gt`Downloading…`
                  : shownError
                    ? gt`Try again`
                    : gt`Download edited video`
              }
              busy={delivering}
              onPress={download}
            />
          ) : null}
          {phonePath ? (
            <ActionButton
              icon="square.and.arrow.up"
              label={gt`Share`}
              onPress={() => {
                if (!nativeCamera) {
                  setEditError({ takeId: take.takeId, message: gt`Sharing is unavailable.` });
                  return;
                }
                try {
                  nativeCamera.shareEditedTake(phonePath);
                } catch (cause) {
                  setEditError({
                    takeId: take.takeId,
                    message: cause instanceof Error ? cause.message : gt`Sharing is unavailable.`,
                  });
                }
              }}
            />
          ) : null}
          {take.upload.state !== "verified" && take.state !== "recording" && !isUnkeptClip(take) ? (
            <ActionButton
              icon="tray.and.arrow.up"
              label={gt`Send to computer`}
              busy={props.syncing}
              onPress={props.onSend}
            />
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Delete take`}
            onPress={() => props.onDelete(take)}
            disabled={take.state === "recording"}
            className="ml-auto h-12 w-12 items-center justify-center rounded-xl bg-white/10 active:opacity-70"
          >
            <AppSymbol name="trash" size={20} tintColor={CAMERA_COLORS.record} />
          </Pressable>
        </View>
      </View>
    </Animated.View>
  );
}

function PosterFrame({ take }: { readonly take: LocalCameraTake }) {
  const thumbnail = useTakeThumbnail(take.takeId, take.state !== "recording");
  return thumbnail ? (
    <Image
      source={{ uri: thumbnail }}
      style={{ width: "100%", aspectRatio: 16 / 9 }}
      contentFit="contain"
    />
  ) : null;
}

function TakePlayer(props: {
  readonly uri: string;
  readonly width: number;
  readonly height: number;
}) {
  const gt = useGT();
  const player = useVideoPlayer(null, (instance) => {
    instance.staysActiveInBackground = false;
  });
  const playbackRef = useRef<ReturnType<typeof createAudioPlaybackSession> | null>(null);
  if (playbackRef.current === null) playbackRef.current = createAudioPlaybackSession(player, true);
  const pageAlive = useRef(0);
  const [failedUri, setFailedUri] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads this take into the native player and releases the audio session when the page changes
  useEffect(() => {
    const playback = playbackRef.current;
    if (!playback) return;
    const generation = pageAlive.current + 1;
    pageAlive.current = generation;
    const subscription = player.addListener("statusChange", ({ status }) => {
      if (status === "error") setFailedUri(props.uri);
    });
    void player
      .replaceAsync({ uri: props.uri, contentType: "progressive" })
      .then(() => {
        if (pageAlive.current === generation) return playback.play();
      })
      .catch(() => {
        if (pageAlive.current === generation) setFailedUri(props.uri);
      });
    return () => {
      pageAlive.current += 1;
      subscription.remove();
      playback.pause();
    };
  }, [player, props.uri]);

  return (
    <View collapsable={false} style={{ width: props.width, height: props.height }}>
      <VideoView
        player={player}
        // A SurfaceView stays black in this horizontal pager.
        surfaceType="textureView"
        style={{ width: props.width, height: props.height }}
        nativeControls
        contentFit="contain"
      />
      {failedUri === props.uri ? (
        <View className="absolute inset-0 items-center justify-center bg-black px-6">
          <AppText className="text-center text-white">{gt`Video unavailable`}</AppText>
        </View>
      ) : null}
    </View>
  );
}

interface UploadStatus {
  readonly text: string;
  readonly short: string | null;
  readonly color: string;
  readonly icon:
    | "checkmark"
    | "tray.and.arrow.up"
    | "iphone"
    | "exclamationmark.triangle"
    | "circle.fill";
}

function uploadStatus(take: LocalCameraTake, progress: number | undefined, gt: GT): UploadStatus {
  if (take.state === "recording")
    return { text: gt`Recording`, short: null, color: CAMERA_COLORS.record, icon: "circle.fill" };
  if (take.state === "failed")
    return {
      text: gt`Recording failed; the file is empty`,
      short: null,
      color: CAMERA_COLORS.record,
      icon: "exclamationmark.triangle",
    };
  const recovered = take.state === "recovered" ? gt`Recovered after an interruption. ` : "";
  if (isUnkeptClip(take))
    return {
      text: `${recovered}${gt`A clip not kept yet. Keep or retake it in the camera.`}`,
      short: null,
      color: CAMERA_COLORS.warn,
      icon: "iphone",
    };
  switch (take.upload.state) {
    case "verified":
      return {
        text: `${recovered}${take.videoRemoved ? gt`On the computer, removed from the phone` : gt`On the computer, checksum verified`}`,
        short: null,
        color: CAMERA_COLORS.ok,
        icon: "checkmark",
      };
    case "uploading": {
      const percent = Math.round(
        (progress ?? take.upload.receivedBytes / Math.max(1, take.sizeBytes)) * 100,
      );
      return {
        text: `${recovered}${gt`Sending ${{ percent }}%`}`,
        short: `${percent}%`,
        color: "#64D2FF",
        icon: "tray.and.arrow.up",
      };
    }
    case "failed":
      return {
        text: `${recovered}${gt`Send failed: ${{ reason: take.upload.error ?? "" }}`}`,
        short: null,
        color: CAMERA_COLORS.record,
        icon: "exclamationmark.triangle",
      };
    case "pending":
      return {
        text: `${recovered}${gt`On the phone only`}`,
        short: null,
        color: CAMERA_COLORS.warn,
        icon: "iphone",
      };
  }
}

function uploadReasonText(reason: CameraUploadReason, gt: GT): string {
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

function gridItems(
  takes: ReadonlyArray<LocalCameraTake>,
  columns: number,
): ReadonlyArray<GridItem> {
  const days = new Map<string, LocalCameraTake[]>();
  for (const take of takes) {
    const day = new Date(take.capturedAt).toLocaleDateString([], {
      weekday: "long",
      day: "numeric",
      month: "long",
    });
    const list = days.get(day) ?? [];
    list.push(take);
    days.set(day, list);
  }
  const items: GridItem[] = [];
  for (const [day, dayTakes] of days) {
    items.push({ kind: "day", key: `day:${day}`, day });
    for (let start = 0; start < dayTakes.length; start += columns) {
      const row = dayTakes.slice(start, start + columns);
      items.push({ kind: "row", key: `row:${row[0]!.takeId}`, takes: row });
    }
  }
  return items;
}

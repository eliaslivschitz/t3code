import { useFocusEffect, useNavigation } from "@react-navigation/native";
import {
  nextClipIndex,
  openTakeGroup,
  type CameraTakeGroup,
  type LocalCameraTake,
} from "@t3tools/client-runtime/state/camera-takes";
import { useKeepAwake } from "expo-keep-awake";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import * as Linking from "expo-linking";
import {
  Alert,
  AppState,
  PermissionsAndroid,
  Pressable,
  ToastAndroid,
  View,
  useWindowDimensions,
} from "react-native";
import Animated, { FadeIn, FadeOut, ReduceMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView as AppSymbol } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { useStableCallback } from "../../lib/useStableCallback";
import {
  formatBytes,
  formatEv,
  formatMode,
  formatTakeDuration,
  formatZoom,
  micLabel,
  newGroupId,
  newTakeId,
  preferredMode,
} from "./cameraFormat";
import { CameraClipReview } from "./CameraClipReview";
import {
  AudioMeter,
  CAMERA_COLORS,
  CameraPill,
  GalleryButton,
  OffAutoBadge,
  RoundButton,
  ShutterButton,
} from "./CameraControls";
import { CameraSettingsSheet } from "./CameraSettingsSheet";
import { clipTapMode, deleteAfterUpload } from "./cameraToggles";
import { CAMERA_LIBRARY_TITLE, INBOX_PROJECT_ID, uploadPendingTakes } from "./cameraUploads";
import {
  CameraPreview,
  nativeCamera,
  type CameraAudioInput,
  type CameraLens,
  type CameraMode,
  type CameraStatus,
} from "./nativeCamera";
import { forgetThumbnail, useTakeThumbnail } from "./takeThumbnails";

// The last format survives closing the camera, so reopening it is one tap to record.
let lastMode: CameraMode | undefined;
// Opens and closes run in call order across screen instances; a late close must not land on a fresh open.
let cameraQueue: Promise<unknown> = Promise.resolve();
const enqueueCamera = <T,>(task: () => Promise<T>): Promise<T> => {
  const next = cameraQueue.then(task);
  cameraQueue = next.catch(() => undefined);
  return next;
};
let lastLensId: string | undefined;

const NOTICE_ENTERING = FadeIn.duration(160).reduceMotion(ReduceMotion.System);
const NOTICE_EXITING = FadeOut.duration(120).reduceMotion(ReduceMotion.System);
const TABULAR = { fontVariant: ["tabular-nums"] } as const;
// A hold this short is an accidental press; its clip has next to no frames.
const MIN_CLIP_MS = 250;

async function requestPermissions(): Promise<boolean> {
  const wanted = [
    PermissionsAndroid.PERMISSIONS.CAMERA,
    PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
    PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
    PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
  ].filter((permission) => permission !== undefined);
  const result = await PermissionsAndroid.requestMultiple(wanted);
  return (
    result[PermissionsAndroid.PERMISSIONS.CAMERA] === "granted" &&
    result[PermissionsAndroid.PERMISSIONS.RECORD_AUDIO] === "granted"
  );
}

const newest = (takes: ReadonlyArray<LocalCameraTake>) =>
  takes.reduce<LocalCameraTake | null>(
    (latest, take) => (!latest || take.capturedAt > latest.capturedAt ? take : latest),
    null,
  );

export function CameraScreen() {
  useKeepAwake();
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  // The Fold's inner screen and landscape get a side rail so the picture keeps the width.
  const wide = window.width >= 600 && window.width > window.height * 0.75;
  const [lenses, setLenses] = useState<ReadonlyArray<CameraLens>>([]);
  const [lensId, setLensId] = useState<string | undefined>(lastLensId);
  const [mode, setMode] = useState<CameraMode | undefined>(lastMode);
  const [status, setStatus] = useState<CameraStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<"none" | "settings">("none");
  const [inputs, setInputs] = useState<ReadonlyArray<CameraAudioInput>>([]);
  const [audioChoice, setAudioChoice] = useState("auto");
  const [lastTake, setLastTake] = useState<LocalCameraTake | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  // The group being shot, as the phone's journal has it. The ref lets a press read it before React re-renders.
  const [group, setGroup] = useState<CameraTakeGroup | null>(null);
  const groupRef = useRef<CameraTakeGroup | null>(null);
  const [clipRecording, setClipRecording] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [tapMode, setTapMode] = useState(clipTapMode.snapshot);
  const [removeAfterUpload, setRemoveAfterUpload] = useState(deleteAfterUpload.snapshot);
  const holdRef = useRef<{ released: boolean } | null>(null);
  const permissionDenied = useStableCallback(() =>
    setError(gt`Allow camera and microphone access to record.`),
  );
  const thumbnail = useTakeThumbnail(lastTake?.takeId, lastTake?.state !== "recording");
  const refreshTakes = useStableCallback(async () => {
    const takes = await nativeCamera?.listTakes().catch(() => null);
    if (!takes) return;
    const open = openTakeGroup(takes);
    groupRef.current = open;
    setGroup(open);
    if (!open) setReviewing(false);
    setLastTake(newest(takes));
  });

  const lens = lenses.find((candidate) => candidate.id === lensId) ?? lenses[0];
  const activeMode = lens ? preferredMode(lens, mode) : undefined;
  const recording = status?.recording ?? false;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the native camera session and its event stream for this screen's lifetime
  useEffect(() => {
    const camera = nativeCamera;
    if (!camera) return;
    let cancelled = false;
    const subscriptions = [
      camera.addListener("onCameraStatus", setStatus),
      camera.addListener("onCameraError", (event) => setError(event.message)),
      camera.addListener("onTakeFinished", (take) => {
        setLastTake(take);
        setClipRecording(false);
        // The engine also ends clips on its own, when storage fills or the camera is lost.
        if (take.group) void refreshTakes();
        void uploadPendingTakes();
      }),
    ];
    void clipTapMode.load().then(setTapMode);
    void deleteAfterUpload.load().then(setRemoveAfterUpload);
    void (async () => {
      if (!(await requestPermissions())) {
        permissionDenied();
        return;
      }
      const found = await camera.getCapabilities();
      if (cancelled) return;
      setLenses(found);
      setInputs(await camera.getAudioInputs());
      void uploadPendingTakes();
    })().catch((cause: unknown) =>
      setError(cause instanceof Error ? cause.message : String(cause)),
    );
    return () => {
      cancelled = true;
      for (const subscription of subscriptions) subscription.remove();
      if (!camera.isRecording()) void enqueueCamera(() => camera.close());
    };
  }, [permissionDenied, refreshTakes]);

  // Coming back from the gallery may have deleted the take the gallery button shows, or a clip.
  useFocusEffect(
    useStableCallback(() => {
      void refreshTakes();
    }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the native camera for the chosen lens and format, and again on return to the app since Android may have taken the camera away
  useEffect(() => {
    const camera = nativeCamera;
    if (!camera || !lens || !activeMode) return;
    lastLensId = lens.id;
    lastMode = activeMode;
    const open = () =>
      enqueueCamera(() =>
        camera.open(lens.id, activeMode.width, activeMode.height, activeMode.fps),
      );
    const showError = (cause: unknown) =>
      setError(cause instanceof Error ? cause.message : String(cause));
    void open()
      .then(() => setError(null))
      .catch(showError);
    // A return keeps the notice: it may say a take was cut while the app was away.
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void open().catch(showError);
    });
    return () => subscription.remove();
  }, [lens, activeMode]);

  if (!nativeCamera || !CameraPreview) {
    return (
      <View className="flex-1 items-center justify-center bg-black p-6">
        <AppText className="text-center text-white">
          {gt`The camera runs on the Galaxy Z Fold 8 only.`}
        </AppText>
      </View>
    );
  }
  const camera = nativeCamera;
  const Preview = CameraPreview;

  const showError = (cause: unknown) =>
    setError(cause instanceof Error ? cause.message : String(cause));
  const run = async (task: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    await task()
      .catch(showError)
      .finally(() => {
        busyRef.current = false;
        setBusy(false);
      });
  };
  // A take is a video in the phone library. It is not filed under a project.
  const startTake = async () => {
    setSheet("none");
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    await camera.startRecording(
      INBOX_PROJECT_ID,
      CAMERA_LIBRARY_TITLE,
      newTakeId(),
      true,
      null,
      null,
    );
  };
  const startClip = async () => {
    setSheet("none");
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const open = groupRef.current;
    await camera.startRecording(
      INBOX_PROJECT_ID,
      CAMERA_LIBRARY_TITLE,
      newTakeId(),
      true,
      open?.groupId ?? newGroupId(),
      nextClipIndex(open?.clips ?? []),
    );
    setClipRecording(true);
  };
  const stopRecording = async () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setClipRecording(false);
    const take = await camera.stopRecording();
    if (!take) return;
    if (take.group && (take.capture.durationMs ?? 0) < MIN_CLIP_MS) {
      await camera.deleteTake(take.takeId);
      forgetThumbnail(take.takeId);
      ToastAndroid.show(gt`That clip was too short to keep.`, ToastAndroid.SHORT);
    }
    // The next clip must join this group, so the press waits until the journal says so.
    await refreshTakes();
  };
  // The status event lags a fresh start by up to 200 ms; the engine knows at once.
  const pressShutter = () =>
    void run(() => {
      if (camera.isRecording()) return stopRecording();
      return tapMode || (groupRef.current?.clips.length ?? 0) > 0 ? startClip() : startTake();
    });
  const holdShutter = () => {
    if (camera.isRecording()) {
      pressShutter();
      return;
    }
    if (busyRef.current) return;
    const press = { released: false };
    holdRef.current = press;
    void run(async () => {
      await startClip();
      if (press.released) await stopRecording();
    });
  };
  const releaseShutter = () => {
    const press = holdRef.current;
    if (!press) return;
    holdRef.current = null;
    press.released = true;
    // A start still in flight sees the release and stops the clip itself.
    if (!busyRef.current) void run(stopRecording);
  };
  const deleteClips = (clips: ReadonlyArray<LocalCameraTake>) =>
    run(async () => {
      try {
        for (const clip of clips) {
          await camera.deleteTake(clip.takeId);
          forgetThumbnail(clip.takeId);
        }
      } finally {
        await refreshTakes();
      }
    });
  const undoLastClip = () => {
    const last = groupRef.current?.clips.at(-1);
    if (!last) return;
    Alert.alert(gt`Delete the last clip?`, gt`It will be gone from the phone.`, [
      { text: gt`Cancel`, style: "cancel" },
      { text: gt`Delete`, style: "destructive", onPress: () => void deleteClips([last]) },
    ]);
  };
  const retake = () => {
    const clips = groupRef.current?.clips ?? [];
    if (clips.length === 0) return;
    Alert.alert(gt`Delete these clips and start over?`, gt`They will be gone from the phone.`, [
      { text: gt`Cancel`, style: "cancel" },
      { text: gt`Retake`, style: "destructive", onPress: () => void deleteClips(clips) },
    ]);
  };
  const keep = () =>
    void run(async () => {
      const open = groupRef.current;
      if (!open || open.clips.length === 0) return;
      await camera.keepGroup(
        open.groupId,
        open.clips.map((clip) => clip.takeId),
      );
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setReviewing(false);
      await refreshTakes();
      void uploadPendingTakes();
    });
  const chooseTapMode = (next: boolean) => {
    clipTapMode.save(next);
    setTapMode(next);
  };
  const pinToHomeScreen = async () => {
    // "requested" hands over to the launcher's own confirmation.
    const result = await camera
      .pinToHomeScreen(Linking.createURL("camera"), gt`Camera`)
      .catch((cause: unknown) => (cause instanceof Error ? cause.message : String(cause)));
    if (result === "requested") return;
    if (result === "pinned") {
      ToastAndroid.show(gt`Camera is already on the home screen.`, ToastAndroid.SHORT);
      return;
    }
    // Errors show on the camera's notice, which the sheet would cover.
    setSheet("none");
    setError(
      result === "unsupported" ? gt`This launcher cannot add icons to the home screen.` : result,
    );
  };

  const otherFacing = lenses.find((candidate) => candidate.facing !== lens?.facing);
  const routedKind = status?.audioRoutedKind ?? null;
  const audioMismatch =
    status?.audioRequestedKind != null &&
    routedKind != null &&
    routedKind !== "unknown" &&
    status.audioRequestedKind !== routedKind;
  const micTone = audioMismatch || status?.audioSilenced ? CAMERA_COLORS.record : CAMERA_COLORS.ok;
  const liveMicLabel = micLabel(routedKind, status?.audioRoutedName, gt);
  const zoom = status?.zoom ?? 1;
  const ev = status?.ev ?? 0;
  const clips = group?.clips ?? [];
  const hasClips = clips.length > 0;
  const clipsMs = clips.reduce((sum, clip) => sum + (clip.capture.durationMs ?? 0), 0);
  const liveClip = clipRecording && recording;

  // One notice at a time, the most urgent first; a dismissed error makes room for the next.
  const notice: { readonly tone: "danger" | "warning"; readonly text: string } | null = error
    ? { tone: "danger", text: error }
    : audioMismatch
      ? {
          tone: "danger",
          text: gt`The chosen microphone is not in this take. Recording from: ${{ device: liveMicLabel ?? "" }}`,
        }
      : status && status.thermal >= 3
        ? { tone: "warning", text: gt`The phone is hot. Recording may stop to cool down.` }
        : null;

  const micPill = (
    <CameraPill
      label={gt`Microphone: ${{ device: liveMicLabel ?? "" }}`}
      onPress={() => setSheet("settings")}
    >
      <AppSymbol name="mic" size={16} tintColor={micTone} />
      <AppText className="max-w-40 text-white" numberOfLines={1}>
        {liveMicLabel}
      </AppText>
      <AudioMeter peakDb={status?.peakDb ?? -120} tone={micTone} />
    </CameraPill>
  );

  const badges = (
    <>
      {Math.abs(zoom - 1) > 0.05 ? (
        <OffAutoBadge
          text={formatZoom(zoom)}
          label={gt`Zoom ${{ zoom: formatZoom(zoom) }}. Tap to return to 1×`}
          onPress={() => camera.setControls({ zoom: 1 })}
        />
      ) : null}
      {ev !== 0 && lens ? (
        <OffAutoBadge
          icon="sun.max"
          text={formatEv(ev, lens.evStep)}
          label={gt`Brightness ${{ ev: formatEv(ev, lens.evStep) }}. Tap to return to automatic`}
          onPress={() => camera.setControls({ ev: 0 })}
        />
      ) : null}
    </>
  );

  const shutter = (
    <ShutterButton
      recording={recording}
      disabled={!status?.open}
      busy={busy}
      label={
        recording
          ? gt`Stop recording`
          : tapMode || hasClips
            ? gt`Record a clip`
            : gt`Start recording`
      }
      hint={
        recording || tapMode
          ? undefined
          : hasClips
            ? gt`Tap or hold to add a clip`
            : gt`Hold to record a clip`
      }
      onPress={pressShutter}
      onLongPress={tapMode ? undefined : holdShutter}
      onPressOut={releaseShutter}
    />
  );
  const done =
    hasClips && !recording ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Done. Review the clips`}
        onPress={() => setReviewing(true)}
        disabled={busy}
        hitSlop={6}
        className="h-10 flex-row items-center gap-1.5 rounded-full bg-white px-4 active:opacity-80"
      >
        <AppSymbol name="checkmark" size={16} tintColor="black" />
        <AppText className="font-semibold text-black">{gt`Done`}</AppText>
      </Pressable>
    ) : null;
  const hiddenWhileRecording = {
    style: { opacity: recording ? 0 : 1 },
    pointerEvents: recording ? "none" : "box-none",
    importantForAccessibility: recording ? "no-hide-descendants" : "auto",
    accessibilityElementsHidden: recording,
  } as const;
  const settingsButton = (
    <RoundButton
      icon="gearshape"
      label={gt`Camera settings`}
      size={40}
      onPress={() => setSheet("settings")}
    />
  );
  // While clips are being shot, the gallery's place undoes the last one.
  const gallery = (
    <View {...hiddenWhileRecording}>
      {hasClips ? (
        <RoundButton
          icon="arrow.uturn.backward"
          label={gt`Delete the last clip`}
          disabled={busy}
          size={56}
          onPress={undoLastClip}
        />
      ) : (
        <GalleryButton
          thumbnail={thumbnail}
          label={gt`Takes`}
          onPress={() => navigation.navigate("CameraTakes")}
        />
      )}
    </View>
  );
  const flip = (
    <View {...hiddenWhileRecording}>
      <RoundButton
        icon="arrow.triangle.2.circlepath.camera"
        label={gt`Switch camera`}
        disabled={!otherFacing}
        size={52}
        onPress={() => otherFacing && setLensId(otherFacing.id)}
      />
    </View>
  );

  return (
    <View className="flex-1 bg-black">
      <Preview style={{ flex: 1 }} />

      {hasClips || liveClip ? (
        <View
          pointerEvents="none"
          className="absolute h-1 flex-row gap-0.5"
          style={{
            top: insets.top + 2,
            left: insets.left + 12,
            right: (wide ? 128 : 12) + insets.right,
          }}
        >
          {clips.map((clip) => (
            <View
              key={clip.takeId}
              className="rounded-full bg-white"
              style={{ flex: Math.max(1, clip.capture.durationMs ?? 0) }}
            />
          ))}
          {liveClip ? (
            <View
              className="rounded-full"
              style={{
                flex: Math.max(1, status?.durationMs ?? 0),
                backgroundColor: CAMERA_COLORS.record,
              }}
            />
          ) : null}
        </View>
      ) : null}

      <View
        pointerEvents="box-none"
        className="absolute gap-2"
        style={{
          top: insets.top + 8,
          left: insets.left + 12,
          right: (wide ? 128 : 12) + insets.right,
        }}
      >
        {recording ? (
          <View pointerEvents="box-none" className="flex-row items-center">
            <View pointerEvents="none" className="flex-1" />
            <View
              accessibilityRole="timer"
              className="h-10 flex-row items-center gap-2 rounded-full px-4"
              style={{ backgroundColor: CAMERA_COLORS.record }}
            >
              <View className="h-2.5 w-2.5 rounded-full bg-white" />
              <AppText
                className="text-lg font-semibold text-white"
                style={{ fontVariant: ["tabular-nums"] }}
              >
                {formatTakeDuration((liveClip ? clipsMs : 0) + (status?.durationMs ?? 0))}
              </AppText>
              <AppText className="text-white/85" style={{ fontVariant: ["tabular-nums"] }}>
                {formatBytes(status?.bytesWritten ?? 0)}
              </AppText>
            </View>
            <View pointerEvents="box-none" className="flex-1 items-end">
              {settingsButton}
            </View>
          </View>
        ) : (
          <View pointerEvents="box-none" className="flex-row items-center gap-2">
            <RoundButton
              icon="xmark"
              label={gt`Close camera`}
              size={40}
              onPress={() => navigation.goBack()}
            />
            <View pointerEvents="none" className="flex-1 items-center">
              {hasClips ? (
                <View
                  className="h-8 justify-center rounded-full px-3"
                  style={{ backgroundColor: CAMERA_COLORS.glass }}
                >
                  <AppText className="font-semibold text-white" style={TABULAR}>
                    {gt`Clips: ${{ count: clips.length }} · ${{ duration: formatTakeDuration(clipsMs) }}`}
                  </AppText>
                </View>
              ) : null}
            </View>
            {settingsButton}
          </View>
        )}
        <View pointerEvents="box-none" className="flex-row items-center gap-2">
          {micPill}
          <View pointerEvents="none" className="flex-1" />
          {!recording && activeMode ? (
            <CameraPill
              label={gt`Format ${{ format: formatMode(activeMode) }}`}
              onPress={() => setSheet("settings")}
            >
              <AppText
                className="font-semibold text-white"
                style={{ fontVariant: ["tabular-nums"] }}
              >
                {formatMode(activeMode)}
              </AppText>
            </CameraPill>
          ) : null}
        </View>
        {notice ? (
          <Animated.View entering={NOTICE_ENTERING} exiting={NOTICE_EXITING}>
            <Pressable
              accessibilityRole={error ? "button" : "text"}
              onPress={error ? () => setError(null) : undefined}
              className="flex-row items-start gap-2 rounded-2xl px-3 py-2.5"
              style={{
                backgroundColor:
                  notice.tone === "danger" ? "rgba(180,20,20,0.9)" : "rgba(160,90,0,0.9)",
              }}
            >
              <AppSymbol name="exclamationmark.triangle" size={16} tintColor="white" />
              <AppText className="flex-1 text-white">{notice.text}</AppText>
              {error ? (
                <AppSymbol name="xmark" size={14} tintColor="rgba(255,255,255,0.8)" />
              ) : null}
            </Pressable>
          </Animated.View>
        ) : null}
      </View>

      {wide ? (
        <View
          pointerEvents="box-none"
          className="absolute items-center justify-between py-6"
          style={{ top: insets.top, bottom: insets.bottom, right: insets.right + 20, width: 96 }}
        >
          {flip}
          <View pointerEvents="box-none" className="items-center gap-4">
            {badges}
            {done}
            {shutter}
          </View>
          {gallery}
        </View>
      ) : (
        <View
          pointerEvents="box-none"
          className="absolute left-0 right-0 gap-5"
          style={{ bottom: insets.bottom + 24 }}
        >
          <View pointerEvents="box-none" className="flex-row justify-center gap-2">
            {badges}
            {done}
          </View>
          <View pointerEvents="box-none" className="flex-row items-center justify-between px-10">
            {gallery}
            {shutter}
            {flip}
          </View>
        </View>
      )}

      {sheet === "settings" && lens ? (
        <CameraSettingsSheet
          lens={lens}
          onPinToHomeScreen={() => void pinToHomeScreen()}
          status={status}
          mode={activeMode}
          inputs={inputs}
          audioChoice={audioChoice}
          bottomInset={insets.bottom}
          onMode={setMode}
          onControls={(update) => camera.setControls(update)}
          onAudio={(uid) => {
            setAudioChoice(uid);
            camera.setAudioInput(uid);
          }}
          onRefreshInputs={() => void camera.getAudioInputs().then(setInputs)}
          clipTapMode={tapMode}
          onClipTapMode={chooseTapMode}
          deleteAfterUpload={removeAfterUpload}
          onDeleteAfterUpload={(next) => {
            deleteAfterUpload.save(next);
            setRemoveAfterUpload(next);
          }}
          onClose={() => setSheet("none")}
        />
      ) : null}

      {reviewing && hasClips && !recording ? (
        <CameraClipReview
          clips={clips}
          busy={busy}
          onKeep={keep}
          onRetake={retake}
          onClose={() => setReviewing(false)}
        />
      ) : null}
    </View>
  );
}

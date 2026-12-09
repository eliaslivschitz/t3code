import { useFocusEffect, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import type { LocalCameraTake } from "@t3tools/client-runtime/state/camera-takes";
import { useKeepAwake } from "expo-keep-awake";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { PermissionsAndroid, Pressable, View, useWindowDimensions } from "react-native";
import Animated, { FadeIn, FadeOut, ReduceMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView as AppSymbol } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { useStableCallback } from "../../lib/useStableCallback";
import { useProjects } from "../../state/entities";
import {
  formatBytes,
  formatEv,
  formatMode,
  formatSampleRate,
  formatTakeDuration,
  formatZoom,
  micLabel,
  newTakeId,
  preferredMode,
} from "./cameraFormat";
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
import { CameraSheet, SheetChoice } from "./CameraSheet";
import { INBOX_PROJECT_ID, uploadPendingTakes } from "./cameraUploads";
import {
  CameraPreview,
  nativeCamera,
  type CameraAudioInput,
  type CameraLens,
  type CameraMode,
  type CameraStatus,
} from "./nativeCamera";
import { useTakeThumbnail } from "./takeThumbnails";

type Props = StaticScreenProps<{ projectId?: string } | undefined>;

// The last project and format survive closing the camera, so reopening it is one tap to record.
let lastProjectId: string | undefined;
let lastMode: CameraMode | undefined;
let lastLensId: string | undefined;

const NOTICE_ENTERING = FadeIn.duration(160).reduceMotion(ReduceMotion.System);
const NOTICE_EXITING = FadeOut.duration(120).reduceMotion(ReduceMotion.System);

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

export function CameraScreen({ route }: Props) {
  useKeepAwake();
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  // The Fold's inner screen and landscape get a side rail so the picture keeps the width.
  const wide = window.width >= 600 && window.width > window.height * 0.75;
  const projects = useProjects().filter((project) => !project.isScratch && !project.archivedAt);
  const [projectId, setProjectId] = useState(route.params?.projectId ?? lastProjectId);
  const project = projects.find((candidate) => candidate.id === projectId) ?? projects[0];
  const [lenses, setLenses] = useState<ReadonlyArray<CameraLens>>([]);
  const [lensId, setLensId] = useState<string | undefined>(lastLensId);
  const [mode, setMode] = useState<CameraMode | undefined>(lastMode);
  const [status, setStatus] = useState<CameraStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<"none" | "settings" | "project">("none");
  const [inputs, setInputs] = useState<ReadonlyArray<CameraAudioInput>>([]);
  const [audioChoice, setAudioChoice] = useState("auto");
  const [lastTake, setLastTake] = useState<LocalCameraTake | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const opening = useRef(Promise.resolve());
  const thumbnail = useTakeThumbnail(lastTake?.takeId, lastTake?.state !== "recording");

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
        void uploadPendingTakes();
      }),
    ];
    void (async () => {
      if (!(await requestPermissions())) {
        setError(gt`Allow camera and microphone access to record.`);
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
      if (!camera.isRecording()) void camera.close();
    };
  }, [gt]);

  // Coming back from the gallery may have deleted the take the gallery button shows.
  useFocusEffect(
    useStableCallback(() => {
      void nativeCamera?.listTakes().then(
        (takes) => setLastTake(newest(takes)),
        () => undefined,
      );
    }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reopens the native camera when the chosen lens or format changes
  useEffect(() => {
    const camera = nativeCamera;
    if (!camera || !lens || !activeMode) return;
    lastLensId = lens.id;
    lastMode = activeMode;
    opening.current = opening.current
      .then(() => camera.open(lens.id, activeMode.width, activeMode.height, activeMode.fps))
      .then(() => setError(null))
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)));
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

  const toggleRecording = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const stopTake = async () => {
      const take = await camera.stopRecording();
      if (take) setLastTake(take);
    };
    const startTake = async () => {
      setSheet("none");
      // Recording never waits on a project: without one the take is filed in the Inbox.
      lastProjectId = project?.id;
      await camera.startRecording(
        project?.id ?? INBOX_PROJECT_ID,
        project?.title ?? gt`Inbox`,
        newTakeId(),
        true,
      );
    };
    // The status event lags a fresh start by up to 200 ms; the engine knows at once.
    await (camera.isRecording() ? stopTake() : startTake())
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        busyRef.current = false;
        setBusy(false);
      });
  };

  const otherFacing = lenses.find((candidate) => candidate.facing !== lens?.facing);
  const routedKind = status?.audioRoutedKind ?? null;
  const audioMismatch =
    status?.audioRequestedKind != null &&
    routedKind != null &&
    routedKind !== "unknown" &&
    status.audioRequestedKind !== routedKind;
  const bluetoothVoice = routedKind === "bluetooth" || routedKind === "bluetooth-le";
  const micTone =
    audioMismatch || status?.audioSilenced
      ? CAMERA_COLORS.record
      : bluetoothVoice
        ? CAMERA_COLORS.warn
        : CAMERA_COLORS.ok;
  const liveMicLabel = micLabel(routedKind, status?.audioRoutedName, gt);
  const zoom = status?.zoom ?? 1;
  const ev = status?.ev ?? 0;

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
        : bluetoothVoice && !recording
          ? {
              tone: "warning",
              text: gt`Bluetooth mics record voice quality (${{ rate: formatSampleRate(status?.audioSampleRate) }}). The USB receiver records 48 kHz.`,
            }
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
      disabled={busy || !status?.open}
      label={recording ? gt`Stop recording` : gt`Start recording`}
      onPress={() => void toggleRecording()}
    />
  );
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
  const gallery = (
    <View {...hiddenWhileRecording}>
      <GalleryButton
        thumbnail={thumbnail}
        label={gt`Takes`}
        onPress={() => navigation.navigate("CameraTakes")}
      />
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
                {formatTakeDuration(status?.durationMs ?? 0)}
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
            <CameraPill
              label={gt`Project: ${{ project: project?.title ?? gt`Inbox` }}`}
              onPress={() => setSheet("project")}
            >
              <AppSymbol name="folder" size={15} tintColor="white" />
              <AppText className="max-w-44 text-white" numberOfLines={1}>
                {project?.title ?? gt`Inbox`}
              </AppText>
              <AppSymbol name="chevron.down" size={12} tintColor="rgba(255,255,255,0.7)" />
            </CameraPill>
            <View pointerEvents="none" className="flex-1" />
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
          onClose={() => setSheet("none")}
        />
      ) : null}

      {sheet === "project" ? (
        <CameraSheet
          title={gt`File takes in`}
          closeLabel={gt`Close`}
          bottomInset={insets.bottom}
          onClose={() => setSheet("none")}
        >
          <View className="pt-2">
            {projects.map((candidate) => (
              <SheetChoice
                key={`${candidate.environmentId}:${candidate.id}`}
                label={candidate.title}
                selected={candidate.id === project?.id}
                onPress={() => {
                  setProjectId(candidate.id);
                  lastProjectId = candidate.id;
                  setSheet("none");
                }}
              />
            ))}
          </View>
        </CameraSheet>
      ) : null}
    </View>
  );
}

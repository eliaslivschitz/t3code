import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import type { LocalCameraTake } from "@t3tools/client-runtime/state/camera-takes";
import { useKeepAwake } from "expo-keep-awake";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { PermissionsAndroid, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView as AppSymbol } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { useProjects } from "../../state/entities";
import {
  formatBytes,
  formatMode,
  formatSampleRate,
  formatTakeDuration,
  meterLevel,
  newTakeId,
  preferredMode,
  zoomPresets,
} from "./cameraFormat";
import { INBOX_PROJECT_ID, uploadPendingTakes } from "./cameraUploads";
import {
  CameraPreview,
  nativeCamera,
  type CameraAudioInput,
  type CameraLens,
  type CameraMode,
  type CameraStatus,
  type WhiteBalance,
} from "./nativeCamera";

type Props = StaticScreenProps<{ projectId?: string } | undefined>;

// The last project and format survive closing the camera, so reopening it is one tap to record.
let lastProjectId: string | undefined;
const rememberProject = (id: string | undefined) => {
  lastProjectId = id;
};
// Labels printed on camera bodies; photographers read them untranslated in every language.
const CAMERA_JARGON = {
  AE_LOCK: "AE-L",
  AF_LOCK: "AF-L",
  WB_LOCK: "WB-L",
  ISO_DOWN: "ISO−",
  ISO_UP: "ISO+",
} as const;
let lastMode: CameraMode | undefined;
let lastLensId: string | undefined;

const WHITE_BALANCES: ReadonlyArray<WhiteBalance> = [
  "auto",
  "daylight",
  "cloudy",
  "incandescent",
  "fluorescent",
];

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

export function CameraScreen({ route }: Props) {
  useKeepAwake();
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const projects = useProjects().filter((project) => !project.isScratch && !project.archivedAt);
  const [projectId, setProjectId] = useState(route.params?.projectId ?? lastProjectId);
  const project = projects.find((candidate) => candidate.id === projectId) ?? projects[0];
  const [lenses, setLenses] = useState<ReadonlyArray<CameraLens>>([]);
  const [lensId, setLensId] = useState<string | undefined>(lastLensId);
  const [mode, setMode] = useState<CameraMode | undefined>(lastMode);
  const [status, setStatus] = useState<CameraStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [panel, setPanel] = useState<"none" | "pro" | "audio" | "project">("none");
  const [inputs, setInputs] = useState<ReadonlyArray<CameraAudioInput>>([]);
  const [audioChoice, setAudioChoice] = useState("auto");
  const [lastTake, setLastTake] = useState<LocalCameraTake | null>(null);
  const [busy, setBusy] = useState(false);
  const opening = useRef(Promise.resolve());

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
        setError(gt`Camera and microphone access are needed to record.`);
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
          {gt`This version of the app does not include the camera yet. Install the latest Android build.`}
        </AppText>
      </View>
    );
  }
  const camera = nativeCamera;
  const Preview = CameraPreview;

  const toggleRecording = async () => {
    if (busy) return;
    setBusy(true);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const stopTake = async () => {
      const take = await camera.stopRecording();
      if (take) setLastTake(take);
    };
    const startTake = async () => {
      // Recording never waits on a project: without one the take is filed in the Inbox.
      rememberProject(project?.id);
      await camera.startRecording(
        project?.id ?? INBOX_PROJECT_ID,
        project?.title ?? gt`Inbox`,
        newTakeId(),
        true,
      );
    };
    await (recording ? stopTake() : startTake())
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => setBusy(false));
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
    audioMismatch || status?.audioSilenced ? "#ef4444" : bluetoothVoice ? "#f59e0b" : "#22c55e";
  const micLabel =
    routedKind === "builtin" || routedKind === "unknown" || routedKind === null
      ? gt`Phone mic`
      : status?.audioRoutedName || routedKind;
  const level = meterLevel(status?.peakDb ?? -120);

  return (
    <View className="flex-1 bg-black">
      <Preview style={{ flex: 1 }} />

      <View
        pointerEvents="box-none"
        style={{ position: "absolute", top: insets.top + 8, left: 12, right: 12 }}
        className="flex-row items-center gap-2"
      >
        <Chip onPress={() => (recording ? undefined : navigation.goBack())} disabled={recording}>
          <AppSymbol name="xmark" size={18} tintColor="white" />
        </Chip>
        <Chip
          onPress={() => setPanel(panel === "project" ? "none" : "project")}
          disabled={recording}
        >
          <AppSymbol name="folder" size={16} tintColor="white" />
          <AppText className="max-w-36 text-white" numberOfLines={1}>
            {project?.title ?? gt`Inbox`}
          </AppText>
        </Chip>
        <View className="flex-1" />
        {recording ? (
          <View className="flex-row items-center gap-2 rounded-full bg-red-600 px-3 py-1.5">
            <View className="h-2 w-2 rounded-full bg-white" />
            <AppText className="font-semibold text-white" style={{ fontVariant: ["tabular-nums"] }}>
              {formatTakeDuration(status?.durationMs ?? 0)}
            </AppText>
            <AppText className="text-white/80">{formatBytes(status?.bytesWritten ?? 0)}</AppText>
          </View>
        ) : (
          <Chip
            onPress={() => {
              if (!lens || !activeMode) return;
              const index = lens.modes.indexOf(activeMode);
              setMode(lens.modes[(index + 1) % lens.modes.length]);
            }}
          >
            <AppText className="font-semibold text-white">
              {activeMode ? formatMode(activeMode) : "…"}
            </AppText>
          </Chip>
        )}
      </View>

      <View
        pointerEvents="box-none"
        style={{ position: "absolute", top: insets.top + 56, left: 12, right: 12 }}
        className="flex-row items-center gap-2"
      >
        <Chip onPress={() => setPanel(panel === "audio" ? "none" : "audio")} disabled={recording}>
          <AppSymbol name="mic" size={16} tintColor={micTone} />
          <AppText className="max-w-40 text-white" numberOfLines={1}>
            {micLabel}
          </AppText>
          <AppText className="text-white/70">{formatSampleRate(status?.audioSampleRate)}</AppText>
          <View className="h-1.5 w-12 overflow-hidden rounded-full bg-white/20">
            <View
              style={{
                width: `${Math.round(level * 100)}%`,
                height: "100%",
                backgroundColor: (status?.peakDb ?? -120) > -3 ? "#ef4444" : micTone,
              }}
            />
          </View>
        </Chip>
        {status && status.thermal >= 3 ? (
          <Chip>
            <AppSymbol name="exclamationmark.triangle" size={16} tintColor="#f59e0b" />
            <AppText className="text-white">{gt`Phone is hot`}</AppText>
          </Chip>
        ) : null}
      </View>

      {audioMismatch ? (
        <Banner tone="danger" top={insets.top + 104}>
          {gt`The chosen microphone is not in this take. Recording from: ${{ device: micLabel }}`}
        </Banner>
      ) : bluetoothVoice ? (
        <Banner tone="warning" top={insets.top + 104}>
          {gt`Bluetooth mics record voice quality (${{ rate: formatSampleRate(status?.audioSampleRate) }}). The USB receiver records 48 kHz.`}
        </Banner>
      ) : null}
      {error ? (
        <Banner tone="danger" top={insets.top + 148} onDismiss={() => setError(null)}>
          {error}
        </Banner>
      ) : null}

      {panel === "project" ? (
        <Sheet bottom={insets.bottom + 140} onClose={() => setPanel("none")}>
          {projects.map((candidate) => (
            <SheetRow
              key={`${candidate.environmentId}:${candidate.id}`}
              selected={candidate.id === project?.id}
              onPress={() => {
                setProjectId(candidate.id);
                rememberProject(candidate.id);
                setPanel("none");
              }}
              label={candidate.title}
            />
          ))}
        </Sheet>
      ) : null}

      {panel === "audio" ? (
        <Sheet bottom={insets.bottom + 140} onClose={() => setPanel("none")}>
          <SheetRow
            selected={audioChoice === "auto"}
            label={gt`Automatic (USB receiver, then Bluetooth, then phone)`}
            onPress={() => {
              setAudioChoice("auto");
              camera.setAudioInput("auto");
              setPanel("none");
            }}
          />
          {inputs.map((input) => (
            <SheetRow
              key={input.uid}
              selected={audioChoice === input.uid}
              label={input.kind === "builtin" ? gt`Phone mic` : `${input.name} · ${input.kind}`}
              onPress={() => {
                setAudioChoice(input.uid);
                camera.setAudioInput(input.uid);
                setPanel("none");
              }}
            />
          ))}
          <SheetRow
            label={gt`Refresh devices`}
            onPress={() => void camera.getAudioInputs().then(setInputs)}
          />
        </Sheet>
      ) : null}

      {panel === "pro" && lens && status ? (
        <ProPanel bottom={insets.bottom + 140} lens={lens} status={status} />
      ) : null}

      <View
        pointerEvents="box-none"
        style={{ position: "absolute", bottom: insets.bottom + 120, left: 0, right: 0 }}
        className="flex-row justify-center gap-2"
      >
        {lens
          ? zoomPresets(lens).map((zoom) => {
              const active = Math.abs((status?.zoom ?? 1) - zoom) < 0.05;
              return (
                <Pressable
                  key={zoom}
                  onPress={() => camera.setControls({ zoom })}
                  className={
                    active
                      ? "h-10 w-10 items-center justify-center rounded-full bg-white"
                      : "h-10 w-10 items-center justify-center rounded-full bg-black/50"
                  }
                >
                  <AppText className={active ? "font-semibold text-black" : "text-white"}>
                    {zoom < 1 ? zoom.toFixed(1) : `${zoom}`}
                  </AppText>
                </Pressable>
              );
            })
          : null}
      </View>

      <View
        style={{ position: "absolute", bottom: insets.bottom + 24, left: 0, right: 0 }}
        className="flex-row items-center justify-around px-6"
      >
        <Pressable
          accessibilityLabel={gt`Takes`}
          onPress={() => navigation.navigate("CameraTakes")}
          className="h-14 w-14 items-center justify-center rounded-2xl bg-black/50"
        >
          <AppSymbol name="photo" size={24} tintColor="white" />
          {lastTake ? (
            <AppText className="text-xs text-white/80">
              {formatTakeDuration(lastTake.capture.durationMs ?? 0)}
            </AppText>
          ) : null}
        </Pressable>
        <Pressable
          accessibilityLabel={recording ? gt`Stop recording` : gt`Start recording`}
          onPress={() => void toggleRecording()}
          disabled={busy || !status?.open}
          className="h-20 w-20 items-center justify-center rounded-full border-4 border-white"
        >
          <View
            className={
              recording ? "h-8 w-8 rounded-md bg-red-600" : "h-16 w-16 rounded-full bg-red-600"
            }
            style={{ opacity: status?.open ? 1 : 0.4 }}
          />
        </Pressable>
        <View className="items-center gap-3">
          <Pressable
            accessibilityLabel={gt`Pro controls`}
            onPress={() => setPanel(panel === "pro" ? "none" : "pro")}
            className="h-12 w-12 items-center justify-center rounded-full bg-black/50"
          >
            <AppSymbol
              name="slider.horizontal.3"
              size={22}
              tintColor={panel === "pro" ? "#facc15" : "white"}
            />
          </Pressable>
          <Pressable
            accessibilityLabel={gt`Switch camera`}
            disabled={recording || !otherFacing}
            onPress={() => otherFacing && setLensId(otherFacing.id)}
            className="h-12 w-12 items-center justify-center rounded-full bg-black/50"
            style={{ opacity: recording || !otherFacing ? 0.4 : 1 }}
          >
            <AppSymbol name="arrow.left.arrow.right" size={22} tintColor="white" />
          </Pressable>
        </View>
      </View>
    </View>
  );
}

function Chip({
  children,
  onPress,
  disabled,
}: {
  readonly children: React.ReactNode;
  readonly onPress?: () => void;
  readonly disabled?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || !onPress}
      className="h-10 flex-row items-center gap-1.5 rounded-full bg-black/55 px-3"
      style={{ opacity: disabled ? 0.5 : 1 }}
    >
      {children}
    </Pressable>
  );
}

function Banner({
  children,
  tone,
  top,
  onDismiss,
}: {
  readonly children: React.ReactNode;
  readonly tone: "warning" | "danger";
  readonly top: number;
  readonly onDismiss?: () => void;
}) {
  return (
    <Pressable
      onPress={onDismiss}
      style={{ position: "absolute", top, left: 12, right: 12 }}
      className={
        tone === "danger"
          ? "rounded-xl bg-red-700/90 px-3 py-2"
          : "rounded-xl bg-amber-600/90 px-3 py-2"
      }
    >
      <AppText className="text-white">{children}</AppText>
    </Pressable>
  );
}

function Sheet({
  children,
  bottom,
  onClose,
}: {
  readonly children: React.ReactNode;
  readonly bottom: number;
  readonly onClose: () => void;
}) {
  return (
    <View
      style={{ position: "absolute", bottom, left: 12, right: 12, maxHeight: 360 }}
      className="rounded-2xl bg-black/85"
    >
      <ScrollView contentContainerClassName="py-2">{children}</ScrollView>
      <Pressable
        onPress={onClose}
        className="absolute right-2 top-2 h-8 w-8 items-center justify-center"
      >
        <AppSymbol name="xmark" size={16} tintColor="white" />
      </Pressable>
    </View>
  );
}

function SheetRow({
  label,
  selected,
  onPress,
}: {
  readonly label: string;
  readonly selected?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable onPress={onPress} className="min-h-12 flex-row items-center gap-3 px-4 pr-10">
      <View className="w-5">
        {selected ? <AppSymbol name="checkmark" size={16} tintColor="#facc15" /> : null}
      </View>
      <AppText className="flex-1 text-white" numberOfLines={2}>
        {label}
      </AppText>
    </Pressable>
  );
}

const SHUTTERS = [30, 50, 60, 100, 120, 250, 500, 1000];
const ISOS = [50, 100, 200, 400, 800, 1600, 3200];

function ProPanel({
  lens,
  status,
  bottom,
}: {
  readonly lens: CameraLens;
  readonly status: CameraStatus;
  readonly bottom: number;
}) {
  const gt = useGT();
  const set = nativeCamera!.setControls;
  const fps = status.fps ?? 30;
  const shutters = SHUTTERS.filter((denominator) => denominator >= fps);
  const currentShutter = status.exposureNs ? Math.round(1e9 / status.exposureNs) : null;
  const currentIso = status.iso ?? 100;
  const step = (values: ReadonlyArray<number>, current: number, direction: 1 | -1) => {
    const index = values.findIndex((value) => value >= current);
    const base = index < 0 ? values.length - 1 : index;
    return values[Math.min(values.length - 1, Math.max(0, base + direction))]!;
  };
  return (
    <View
      style={{ position: "absolute", bottom, left: 12, right: 12 }}
      className="gap-3 rounded-2xl bg-black/85 p-4"
    >
      <Row label={gt`Exposure`}>
        <Toggle label="−" onPress={() => set({ ev: Math.max(lens.evMin, status.ev - 1) })} />
        <AppText className="w-14 text-center text-white">
          {(status.ev * lens.evStep).toFixed(1)} EV
        </AppText>
        <Toggle label="+" onPress={() => set({ ev: Math.min(lens.evMax, status.ev + 1) })} />
        <Toggle
          label={CAMERA_JARGON.AE_LOCK}
          active={status.aeLocked}
          onPress={() => set({ aeLocked: !status.aeLocked })}
        />
      </Row>
      {lens.manualSensor ? (
        <Row label={gt`Manual`}>
          <Toggle
            label={status.manual ? gt`On` : gt`Auto`}
            active={status.manual}
            onPress={() =>
              set({
                manual: status.manual
                  ? null
                  : {
                      iso: currentIso,
                      exposureNs: 1e9 / Math.max(fps * 2, currentShutter ?? fps * 2),
                    },
              })
            }
          />
          {status.manual ? (
            <>
              <Toggle
                label={CAMERA_JARGON.ISO_DOWN}
                onPress={() =>
                  set({
                    manual: {
                      iso: step(ISOS, currentIso, -1),
                      exposureNs: status.exposureNs ?? 1e9 / (fps * 2),
                    },
                  })
                }
              />
              <AppText className="w-12 text-center text-white">{currentIso}</AppText>
              <Toggle
                label={CAMERA_JARGON.ISO_UP}
                onPress={() =>
                  set({
                    manual: {
                      iso: step(ISOS, currentIso, 1),
                      exposureNs: status.exposureNs ?? 1e9 / (fps * 2),
                    },
                  })
                }
              />
              <Toggle
                label={currentShutter ? `1/${currentShutter}` : "1/…"}
                onPress={() => {
                  const next =
                    shutters[(shutters.indexOf(currentShutter ?? 0) + 1) % shutters.length] ??
                    fps * 2;
                  set({ manual: { iso: currentIso, exposureNs: 1e9 / next } });
                }}
              />
            </>
          ) : null}
        </Row>
      ) : null}
      {lens.focusable ? (
        <Row label={gt`Focus`}>
          <Toggle
            label={CAMERA_JARGON.AF_LOCK}
            active={status.focusLocked}
            onPress={() => set({ focusLocked: !status.focusLocked })}
          />
          <Toggle label={gt`Auto`} onPress={() => nativeCamera!.resetFocus()} />
        </Row>
      ) : null}
      <Row label={gt`White balance`}>
        <ScrollView horizontal contentContainerClassName="gap-2">
          {WHITE_BALANCES.map((mode) => (
            <Toggle
              key={mode}
              label={whiteBalanceLabel(mode, gt)}
              onPress={() => set({ awb: mode })}
            />
          ))}
          <Toggle
            label={CAMERA_JARGON.WB_LOCK}
            active={status.awbLocked}
            onPress={() => set({ awbLocked: !status.awbLocked })}
          />
        </ScrollView>
      </Row>
      <Row label={gt`Stabilization`}>
        <Toggle
          label={status.stabilization ? gt`On` : gt`Off`}
          active={status.stabilization}
          onPress={() => set({ stabilization: !status.stabilization })}
        />
      </Row>
    </View>
  );
}

function whiteBalanceLabel(mode: WhiteBalance, gt: ReturnType<typeof useGT>): string {
  switch (mode) {
    case "auto":
      return gt({ context: "white balance" })`Auto`;
    case "daylight":
      return gt`Daylight`;
    case "cloudy":
      return gt`Cloudy`;
    case "incandescent":
      return gt`Tungsten`;
    case "fluorescent":
      return gt`Fluorescent`;
  }
}

function Row({ label, children }: { readonly label: string; readonly children: React.ReactNode }) {
  return (
    <View className="flex-row items-center gap-2">
      <AppText className="w-24 text-white/70">{label}</AppText>
      {children}
    </View>
  );
}

function Toggle({
  label,
  active,
  onPress,
}: {
  readonly label: string;
  readonly active?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      className={
        active
          ? "h-9 min-w-9 items-center justify-center rounded-lg bg-yellow-400 px-2"
          : "h-9 min-w-9 items-center justify-center rounded-lg bg-white/15 px-2"
      }
    >
      <AppText className={active ? "font-semibold text-black" : "text-white"}>{label}</AppText>
    </Pressable>
  );
}

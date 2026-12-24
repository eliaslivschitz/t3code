import { useFocusEffect, useNavigation } from "@react-navigation/native";
import {
  choiceWithoutModel,
  compilePipelines,
  engineForChoice,
  liveModels,
  maskModelFor,
  requiredModel,
  type CameraAiChoice,
  type CameraAiEngine,
  type CameraAiLiveMode,
} from "@t3tools/client-runtime/camera/pipelines";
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
import { beginForegroundHandoff } from "../../lib/foreground-handoff";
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
import { CameraAiLabSheet, type CameraAiTab } from "./CameraAiLabSheet";
import { CameraAiShotView } from "./CameraAiShotView";
import { CameraAiStatus } from "./CameraAiStatus";
import { CameraErrorBoundary } from "./CameraErrorBoundary";
import {
  captureCameraError,
  loadCameraErrors,
  markCameraOpen,
  setCameraErrorContext,
} from "./cameraErrorCapture";
import { cameraErrorsToSend, type CameraErrorSource } from "./cameraErrorCaptureLogic";
import { useCameraErrors } from "./CameraErrorLog";
import { CameraPipelineCanvasSheet } from "./CameraPipelineCanvasSheet";
import { notifyCameraModelsChanged } from "./cameraModels";
import { cameraPipelines } from "./cameraPipelines";
import {
  enqueueCamera,
  holdCamera,
  lastLens,
  rememberLens,
  runVisionModels,
  problemOfEffect,
} from "./cameraSession";
import { cameraAiSettings } from "./cameraAiSettings";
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
import { useCameraDock } from "./CameraSheet";
import { autoDownload, clipTapMode, deleteAfterUpload } from "./cameraToggles";
import { CAMERA_LIBRARY_TITLE, INBOX_PROJECT_ID, uploadPendingTakes } from "./cameraUploads";
import {
  CameraPreview,
  nativeCamera,
  type CameraAiLiveSettings,
  type CameraAiLiveState,
  type CameraAiModelInfo,
  type CameraAiModelProgress,
  type CameraAiObservation,
  type CameraAiState,
  type CameraAudioInput,
  type CameraLens,
  type CameraMode,
  type CameraStatus,
} from "./nativeCamera";
import { useStoredValue } from "./storedValue";
import { forgetThumbnail, useTakeThumbnail } from "./takeThumbnails";
import { AI_ZOOM, useCameraAiShot } from "./useCameraAiShot";

// The last format survives closing the camera, so reopening it is one tap to record.
let lastMode: CameraMode | undefined;
// A take goes on when the screen closes, and so do the pipelines it runs with.
let lastPipelineIds: ReadonlyArray<string> = [];

const AI_OFF: CameraAiChoice = { effect: "none", countFaces: false, liveMode: "off" };
type VisionStats = Pick<CameraAiState, "visionModels" | "luma" | "faces">;

const NOTICE_ENTERING = FadeIn.duration(160).reduceMotion(ReduceMotion.System);
const NOTICE_EXITING = FadeOut.duration(120).reduceMotion(ReduceMotion.System);
const TABULAR = { fontVariant: ["tabular-nums"] } as const;
// A hold this short is an accidental press; its clip has next to no frames.
const MIN_CLIP_MS = 250;

function withoutModel(all: Record<string, CameraAiModelProgress>, modelId: string) {
  return Object.fromEntries(Object.entries(all).filter(([id]) => id !== modelId));
}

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
  const navigation = useNavigation();
  return (
    <CameraErrorBoundary onExit={() => navigation.goBack()}>
      <CameraScreenInner />
    </CameraErrorBoundary>
  );
}

function CameraScreenInner() {
  useKeepAwake();
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  // The Fold's inner screen and landscape get a side rail so the picture keeps the width.
  const wide = window.width >= 600 && window.width > window.height * 0.75;
  const [lenses, setLenses] = useState<ReadonlyArray<CameraLens>>([]);
  const [lensId, setLensId] = useState<string | undefined>(lastLens);
  const [mode, setMode] = useState<CameraMode | undefined>(lastMode);
  const [status, setStatus] = useState<CameraStatus | null>(null);
  // A take outlives this screen, and the first status comes a moment after it opens again.
  const [recordingAtOpen] = useState(() => nativeCamera?.isRecording() ?? false);
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<"none" | "settings" | "ai" | "canvas">("none");
  const dock = useCameraDock(wide);
  const [labTab, setLabTab] = useState<CameraAiTab>("filters");
  const cameraErrors = useCameraErrors();
  // The AI settings, choice and pipelines are the user's; `engine` below is what they add up to.
  const [aiReady, setAiReady] = useState(false);
  const aiSettings = useStoredValue(cameraAiSettings);
  const [aiChoice, setAiChoice] = useState(AI_OFF);
  const pipelines = useStoredValue(cameraPipelines);
  const [startedPipelineIds, setStartedPipelineIds] = useState<ReadonlyArray<string>>(() =>
    nativeCamera?.isRecording() ? lastPipelineIds : [],
  );
  // One that runs can be deleted from outside this screen.
  const activePipelineIds = startedPipelineIds.filter((id) =>
    pipelines.some((pipeline) => pipeline.id === id),
  );
  const [aiModels, setAiModels] = useState<ReadonlyArray<CameraAiModelInfo>>([]);
  // Models that did not start; stopping and starting a pipeline that uses one tries it again.
  const [failedModels, setFailedModels] = useState<ReadonlyArray<string>>([]);
  // The last effect that came as code, once the phone has tried it.
  const [triedEffect, setTriedEffect] = useState<{
    readonly code: string;
    readonly problem: string | null;
  } | null>(null);
  const [aiProgress, setAiProgress] = useState<Record<string, CameraAiModelProgress>>({});
  const downloadsRef = useRef(new Set<string>());
  const [dark, setDark] = useState(false);
  const [vision, setVision] = useState<VisionStats>({
    visionModels: [],
    luma: 0.5,
    faces: 0,
  });
  // Each request is its own object, so of two for the same models only the later one counts.
  const visionRequestRef = useRef<{ readonly key: string } | null>(null);
  const pushedLiveRef = useRef<{ key: string; settings: CameraAiLiveSettings } | null>(null);
  const [aiLiveState, setAiLiveState] = useState<CameraAiLiveState | null>(null);
  const liveFailedRef = useRef(false);
  const [aiNote, setAiNote] = useState<CameraAiObservation | null>(null);
  const [bubbleHidden, setBubbleHidden] = useState(false);
  const bubbleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const askTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopAsking = useStableCallback(() => {
    if (askTimerRef.current) clearInterval(askTimerRef.current);
    askTimerRef.current = null;
  });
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
  const tapMode = useStoredValue(clipTapMode);
  const removeAfterUpload = useStoredValue(deleteAfterUpload);
  const downloadEdits = useStoredValue(autoDownload);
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
  const recording = status?.recording ?? recordingAtOpen;

  const isModelMissing = (modelId: string) =>
    aiModels.some((model) => model.id === modelId && !model.ready);
  const plan =
    activePipelineIds.length > 0
      ? compilePipelines(
          pipelines,
          activePipelineIds,
          aiSettings,
          (modelId) =>
            isModelMissing(modelId) ? "no-model" : failedModels.includes(modelId) ? "failed" : null,
          triedEffect?.problem ? triedEffect.code : null,
        )
      : null;
  const filterOwner = plan?.running.find(({ type }) => type === "shader_effect")?.pipelineId;
  const brokenFilter = plan?.skipped.find(
    ({ type, reason }) => type === "shader_effect" && reason === "failed",
  );
  const chosen: CameraAiEngine = plan ?? engineForChoice(aiChoice, aiSettings, isModelMissing);
  // The camera turns Night on by itself in the dark; following it here lets the user turn it off.
  const autoNight = dark && chosen.effect === "none" && chosen.settings.autoNight;
  const engine: CameraAiEngine = autoNight ? { ...chosen, effect: "night" } : chosen;
  const visionWanted = JSON.stringify([engine.visionModels, engine.maskModelId]);
  const visionNames =
    engine.visionModels.map(({ id, backend }) => `${id}@${backend}`).join("+") || null;

  const reportError = useStableCallback((source: CameraErrorSource, cause: unknown) => {
    captureCameraError(source, cause);
    setError(cause instanceof Error ? cause.message : String(cause));
  });
  const shots = useCameraAiShot({
    settings: engine.settings,
    caption: aiNote?.text ?? null,
    recording,
    onError: (cause) => reportError("ai", cause),
  });
  const dropModels = useStableCallback((modelIds: ReadonlyArray<string>) => {
    if (plan) setFailedModels((failed) => [...failed, ...modelIds]);
    else
      setAiChoice((choice) =>
        modelIds.reduce((left, id) => choiceWithoutModel(left, id, aiSettings), choice),
      );
  });
  const errorContext = useStableCallback(() => ({
    recording,
    lens: lens?.id ?? null,
    format: activeMode ? formatMode(activeMode) : null,
    pipelines: activePipelineIds.join("+") || null,
    effect: engine.effect,
    visionModel: visionNames,
    visionRuns:
      vision.visionModels.map(({ id, backend }) => `${id}@${backend ?? "off"}`).join("+") || null,
    liveMode: engine.liveMode,
    fastVlmBackend: engine.settings.fastVlmBackend,
    gemmaBackend: engine.settings.gemmaBackend,
    thermal: status?.thermal ?? null,
    droppedFrames: status?.droppedFrames ?? null,
    microphone: status?.audioRoutedKind ?? null,
  }));
  const onLiveState = useStableCallback((state: CameraAiLiveState) => {
    setAiLiveState(state);
    const failedBefore = liveFailedRef.current;
    liveFailedRef.current = state.state === "error";
    if (state.state !== "ready" && state.state !== "loading") stopAsking();
    // The engine repeats its last state when the settings change or the memory is cleared.
    if (state.state !== "error" || failedBefore || !state.detail.trim()) return;
    reportError("ai-live", state.detail);
    // It turns itself off when a model does not load.
    if (state.mode === "off") dropModels(liveModels(engine.liveMode, engine.settings));
  });
  const onObservation = useStableCallback((observation: CameraAiObservation) => {
    const { source } = observation;
    if (source !== "fastvlm" && source !== "gemma4") {
      void nativeCamera?.getAiState().then(setVision, () => undefined);
      if (observation.lowLight && chosen.effect === "none" && chosen.settings.autoNight) {
        setDark(true);
      }
      return;
    }
    if (plan && !plan.bubbleSources.includes(observation.source)) return;
    setAiNote(observation);
    setBubbleHidden(false);
    if (bubbleTimerRef.current) clearTimeout(bubbleTimerRef.current);
    bubbleTimerRef.current = null;
    const holdSec = engine.settings.bubbleHoldSec;
    if (!observation.streaming && holdSec > 0) {
      bubbleTimerRef.current = setTimeout(() => setBubbleHidden(true), holdSec * 1000);
    }
  });
  const loadVisionModels = useStableCallback((key: string) => {
    const { visionModels } = engine;
    const request = { key };
    visionRequestRef.current = request;
    const wanted = Object.fromEntries(visionModels.map(({ id, backend }) => [id, backend]));
    // One that is let go and comes back later starts from nothing.
    setVision((current) => ({
      ...current,
      visionModels: current.visionModels.filter(({ id }) => id in wanted),
      faces: "face" in wanted ? current.faces : 0,
    }));
    if (!nativeCamera) return;
    void runVisionModels(nativeCamera, engine).then(
      ({ state, failed }) => {
        if (visionRequestRef.current !== request) return;
        setVision(state);
        for (const { id, backend } of visionModels) {
          const model = state.visionModels.find((item) => item.id === id);
          const problem = failed.get(id);
          if (problem !== undefined) {
            dropModels([id]);
            reportError("ai", new Error(problem));
          } else if (backend === "npu" && model?.backend && model.backend !== "npu") {
            // It works, and the panels say where. The GPU does not take every model; the NPU should.
            captureCameraError(
              "ai",
              new Error(`${id} runs on ${model.backend}, not npu: ${model.problem ?? ""}`),
            );
          }
        }
      },
      (cause: unknown) => {
        if (visionRequestRef.current !== request) return;
        dropModels(visionModels.map(({ id }) => id));
        reportError("ai", cause);
      },
    );
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the native camera session and its event stream for this screen's lifetime
  useEffect(() => {
    const camera = nativeCamera;
    if (!camera) return;
    let cancelled = false;
    // Before anything is read: the studio puts the picture back as it was.
    const giveBack = holdCamera();
    const subscriptions = [
      camera.addListener("onCameraStatus", setStatus),
      camera.addListener("onCameraError", (event) => {
        reportError("engine", event.message);
      }),
      camera.addListener("onTakeFinished", (take) => {
        setLastTake(take);
        setClipRecording(false);
        // The engine also ends clips on its own, when storage fills or the camera is lost.
        if (take.group) void refreshTakes();
        void uploadPendingTakes();
      }),
      camera.addListener("onAiModelProgress", (progress) => {
        setAiProgress((all) =>
          progress.phase === "done"
            ? withoutModel(all, progress.modelId)
            : { ...all, [progress.modelId]: progress },
        );
      }),
      camera.addListener("onAiLiveState", onLiveState),
      camera.addListener("onAiObservation", onObservation),
    ];
    setCameraErrorContext(errorContext);
    void loadCameraErrors();
    void Promise.all([
      cameraAiSettings.load(),
      cameraPipelines.load(),
      camera.getAiModels().catch((): CameraAiModelInfo[] => []),
      // The camera this screen replaced may still be closing.
      enqueueCamera(() => camera.getAiState()).catch(() => null),
    ]).then(([, , models, state]) => {
      if (cancelled) return;
      setAiModels(models);
      if (state) {
        liveFailedRef.current = state.liveState === "error";
        setVision(state);
        // What the pipelines ran is theirs, not something chosen by hand.
        if (lastPipelineIds.length === 0) {
          const isOn = (modelId: string) =>
            state.visionModels.some(({ id, wanted }) => id === modelId && wanted !== null);
          const mask = maskModelFor(state.effect, cameraAiSettings.snapshot());
          setAiChoice({
            // A filter outlives closing the camera; a cutout does not, its model was let go.
            effect: state.effect === "own" || (mask && !isOn(mask)) ? "none" : state.effect,
            countFaces: isOn("face"),
            liveMode: state.liveMode,
          });
        }
      }
      if (!camera.isRecording()) lastPipelineIds = [];
      setAiReady(true);
    });
    void clipTapMode.load();
    void deleteAfterUpload.load();
    void autoDownload.load();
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
    })().catch((cause: unknown) => {
      reportError("open", cause);
    });
    return () => {
      cancelled = true;
      // The camera lets its models go on close; a load that ends after that has not failed.
      visionRequestRef.current = null;
      setCameraErrorContext(null);
      if (bubbleTimerRef.current) clearTimeout(bubbleTimerRef.current);
      stopAsking();
      for (const subscription of subscriptions) subscription.remove();
      if (!camera.isRecording()) void enqueueCamera(() => camera.close());
      giveBack();
    };
  }, [
    errorContext,
    onLiveState,
    onObservation,
    permissionDenied,
    refreshTakes,
    reportError,
    stopAsking,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- notes on disk what runs while the camera is on screen, before the engine starts it
  useEffect(() => {
    if (!nativeCamera) return;
    // Android may end an app in the background; that is not a crash.
    const mark = (state: string | null | undefined) =>
      markCameraOpen(
        state === "active"
          ? {
              ...errorContext(),
              recording,
              effect: engine.effect,
              visionModel: visionNames,
              liveMode: engine.liveMode,
            }
          : null,
      );
    mark(AppState.currentState);
    const subscription = AppState.addEventListener("change", mark);
    return () => {
      subscription.remove();
      markCameraOpen(null);
    };
  }, [engine.effect, engine.liveMode, errorContext, recording, visionNames]);

  const { sidecarEnabled } = engine.settings;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the native engine whether to write notes next to the take
  useEffect(() => {
    // The engine writes them when the take ends, so turning them off takes effect after it.
    if (aiReady && (sidecarEnabled || !recording)) {
      nativeCamera?.setAiSidecarEnabled(sidecarEnabled);
    }
  }, [aiReady, recording, sidecarEnabled]);

  const { nightDenoise, maskFeather, blurRadius, invertMask, visionIntervalMs } = engine.settings;
  const nativeAutoNight = engine.settings.autoNight;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- gives the native picture the effect settings that apply now
  useEffect(() => {
    if (!aiReady) return;
    nativeCamera?.setAiEffectOptions({
      nightDenoise,
      maskFeather,
      blurRadius,
      invertMask,
      autoNight: nativeAutoNight,
      visionIntervalMs,
    });
  }, [
    aiReady,
    blurRadius,
    invertMask,
    maskFeather,
    nativeAutoNight,
    nightDenoise,
    visionIntervalMs,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- gives the native live models the settings that apply now
  useEffect(() => {
    if (!nativeCamera || !aiReady) return;
    const pushed = pushedLiveRef.current?.settings;
    const { settings } = engine;
    const runs = (model: CameraAiLiveMode) =>
      engine.liveMode === model || engine.liveMode === "combo";
    const live: CameraAiLiveSettings = {
      outputMode: settings.outputMode,
      language: settings.language,
      customPrompt: settings.customPrompt,
      maxOutputTokens: settings.maxOutputTokens,
      scoutIntervalMs: settings.scoutIntervalMs,
      keepMemory: settings.keepMemory,
      // Another processor loads a model again, even one that is about to stop.
      fastVlmBackend: runs("fastvlm")
        ? settings.fastVlmBackend
        : (pushed?.fastVlmBackend ?? settings.fastVlmBackend),
      gemmaBackend: runs("gemma4")
        ? settings.gemmaBackend
        : (pushed?.gemmaBackend ?? settings.gemmaBackend),
    };
    const key = JSON.stringify(live);
    if (pushedLiveRef.current?.key === key) return;
    pushedLiveRef.current = { key, settings: live };
    nativeCamera.setAiLiveSettings(live);
  }, [aiReady, engine]);

  const { effect, effectCode } = engine;
  const { strength } = engine.settings;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- draws the chosen effect on the native picture
  useEffect(() => {
    if (!nativeCamera || !aiReady) return;
    if (effectCode === null) {
      nativeCamera.setAiEffect(effect, strength, null);
      return;
    }
    let current = true;
    // The picture stays as it is meanwhile. With a problem, the plan goes on without the effect.
    void problemOfEffect(nativeCamera, effectCode).then((problem) => {
      if (!current) return;
      if (problem === null) nativeCamera?.setAiEffect(effect, strength, effectCode);
      setTriedEffect({ code: effectCode, problem });
    });
    return () => {
      current = false;
    };
  }, [aiReady, effect, effectCode, strength]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads and unloads the native vision models
  useEffect(() => {
    if (aiReady) loadVisionModels(visionWanted);
  }, [aiReady, loadVisionModels, visionWanted]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts and stops the native live models
  useEffect(() => {
    if (aiReady) nativeCamera?.setAiLiveMode(engine.liveMode);
  }, [aiReady, engine.liveMode]);

  const aiming = sheet === "ai" && labTab === "enhance" && !shots.shot;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- frames on the native picture what the AI zoom would take
  useEffect(() => {
    if (!aiming) return;
    nativeCamera?.setAiZoomFrame(AI_ZOOM);
    return () => nativeCamera?.setAiZoomFrame(0);
  }, [aiming]);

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
    rememberLens(lens.id);
    lastMode = activeMode;
    const open = () =>
      enqueueCamera(() =>
        camera.open(lens.id, activeMode.width, activeMode.height, activeMode.fps),
      );
    const showError = (cause: unknown) => reportError("open", cause);
    void open()
      .then(() => setError(null))
      .catch(showError);
    // A return keeps the notice: it may say a take was cut while the app was away.
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void open().catch(showError);
    });
    return () => subscription.remove();
  }, [lens, activeMode, reportError]);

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

  const run = async (task: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    await task()
      .catch((cause: unknown) => reportError("record", cause))
      .finally(() => {
        busyRef.current = false;
        setBusy(false);
      });
  };
  // A take is a video in the phone library. It is not filed under a project.
  const startRecording = async (groupId: string | null, clipIndex: number | null) => {
    // A take starts with the live picture in view.
    if (shots.shot) shots.close();
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    // Notes only gather from a take's start, so a pipeline started during it needs them gathering.
    camera.setAiSidecarEnabled(true);
    await camera
      .startRecording(INBOX_PROJECT_ID, CAMERA_LIBRARY_TITLE, newTakeId(), true, groupId, clipIndex)
      .finally(() => camera.setAiSidecarEnabled(sidecarEnabled));
  };
  const startTake = () => startRecording(null, null);
  const startClip = async () => {
    const open = groupRef.current;
    await startRecording(open?.groupId ?? newGroupId(), nextClipIndex(open?.clips ?? []));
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
    run(() =>
      (async () => {
        for (const clip of clips) {
          await camera.deleteTake(clip.takeId);
          forgetThumbnail(clip.takeId);
        }
      })().finally(() => refreshTakes()),
    );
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
        : brokenFilter && triedEffect?.problem
          ? {
              tone: "warning",
              text: gt`${{ name: pipelines.find(({ id }) => id === brokenFilter.pipelineId)?.name ?? "" }} cannot run: ${{ problem: triedEffect.problem }}`,
            }
          : null;

  const runPipelines = (ids: ReadonlyArray<string>) => {
    lastPipelineIds = ids;
    setStartedPipelineIds(ids);
    setDark(false);
  };
  /** A choice that the phone could not store jumps back on the screen, which needs a word. */
  const keepChoice = (saving: Promise<boolean>) =>
    void saving.then((kept) => {
      if (!kept)
        ToastAndroid.show(gt`The phone could not save this. Try again.`, ToastAndroid.SHORT);
    });
  const chooseAi = (patch: Partial<CameraAiChoice>) => {
    setAiChoice({ ...(plan ? AI_OFF : aiChoice), ...patch });
    // Also when all that ran were deleted elsewhere: a take that goes on would remember those.
    if (startedPipelineIds.length > 0) {
      runPipelines([]);
      setFailedModels([]);
    } else if (patch.effect) setDark(false);
    // Off while the dark room has Night on: without this it would come straight back.
    if (autoNight && patch.effect === "none")
      keepChoice(cameraAiSettings.save({ autoNight: false }));
  };
  const togglePipeline = (id: string) => {
    setAiChoice(AI_OFF);
    const own = pipelines.find((pipeline) => pipeline.id === id)?.nodes.map(requiredModel) ?? [];
    setFailedModels((failed) => failed.filter((modelId) => !own.includes(modelId)));
    if (brokenFilter?.pipelineId === id) setTriedEffect(null);
    const others = activePipelineIds.filter((active) => active !== id);
    if (activePipelineIds.includes(id)) {
      runPipelines(others);
      return;
    }
    // The one that is chosen now takes the place of those that it cannot run beside.
    const inTheWay = compilePipelines(pipelines, [id, ...others], aiSettings).skipped.flatMap(
      ({ pipelineId, holderId }) => (holderId === id ? [pipelineId] : []),
    );
    runPipelines([...others.filter((other) => !inTheWay.includes(other)), id]);
  };
  const downloadAiModel = (modelId: string) => {
    // Until the first progress arrives, a second tap would fail and look like a failed download.
    if (downloadsRef.current.has(modelId)) return;
    downloadsRef.current.add(modelId);
    void camera
      .downloadAiModel(modelId)
      .finally(() => downloadsRef.current.delete(modelId))
      .finally(beginForegroundHandoff())
      .then((models) => {
        setAiModels(models);
        notifyCameraModelsChanged();
        ToastAndroid.show(gt`Model ready on device.`, ToastAndroid.SHORT);
      })
      .catch((cause: unknown) => {
        setAiProgress((all) => withoutModel(all, modelId));
        setAiChoice((choice) => choiceWithoutModel(choice, modelId, aiSettings));
        reportError("model-download", cause);
      });
  };
  const deleteAiModel = (modelId: string) => {
    void camera
      .deleteAiModel(modelId)
      .then((models) => {
        setAiModels(models);
        notifyCameraModelsChanged();
        setAiChoice((choice) => choiceWithoutModel(choice, modelId, aiSettings));
      })
      .catch((cause: unknown) => reportError("ai", cause));
  };
  const openSheet = (next: "settings" | "ai" | "canvas") => {
    if (sheet === "none") dock.setExpanded(false);
    setSheet(next);
    if (next === "settings") return;
    if (next === "ai") shots.refreshPainter();
    void camera
      .getAiModels()
      .then(setAiModels)
      .catch(() => undefined);
  };
  const closeSheet = () => setSheet("none");
  const docked = sheet === "settings" ? lens !== undefined : sheet !== "none";
  const dockedBelow = docked && dock.side === "bottom";
  const dockedLeft = docked ? dock.left : 0;
  const aiActive = engine.effect !== "none" || engine.liveMode !== "off";
  const canAsk = engine.liveMode !== "off";
  const ask = (audioSeconds: number) => {
    // The answer shows on the picture, which a tall panel would leave no room for.
    dock.setExpanded(false);
    liveFailedRef.current = false;
    stopAsking();
    camera.askAiLive(null, audioSeconds);
    // Native drops a question while FastVLM looks at a frame; an answer that starts ends the asking.
    let left = 10;
    askTimerRef.current = setInterval(() => {
      camera.askAiLive(null, audioSeconds);
      left -= 1;
      if (left === 0) stopAsking();
    }, 400);
  };
  const listening = aiLiveState?.state === "listening";
  // Only Gemma hears, and native ignores the sound during a take, which owns the microphone.
  const canHear =
    liveModels(engine.liveMode, engine.settings).includes("gemma4") &&
    !recording &&
    (plan?.voice ?? true);
  const toggleVoice = () => {
    if (listening) camera.stopAiLiveListening();
    else ask(engine.settings.voiceSeconds);
  };
  const aiPill = (
    <CameraPill
      label={plan ? gt`AI. Pipelines running: ${{ count: activePipelineIds.length }}` : gt`AI Lab`}
      onPress={() => openSheet(plan ? "canvas" : "ai")}
    >
      <AppSymbol
        name={plan ? "point.3.connected.trianglepath.dotted" : "wand.and.stars"}
        size={15}
        tintColor={aiActive || plan ? "#7CE8FF" : "white"}
      />
      <AppText className="font-semibold text-white" numberOfLines={1}>
        {plan ? gt`AI ${{ count: activePipelineIds.length }}` : gt`AI`}
      </AppText>
      {cameraErrorsToSend(cameraErrors.records).length > 0 ? (
        <View className="h-2 w-2 rounded-full" style={{ backgroundColor: CAMERA_COLORS.record }} />
      ) : null}
    </CameraPill>
  );
  const bubble =
    aiNote !== null &&
    !bubbleHidden &&
    (plan?.bubbleSources.includes(aiNote.source) ?? true) &&
    !(dockedBelow && dock.expanded) &&
    engine.liveMode !== "off" &&
    engine.settings.outputMode !== "tts"
      ? aiNote
      : null;

  const micPill = (
    <CameraPill
      label={gt`Microphone: ${{ device: liveMicLabel ?? "" }}`}
      onPress={() => openSheet("settings")}
    >
      <AppSymbol name="mic" size={16} tintColor={micTone} />
      <AppText className="max-w-40 text-white" numberOfLines={1}>
        {liveMicLabel}
      </AppText>
      <AudioMeter peakDb={status?.peakDb ?? -120} tone={micTone} />
    </CameraPill>
  );

  const zoomed = Math.abs(zoom - 1) > 0.05;
  const badges = (
    <>
      {zoomed ? (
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
      size={dockedBelow ? 40 : undefined}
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
        onPress={() => {
          closeSheet();
          setReviewing(true);
        }}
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
      onPress={() => openSheet("settings")}
    />
  );
  // A panel below the picture takes the shutter's place, so the shutter moves up beside the timer.
  const topAction = dockedBelow ? shutter : settingsButton;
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

  const rail = 128 + insets.right;
  const aboveShutter = dockedBelow
    ? dock.bottom + 12
    : wide
      ? Math.max(insets.bottom, docked ? dock.keyboard : 0) + 20
      : insets.bottom + (zoomed || ev !== 0 || done ? 182 : 122);
  // Beside a panel the picture is narrow, so the buttons get their own strip.
  const picture = {
    left: dockedLeft,
    right: dockedLeft > 0 ? rail : 0,
    bottom: docked ? dock.bottom : 0,
  };

  return (
    <View className="flex-1 bg-black">
      <Preview
        style={{
          flex: 1,
          marginLeft: picture.left,
          marginRight: picture.right,
          marginBottom: picture.bottom,
        }}
      />
      {shots.shot ? (
        <CameraAiShotView
          shots={shots}
          picture={picture}
          buttons={{
            left: Math.max(insets.left, dockedLeft),
            right: wide ? rail : insets.right,
            bottom: aboveShutter,
          }}
        />
      ) : null}

      {hasClips || liveClip ? (
        <View
          pointerEvents="none"
          className="absolute h-1 flex-row gap-0.5"
          style={{
            top: insets.top + 2,
            left: Math.max(insets.left, dockedLeft) + 12,
            right: wide ? rail : insets.right + 12,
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
          left: Math.max(insets.left, dockedLeft) + 12,
          right: wide ? rail : insets.right + 12,
        }}
      >
        {/* One row for both states: a shutter held to record must stay mounted to see the release. */}
        <View pointerEvents="box-none" className="flex-row items-center gap-2">
          <View pointerEvents="box-none" className="flex-1 items-start">
            {recording ? null : (
              <RoundButton
                icon="xmark"
                label={gt`Close camera`}
                size={40}
                onPress={() => navigation.goBack()}
              />
            )}
          </View>
          {recording ? (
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
          ) : hasClips ? (
            <View
              pointerEvents="none"
              className="h-8 justify-center rounded-full px-3"
              style={{ backgroundColor: CAMERA_COLORS.glass }}
            >
              <AppText className="font-semibold text-white" style={TABULAR}>
                {gt`Clips: ${{ count: clips.length }} · ${{ duration: formatTakeDuration(clipsMs) }}`}
              </AppText>
            </View>
          ) : null}
          <View pointerEvents="box-none" className="flex-1 items-end">
            {topAction}
          </View>
        </View>
        {docked ? null : (
          <View pointerEvents="box-none" className="flex-row items-center gap-2">
            {micPill}
            {aiPill}
            <View pointerEvents="none" className="flex-1" />
            {!recording && activeMode ? (
              <CameraPill
                label={gt`Format ${{ format: formatMode(activeMode) }}`}
                onPress={() => openSheet("settings")}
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
        )}
        {shots.shot?.still || shots.shot?.result ? null : (
          <CameraAiStatus
            engine={engine}
            own={
              engine.effect === "own"
                ? {
                    name: pipelines.find(({ id }) => id === filterOwner)?.name ?? "",
                    ready: triedEffect?.code === engine.effectCode,
                  }
                : null
            }
            vision={vision}
            liveState={aiLiveState}
            models={aiModels}
            downloads={aiProgress}
            details={aiSettings.showDebugStats}
          />
        )}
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
          style={{
            top: insets.top,
            bottom: Math.max(insets.bottom, docked ? dock.keyboard : 0),
            right: insets.right + 20,
            width: 96,
          }}
        >
          {flip}
          <View pointerEvents="box-none" className="items-center gap-4">
            {badges}
            {done}
            {shutter}
          </View>
          {gallery}
        </View>
      ) : dockedBelow ? null : (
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

      {!shots.shot && (bubble || (canAsk && !docked)) ? (
        <View
          pointerEvents="box-none"
          className="absolute items-center gap-2 px-5"
          style={{
            bottom: aboveShutter,
            left: Math.max(insets.left, dockedLeft),
            right: wide ? rail : insets.right,
          }}
        >
          {bubble ? (
            <View
              className="w-full max-w-[460px] gap-2 rounded-2xl px-3.5 py-2.5"
              style={{ backgroundColor: "rgba(12,14,18,0.82)" }}
            >
              <View className="flex-row items-center gap-2">
                <View
                  className="h-2 w-2 rounded-full"
                  style={{
                    backgroundColor:
                      bubble.streaming || aiLiveState?.state === "thinking"
                        ? "#7CE8FF"
                        : aiLiveState?.state === "listening"
                          ? "#FF6B6B"
                          : "#5CE08C",
                  }}
                />
                <AppText className="flex-1 text-[10px] font-semibold uppercase text-white/60">
                  {`${bubble.source}${bubble.backend ? ` · ${bubble.backend}` : ""}`}
                </AppText>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`Dismiss AI bubble`}
                  hitSlop={8}
                  onPress={() => setBubbleHidden(true)}
                >
                  <AppSymbol name="xmark" size={12} tintColor="rgba(255,255,255,0.7)" />
                </Pressable>
              </View>
              <AppText className="text-sm text-white" numberOfLines={docked ? 2 : 5}>
                {bubble.text}
              </AppText>
            </View>
          ) : null}
          {docked ? null : (
            <View className="flex-row gap-2">
              <CameraPill label={gt`Describe view`} onPress={() => ask(0)}>
                <AppSymbol name="eye" size={15} tintColor="white" />
                <AppText className="font-semibold text-white">{gt`Describe`}</AppText>
              </CameraPill>
              {canHear ? (
                <CameraPill
                  label={listening ? gt`Stop listening` : gt`Ask by voice`}
                  onPress={toggleVoice}
                >
                  <AppSymbol name="mic" size={15} tintColor="white" />
                  <AppText className="font-semibold text-white">
                    {listening ? gt`Stop` : gt`Ask`}
                  </AppText>
                </CameraPill>
              ) : null}
            </View>
          )}
        </View>
      ) : null}

      {sheet === "settings" && lens ? (
        <CameraErrorBoundary dock={dock} onExit={closeSheet}>
          <CameraSettingsSheet
            lens={lens}
            onPinToHomeScreen={() => void pinToHomeScreen()}
            status={status}
            mode={activeMode}
            inputs={inputs}
            audioChoice={audioChoice}
            dock={dock}
            onMode={setMode}
            onControls={(update) => camera.setControls(update)}
            onAudio={(uid) => {
              setAudioChoice(uid);
              camera.setAudioInput(uid);
            }}
            onRefreshInputs={() => void camera.getAudioInputs().then(setInputs)}
            clipTapMode={tapMode}
            onClipTapMode={(next) => keepChoice(clipTapMode.save(next))}
            deleteAfterUpload={removeAfterUpload}
            onDeleteAfterUpload={(next) => keepChoice(deleteAfterUpload.save(next))}
            autoDownload={downloadEdits}
            onAutoDownload={(next) => keepChoice(autoDownload.save(next))}
            onClose={closeSheet}
          />
        </CameraErrorBoundary>
      ) : null}

      {sheet === "ai" ? (
        <CameraErrorBoundary dock={dock} onExit={closeSheet}>
          <CameraAiLabSheet
            tab={labTab}
            onTab={setLabTab}
            engine={engine}
            choice={aiChoice}
            pipelineNames={pipelines
              .filter((pipeline) => activePipelineIds.includes(pipeline.id))
              .map((pipeline) => pipeline.name)}
            visionModels={vision.visionModels}
            luma={vision.luma}
            settings={aiSettings}
            models={aiModels}
            progress={aiProgress}
            liveState={aiLiveState}
            onVoice={canHear ? toggleVoice : null}
            shots={shots}
            dock={dock}
            onUpdateSettings={(patch) => keepChoice(cameraAiSettings.save(patch))}
            onChoose={chooseAi}
            onStopPipelines={() => chooseAi({})}
            onResetConversation={() => camera.resetAiLiveConversation()}
            onDownloadModel={downloadAiModel}
            onDeleteModel={deleteAiModel}
            onDescribe={() => ask(0)}
            onOpenCanvas={() => openSheet("canvas")}
            onClose={closeSheet}
          />
        </CameraErrorBoundary>
      ) : null}

      {sheet === "canvas" ? (
        <CameraErrorBoundary dock={dock} onExit={closeSheet}>
          <CameraPipelineCanvasSheet
            pipelines={pipelines}
            activeIds={activePipelineIds}
            plan={plan}
            settings={aiSettings}
            models={aiModels}
            progress={aiProgress}
            isModelMissing={isModelMissing}
            effectProblem={triedEffect?.problem ?? null}
            visionModels={vision.visionModels}
            dock={dock}
            onSave={(pipeline) => keepChoice(cameraPipelines.save(pipeline))}
            onDelete={(id) => keepChoice(cameraPipelines.remove(id))}
            onToggle={togglePipeline}
            canAsk={canAsk}
            listening={listening}
            onDescribe={() => ask(0)}
            onVoice={canHear ? toggleVoice : null}
            onDownloadModel={downloadAiModel}
            onOpenLab={() => openSheet("ai")}
            onClose={closeSheet}
          />
        </CameraErrorBoundary>
      ) : null}

      {reviewing && hasClips && !recording ? (
        <CameraErrorBoundary onExit={() => setReviewing(false)}>
          <CameraClipReview
            clips={clips}
            busy={busy}
            onKeep={keep}
            onRetake={retake}
            onClose={() => setReviewing(false)}
          />
        </CameraErrorBoundary>
      ) : null}
    </View>
  );
}

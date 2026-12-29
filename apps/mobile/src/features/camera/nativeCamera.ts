import type {
  CameraAiEffect,
  CameraAiLiveMode,
  CameraAiOutputMode,
} from "@t3tools/client-runtime/camera/pipelines";
import type { LocalCameraTake } from "@t3tools/client-runtime/state/camera-takes";
import { requireNativeView, requireOptionalNativeModule, type EventSubscription } from "expo";
import type { ComponentType } from "react";
import type { ViewProps } from "react-native";

export interface CameraMode {
  readonly width: number;
  readonly height: number;
  readonly fps: number;
}

export interface CameraLens {
  readonly id: string;
  readonly facing: "back" | "front" | "external";
  readonly label: string;
  readonly sensorOrientation: number;
  readonly modes: ReadonlyArray<CameraMode>;
  readonly zoomMin: number;
  readonly zoomMax: number;
  readonly isoMin: number;
  readonly isoMax: number;
  readonly exposureMinNs: number;
  readonly exposureMaxNs: number;
  readonly evMin: number;
  readonly evMax: number;
  readonly evStep: number;
  readonly manualSensor: boolean;
  readonly previewStabilization: boolean;
  readonly videoStabilization: boolean;
  readonly opticalStabilization: boolean;
  readonly focusable: boolean;
  readonly physicalIds: ReadonlyArray<string>;
}

export type AudioInputKind = "builtin" | "usb" | "bluetooth" | "bluetooth-le" | "wired" | "other";

export interface CameraAudioInput {
  readonly uid: string;
  readonly kind: AudioInputKind;
  readonly name: string;
  readonly sampleRates: ReadonlyArray<number>;
  readonly channelCounts: ReadonlyArray<number>;
}

export interface CameraStatus {
  readonly open: boolean;
  readonly recording: boolean;
  readonly durationMs: number;
  readonly bytesWritten: number;
  readonly droppedFrames: number;
  readonly peakDb: number;
  readonly audioRoutedKind: AudioInputKind | "unknown" | null;
  readonly audioRoutedName: string | null;
  readonly audioRequestedKind: AudioInputKind | null;
  readonly audioSampleRate: number | null;
  readonly audioChannels: number | null;
  readonly audioSilenced: boolean;
  readonly iso: number | null;
  readonly exposureNs: number | null;
  readonly focusDistance: number | null;
  readonly zoom: number;
  readonly ev: number;
  readonly aeLocked: boolean;
  readonly focusLocked: boolean;
  readonly awbLocked: boolean;
  readonly manual: boolean;
  readonly stabilization: boolean;
  readonly mirrorFront: boolean;
  readonly thermal: number;
  readonly freeBytes: number;
  readonly fps: number | null;
  readonly width: number | null;
  readonly height: number | null;
}

export type WhiteBalance = "auto" | "daylight" | "cloudy" | "incandescent" | "fluorescent";

export interface CameraControlUpdate {
  readonly zoom?: number;
  readonly ev?: number;
  readonly aeLocked?: boolean;
  readonly focusLocked?: boolean;
  readonly awb?: WhiteBalance;
  readonly awbLocked?: boolean;
  readonly stabilization?: boolean;
  readonly mirrorFront?: boolean;
  readonly manual?: { readonly iso: number; readonly exposureNs: number } | null;
}

export interface UploadProgress {
  readonly takeId: string;
  readonly sentBytes: number;
  readonly totalBytes: number;
}

export interface UploadState {
  readonly receivedBytes: number;
  readonly complete: boolean;
  readonly path?: string;
  readonly sha256?: string;
  readonly error?: string;
  /** The computer no longer knows the token, or hashed different bytes: mint a new one. */
  readonly remint?: boolean;
}

export interface CameraAiEffectOptions {
  readonly nightDenoise: number;
  readonly maskFeather: number;
  readonly blurRadius: number;
  readonly invertMask: boolean;
  readonly autoNight: boolean;
  readonly visionIntervalMs: number;
}

export interface CameraAiLiveSettings {
  readonly outputMode: CameraAiOutputMode;
  readonly language: "auto" | "he" | "en";
  readonly customPrompt: string;
  readonly maxOutputTokens: number;
  readonly scoutIntervalMs: number;
  readonly keepMemory: boolean;
  readonly fastVlmBackend: "npu" | "gpu" | "cpu";
  readonly gemmaBackend: "gpu" | "cpu";
}

export interface CameraAiModelInfo {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly kind: "vision_tflite" | "live_vlm" | "sidecar_cactus" | "audio_qnn";
  readonly backend: string;
  readonly sizeMb: number;
  readonly description: string;
  readonly ready: boolean;
  readonly downloading: boolean;
  readonly runnableNow: boolean;
  readonly localBytes: number;
}

export interface CameraAiModelProgress {
  readonly modelId: string;
  readonly bytesDone: number;
  readonly bytesTotal: number;
  readonly phase: string;
}

export interface CameraAiLiveState {
  readonly mode: CameraAiLiveMode;
  readonly state: "idle" | "loading" | "ready" | "listening" | "thinking" | "error";
  readonly detail: string;
  readonly sceneContext: string;
  readonly outputMode?: CameraAiOutputMode;
  readonly speakReplies: boolean;
  readonly language?: string;
  readonly keepMemory?: boolean;
}

export interface CameraAiObservation {
  readonly source: string;
  readonly backend: string;
  readonly text: string;
  readonly streaming?: boolean;
  readonly latencyMs?: number;
  readonly faces?: number;
  readonly timestampMs: number;
}

/** Backends are lower case here, and upper case in the labels of an observation. */
export interface CameraAiVisionModel {
  readonly id: string;
  /** The processor it was started for; null when it did not start on any. */
  readonly wanted: "npu" | "gpu" | "cpu" | null;
  /** Where it really runs; null until it does. */
  readonly backend: "npu" | "gpu" | "cpu" | null;
  /** Why it did not start, or not on the processor that was asked for. */
  readonly problem: string | null;
  readonly latencyMs: number;
}

export interface CameraAiState {
  readonly effect: CameraAiEffect;
  readonly strength: number;
  readonly nightDenoise?: number;
  readonly maskFeather?: number;
  readonly blurRadius?: number;
  readonly invertMask?: boolean;
  readonly visionIntervalMs?: number;
  readonly visionModels: ReadonlyArray<CameraAiVisionModel>;
  readonly faces: number;
  readonly liveMode: CameraAiLiveMode;
  readonly liveState: string;
  readonly outputMode?: CameraAiOutputMode;
  readonly speakReplies: boolean;
  readonly language?: string;
  readonly keepMemory?: boolean;
  readonly sidecarEnabled: boolean;
  readonly latestText: string;
}

interface CameraAiStill {
  readonly uri: string;
  readonly width: number;
  readonly height: number;
}

interface T3CameraModule {
  /** True only on the Galaxy Z Fold 8 (Android 16); everywhere else the camera is hidden. */
  readonly supported?: boolean;
  getCapabilities(): Promise<CameraLens[]>;
  getAudioInputs(): Promise<CameraAudioInput[]>;
  open(lensId: string, width: number, height: number, fps: number): Promise<void>;
  close(): Promise<void>;
  /**
   * Opens the camera for `liveFrames` alone, without the microphone, and answers the size of the
   * upright picture. An app from before this has neither of the two.
   */
  openLive?(
    lensId: string,
    width: number,
    height: number,
    fps: number,
  ): Promise<{ width: number; height: number }>;
  /** The next picture of each view as a JPEG in base64; null when none came within two seconds. */
  liveFrames?(
    views: ReadonlyArray<{ readonly effect: boolean; readonly width: number }>,
  ): Promise<ReadonlyArray<string> | null>;
  isRecording(): boolean;
  setControls(update: CameraControlUpdate): void;
  resetFocus(): void;
  setAudioInput(uid: string): void;
  /** A `groupId` records a clip of that take group at `clipIndex`; null records a single take. */
  startRecording(
    projectId: string,
    projectTitle: string,
    takeId: string,
    hevc: boolean,
    groupId: string | null,
    clipIndex: number | null,
  ): Promise<LocalCameraTake>;
  stopRecording(): Promise<LocalCameraTake | null>;
  listTakes(): Promise<LocalCameraTake[]>;
  /** Copies a video shared from another app into the library; the same `takeId` imports once. */
  importTake(sourceUri: string, takeId: string, originalName: string): Promise<LocalCameraTake>;
  deleteTake(takeId: string): Promise<void>;
  /** Commits a group's clips in this order; only then do they upload. */
  keepGroup(groupId: string, clipIds: ReadonlyArray<string>): Promise<void>;
  /** A cached poster frame as a file URI; null while the take is still recording. */
  takeThumbnail(takeId: string): Promise<string | null>;
  hashTake(takeId: string): Promise<string>;
  /** Hashes a shared-storage file in place without copying it into app storage. */
  hashFilePath?(localPath: string): Promise<{ sha256: string; sizeBytes: number; mtimeMs: number }>;
  /** Streams a shared-storage file directly over tus 1.0 without copying it into app storage. */
  uploadFilePath?(
    takeId: string,
    localPath: string,
    tusUrl: string,
    sizeBytes: number,
  ): Promise<UploadState & { status?: number; unsettled?: boolean }>;
  /** Reads Android battery percentage and charging state directly. */
  getBatteryState?(): Promise<{ batteryPct: number; charging: boolean; plugged: boolean }>;
  /** tus to `tusUrl`; a computer from before tus gets the chunked PUT at `putUrl`. */
  uploadTake(
    takeId: string,
    tusUrl: string,
    putUrl: string,
    sizeBytes: number,
  ): Promise<UploadState>;
  /** Deletes the video but keeps the card, only when the computer's proof matches; true once gone. */
  removeTakeVideo(takeId: string): Promise<boolean>;
  /** Opens Android's share sheet for an edited take already in Download/T3 Camera. */
  shareEditedTake(phonePath: string): void;
  /** Asks the launcher to pin a home screen icon that opens `url` (this app's `camera` link). */
  pinToHomeScreen(url: string, label: string): Promise<"requested" | "pinned" | "unsupported">;
  getAiModels(): Promise<CameraAiModelInfo[]>;
  getAiState(): Promise<CameraAiState>;
  downloadAiModel(modelId: string): Promise<CameraAiModelInfo[]>;
  deleteAiModel(modelId: string): Promise<CameraAiModelInfo[]>;
  /** `code` is that of the effect `own`, which `checkAiEffect` had nothing against. */
  setAiEffect(effect: CameraAiEffect, strength: number, code: string | null): CameraAiState;
  /** Tries the code of an effect. Answers why this phone cannot run it, or null when it can. */
  checkAiEffect(code: string): Promise<string | null>;
  setAiEffectOptions(options: CameraAiEffectOptions): CameraAiState;
  /** Makes exactly these models run, by id, and resolves once each has started or failed. */
  setAiVisionModels(
    models: Readonly<Record<string, "npu" | "gpu" | "cpu">>,
    maskModelId: string | null,
  ): Promise<CameraAiState>;
  setAiLiveMode(mode: CameraAiLiveMode): void;
  setAiLiveSettings(options: CameraAiLiveSettings): CameraAiState;
  stopAiLiveListening(): void;
  setAiSidecarEnabled(enabled: boolean): void;
  askAiLive(prompt: string | null, audioSeconds: number): void;
  /** Frames on the viewfinder what `captureAiStill` takes with this zoom; 0 for no frame. */
  setAiZoomFrame(zoom: number): void;
  /** The picture as it is now, effect included; a `zoom` above 1 takes only the middle of it. */
  captureAiStill(zoom: number): Promise<CameraAiStill>;
  /** Redraws a still four times larger, and tells how far it is through `onAiStillProgress`. */
  upscaleAiStill(
    uri: string,
    processor: "npu" | "gpu" | "cpu",
  ): Promise<CameraAiStill & { backend: "npu" | "gpu" | "cpu" | null; tookMs: number }>;
  stopAiUpscale(): void;
  getTakeAiSidecar(takeId: string): Promise<string | null>;
  addListener(event: "onCameraStatus", listener: (status: CameraStatus) => void): EventSubscription;
  addListener(
    event: "onCameraError",
    listener: (error: { message: string; recording: boolean }) => void,
  ): EventSubscription;
  addListener(
    event: "onTakeFinished",
    listener: (take: LocalCameraTake) => void,
  ): EventSubscription;
  addListener(
    event: "onUploadProgress",
    listener: (progress: UploadProgress) => void,
  ): EventSubscription;
  addListener(
    event: "onAiModelProgress",
    listener: (progress: CameraAiModelProgress) => void,
  ): EventSubscription;
  addListener(
    event: "onAiLiveState",
    listener: (state: CameraAiLiveState) => void,
  ): EventSubscription;
  addListener(
    event: "onAiObservation",
    listener: (observation: CameraAiObservation) => void,
  ): EventSubscription;
  addListener(
    event: "onAiStillProgress",
    listener: (progress: { readonly done: number; readonly total: number }) => void,
  ): EventSubscription;
}

/** Absent on iOS and Lite; present but unsupported on any phone other than the Fold 8. */
const loadedCamera = requireOptionalNativeModule<T3CameraModule>("T3Camera");
export const nativeCamera = loadedCamera?.supported === true ? loadedCamera : null;

export const CameraPreview: ComponentType<ViewProps> | null = nativeCamera
  ? requireNativeView("T3Camera")
  : null;

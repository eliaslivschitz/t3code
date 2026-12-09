import type { LocalCameraTake } from "@t3tools/client-runtime/state/camera-takes";
import { requireNativeView, requireOptionalNativeModule, type EventSubscription } from "expo";
import type { ComponentType } from "react";
import type { NativeSyntheticEvent, ViewProps } from "react-native";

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
  readonly error?: string;
}

interface T3CameraModule {
  /** False below Android 10, where the module loads but cannot record. Missing on Plus 45. */
  readonly supported?: boolean;
  getCapabilities(): Promise<CameraLens[]>;
  getAudioInputs(): Promise<CameraAudioInput[]>;
  open(lensId: string, width: number, height: number, fps: number): Promise<void>;
  close(): Promise<void>;
  isRecording(): boolean;
  setControls(update: CameraControlUpdate): void;
  resetFocus(): void;
  setAudioInput(uid: string): void;
  startRecording(
    projectId: string,
    projectTitle: string,
    takeId: string,
    hevc: boolean,
  ): Promise<LocalCameraTake>;
  stopRecording(): Promise<LocalCameraTake | null>;
  listTakes(): Promise<LocalCameraTake[]>;
  deleteTake(takeId: string): Promise<void>;
  hashTake(takeId: string): Promise<string>;
  uploadTake(takeId: string, url: string, offset: number): Promise<UploadState>;
  cancelUpload(): void;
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
}

/** Absent on iOS, on Lite, and on Android builds older than the camera; JS updates can outrun the APK. */
const loadedCamera = requireOptionalNativeModule<T3CameraModule>("T3Camera");
// Plus 45 predates `supported` and records fine, so only an explicit false hides the camera.
export const nativeCamera = loadedCamera?.supported === false ? null : loadedCamera;

export type CameraPreviewProps = ViewProps & {
  readonly onFocusTap?: (event: NativeSyntheticEvent<{ x: number; y: number }>) => void;
  readonly onZoom?: (event: NativeSyntheticEvent<{ zoom: number }>) => void;
};

export const CameraPreview: ComponentType<CameraPreviewProps> | null = nativeCamera
  ? requireNativeView("T3Camera")
  : null;

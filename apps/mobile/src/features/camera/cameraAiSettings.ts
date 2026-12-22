import * as SecureStore from "expo-secure-store";

import type { CameraAiOutputMode } from "./nativeCamera";

export interface CameraAiSettings {
  readonly strength: number;
  readonly nightDenoise: number;
  readonly autoNight: boolean;
  readonly depthModelId: "depth_v2" | "depth_v3";
  readonly maskFeather: number;
  readonly blurRadius: number;
  readonly invertMask: boolean;
  readonly visionIntervalMs: number;
  readonly visionBackend: "npu" | "gpu" | "cpu";
  readonly outputMode: CameraAiOutputMode;
  readonly bubbleHoldSec: number;
  readonly voiceSeconds: number;
  readonly scoutIntervalMs: number;
  readonly language: "auto" | "he" | "en";
  readonly customPrompt: string;
  readonly maxOutputTokens: number;
  readonly keepMemory: boolean;
  readonly fastVlmBackend: "npu" | "gpu" | "cpu";
  readonly gemmaBackend: "gpu" | "cpu";
  readonly sdSteps: number;
  readonly sdCustomPrompt: string;
  readonly sdNegativePrompt: string;
  readonly sdPromptSource: "live" | "custom";
  readonly sidecarEnabled: boolean;
  readonly showDebugStats: boolean;
}

export const DEFAULT_CAMERA_AI_SETTINGS: CameraAiSettings = {
  strength: 0.8,
  nightDenoise: 0.5,
  autoNight: false,
  depthModelId: "depth_v2",
  maskFeather: 0.5,
  blurRadius: 0.65,
  invertMask: false,
  visionIntervalMs: 100,
  visionBackend: "npu",
  outputMode: "bubble",
  bubbleHoldSec: 8,
  voiceSeconds: 4,
  scoutIntervalMs: 3500,
  language: "auto",
  customPrompt: "",
  maxOutputTokens: 160,
  keepMemory: false,
  fastVlmBackend: "npu",
  gemmaBackend: "gpu",
  sdSteps: 12,
  sdCustomPrompt: "",
  sdNegativePrompt: "",
  sdPromptSource: "live",
  sidecarEnabled: true,
  showDebugStats: false,
};

const STORAGE_KEY = "t3code.camera.ai-settings.v1";

export async function loadCameraAiSettings(): Promise<CameraAiSettings> {
  try {
    const raw = await SecureStore.getItemAsync(STORAGE_KEY);
    if (!raw) return DEFAULT_CAMERA_AI_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<CameraAiSettings>;
    return {
      ...DEFAULT_CAMERA_AI_SETTINGS,
      ...parsed,
    };
  } catch {
    return DEFAULT_CAMERA_AI_SETTINGS;
  }
}

export function saveCameraAiSettings(next: CameraAiSettings): void {
  void SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(next)).catch(() => undefined);
}

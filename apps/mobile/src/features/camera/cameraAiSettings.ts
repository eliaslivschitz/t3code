import type { CameraAiSettings } from "@t3tools/client-runtime/camera/pipelines";

import { storedValue } from "./storedValue";

const DEFAULT_CAMERA_AI_SETTINGS: CameraAiSettings = {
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

const store = storedValue<CameraAiSettings>({
  key: "t3code.camera.ai-settings.v1",
  fallback: DEFAULT_CAMERA_AI_SETTINGS,
  read: (saved) => ({
    ...DEFAULT_CAMERA_AI_SETTINGS,
    ...(JSON.parse(saved) as Partial<CameraAiSettings>),
  }),
  write: JSON.stringify,
});

/** The AI Lab settings: what runs without a pipeline, and what a pipeline leaves unset. */
export const cameraAiSettings = {
  ...store,
  save: (patch: Partial<CameraAiSettings>) => store.update((all) => ({ ...all, ...patch })),
};

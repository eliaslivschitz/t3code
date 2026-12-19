import { requireOptionalNativeModule, type EventSubscription } from "expo";

export interface T3ImageGenModule {
  readonly supported?: boolean;
  status(): Promise<{
    supported: boolean;
    modelsReady: boolean;
    socModel: string;
    htpArch: number;
    missingFiles: string[];
  }>;
  installModels(): Promise<void>;
  generate(
    prompt: string,
    negativePrompt: string,
    steps: number,
    seed: number,
  ): Promise<{
    uri: string;
    width: number;
    height: number;
    wallMs: number;
  }>;
  addListener(
    event: "onInstallProgress",
    listener: (p: { bytesDone: number; bytesTotal: number; phase: string }) => void,
  ): EventSubscription;
  addListener(
    event: "onGenerateProgress",
    listener: (p: { step: number; totalSteps: number }) => void,
  ): EventSubscription;
}

/** Absent on iOS and Lite; present but unsupported on any phone other than the Fold 8. */
const loadedImageGen = requireOptionalNativeModule<T3ImageGenModule>("T3ImageGen");
export const nativeImageGen = loadedImageGen?.supported === true ? loadedImageGen : null;

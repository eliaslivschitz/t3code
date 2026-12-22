import * as SecureStore from "expo-secure-store";

import {
  BUILT_IN_PIPELINES,
  pipelinesToSave,
  restorePipelines,
  type CameraAiPipeline,
} from "./cameraPipelinesLogic";

const STORAGE_KEY = "t3code.camera.pipelines.v1";

/** Which pipelines run is not saved: a model that crashes the app must not start again by itself. */
export async function loadPipelines(): Promise<ReadonlyArray<CameraAiPipeline>> {
  try {
    const raw = await SecureStore.getItemAsync(STORAGE_KEY);
    return raw ? restorePipelines(JSON.parse(raw)) : BUILT_IN_PIPELINES;
  } catch {
    return BUILT_IN_PIPELINES;
  }
}

export function savePipelines(pipelines: ReadonlyArray<CameraAiPipeline>): void {
  void SecureStore.setItemAsync(STORAGE_KEY, JSON.stringify(pipelinesToSave(pipelines))).catch(
    () => undefined,
  );
}

import {
  BUILT_IN_PIPELINES,
  pipelinesToSave,
  restorePipelines,
  type CameraAiPipeline,
} from "@t3tools/client-runtime/camera/pipelines";

import { storedValue } from "./storedValue";

/** Which pipelines run is not saved: a model that crashes the app must not start again by itself. */
export const cameraPipelines = storedValue<ReadonlyArray<CameraAiPipeline>>({
  key: "t3code.camera.pipelines.v1",
  fallback: BUILT_IN_PIPELINES,
  read: (saved) => restorePipelines(JSON.parse(saved)),
  write: (pipelines) => JSON.stringify(pipelinesToSave(pipelines)),
});

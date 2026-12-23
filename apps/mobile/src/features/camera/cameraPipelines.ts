import {
  BUILT_IN_PIPELINES,
  pipelinesToSave,
  restorePipelines,
  type CameraAiPipeline,
} from "@t3tools/client-runtime/camera/pipelines";

import { storedValue } from "./storedValue";

/** Which pipelines run is not saved: a model that crashes the app must not start again by itself. */
const store = storedValue<ReadonlyArray<CameraAiPipeline>>({
  key: "t3code.camera.pipelines.v1",
  fallback: BUILT_IN_PIPELINES,
  read: (saved) => restorePipelines(JSON.parse(saved)),
  write: (pipelines) => JSON.stringify(pipelinesToSave(pipelines)),
});

export const cameraPipelines = {
  ...store,
  /** Replaces the pipeline with this id, or adds it. The others stay as they are now. */
  save: (pipeline: CameraAiPipeline) =>
    store.update((all) =>
      all.some((item) => item.id === pipeline.id)
        ? all.map((item) => (item.id === pipeline.id ? pipeline : item))
        : [...all, pipeline],
    ),
  remove: (id: string) => store.update((all) => all.filter((item) => item.id !== id)),
};

import type { CameraAiSettings, PipelinePlan } from "@t3tools/client-runtime/camera/pipelines";

import type { CameraAiEffectOptions, nativeCamera } from "./nativeCamera";

type Camera = NonNullable<typeof nativeCamera>;

let cameraQueue: Promise<unknown> = Promise.resolve();
/** Opens and closes run in call order across screens; a late close must not land on a fresh open. */
export const enqueueCamera = <T>(task: () => Promise<T>): Promise<T> => {
  const next = cameraQueue.then(task);
  cameraQueue = next.catch(() => undefined);
  return next;
};

let lastLensId: string | undefined;
export const lastLens = () => lastLensId;
export const rememberLens = (lensId: string) => {
  lastLensId = lensId;
};

let screens = 0;
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of listeners) listener();
};
/** The camera screen takes the camera from the studio. Returns how to give it back. */
export function holdCamera(): () => void {
  screens += 1;
  tell();
  return () => {
    screens -= 1;
    tell();
  };
}
export const isCameraHeld = () => screens > 0;
export function onCameraHeld(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** How the picture's effect looks. Night in the dark is off: only a pipeline changes the picture. */
export const effectOptions = (settings: CameraAiSettings): CameraAiEffectOptions => ({
  nightDenoise: settings.nightDenoise,
  maskFeather: settings.maskFeather,
  blurRadius: settings.blurRadius,
  invertMask: settings.invertMask,
  visionIntervalMs: settings.visionIntervalMs,
  autoNight: false,
});

/** Why this phone cannot run the code of an effect, or null when it can. May take seconds. */
export const problemOfEffect = (camera: Camera, code: string): Promise<string | null> =>
  camera
    .checkAiEffect(code)
    .catch((cause: unknown) => (cause instanceof Error ? cause.message : String(cause)));

/** Makes exactly these vision models run. Answers what runs now, and which did not start. */
export async function runVisionModels(
  camera: Camera,
  { visionModels, maskModelId }: Pick<PipelinePlan, "visionModels" | "maskModelId">,
) {
  const state = await camera.setAiVisionModels(
    Object.fromEntries(visionModels.map(({ id, backend }) => [id, backend])),
    maskModelId,
  );
  const failed = new Map(
    visionModels.flatMap(({ id, backend }) => {
      const model = state.visionModels.find((item) => item.id === id);
      // Not there: its file was deleted while it was starting.
      return model && model.wanted !== backend
        ? [[id, `The ${id} model did not start: ${model.problem ?? ""}`] as const]
        : [];
    }),
  );
  return { state, failed };
}

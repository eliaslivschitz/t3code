import {
  compilePipelines,
  pipelinesFromOutside,
  type CameraAiPipeline,
} from "@t3tools/client-runtime/camera/pipelines";
import type {
  StudioLiveCamera,
  StudioLiveFrame,
  StudioLiveView,
} from "@t3tools/client-runtime/studio/protocol";
import { StudioError } from "@t3tools/client-runtime/studio/host";
import type { Json } from "@t3tools/client-runtime/studio/protocol";
import { PermissionsAndroid } from "react-native";

import { cameraAiSettings } from "./cameraAiSettings";
import { preferredMode } from "./cameraFormat";
import {
  enqueueCamera,
  isCameraHeld,
  lastLens,
  onCameraHeld,
  runVisionModels,
  problemOfEffect,
} from "./cameraSession";
import { nativeCamera, type CameraAiState } from "./nativeCamera";

/** Previews are small, and a 4K picture costs heat that nobody sees. */
const LIVE_MODE = { width: 1920, height: 1080, fps: 30 };

type Show = (live: StudioLiveCamera) => void;
/** The one who sees the camera now. A newer one takes it over without closing it. */
let current: Show | undefined;
/** The picture as the camera screen left it, for as long as the studio has the camera. */
let before: Pick<CameraAiState, "effect" | "strength"> | undefined;

// Android's question hides the app, which stops this and starts it again: asking twice never ends.
let asked = false;
async function isAllowed() {
  const { CAMERA } = PermissionsAndroid.PERMISSIONS;
  if (await PermissionsAndroid.check(CAMERA)) return true;
  if (asked) return false;
  asked = true;
  return (await PermissionsAndroid.request(CAMERA)) === "granted";
}

function pipelineFrom(value: Json): CameraAiPipeline {
  const id = typeof value === "object" && value !== null && "id" in value ? value.id : undefined;
  const pipeline = pipelinesFromOutside([value])?.find((item) => item.id === id);
  if (!pipeline) throw new StudioError("unsupported", "The camera cannot run this pipeline");
  return pipeline;
}

type Module = NonNullable<typeof nativeCamera>;
type Camera = Module & Required<Pick<Module, "openLive" | "liveFrames">>;

async function start(camera: Camera, pipeline: CameraAiPipeline | null, show: Show) {
  const isCurrent = () => current === show;
  show({ state: "starting" });
  if (!(await isAllowed())) {
    if (isCurrent()) show({ state: "denied" });
    return;
  }
  const [models, lenses] = await Promise.all([
    camera.getAiModels(),
    camera.getCapabilities(),
    cameraAiSettings.load(),
  ]);
  const lens = lenses.find(({ id }) => id === lastLens()) ?? lenses[0];
  const mode = lens && preferredMode(lens, LIVE_MODE);
  if (!mode) throw new Error("The phone has no camera for this.");
  // The live language models stay off: a preview shows only the picture.
  const planWithout = (brokenCode: string | null) =>
    compilePipelines(
      pipeline ? [pipeline] : [],
      pipeline ? [pipeline.id] : [],
      cameraAiSettings.snapshot(),
      (modelId) => (models.some(({ id, ready }) => id === modelId && !ready) ? "no-model" : null),
      brokenCode,
    );
  const wanted = planWithout(null);
  // Before the camera is asked for, so nobody waits for the camera meanwhile.
  const effectProblem =
    wanted.effectCode === null ? null : await problemOfEffect(camera, wanted.effectCode);
  const plan = effectProblem === null ? wanted : planWithout(wanted.effectCode);
  const size = await enqueueCamera(async () => {
    if (!isCurrent()) return undefined;
    before ??= await camera.getAiState();
    camera.setAiEffectOptions({ ...plan.settings, autoNight: false });
    camera.setAiEffect(plan.effect, plan.settings.strength, plan.effectCode);
    return camera.openLive(lens.id, mode.width, mode.height, mode.fps);
  });
  if (!size || !isCurrent()) return;
  show({ state: "on", ...size, ...(effectProblem === null ? {} : { text: effectProblem }) });
  const { failed } = await runVisionModels(camera, plan);
  if (!isCurrent()) return;
  const problems = [
    ...(effectProblem === null ? [] : [effectProblem]),
    ...failed.values(),
    ...plan.skipped
      .filter(({ type, reason }) => type === "vision_model" && reason === "no-model")
      .map(({ modelId }) => `The ${modelId} model is not on the phone.`),
  ];
  if (problems.length > 0) show({ state: "on", ...size, text: problems.join(" ") });
}

/** Closes the camera, unless somebody already wants it again. */
const closeWhenFree = (camera: Camera) =>
  enqueueCamera(async () => {
    if (current || !before) return;
    // The camera screen takes the effect it finds for the user's own choice, which code never is.
    camera.setAiEffect(before.effect === "own" ? "none" : before.effect, before.strength, null);
    before = undefined;
    await camera.close();
  });

function follow(camera: Camera, input: Json | null, show: Show): () => void {
  const pipeline = input === null ? null : pipelineFrom(input);
  let started = false;
  const letGo = () => {
    if (current !== show) return;
    current = undefined;
    void closeWhenFree(camera).catch(() => undefined);
  };
  const fail = (cause: unknown) => {
    if (current !== show) return;
    letGo();
    show({ state: "failed", text: cause instanceof Error ? cause.message : String(cause) });
  };
  const look = () => {
    if (isCameraHeld() || camera.isRecording()) {
      started = false;
      letGo();
      show({ state: "busy" });
    } else if (!started) {
      started = true;
      current = show;
      void start(camera, pipeline, show).catch(fail);
    }
  };
  const stops = [
    onCameraHeld(look),
    ...[
      camera.addListener("onTakeFinished", look),
      camera.addListener("onCameraError", ({ message }) => fail(message)),
    ].map((subscription) => () => subscription.remove()),
  ];
  look();
  return () => {
    for (const stop of stops) stop();
    letGo();
  };
}

async function frames(
  camera: Camera,
  views: ReadonlyArray<StudioLiveView>,
): Promise<ReadonlyArray<StudioLiveFrame | null>> {
  const jpegs =
    current && before
      ? await camera.liveFrames(views.map(({ effect, width }) => ({ effect, width })))
      : null;
  return views.map(({ id }, index) => {
    const jpeg = jpegs?.[index];
    return jpeg === undefined ? null : { id, jpeg };
  });
}

/** An app from before these functions has the camera, but no pictures of it for the studio. */
const isLive = (module: Module): module is Camera =>
  module.openLive !== undefined && module.liveFrames !== undefined;
const camera = nativeCamera && isLive(nativeCamera) ? nativeCamera : null;

/** The camera's live picture for the studio, without the camera screen. */
export const cameraLive = camera
  ? {
      follow: (pipeline: Json | null, show: Show) => follow(camera, pipeline, show),
      frames: (views: ReadonlyArray<StudioLiveView>) => frames(camera, views),
    }
  : undefined;

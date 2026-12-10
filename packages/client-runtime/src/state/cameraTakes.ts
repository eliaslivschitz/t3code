import {
  WS_METHODS,
  type CameraTakeCapture,
  type CameraTakeCreateUploadUrlInput,
  type ProjectId,
} from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand } from "./runtime.ts";

export function createCameraTakeEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    createUploadUrl: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:camera-takes:create-upload-url",
      tag: WS_METHODS.cameraTakesCreateUploadUrl,
    }),
    readEdit: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:camera-takes:read-edit",
      tag: WS_METHODS.cameraTakesReadEdit,
    }),
    deliverEdit: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:camera-takes:deliver-edit",
      tag: WS_METHODS.cameraTakesDeliverEdit,
    }),
  };
}

/** A take as the phone's journal records it. */
export interface LocalCameraTake {
  readonly takeId: string;
  readonly projectId: string;
  readonly projectTitle: string;
  readonly environmentId?: string;
  readonly fileName: string;
  /** The MediaStore content URI on the phone. */
  readonly uri?: string;
  readonly relativePath?: string;
  readonly droppedFrames?: number;
  readonly capturedAt: number;
  readonly state: "recording" | "ready" | "recovered" | "failed";
  readonly sizeBytes: number;
  readonly sha256?: string;
  readonly capture: Partial<CameraTakeCapture> & { readonly audioKind?: string };
  readonly upload: {
    readonly state: "pending" | "uploading" | "verified" | "failed";
    readonly receivedBytes: number;
    readonly path?: string;
    readonly error?: string;
  };
}

/** Finished takes that still need to reach the computer, oldest first so the journal fills in order. */
export function takesAwaitingUpload(
  takes: ReadonlyArray<LocalCameraTake>,
): ReadonlyArray<LocalCameraTake> {
  return takes
    .filter(
      (take) =>
        (take.state === "ready" || take.state === "recovered") &&
        take.sizeBytes > 0 &&
        take.upload.state !== "verified",
    )
    .sort((left, right) => left.capturedAt - right.capturedAt);
}

const count = (value: number | undefined) => Math.max(0, Math.round(value ?? 0));

export function cameraTakeUploadInput(
  take: LocalCameraTake,
  sha256: string,
): CameraTakeCreateUploadUrlInput {
  const capture = take.capture;
  return {
    takeId: take.takeId,
    projectId: take.projectId as ProjectId,
    projectTitle: take.projectTitle,
    fileName: take.fileName,
    mimeType: "video/mp4",
    sizeBytes: count(take.sizeBytes),
    sha256,
    capturedAt: count(take.capturedAt),
    capture: {
      lens: capture.lens || "camera",
      width: count(capture.width),
      height: count(capture.height),
      fps: count(capture.fps),
      videoCodec: capture.videoCodec || "hevc",
      videoBitrate: count(capture.videoBitrate),
      dynamicRange: capture.dynamicRange || "sdr",
      audioDevice: (capture.audioDevice || "none").slice(0, 128),
      audioSampleRate: count(capture.audioSampleRate),
      audioChannels: count(capture.audioChannels),
      durationMs: count(capture.durationMs),
    },
  };
}

import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  CameraTakeCapture,
  CameraTakeCreateUploadUrlInput,
} from "@t3tools/contracts/cameraTakes";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createCameraTakeEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    /** The last takes and how far each one got. Whoever shows it decides how often to read it. */
    takes: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:camera-takes:list",
      tag: WS_METHODS.cameraTakesList,
      staleTimeMs: 5_000,
    }),
    vault: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:camera-takes:list-vault",
      tag: WS_METHODS.cameraTakesListVault,
      staleTimeMs: 10_000,
    }),
    createUploadUrl: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:camera-takes:create-upload-url",
      tag: WS_METHODS.cameraTakesCreateUploadUrl,
    }),
    retranscribe: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:camera-takes:retranscribe",
      tag: WS_METHODS.cameraTakesRetranscribe,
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
    /** The computer's final reply, as it sent it; `sha256` is absent from older computers. */
    readonly proof?: {
      readonly complete: boolean;
      readonly receivedBytes: number;
      readonly sha256?: string;
    };
  };
  /** The video left the phone after the computer proved it holds the same bytes; the card stays. */
  readonly videoRemoved?: boolean;
  /**
   * Set on a clip of a take group. Until the group is kept, `index` is the shooting order;
   * once kept, `index` and `count` are the clip's place in the kept sequence.
   */
  readonly group?: {
    readonly id: string;
    readonly index: number;
    readonly kept?: boolean;
    readonly count?: number;
  };
}

export interface CameraTakeGroup {
  readonly groupId: string;
  readonly clips: ReadonlyArray<LocalCameraTake>;
}

const isFinished = (take: LocalCameraTake) => take.state === "ready" || take.state === "recovered";

/** A clip whose group has not been kept yet; it stays on the phone until Keep or Retake. */
export const isUnkeptClip = (take: LocalCameraTake) =>
  take.group !== undefined && take.group.kept !== true;

/** A group's finished clips in shooting order; the last one is what undo removes. */
function groupClips(
  takes: ReadonlyArray<LocalCameraTake>,
  groupId: string,
): ReadonlyArray<LocalCameraTake> {
  return takes
    .filter((take) => take.group?.id === groupId && isFinished(take))
    .sort(
      (left, right) => left.group!.index - right.group!.index || left.capturedAt - right.capturedAt,
    );
}

/** The group being shot or waiting for Keep or Retake: the one with the newest unkept clip. */
export function openTakeGroup(takes: ReadonlyArray<LocalCameraTake>): CameraTakeGroup | null {
  let newest: LocalCameraTake | undefined;
  for (const take of takes) {
    if (!isUnkeptClip(take) || !isFinished(take)) continue;
    if (!newest || take.capturedAt > newest.capturedAt) newest = take;
  }
  if (!newest?.group) return null;
  return { groupId: newest.group.id, clips: groupClips(takes, newest.group.id) };
}

/** The index the next clip records under, past every clip already in the group. */
export function nextClipIndex(clips: ReadonlyArray<LocalCameraTake>): number {
  return clips.reduce((next, clip) => Math.max(next, (clip.group?.index ?? -1) + 1), 0);
}

/**
 * Finished takes that still need to reach the computer, oldest first so the journal fills in order.
 * Clips wait until their group is kept: a retake must never have left the phone.
 */
export function takesAwaitingUpload(
  takes: ReadonlyArray<LocalCameraTake>,
): ReadonlyArray<LocalCameraTake> {
  return takes
    .filter(
      (take) =>
        isFinished(take) &&
        take.sizeBytes > 0 &&
        take.upload.state !== "verified" &&
        !isUnkeptClip(take),
    )
    .sort((left, right) => left.capturedAt - right.capturedAt);
}

/** The computer's final reply names the phone's own SHA-256 and size: it holds these exact bytes. */
function computerHoldsExactCopy(take: LocalCameraTake): boolean {
  const proof = take.upload.proof;
  return (
    proof?.complete === true &&
    take.sha256 !== undefined &&
    /^[0-9a-f]{64}$/u.test(take.sha256) &&
    proof.sha256 === take.sha256 &&
    take.sizeBytes > 0 &&
    proof.receivedBytes === take.sizeBytes
  );
}

/**
 * Takes whose video the phone deletes after upload, keeping the card and poster. Only an exact
 * copy on the computer frees a video, and never a clip of a group that was not kept.
 */
export function videosToRemoveFromPhone(
  takes: ReadonlyArray<LocalCameraTake>,
  deleteAfterUpload: boolean,
): ReadonlyArray<LocalCameraTake> {
  if (!deleteAfterUpload) return [];
  return takes.filter(
    (take) => take.videoRemoved !== true && !isUnkeptClip(take) && computerHoldsExactCopy(take),
  );
}

const count = (value: number | undefined) => Math.max(0, Math.round(value ?? 0));

export function cameraTakeUploadInput(
  take: LocalCameraTake,
  sha256: string,
): CameraTakeCreateUploadUrlInput {
  const capture = take.capture;
  const group = take.group;
  return {
    ...(group?.kept && group.count
      ? { groupId: group.id, clipIndex: count(group.index), clipCount: count(group.count) }
      : {}),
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

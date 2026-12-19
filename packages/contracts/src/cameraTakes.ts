import * as Schema from "effect/Schema";

import { NonNegativeInt, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const CAMERA_TAKE_UPLOAD_ROUTE_PREFIX = "/api/camera-takes/upload";
/** tus 1.0 endpoint; the upload URL is this prefix plus the token from `relativeUrl`. */
export const CAMERA_TAKE_TUS_ROUTE_PREFIX = "/api/camera-takes/tus";
/** A take can sit on the phone for a day before the PC is reachable; the client re-mints after this. */
export const CAMERA_TAKE_UPLOAD_URL_TTL_MS = 24 * 60 * 60_000;
const CAMERA_TAKE_MAX_BYTES = 256 * 1024 ** 3;
export const CAMERA_TAKE_UPLOAD_MAX_CHUNK_BYTES = 32 * 1024 ** 2;
export const CAMERA_TAKE_UPLOAD_OFFSET_HEADER = "upload-offset";

export const CameraTakeId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[A-Za-z0-9-]{8,64}$/u),
);

export const CAMERA_THREAD_PREFIX = "camera:take:";
export const cameraThreadId = (takeId: string) => ThreadId.make(`${CAMERA_THREAD_PREFIX}${takeId}`);
export const isCameraThread = (id: string) => id.startsWith(CAMERA_THREAD_PREFIX);

export const CameraTakeCapture = Schema.Struct({
  lens: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  width: NonNegativeInt,
  height: NonNegativeInt,
  fps: NonNegativeInt,
  videoCodec: TrimmedNonEmptyString.check(Schema.isMaxLength(32)),
  videoBitrate: NonNegativeInt,
  dynamicRange: TrimmedNonEmptyString.check(Schema.isMaxLength(32)),
  audioDevice: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  audioSampleRate: NonNegativeInt,
  audioChannels: NonNegativeInt,
  durationMs: NonNegativeInt,
});
export type CameraTakeCapture = typeof CameraTakeCapture.Type;

/** Set on a clip of a kept take group; the agent can join the clips in `clipIndex` order. */
export const CameraTakeGroupFields = {
  groupId: Schema.optional(CameraTakeId),
  clipIndex: Schema.optional(NonNegativeInt),
  clipCount: Schema.optional(NonNegativeInt.check(Schema.isGreaterThanOrEqualTo(1))),
};

export const CameraTakeCreateUploadUrlInput = Schema.Struct({
  takeId: CameraTakeId,
  projectId: ProjectId,
  projectTitle: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  fileName: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  mimeType: Schema.Literals(["video/mp4"]),
  sizeBytes: NonNegativeInt.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(CAMERA_TAKE_MAX_BYTES),
  ),
  sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)),
  capturedAt: NonNegativeInt,
  capture: CameraTakeCapture,
  ...CameraTakeGroupFields,
});
export type CameraTakeCreateUploadUrlInput = typeof CameraTakeCreateUploadUrlInput.Type;

export const CameraTakeUploadState = Schema.Struct({
  receivedBytes: NonNegativeInt,
  complete: Schema.Boolean,
  /** Absolute path of the verified file on the server machine, once complete. */
  path: Schema.optional(Schema.String),
  /** SHA-256 the server verified, once complete. */
  sha256: Schema.optional(Schema.String),
});
export type CameraTakeUploadState = typeof CameraTakeUploadState.Type;

export const CameraTakeCreateUploadUrlResult = Schema.Struct({
  ...CameraTakeUploadState.fields,
  relativeUrl: TrimmedNonEmptyString.check(
    Schema.isMaxLength(8192),
    Schema.isPattern(/^\/api\/camera-takes\/upload\/[\w.-]+$/u),
  ),
  expiresAt: Schema.Number,
});
export type CameraTakeCreateUploadUrlResult = typeof CameraTakeCreateUploadUrlResult.Type;

export const CameraTakeRecord = Schema.Struct({
  takeId: CameraTakeId,
  projectId: ProjectId,
  projectTitle: Schema.String,
  fileName: Schema.String,
  path: Schema.String,
  sizeBytes: NonNegativeInt,
  sha256: Schema.String,
  capturedAt: NonNegativeInt,
  receivedAt: NonNegativeInt,
  capture: CameraTakeCapture,
  ...CameraTakeGroupFields,
});
export type CameraTakeRecord = typeof CameraTakeRecord.Type;

export const CameraTakeEditStatus = Schema.Literals([
  "waiting",
  "queued",
  "transcribing",
  "transcribed",
  "rendering",
  "ready",
  "failed",
]);
export type CameraTakeEditStatus = typeof CameraTakeEditStatus.Type;

export const CameraTakeEdit = Schema.Struct({
  takeId: CameraTakeId,
  status: CameraTakeEditStatus,
  threadId: Schema.optionalKey(ThreadId),
  transcript: Schema.optionalKey(Schema.String),
  revision: Schema.optionalKey(Schema.String),
  hook: Schema.NullOr(Schema.String),
  caption: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});
export type CameraTakeEdit = typeof CameraTakeEdit.Type;

export const CameraTakeReadEditInput = Schema.Struct({
  takeId: CameraTakeId,
});
export type CameraTakeReadEditInput = typeof CameraTakeReadEditInput.Type;

export const CameraTakeDeliverEditInput = Schema.Struct({
  takeId: CameraTakeId,
  clientId: Schema.optional(Schema.String),
});
export type CameraTakeDeliverEditInput = typeof CameraTakeDeliverEditInput.Type;

export const CameraTakeDeliverEditResult = Schema.Struct({
  phonePath: Schema.String,
});
export type CameraTakeDeliverEditResult = typeof CameraTakeDeliverEditResult.Type;

export class CameraTakeEditError extends Schema.TaggedError<CameraTakeEditError>()(
  "CameraTakeEditError",
  {
    reason: Schema.Literals([
      "missing",
      "not-ready",
      "unsafe-path",
      "delivery-failed",
      "transcription-failed",
    ]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export class CameraTakeStorageError extends Schema.TaggedError<CameraTakeStorageError>()(
  "CameraTakeStorageError",
  {
    operation: Schema.Literals(["sign", "status"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Camera take storage failed during ${this.operation}.`;
  }
}

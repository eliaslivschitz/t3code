import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  ForwardCompatibleArray,
  ForwardCompatibleNullable,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

export const CAMERA_TAKE_UPLOAD_ROUTE_PREFIX = "/api/camera-takes/upload";
/** tus 1.0 endpoint; the upload URL is this prefix plus the token from `relativeUrl`. */
export const CAMERA_TAKE_TUS_ROUTE_PREFIX = "/api/camera-takes/tus";
/** Signed private read/stream endpoint for vault videos (Range-capable). */
export const CAMERA_TAKE_VAULT_STREAM_ROUTE_PREFIX = "/api/camera-takes/vault";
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

export const CameraTakeUploadMode = Schema.Literals(["take", "vault"]);
export type CameraTakeUploadMode = typeof CameraTakeUploadMode.Type;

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
  /** `vault` archives privately without opening threads or running AI edits. */
  mode: Schema.optional(CameraTakeUploadMode),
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

const between = (minimum: number, maximum: number) =>
  Schema.Finite.check(Schema.isBetween({ minimum, maximum }));

/** Rides in every settings sync and with every take of `cameraTakes.list`, so it stays bounded. */
const CAMERA_AGENT_PROMPT_MAX_LENGTH = 4_000;

export const CameraTranscribeStep = Schema.Struct({
  language: Schema.Literals(["auto", "he", "en"]),
});
export type CameraTranscribeStep = typeof CameraTranscribeStep.Type;

export const CameraSilenceStep = Schema.Struct({
  /** `edges` cuts only before the first word and after the last one. */
  mode: Schema.Literals(["edges", "all"]),
  minSeconds: between(0.05, 60),
  /** Seconds left around speech. Only `all` reads it; `edges` has its own short pad. */
  pad: between(0, 2),
});
export type CameraSilenceStep = typeof CameraSilenceStep.Type;

export const CameraSoundStep = Schema.Struct({
  denoise: Schema.Boolean,
  loudness: Schema.Boolean,
});
export type CameraSoundStep = typeof CameraSoundStep.Type;

export const CameraCaptionStyle = Schema.Literals([
  "classic",
  "tiktok",
  "box",
  "pill",
  "bold",
  "soft",
  "highlight",
]);
export type CameraCaptionStyle = typeof CameraCaptionStyle.Type;

export const CameraCaptionsStep = Schema.Struct({
  style: CameraCaptionStyle,
  /** 0 is the top and 1 the bottom; null is where the style puts it. */
  position: Schema.NullOr(between(0.05, 0.95)),
});
export type CameraCaptionsStep = typeof CameraCaptionsStep.Type;

export const CameraAgentStep = Schema.Struct({
  prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(CAMERA_AGENT_PROMPT_MAX_LENGTH)),
  /** Null is the model of the take's thread. */
  modelSelection: Schema.NullOr(ModelSelection),
});
export type CameraAgentStep = typeof CameraAgentStep.Type;

export const CameraPostStep = Schema.Struct({
  /** How to write the text of a post. Empty leaves it to the agent. */
  prompt: Schema.String.check(Schema.isMaxLength(CAMERA_AGENT_PROMPT_MAX_LENGTH)),
  modelSelection: Schema.NullOr(ModelSelection),
});
export type CameraPostStep = typeof CameraPostStep.Type;

/** The networks a video can be posted to. Each is one step, and each post needs its own approval. */
export const CameraNetwork = Schema.Literals(["instagram"]);
export type CameraNetwork = typeof CameraNetwork.Type;

export const CameraNetworkStep = Schema.Struct({
  account: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  /** The phone whose app uploads it, by the name or id that the device list shows. */
  phone: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  /** False leaves the last tap in the app to the owner. */
  share: Schema.Boolean,
});
export type CameraNetworkStep = typeof CameraNetworkStep.Type;

/**
 * What the computer does with a video that arrived. A step is on when it is not null. A step this
 * version cannot read is null too, so a client saves only the steps it changed.
 */
export const CameraTakesSettings = Schema.Struct({
  transcribe: ForwardCompatibleNullable(CameraTranscribeStep).pipe(
    Schema.withDecodingDefault(Effect.succeed({ language: "auto" })),
  ),
  title: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  silence: ForwardCompatibleNullable(CameraSilenceStep).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  sound: ForwardCompatibleNullable(CameraSoundStep).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  captions: ForwardCompatibleNullable(CameraCaptionsStep).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  agent: ForwardCompatibleNullable(CameraAgentStep).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  post: ForwardCompatibleNullable(CameraPostStep).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  instagram: ForwardCompatibleNullable(CameraNetworkStep).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
});
export type CameraTakesSettings = typeof CameraTakesSettings.Type;

export const DEFAULT_CAMERA_TAKES_SETTINGS = Schema.decodeSync(CameraTakesSettings)({});

/** The steps that start an agent on every video, so turning one on takes the right to start work. */
export const CAMERA_AGENT_STEPS = [
  "agent",
  "post",
  "instagram",
] as const satisfies readonly (keyof CameraTakesSettings)[];

export const CameraTakesSettingsPatch = Schema.Struct({
  transcribe: Schema.optionalKey(Schema.NullOr(CameraTranscribeStep)),
  title: Schema.optionalKey(Schema.Boolean),
  silence: Schema.optionalKey(Schema.NullOr(CameraSilenceStep)),
  sound: Schema.optionalKey(Schema.NullOr(CameraSoundStep)),
  captions: Schema.optionalKey(Schema.NullOr(CameraCaptionsStep)),
  agent: Schema.optionalKey(Schema.NullOr(CameraAgentStep)),
  post: Schema.optionalKey(Schema.NullOr(CameraPostStep)),
  instagram: Schema.optionalKey(Schema.NullOr(CameraNetworkStep)),
});
export type CameraTakesSettingsPatch = typeof CameraTakesSettingsPatch.Type;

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
  /** Absent on older takes: normal `take` (camera roll + edit pipeline). */
  mode: Schema.optional(CameraTakeUploadMode),
  /** The setting at the moment the take arrived. Absent on older takes: today's defaults. */
  steps: Schema.optional(CameraTakesSettings),
  /** The server that received it. Servers of one computer share the folder, and one follows it. */
  environmentId: Schema.optional(EnvironmentId),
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

/** One step the computer ran on a take. Cut, sound and captions are one encode, so they are one `render`. */
export const CameraTakeStepRun = Schema.Struct({
  step: Schema.Literals(["transcribe", "silence", "render"]),
  startedAt: NonNegativeInt,
  /** Null while the step runs. */
  ms: Schema.NullOr(NonNegativeInt),
  error: Schema.optionalKey(Schema.String),
});
export type CameraTakeStepRun = typeof CameraTakeStepRun.Type;

/**
 * Where the post of a take stands. `asked` waits for the owner, and `ready` waits in the app for the
 * owner's own tap.
 */
export const CameraTakePost = Schema.Struct({
  status: Schema.Literals([
    "waiting",
    "writing",
    "asked",
    "approved",
    "declined",
    "uploading",
    "ready",
    "published",
    "failed",
  ]),
  url: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
});
export type CameraTakePost = typeof CameraTakePost.Type;

/** An edited or split-off video that lies beside its take. */
export const CameraTakeOutput = Schema.Struct({
  /** Its place in the take's folder, such as `edits/clip_edit-1.mp4`. Never an absolute path. */
  key: Schema.String,
  fileName: Schema.String,
  sizeBytes: NonNegativeInt,
});
export type CameraTakeOutput = typeof CameraTakeOutput.Type;

/** What happened to one take. Never holds its transcript: clients read the list every few seconds. */
export const CameraTakeRun = Schema.Struct({
  takeId: CameraTakeId,
  /** The take's thread, which can still be missing for a moment after the take arrived. */
  threadId: ThreadId,
  fileName: Schema.String,
  receivedAt: NonNegativeInt,
  durationMs: NonNegativeInt,
  sizeBytes: NonNegativeInt,
  /** Null for a take from before the setting existed. */
  steps: Schema.NullOr(CameraTakesSettings),
  status: CameraTakeEditStatus,
  error: Schema.NullOr(Schema.String),
  /** Name of the newest edited file; it changes with every new edit. */
  revision: Schema.optionalKey(Schema.String),
  /** When that file was finished, by the steps, by the agent or by hand. */
  editedAt: Schema.optionalKey(NonNegativeInt),
  /**
   * Every video made from the take, with the file that `revision` names first and then the newest.
   * Only a request for one take looks for them, so absent means that nobody looked.
   */
  outputs: Schema.optionalKey(Schema.Array(CameraTakeOutput)),
  timeline: ForwardCompatibleArray(CameraTakeStepRun),
  /** Whether the computer still has steps to run or to try again. Absent from an older server. */
  workerPending: Schema.optionalKey(Schema.Boolean),
  /** Whether the agent got its message. Absent when the take has no agent step. */
  agentStarted: Schema.optionalKey(Schema.Boolean),
  /** Null when nothing was asked to be posted, and from a server that does not post. */
  instagram: ForwardCompatibleNullable(CameraTakePost).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
});
export type CameraTakeRun = typeof CameraTakeRun.Type;

export const CameraTakeListInput = Schema.Struct({
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 })),
  /** Only this take. An older server ignores it and answers with its newest takes. */
  takeId: Schema.optionalKey(CameraTakeId),
});
export type CameraTakeListInput = typeof CameraTakeListInput.Type;

/** Newest first. */
export const CameraTakeListResult = Schema.Array(CameraTakeRun);

export const CameraTakeVaultListInput = Schema.Struct({
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 })),
});
export type CameraTakeVaultListInput = typeof CameraTakeVaultListInput.Type;

export const CameraTakeVaultItem = Schema.Struct({
  takeId: CameraTakeId,
  fileName: Schema.String,
  folder: Schema.String,
  sizeBytes: NonNegativeInt,
  sha256: Schema.String,
  capturedAt: NonNegativeInt,
  receivedAt: NonNegativeInt,
  durationMs: NonNegativeInt,
  streamRelativeUrl: TrimmedNonEmptyString.check(
    Schema.isMaxLength(8192),
    Schema.isPattern(/^\/api\/camera-takes\/vault\/[\w.-]+$/u),
  ),
});
export type CameraTakeVaultItem = typeof CameraTakeVaultItem.Type;

/** Newest first. */
export const CameraTakeVaultListResult = Schema.Array(CameraTakeVaultItem);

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

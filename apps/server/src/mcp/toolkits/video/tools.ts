import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as CameraTakes from "../../../cameraTakes/CameraTakes.ts";
import * as Video from "../../../cameraTakes/edit/video.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const videoTool = <const Name extends string, P extends Schema.Struct.Fields>(
  name: Name,
  parameters: Schema.Struct<P>,
  description: string,
  readOnly = false,
) =>
  Tool.make(name, {
    description,
    parameters,
    success: Schema.Unknown,
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [
      McpInvocationContext.McpInvocationContext,
      ThreadManagementService.ThreadManagementService,
      CameraTakes.CameraTakes,
    ],
  })
    .annotate(Tool.Readonly, readOnly)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const PostInput = Schema.Struct({
  action: Schema.Literals(["draft", "upload", "done", "failed"]),
  text: Schema.optional(Schema.String),
  source: Schema.optional(Schema.String),
  account: Schema.optional(
    Schema.String.annotate({ description: "draft: only if the owner named another." }),
  ),
  phone: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});
export type PostInput = typeof PostInput.Type;

/** The receiving half of `video_transcribe` on a machine whose transcription runs on this one. */
const TranscribeUploadTool = Tool.make("t3_transcribe_upload", {
  description:
    "Transcribe a pending upload to SRT. `srt` is null while it still runs: call again with the same `attachmentId`.",
  parameters: Schema.Struct({ attachmentId: Schema.String }),
  success: Schema.Struct({ srt: Schema.NullOr(Schema.String) }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.linkedCallersOnly);

export const VideoToolkit = Toolkit.make(
  TranscribeUploadTool,
  videoTool(
    "video_probe",
    Video.Probe,
    "Inspect media streams, dimensions and duration. Omit source for this gallery thread's original, otherwise pass an absolute local path.",
    true,
  ),
  videoTool(
    "video_transcribe",
    Video.Transcribe,
    "Read the gallery transcript or transcribe local audio/video with Whisper. Omit source here for the original. Seconds per cue; words has spoken times, estimatedWords is a guess. Page via offset and returned subtitles path. Refresh to retry.",
  ),
  videoTool(
    "video_silence",
    Video.Silence,
    "Detect pauses in source (defaults to this take). Returns silences and suggested keep ranges for video_cut, in seconds. Defaults: minSeconds 0.5, adaptive thresholdDb, pad 0.1.",
    true,
  ),
  videoTool(
    "video_cut",
    Video.Cut,
    "Keep the supplied ranges in playback order (seconds). Returns a new MP4 and time map. In a gallery thread the result becomes downloadable. Omit source for the original.",
  ),
  videoTool(
    "video_subtitles",
    Video.Subtitles,
    "Write a new SRT from timed cues in seconds or this source's saved transcript. Omit source for the gallery original.",
  ),
  videoTool(
    "video_burn",
    Video.Burn,
    "Burn SRT subtitles and optional hook into a new MP4. Defaults to this take and its transcript, classic at 0.72 height. highlight marks the word being spoken. For a cut, pass its output as source and retimed subtitles. Updates gallery download.",
  ),
  videoTool(
    "video_join",
    Video.Join,
    "Join local clips in order, trimming silent edges. Returns a new MP4 and updates this gallery thread's download.",
  ),
  videoTool(
    "video_retime",
    Video.Retime,
    "Move an SRT and hooks from the source timeline onto keep ranges, in seconds. Cues inside a cut are dropped. Writes a new SRT and does not encode.",
  ),
  videoTool(
    "video_audio_enhance",
    Video.AudioEnhance,
    "Write a new MP4 with cleaned speech. Video is copied. denoise uses ffmpeg afftdn, loudness uses EBU R128. Both default on. Updates the gallery download.",
  ),
  videoTool(
    "video_preview",
    Video.Preview,
    "Make a low-resolution preview of the saved edit plan, or of the source when there is no plan. Does not replace the gallery download.",
  ),
  videoTool(
    "video_frames",
    Video.Frames,
    "Grab up to 12 JPEG frames so you can see the picture. Pass times in seconds, or count for even spacing. Returns file paths.",
  ),
  videoTool(
    "video_render",
    Video.Render,
    "Encode the saved edit plan in one pass: cuts, source-timeline subtitles retimed through those cuts, hooks, and optional denoise or loudness. Updates the gallery download.",
  ),
  videoTool(
    "video_plan",
    Video.Plan,
    "Read or save this take's edit plan. Pass fields to store a new revision. rollback restores the previous one and ignores other fields. Subtitle times stay on the source timeline unless timed is output. clearSubtitles drops them.",
  ),
  videoTool(
    "video_post",
    PostInput,
    "Post this take to Instagram through the owner's phone. draft shows the owner text (and source, default the edited video) and asks; end your turn, the answer arrives as a message. upload, only once approved, returns the file, text and steps for the phone. done (with url) or failed (with error) reports the end. Never post another way.",
  ),
);

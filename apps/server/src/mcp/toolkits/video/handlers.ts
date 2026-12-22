import { EnvironmentId, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as CameraTakes from "../../../cameraTakes/CameraTakes.ts";
import { transcriptionHost } from "../../../cameraTakes/edit/transcribe.ts";
import { mediaPath, type VideoRequest } from "../../../cameraTakes/edit/video.ts";
import { assertNotLinked } from "../../linkOrigin.ts";
import type * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { assertFullAccess, assertLiveCaller, loadCaller } from "../../threadAccess.ts";
import { makeUploadTranscriber, transcribeThere } from "./linkedTranscription.ts";
import { VideoToolkit } from "./tools.ts";

const authorize = Effect.fn("VideoToolkit.authorize")(function* () {
  const caller = yield* loadCaller();
  yield* assertLiveCaller(caller);
  yield* assertNotLinked(caller, "access local media");
  yield* assertFullAccess(caller, "Local media requires a full-access thread in default mode.");
  const threadId = caller.scope.thread?.threadId;
  if (!threadId || !caller.scope.capabilities.has("orchestration")) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Video tools require an orchestration thread.",
    });
  }
  return threadId;
});

const run = Effect.fn("VideoToolkit.run")(function* (request: VideoRequest) {
  const threadId = yield* authorize();
  const takes = yield* CameraTakes.CameraTakes;
  return yield* takes
    .video(threadId, request)
    .pipe(
      Effect.mapError(
        (error) =>
          new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
      ),
    );
});

export const layer = McpToolAccess.toLayer(
  VideoToolkit,
  Effect.gen(function* () {
    const context =
      yield* Effect.context<
        Exclude<
          Effect.Services<ReturnType<typeof transcribeThere>>,
          McpInvocationContext.McpInvocationContext
        >
      >();
    const transcribeUpload = yield* makeUploadTranscriber;
    return {
      video_probe: McpToolAccess.readsAsCaller((input) => run({ ...input, op: "probe" })),
      t3_transcribe_upload: McpToolAccess.writesWithCapability(({ attachmentId }) =>
        transcribeUpload(attachmentId),
      ),
      video_transcribe: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const host = transcriptionHost();
          if (host === undefined || input.subtitles !== undefined)
            return yield* run({ ...input, op: "transcribe" });
          yield* authorize();
          const source = yield* Effect.try({
            try: () => mediaPath(input.source),
            catch: () =>
              new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "Pass source, an absolute path to an audio or video file.",
              }),
          });
          const subtitles = yield* transcribeThere(EnvironmentId.make(host), source).pipe(
            Effect.provide(context),
          );
          return yield* run({ ...input, op: "transcribe", source, subtitles });
        }),
      ),
      video_silence: McpToolAccess.readsAsCaller((input) => run({ ...input, op: "silence" })),
      video_cut: McpToolAccess.actsAsCaller((input) => run({ ...input, op: "cut" })),
      video_subtitles: McpToolAccess.actsAsCaller((input) => run({ ...input, op: "subtitles" })),
      video_burn: McpToolAccess.actsAsCaller((input) => run({ ...input, op: "burn" })),
      video_join: McpToolAccess.actsAsCaller((input) => run({ ...input, op: "join" })),
      video_retime: McpToolAccess.actsAsCaller((input) => run({ ...input, op: "retime" })),
      video_audio_enhance: McpToolAccess.actsAsCaller((input) => run({ ...input, op: "enhance" })),
      video_preview: McpToolAccess.actsAsCaller((input) => run({ ...input, op: "preview" })),
      video_frames: McpToolAccess.actsAsCaller((input) => run({ ...input, op: "frames" })),
      video_render: McpToolAccess.actsAsCaller((input) => run({ ...input, op: "render" })),
      video_plan: McpToolAccess.actsAsCaller((input) => run({ ...input, op: "plan" })),
    };
  }),
);

import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as CameraTakes from "../../../cameraTakes/CameraTakes.ts";
import type { VideoRequest } from "../../../cameraTakes/edit/video.ts";
import { assertNotLinked } from "../../linkOrigin.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { assertFullAccess, assertLiveCaller, loadCaller } from "../../threadAccess.ts";
import { VideoToolkit } from "./tools.ts";

const run = Effect.fn("VideoToolkit.run")(function* (request: VideoRequest) {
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

export const layer = McpToolAccess.toLayer(VideoToolkit, {
  video_probe: McpToolAccess.readsAsCaller((input) => run({ ...input, op: "probe" })),
  video_transcribe: McpToolAccess.actsAsCaller((input) => run({ ...input, op: "transcribe" })),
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
});

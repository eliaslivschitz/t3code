import {
  CameraTakeEditError,
  cameraThreadId,
  CommandId,
  type CameraTakeRecord,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CameraTakes from "./CameraTakes.ts";

export const make = Effect.gen(function* () {
  const takes = yield* CameraTakes.CameraTakes;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const launcher = yield* ThreadLaunchService.ThreadLaunchService;
  const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const settings = yield* ServerSettings.ServerSettingsService;

  const ensure = Effect.fn("CameraThreads.ensure")(
    function* (take: CameraTakeRecord) {
      const threadId = cameraThreadId(take.takeId);
      if (yield* threads.getThreadShell(threadId)) return threadId;
      const { projectId } = yield* folders.ensureScratchProject;
      const defaults = yield* settings.getSettings;
      yield* launcher.launch({
        commandId: CommandId.make(`camera:open:${take.takeId}`),
        threadId,
        projectId,
        title: take.fileName,
        titleRenamed: true,
        modelSelection: defaults.defaultModelSelection ?? defaults.textGenerationModelSelection,
        runtimeMode: defaults.defaultRuntimeMode,
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        createdBy: "system",
        creationSource: "server",
      });
      return threadId;
    },
    Effect.catch((cause) =>
      Effect.logWarning("Could not open the camera thread", { type: cause._tag }).pipe(
        Effect.as(undefined),
      ),
    ),
  );

  // Opening a take also repairs a missed upload notification after a restart.
  const read = Effect.fn("CameraThreads.read")(function* (takeId: string) {
    const take = yield* takes.findTake(takeId);
    const edit = yield* takes.readEdit(takeId, take);
    const threadId = take && (yield* ensure(take));
    return threadId ? { ...edit, threadId } : edit;
  });
  return {
    read,
    retranscribe: Effect.fn("CameraThreads.retranscribe")(function* (takeId: string) {
      yield* takes.video(cameraThreadId(takeId), { op: "transcribe", refresh: true }).pipe(
        Effect.tapError((cause) => Effect.logWarning("Vibe transcription failed", cause)),
        Effect.mapError(
          () =>
            new CameraTakeEditError({
              reason: "transcription-failed",
              detail: "Vibe could not transcribe this video.",
            }),
        ),
      );
      return yield* read(takeId);
    }),
    listen: Effect.suspend(() => takes.nextUpload).pipe(Effect.flatMap(ensure), Effect.forever),
  };
});

export const layer = Layer.effectDiscard(
  make.pipe(Effect.flatMap(({ listen }) => Effect.forkScoped(listen))),
);

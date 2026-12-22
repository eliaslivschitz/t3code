import {
  CameraTakeEditError,
  cameraThreadId,
  CommandId,
  ProjectId,
  type CameraTakeEdit,
  type CameraTakeRecord,
  type ThreadId,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";

import * as ServerConfig from "../config.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CameraTakes from "./CameraTakes.ts";
import {
  extractCompactFrameDataUris,
  listTakeOutputs,
  readVideoThreadPageSource,
  renderVideoThreadPageSource,
  shouldRefreshVideoPage,
  videoPageSignature,
  writeVideoThreadPageFiles,
} from "./videoThreadPage.ts";

const CAMERA_PROJECT_TITLE = "Camera";

class VideoPageError extends Schema.TaggedError<VideoPageError>()("VideoPageError", {
  cause: Schema.Defect(),
}) {}

const runPageStep = <A>(operation: () => Promise<A>) =>
  Effect.tryPromise({ try: operation, catch: (cause) => new VideoPageError({ cause }) });

export const make = Effect.gen(function* () {
  const takes = yield* CameraTakes.CameraTakes;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const launcher = yield* ThreadLaunchService.ThreadLaunchService;
  const projects = yield* ProjectService.ProjectService;
  const fileSystem = yield* FileSystem.FileSystem;
  const config = yield* ServerConfig.ServerConfig;
  const random = yield* SecureRandom.SecureRandom;
  const settings = yield* ServerSettings.ServerSettingsService;

  const ensureCameraProject = Effect.fn("CameraThreads.ensureCameraProject")(function* () {
    const workspaceRoot = takes.mediaRoot;
    yield* fileSystem.makeDirectory(workspaceRoot, { recursive: true });
    const existing = yield* projects.getByWorkspaceRoot(workspaceRoot);
    if (Option.isSome(existing)) return { projectId: existing.value.id };
    const id = yield* random.uuidV4();
    const bootstrapped = yield* projects
      .bootstrap({
        commandId: CommandId.make(`camera-project:${id}`),
        projectId: ProjectId.make(id),
        title: CAMERA_PROJECT_TITLE,
        workspaceRoot,
      })
      .pipe(
        Effect.catchTags({
          ProjectConflictError: (conflict) =>
            Effect.succeed({
              project: { id: conflict.conflictingProjectId },
              created: false,
            }),
        }),
      );
    if (bootstrapped.created) {
      yield* projects.update({
        commandId: CommandId.make(`camera-project-icon:${id}`),
        projectId: bootstrapped.project.id,
        projectIcon: { kind: "lucide", name: "video", color: "rose" },
      });
    }
    return { projectId: bootstrapped.project.id };
  });

  const ensure = Effect.fn("CameraThreads.ensure")(
    function* (take: CameraTakeRecord) {
      const threadId = cameraThreadId(take.takeId);
      if (yield* threads.getThreadShell(threadId)) return threadId;
      const { projectId } = yield* ensureCameraProject();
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

  const syncPage = Effect.fn("CameraThreads.syncPage")(
    function* (take: CameraTakeRecord, edit: CameraTakeEdit, threadId: ThreadId) {
      const thread = yield* threads.getThreadShell(threadId);
      const title = thread?.title ?? take.fileName;
      const srtPath = `${take.path}.srt`;
      const srtText = (yield* fileSystem.exists(srtPath))
        ? yield* fileSystem.readFileString(srtPath)
        : undefined;
      const outputs = yield* runPageStep(() => listTakeOutputs(take.path));
      const signature = videoPageSignature({ title, edit, srtText, outputs });
      const existing = yield* runPageStep(() =>
        readVideoThreadPageSource(config.attachmentsDir, threadId),
      );
      if (!shouldRefreshVideoPage(existing, signature)) return;
      const videoExists = yield* fileSystem.exists(take.path);
      const frameDataUris = videoExists
        ? yield* runPageStep(() => extractCompactFrameDataUris(take.path, take.capture.durationMs))
        : [];
      const source = renderVideoThreadPageSource({
        threadId,
        title,
        take,
        edit,
        srtText,
        outputs,
        frameDataUris,
      });
      yield* runPageStep(() =>
        writeVideoThreadPageFiles({
          attachmentsDir: config.attachmentsDir,
          threadId,
          source,
        }),
      );
    },
    Effect.catch((cause) => Effect.logWarning("Could not update video thread page", cause)),
  );

  const requestTitle = Effect.fn("CameraThreads.requestTitle")(
    function* (take: CameraTakeRecord) {
      const threadId = cameraThreadId(take.takeId);
      const thread = yield* threads.getThreadShell(threadId);
      const commandId = CommandId.make(`camera:title:${take.takeId}`);
      if (
        !thread ||
        thread.title !== take.fileName ||
        thread.titleRegeneration ||
        thread.lastTitleRegeneration?.requestId === commandId
      )
        return;
      yield* threads.dispatch({
        type: "thread.metadata.update",
        commandId,
        threadId,
        regenerateTitle: true,
      });
    },
    Effect.catch((cause) => Effect.logWarning("Could not request a video title", cause)),
  );

  // Vibe runs in a separate process. Only follow new uploads until their transcript arrives.
  const follow = Effect.fn("CameraThreads.follow")(
    function* (take: CameraTakeRecord) {
      const edit = yield* takes.readEdit(take.takeId, take);
      const threadId = cameraThreadId(take.takeId);
      if (edit.transcript) yield* requestTitle(take);
      yield* syncPage(take, edit, threadId);
      return (
        !edit.transcript &&
        (edit.status === "waiting" || edit.status === "queued" || edit.status === "transcribing")
      );
    },
    Effect.repeat({
      while: (pending) => pending,
      schedule: Schedule.spaced("5 seconds"),
      times: 360,
    }),
    Effect.catch((cause) => Effect.logWarning("Could not follow video transcription", cause)),
  );

  // Opening a take also repairs a missed upload notification after a restart.
  const read = Effect.fn("CameraThreads.read")(function* (takeId: string) {
    const take = yield* takes.findTake(takeId);
    const edit = yield* takes.readEdit(takeId, take);
    const threadId = take && (yield* ensure(take));
    if (take && threadId) {
      if (edit.transcript) yield* requestTitle(take);
      yield* syncPage(take, edit, threadId);
    }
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
    listen: Effect.gen(function* () {
      const take = yield* takes.nextUpload;
      if (yield* ensure(take)) yield* follow(take).pipe(Effect.forkChild);
    }).pipe(Effect.forever),
    listenForEdits: Effect.gen(function* () {
      const take = yield* takes.nextEdit;
      yield* read(take.takeId).pipe(
        Effect.catch((cause) => Effect.logWarning("Could not refresh the video page", cause)),
      );
    }).pipe(Effect.forever),
  };
});

export const layer = Layer.effectDiscard(
  make.pipe(
    Effect.flatMap(({ listen, listenForEdits }) =>
      Effect.all([Effect.forkScoped(listen), Effect.forkScoped(listenForEdits)]),
    ),
  ),
);

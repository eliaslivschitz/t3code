import { CommandId, MessageId, ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  CameraTakeEditError,
  cameraThreadId,
  DEFAULT_CAMERA_TAKES_SETTINGS,
  type CameraTakeEdit,
  type CameraTakeListInput,
  type CameraTakeRecord,
} from "@t3tools/contracts/cameraTakes";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Clock from "effect/Clock";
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
import * as ServerRuntimeStartup from "../serverRuntimeStartup.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CameraPosts from "./CameraPosts.ts";
import * as CameraTakes from "./CameraTakes.ts";
import { postRequest } from "./postText.ts";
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
const RESUME_WINDOW_MS = 7 * 24 * 60 * 60_000;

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
  const posts = yield* CameraPosts.CameraPosts;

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

  /** The conversation of a take, or undefined when somebody deleted it: it is not made again. */
  const open = Effect.fn("CameraThreads.open")(function* (take: CameraTakeRecord) {
    const threadId = cameraThreadId(take.takeId),
      commandId = CommandId.make(`camera:open:${take.takeId}`);
    // Read before the thread, which may be on its way.
    const wasOpen = yield* threads.hasAcceptedReceipt(commandId);
    if (yield* threads.getThreadShell(threadId)) return threadId;
    if (wasOpen) return undefined;
    const { projectId } = yield* ensureCameraProject();
    const defaults = yield* settings.getSettings;
    yield* launcher.launch({
      commandId,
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
  });

  const ensure = (take: CameraTakeRecord) =>
    open(take).pipe(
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
      if (!(take.steps ?? DEFAULT_CAMERA_TAKES_SETTINGS).title) return;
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

  /**
   * The command that sends a take to its agent, or null once one was accepted. A rejected command
   * is rejected again on every replay, so the next try has an id of its own.
   */
  const nextCommand = Effect.fnUntraced(function* (takeId: string, step: "agent" | "post") {
    for (let attempt = 1; ; attempt++) {
      const commandId = CommandId.make(
        `camera:${step}:${takeId}${attempt === 1 ? "" : `:${attempt}`}`,
      );
      // In this order: a command that is accepted between the two questions is not a rejected one.
      if (!(yield* threads.hasReceipt(commandId))) return commandId;
      if (yield* threads.hasAcceptedReceipt(commandId)) return null;
    }
  });
  /** What the agent is told, in the order that it does it. */
  const messagesFor = ({ steps }: CameraTakeRecord) => [
    ...(steps?.agent
      ? [{ step: "agent" as const, text: steps.agent.prompt, by: steps.agent }]
      : []),
    ...(steps?.instagram
      ? [{ step: "post" as const, text: postRequest(steps.instagram, steps.post), by: steps.post }]
      : []),
  ];

  const startAgent = Effect.fn("CameraThreads.startAgent")(
    function* (take: CameraTakeRecord) {
      for (const { step, text, by } of messagesFor(take)) {
        const commandId = yield* nextCommand(take.takeId, step);
        const thread = yield* threads.getThreadShell(cameraThreadId(take.takeId));
        if (!thread || thread.deletedAt || thread.archivedAt) return;
        if (!commandId) continue;
        yield* threads.sendToThread({
          projectId: thread.projectId,
          threadId: thread.id,
          commandId,
          messageId: MessageId.make(commandId),
          text,
          attachments: [],
          ...(by?.modelSelection ? { modelSelection: by.modelSelection } : {}),
          mode: "queue",
          createdBy: "system",
          creationSource: "server",
        });
      }
    },
    Effect.retry({ times: 3, schedule: Schedule.spaced("5 seconds") }),
    Effect.catch((cause) => Effect.logWarning("Could not start the agent on a video", cause)),
  );

  // The worker is another process, and a line of long videos can take it days on a slow computer.
  const follow = Effect.fn("CameraThreads.follow")(
    function* (take: CameraTakeRecord) {
      const threadId = yield* open(take);
      if (!threadId) return false;
      const progress = yield* takes.progress(take);
      const edit = yield* takes.readEdit(take.takeId, take);
      if (edit.transcript) yield* requestTitle(take);
      yield* syncPage(take, edit, threadId);
      if (progress === "done") yield* startAgent(take);
      return progress === "working";
    },
    Effect.retry({ times: 60, schedule: Schedule.spaced("30 seconds") }),
    Effect.repeat({
      while: (pending) => pending,
      schedule: Schedule.spaced("5 seconds"),
    }),
    Effect.catch((cause) => Effect.logWarning("Could not follow a video", cause)),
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
    list: Effect.fn("CameraThreads.list")(function* (input: CameraTakeListInput) {
      return yield* Effect.forEach(
        yield* takes.list(input),
        Effect.fnUntraced(function* (run) {
          const sent = (step: "agent" | "post") =>
            nextCommand(run.takeId, step).pipe(Effect.map((next) => next === null));
          // An owner can also ask for a post in the conversation of a video that has no such step.
          const post = yield* posts
            .status(run.threadId)
            .pipe(
              Effect.catch((cause) =>
                Effect.logWarning("Could not read the post of a video", cause).pipe(
                  Effect.as({ status: "failed" as const, error: cause.message }),
                ),
              ),
            );
          return {
            ...run,
            ...(run.steps?.agent ? { agentStarted: yield* sent("agent") } : {}),
            instagram:
              post ??
              (run.steps?.instagram
                ? { status: (yield* sent("post")) ? ("writing" as const) : ("waiting" as const) }
                : null),
          };
        }),
        { concurrency: 8 },
      );
    }),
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
      yield* ensure(take);
      yield* follow(take).pipe(Effect.forkChild);
    }).pipe(Effect.forever),
    /**
     * Uploads wait in memory, so a restart forgets which takes are not finished. One pass over the
     * last ones finds a missing title or page, and an agent still gets a take that waited longer.
     */
    resume: Effect.gen(function* () {
      const since = (yield* Clock.currentTimeMillis) - RESUME_WINDOW_MS;
      const waiting = yield* Effect.filter(yield* takes.received, (take) =>
        take.mode === "vault"
          ? Effect.succeed(false)
          : take.receivedAt >= since
            ? Effect.succeed(true)
            : Effect.forEach(messagesFor(take), ({ step }) => nextCommand(take.takeId, step)).pipe(
                Effect.map((next) => next.some((commandId) => commandId !== null)),
              ),
      );
      yield* Effect.forEach(
        waiting,
        (take) =>
          takes.requeue(take).pipe(
            Effect.catch((cause) => Effect.logWarning("Could not hand a video back", cause)),
            Effect.andThen(follow(take)),
          ),
        { concurrency: "unbounded", discard: true },
      );
    }),
    listenForEdits: Effect.gen(function* () {
      const take = yield* takes.nextEdit;
      yield* read(take.takeId).pipe(
        Effect.catch((cause) => Effect.logWarning("Could not refresh the video page", cause)),
      );
    }).pipe(Effect.forever),
  };
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const startup = yield* ServerRuntimeStartup.ServerRuntimeStartup;
    const { listen, listenForEdits, resume } = yield* make;
    yield* Effect.forkScoped(listen);
    yield* Effect.forkScoped(listenForEdits);
    yield* startup.awaitCommandReady.pipe(
      Effect.andThen(resume),
      Effect.catch((cause) => Effect.logWarning("Could not resume the videos", cause)),
      Effect.forkScoped,
    );
  }),
);

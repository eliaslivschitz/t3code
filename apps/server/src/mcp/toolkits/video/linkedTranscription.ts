import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";

import { deletePendingAttachment } from "../../../assets/AttachmentUpload.ts";
import * as PendingUploadOwners from "../../../assets/PendingUploadOwners.ts";
import { resolveAttachmentPathById } from "../../../attachmentStore.ts";
import { extractSpeech, transcribeVideo } from "../../../cameraTakes/edit/transcribe.ts";
import * as ServerConfig from "../../../config.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import { uploadToPeer } from "../../../peer/uploadToPeer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { VideoToolkit } from "./tools.ts";

const transcriptionFailure = (cause: unknown) =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: cause instanceof Error ? cause.message : "Transcription failed.",
  });

/** Transcribes a file from here on the linked machine `host`. Returns the path of its SRT here. */
export const transcribeThere = Effect.fn("VideoToolkit.transcribeThere")(function* (
  host: EnvironmentId,
  source: string,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const forwarding = yield* PeerForwarding.PeerForwarding;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // Checked first, so an hour of work is not lost to a folder the transcript cannot be saved in.
  yield* fileSystem.access(path.dirname(source), { writable: true }).pipe(
    Effect.mapError(
      () =>
        // oxlint-disable-next-line t3code/require-error-cause -- MCP wire failure with no cause field
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            "The transcript is saved beside the recording, and that folder is missing or read-only. Copy the recording elsewhere first.",
        }),
    ),
  );
  const folder = yield* fileSystem
    .makeTempDirectoryScoped({ prefix: "t3-speech-" })
    .pipe(Effect.mapError(transcriptionFailure));
  const speech = path.join(folder, "speech.ogg");
  yield* Effect.tryPromise({
    try: () => extractSpeech(source, speech),
    catch: transcriptionFailure,
  });
  const attachmentId = yield* uploadToPeer(scope, host, {
    path: speech,
    name: "speech.ogg",
    mimeType: "audio/ogg",
  });
  let srt: string | null = null;
  while (srt === null) {
    const answer = yield* forwarding
      .call(scope, VideoToolkit.tools.t3_transcribe_upload, host, { attachmentId })
      .pipe(Effect.retry({ times: 4, schedule: Schedule.spaced("15 seconds") }));
    srt = answer.srt;
  }
  const saved = path.join(path.dirname(source), `transcript-${attachmentId}.srt`);
  yield* fileSystem.writeFileString(saved, srt).pipe(Effect.mapError(transcriptionFailure));
  return saved;
}, Effect.scoped);

/** The receiving half: transcribes an upload a linked environment staged here. */
export const makeUploadTranscriber = Effect.gen(function* () {
  const uploadOwners = yield* PendingUploadOwners.PendingUploadOwners;
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const background = yield* Effect.scope;
  // Each transcription loads its own model on the GPU.
  const oneAtATime = yield* Semaphore.make(1);
  const jobs = new Map<string, Fiber.Fiber<string, OrchestratorMcpFailure>>();
  const notHere = new OrchestratorMcpFailure({
    code: "invalid_request",
    message: "This recording is not here, or another machine sent it. Send it again.",
  });

  return Effect.fn("VideoToolkit.transcribeUpload")(function* (attachmentId: string) {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    if (
      scope.client?.linked !== true ||
      !uploadOwners.owns(attachmentId, McpInvocationContext.pendingUploadOwner(scope))
    ) {
      return yield* notHere;
    }
    let job = jobs.get(attachmentId);
    if (job === undefined) {
      const file = resolveAttachmentPathById({
        attachmentsDir: config.attachmentsDir,
        attachmentId,
      });
      if (file === null) return yield* notHere;
      job = yield* Effect.tryPromise({
        try: () => transcribeVideo(file),
        catch: transcriptionFailure,
      }).pipe(
        oneAtATime.withPermits(1),
        Effect.ensuring(
          deletePendingAttachment(attachmentId).pipe(
            Effect.provideService(ServerConfig.ServerConfig, config),
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.ignore,
          ),
        ),
        Effect.forkIn(background),
      );
      jobs.set(attachmentId, job);
      // Kept a while after it ends, so a sender that lost the reply can ask again.
      yield* Fiber.await(job).pipe(
        Effect.andThen(Effect.sleep("10 minutes")),
        Effect.andThen(uploadOwners.forget(attachmentId)),
        Effect.andThen(Effect.sync(() => jobs.delete(attachmentId))),
        Effect.forkIn(background),
      );
    }
    // An hour of speech outlasts the five minutes an HTTP client waits, so the sender asks again.
    const done = yield* Fiber.await(job).pipe(Effect.timeoutOption("45 seconds"));
    return { srt: Option.isNone(done) ? null : yield* done.value };
  });
});

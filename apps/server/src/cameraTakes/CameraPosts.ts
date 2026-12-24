import {
  CAMERA_THREAD_PREFIX,
  CameraNetworkStep,
  CommandId,
  isCameraThread,
  MessageId,
  RuntimeRequestId,
  type CameraTakePost,
  type CameraTakeRecord,
  type ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CameraTakes from "./CameraTakes.ts";
import { isInsideDirectory } from "./editSidecar.ts";
import { postQuestion, uploadSteps, verdictOf, writtenAnswer } from "./postText.ts";

/** Instagram cuts nothing off: it refuses a longer caption or one more hashtag. */
const TEXT_LIMIT = 2_200;
const HASHTAG_LIMIT = 30;

const SavedPost = Schema.Struct({
  version: Schema.Literal(1),
  /** Counts the questions, so an answer to an older text never approves a newer one. */
  round: Schema.Int,
  requestId: RuntimeRequestId,
  status: Schema.Literals(["asked", "uploading", "ready", "published", "failed"]),
  ...CameraNetworkStep.fields,
  text: Schema.String,
  file: Schema.String,
  sizeBytes: Schema.Number,
  modifiedAt: Schema.Number,
  uploadStartedAt: Schema.optionalKey(Schema.Number),
  url: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
});
type SavedPost = typeof SavedPost.Type;
const savedPostJson = Schema.fromJsonString(SavedPost);
const decodePost = Schema.decodeUnknownOption(savedPostJson);
const encodePost = Schema.encodeSync(savedPostJson);

/** Refuses a step of a post, with what the agent should do instead. */
export class CameraPostRefused extends Schema.TaggedError<CameraPostRefused>()(
  "CameraPostRefused",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}
const refuse = (reason: string) => new CameraPostRefused({ reason });

export class CameraPostError extends Schema.TaggedError<CameraPostError>()("CameraPostError", {
  operation: Schema.Literals(["draft", "upload", "finish", "status"]),
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Could not ${this.operation} the post of this video.`;
  }
}
const isRefusal = Schema.is(CameraPostRefused);

export interface PostDraft {
  readonly text: string;
  readonly source?: string | undefined;
  readonly account?: string | undefined;
  readonly phone?: string | undefined;
}
export type PostOutcome =
  | { readonly url?: string | undefined; readonly error?: undefined }
  | { readonly error: string };

/**
 * The post of a filmed video, from its text to the network. The server keeps the text and the file
 * that the owner saw, and gives an agent the upload only after a person approved exactly those.
 */
export const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const takes = yield* CameraTakes.CameraTakes;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const lock = yield* Semaphore.make(1);

  const failing =
    (operation: CameraPostError["operation"]) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.mapError((cause) =>
          isRefusal(cause) ? cause : new CameraPostError({ operation, cause }),
        ),
      );

  const postFile = (take: CameraTakeRecord) => `${take.path}.t3post.json`;
  const readPost = Effect.fnUntraced(function* (take: CameraTakeRecord) {
    const file = postFile(take);
    if (!(yield* fileSystem.exists(file))) return undefined;
    return Option.getOrUndefined(decodePost(yield* fileSystem.readFileString(file)));
  });
  const writePost = Effect.fnUntraced(function* (take: CameraTakeRecord, post: SavedPost) {
    const file = postFile(take);
    yield* fileSystem.writeFileString(`${file}.tmp`, `${encodePost(post)}\n`);
    yield* fileSystem.rename(`${file}.tmp`, file);
  });

  const takeOf = Effect.fnUntraced(function* (threadId: ThreadId) {
    const take = isCameraThread(threadId)
      ? yield* takes.findTake(threadId.slice(CAMERA_THREAD_PREFIX.length))
      : undefined;
    return (
      take ??
      (yield* refuse("Only the conversation of a filmed video can post it. This is another one."))
    );
  });

  const versionOf = Effect.fnUntraced(function* (file: string) {
    const info = yield* fileSystem.stat(file);
    return {
      sizeBytes: Number(info.size),
      modifiedAt: Option.getOrUndefined(info.mtime)?.getTime() ?? 0,
    };
  });

  /** The file to post: the one that was asked for, or else the newest edit, or else the original. */
  const fileOf = Effect.fnUntraced(function* (take: CameraTakeRecord, source: string | undefined) {
    if (source === undefined)
      return yield* takes.editedFile(take.takeId).pipe(
        Effect.map((edited) => edited.outputPath),
        Effect.catchTags({
          CameraTakeEditError: (error) =>
            error.reason === "not-ready" ? Effect.succeed(take.path) : Effect.fail(error),
        }),
      );
    if (!path.isAbsolute(source) || !(yield* fileSystem.exists(source)))
      return yield* refuse("source must be the absolute path of a video that exists.");
    const file = yield* fileSystem.realPath(source);
    if (!isInsideDirectory(yield* fileSystem.realPath(takes.mediaRoot), file))
      return yield* refuse(`source must be a video inside ${takes.mediaRoot}.`);
    return file;
  });

  /** What the owner said about the text that is saved now. */
  const answerTo = Effect.fnUntraced(function* (threadId: ThreadId, { requestId }: SavedPost) {
    const records = yield* threads.getThreadRecords(threadId, ["runtimeRequests", "messages"], {
      messageRoles: ["user"],
    });
    const request = records.runtimeRequests.find((candidate) => candidate.id === requestId);
    // The draft is saved a moment before its question is there.
    if (!request) return { type: "unasked", text: undefined } as const;
    if (request.status === "pending") return { type: "pending", text: undefined } as const;
    const text = writtenAnswer(request.answers);
    if (!text) return { type: "none", text } as const;
    // A person answers from a client. What another agent answers arrives as sent by the server.
    const message = records.messages.find(
      (candidate) => candidate.id === MessageId.make(`async-answer:${requestId}`),
    );
    if (message === undefined || message.creationSource === "server")
      return { type: "stranger", text } as const;
    return { type: verdictOf(text), text } as const;
  });

  const draft = Effect.fn("CameraPosts.draft")(
    function* (threadId: ThreadId, input: PostDraft) {
      const take = yield* takeOf(threadId);
      const step =
        take.steps?.instagram ?? (yield* settings.getSettings).cameraTakes.instagram ?? undefined;
      const account = (input.account ?? step?.account)?.trim().replace(/^@/u, "");
      const phone = (input.phone ?? step?.phone)?.trim();
      if (!account || !phone)
        return yield* refuse(
          "Instagram is not set up for this video. Ask the owner which account and which phone, and pass both.",
        );
      const text = input.text.trim();
      if (!text) return yield* refuse("text is empty.");
      const hashtags = text.match(/#[\p{L}\p{N}_]+/gu)?.length ?? 0;
      if (text.length > TEXT_LIMIT || hashtags > HASHTAG_LIMIT)
        return yield* refuse(
          `Instagram takes up to ${TEXT_LIMIT} characters and ${HASHTAG_LIMIT} hashtags. This text has ${text.length} and ${hashtags}.`,
        );
      const file = yield* fileOf(take, input.source);
      const records = yield* threads.getThreadRecords(threadId, ["runs", "runtimeRequests"], {});
      const run = ThreadManagementService.latestActiveRun(records);
      if (!run?.rootNodeId) return yield* refuse("Only a running turn can ask the owner.");
      const before = yield* readPost(take);
      const round = (before?.round ?? 0) + 1;
      const requestId = RuntimeRequestId.make(`video-post:${take.takeId}:${round}`);
      const share = step?.share ?? true;
      yield* writePost(take, {
        version: 1,
        round,
        requestId,
        status: "asked",
        account,
        phone,
        share,
        text,
        file,
        ...(yield* versionOf(file)),
      });
      const open = records.runtimeRequests.find(
        (request) => request.id === before?.requestId && request.status === "pending",
      );
      if (open)
        yield* threads.dispatch({
          type: "thread.user-input.dismiss",
          commandId: CommandId.make(`${open.id}:replaced`),
          threadId,
          requestId: open.id,
        });
      yield* threads.dispatch({
        type: "user_input_request.record",
        commandId: CommandId.make(`${requestId}:ask`),
        threadId,
        runId: run.id,
        nodeId: run.rootNodeId,
        requestId,
        questions: [
          postQuestion({
            account,
            phone,
            share,
            text,
            fileName: path.basename(file),
            published: before?.status === "published",
          }),
        ],
      });
      return { file };
    },
    lock.withPermits(1),
    failing("draft"),
  );

  const upload = Effect.fn("CameraPosts.upload")(
    function* (threadId: ThreadId) {
      const take = yield* takeOf(threadId);
      const post = yield* readPost(take);
      if (!post) return yield* refuse("There is no post yet. Call draft first.");
      if (post.status === "published")
        return yield* refuse(
          `This post is published already${post.url ? `: ${post.url}` : ""}. Another one needs a new draft and a new approval.`,
        );
      const answer = yield* answerTo(threadId, post);
      if (answer.type !== "approved")
        return yield* refuse(
          {
            unasked: "The owner was not asked about this text. Call draft again.",
            pending:
              "The owner has not answered yet. End your turn: the answer arrives as a message.",
            none: "The owner closed the question without an answer. Do not upload. Draft again only if they ask.",
            declined: "The owner decided not to publish it. Do not upload.",
            changes: `The owner did not approve this text. They answered: ${answer.text ?? ""}`,
            stranger:
              "Only the owner can approve a post, and somebody else answered. Draft it again.",
          }[answer.type],
        );
      const version = yield* versionOf(post.file).pipe(Effect.orElseSucceed(() => undefined));
      if (version?.sizeBytes !== post.sizeBytes || version.modifiedAt !== post.modifiedAt)
        return yield* refuse(
          "The video changed after the owner approved it. Draft it again with the video as it is now.",
        );
      const again = post.uploadStartedAt !== undefined;
      const { error: _error, ...rest } = post;
      yield* writePost(take, {
        ...rest,
        status: "uploading",
        uploadStartedAt: post.uploadStartedAt ?? (yield* Clock.currentTimeMillis),
      });
      const { account, phone, share, text, file } = post;
      return { file, text, account, phone, share, steps: uploadSteps({ ...post, again }) };
    },
    lock.withPermits(1),
    failing("upload"),
  );

  /** How the upload ended. Without a link and without sharing, it waits in the app for the owner. */
  const finish = Effect.fn("CameraPosts.finish")(
    function* (threadId: ThreadId, outcome: PostOutcome) {
      const take = yield* takeOf(threadId);
      const post = yield* readPost(take);
      if (post?.uploadStartedAt === undefined || post.status === "published")
        return yield* refuse("No upload of this video is running. Call upload first.");
      const { error: _error, ...rest } = post;
      const status =
        outcome.error !== undefined
          ? "failed"
          : post.share || outcome.url !== undefined
            ? "published"
            : "ready";
      yield* writePost(take, {
        ...rest,
        status,
        ...(outcome.error === undefined
          ? outcome.url === undefined
            ? {}
            : { url: outcome.url }
          : { error: outcome.error.slice(0, 500) }),
      });
      return { status };
    },
    lock.withPermits(1),
    failing("finish"),
  );

  /** Where the post of a video stands, or null when no text was written for it. */
  const status = Effect.fn("CameraPosts.status")(function* (threadId: ThreadId) {
    const post = yield* readPost(yield* takeOf(threadId));
    if (!post) return null;
    if (post.status !== "asked")
      return {
        status: post.status,
        ...(post.url === undefined ? {} : { url: post.url }),
        ...(post.error === undefined ? {} : { error: post.error }),
      } satisfies CameraTakePost;
    const { type } = yield* answerTo(threadId, post);
    return {
      status: (
        {
          unasked: "writing",
          pending: "asked",
          none: "declined",
          declined: "declined",
          approved: "approved",
          changes: "writing",
          stranger: "writing",
        } as const
      )[type],
    } satisfies CameraTakePost;
  }, failing("status"));

  return { draft, upload, finish, status };
});

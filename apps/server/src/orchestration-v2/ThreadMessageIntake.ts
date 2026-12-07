import { remapComposerContextAttachments } from "@t3tools/shared/composerContextReferences";
import { appendUserInputAttachmentPaths } from "../provider/userInputAttachments.ts";
import {
  AuthProvidersManageScope,
  CommandId,
  MessageId,
  ThreadId,
  type ChatAttachment,
  type OrchestrationV2Command,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { resolveAttachmentPath } from "../attachmentStore.ts";
import { rpcAuthorizationError } from "../auth/RpcAuthorization.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import { gitOptional } from "../topGit/git.ts";
import {
  createTopGitDecisionClient,
  readTopGitDecisionKeysFromEnv,
  TopGitDecisionError,
} from "../topGit/topGitDecisionClient.ts";
import {
  listPendingTopGitIntake,
  replayPendingTopGitIntake,
  triageTopGitEvent,
  type TopGitAutoSplitHandler,
} from "../topGit/topGitIntake.ts";
import { linkTopGitThreads } from "../topGit/topGitGraph.ts";
import { createTopGitTask } from "../topGit/topGitTasks.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";

import * as AttachmentClaims from "./AttachmentClaims.ts";
import { isProviderSignOutPrompt } from "./CommandPolicy.ts";
import * as ThreadLaunch from "./ThreadLaunchService.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

// These failures precede commitCommand; generic dispatch errors can follow commits and remain ambiguous.
function dispatchWasNotAccepted(
  error: Orchestrator.OrchestratorV2Error | ThreadManagement.ThreadManagementError,
) {
  switch (error._tag) {
    case "OrchestratorCommandRejectedError":
    case "OrchestratorThreadAlreadyExistsError":
    case "OrchestratorProjectionError":
    case "OrchestratorProviderAdapterError":
    case "OrchestratorCommandPreviouslyRejectedError":
    case "OrchestratorCommandIdConflictError":
    case "OrchestratorSubagentThreadReadOnlyError":
    case "OrchestratorThreadMovedError":
    case "OrchestratorThreadAboveModeLimitError":
    case "OrchestratorProviderSelectionBusyError":
    case "OrchestratorRuntimeModeAboveCeilingError":
    case "ThreadManagementProviderInstanceDisabledError":
    case "ThreadManagementWorktreeRestoreError":
      return true;
    default:
      return false;
  }
}
const isOrchestratorError = Schema.is(Orchestrator.OrchestratorV2Error);
const isThreadManagementError = Schema.is(ThreadManagement.ThreadManagementError);

const scheduleTopGitMessageIntake = Effect.fn("ThreadMessageIntake.scheduleTopGitMessageIntake")(
  function* (input: {
    readonly threadId: string;
    readonly messageId: string;
    readonly text: string;
    readonly projectId?: string | undefined;
  }) {
    const text = input.text.trim();
    if (text.length === 0) return;
    const { jevKey, geminiKey } = readTopGitDecisionKeysFromEnv();
    if (jevKey.length === 0 && geminiKey.length === 0) return;
    const settingsService = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
    if (Option.isNone(settingsService)) return;
    const settings = yield* settingsService.value.getSettings.pipe(Effect.option);
    if (Option.isNone(settings)) return;
    const topGitRoot = settings.value.topGit.path.trim();
    if (topGitRoot.length === 0) return;
    const magicComposer = settings.value.topGit.magicComposer;
    if (!magicComposer.enabled) return;
    const intakeOptions = {
      splitMode: magicComposer.splitMode,
      minConfidence: magicComposer.minConfidence,
      autoSplitConfidence: magicComposer.autoSplitConfidence,
      instructions: magicComposer.instructions,
    };
    const now = DateTime.formatIso(yield* DateTime.now);
    const ask = createTopGitDecisionClient({ jevKey, geminiKey });
    const threadManagementOpt = yield* Effect.serviceOption(
      ThreadManagement.ThreadManagementService,
    );
    const threadLaunchOpt = yield* Effect.serviceOption(ThreadLaunch.ThreadLaunchService);
    const projectStoreOpt = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);
    const serverEnvOpt = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);

    let resolvedProjectId = input.projectId;
    if (resolvedProjectId === undefined && Option.isSome(threadManagementOpt)) {
      resolvedProjectId = yield* threadManagementOpt.value
        .getShellSnapshot({ threadIds: [ThreadId.make(input.threadId)] })
        .pipe(
          Effect.map((snap) => snap.threads[0]?.projectId),
          Effect.orElseSucceed(() => undefined),
        );
    }
    let projectLabel = "Top Git";
    if (resolvedProjectId !== undefined && Option.isSome(projectStoreOpt)) {
      projectLabel = yield* projectStoreOpt.value.listShells().pipe(
        Effect.map((shells) => {
          const found = shells.find((project) => project.id === resolvedProjectId);
          return found?.title?.trim() || resolvedProjectId;
        }),
        Effect.orElseSucceed(() => resolvedProjectId ?? "Top Git"),
      );
    } else if (resolvedProjectId !== undefined && resolvedProjectId.trim().length > 0) {
      projectLabel = resolvedProjectId;
    }

    const environmentId = Option.isSome(serverEnvOpt)
      ? yield* serverEnvOpt.value.getEnvironmentId.pipe(Effect.orElseSucceed(() => null))
      : null;
    const sourceMessageLink =
      environmentId !== null
        ? `t3-thread://v2/${environmentId}/${input.threadId}`
        : `t3-thread://v1/${input.threadId}`;
    const owner = "owner";

    const services = yield* Effect.context<never>();
    const runWithServices = Effect.runPromiseWith(services);
    const onAutoSplit: TopGitAutoSplitHandler | undefined =
      Option.isSome(threadManagementOpt) && Option.isSome(threadLaunchOpt)
        ? async ({
            root,
            event,
            decisionId,
            topics,
            isCancelled,
            markTopicAttempted,
            priorAttemptedTopicIds,
          }) => {
            const tm = threadManagementOpt.value;
            const launcher = threadLaunchOpt.value;
            const createdThreadIds: string[] = [];
            const createdTaskIds: string[] = [];
            const createdEdgeIds: string[] = [];
            const topicThreadIds: Record<string, string> = {};
            const topicTaskIds: Record<string, string> = {};
            const splitOutSummaries: string[] = [];
            const splitOutTopicIds = new Set<string>();
            const sourceShell =
              event.sourceThreadId !== null
                ? await runWithServices(
                    tm.getShellSnapshot({ threadIds: [ThreadId.make(event.sourceThreadId)] }).pipe(
                      Effect.map((snap) => snap.threads[0] ?? null),
                      Effect.orElseSucceed(() => null),
                    ),
                  )
                : null;
            let splitBaseRef: string | null = null;
            if (sourceShell !== null) {
              let cwd = sourceShell.worktreePath;
              if (cwd === null && Option.isSome(projectStoreOpt)) {
                const shells = await runWithServices(
                  projectStoreOpt.value.listShells().pipe(Effect.orElseSucceed(() => [])),
                );
                cwd = shells.find((p) => p.id === sourceShell.projectId)?.workspaceRoot ?? null;
              }
              if (cwd !== null && cwd.trim().length > 0) {
                splitBaseRef =
                  gitOptional(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"])?.trim() ||
                  gitOptional(cwd, ["rev-parse", "--verify", "HEAD"])?.trim() ||
                  null;
              }
              if (
                splitBaseRef === null &&
                sourceShell.branch !== null &&
                sourceShell.branch.trim().length > 0
              ) {
                splitBaseRef = sourceShell.branch.trim();
              }
            }
            let usedIsolatedWorktrees = false;
            for (const topic of topics) {
              if (isCancelled() && !priorAttemptedTopicIds.has(topic.id)) {
                continue;
              }
              markTopicAttempted(topic.id);
              let topicThreadId = event.sourceThreadId;
              if (topic.targetAction === "new-thread") {
                if (sourceShell === null) {
                  throw new TopGitDecisionError({
                    message: "Source thread could not be loaded for auto-split.",
                  });
                }
                const workspaceStrategy =
                  magicComposer.splitWorktrees && splitBaseRef !== null
                    ? ({ type: "worktree", baseRef: splitBaseRef } as const)
                    : ({ type: "root" } as const);
                if (workspaceStrategy.type === "worktree") {
                  usedIsolatedWorktrees = true;
                }
                const launched = await runWithServices(
                  launcher.launch({
                    commandId: CommandId.make(`topgit-split:${event.sourceEventId}:${topic.id}`),
                    projectId: sourceShell.projectId,
                    title: topic.title,
                    titleRenamed: true,
                    createdBy: "user",
                    creationSource: "server",
                    modelSelection: sourceShell.modelSelection,
                    runtimeMode: sourceShell.runtimeMode,
                    interactionMode: sourceShell.interactionMode,
                    workspaceStrategy,
                    initialMessage: {
                      text: topic.excerpt,
                      attachments: [],
                    },
                  }),
                );
                // Record the already-launched thread so Top Git never loses track of a live child,
                // then stop before launching any further topics if cancelled.
                topicThreadId = launched.threadId;
                createdThreadIds.push(launched.threadId);
                topicThreadIds[topic.id] = launched.threadId;
                splitOutTopicIds.add(topic.id);
                splitOutSummaries.push(
                  environmentId !== null
                    ? `- [${topic.title}](t3-thread://v2/${environmentId}/${launched.threadId})`
                    : `- ${topic.title} (thread ${launched.threadId})`,
                );
                if (event.sourceThreadId !== null) {
                  const edge = linkTopGitThreads({
                    root,
                    sourceThreadId: launched.threadId,
                    targetThreadId: event.sourceThreadId,
                    kind: "split_from",
                    reason: `Auto-split topic (${topic.conciseTitle ?? topic.title})`,
                    decisionId,
                    confidence: topic.confidence,
                    now: event.now,
                  });
                  createdEdgeIds.push(edge.id);
                }
              }
              if (topicThreadId !== null && topicThreadIds[topic.id] === undefined) {
                topicThreadIds[topic.id] = topicThreadId;
              }
              const createdTask = createTopGitTask({
                root,
                title: topic.title,
                ...(topic.conciseTitle ? { conciseTitle: topic.conciseTitle } : {}),
                requestText: topic.excerpt,
                projectLabel: event.projectLabel,
                kind: topic.kind,
                owner: event.owner,
                sourceMessageLink: event.sourceMessageLink,
                sourceThreadId: topicThreadId,
                sourceEventId: `${event.sourceEventId}:${topic.id}`,
                decisionId,
                executingThreadIds: topicThreadId ? [topicThreadId] : [],
                now: event.now,
              });
              createdTaskIds.push(createdTask.task.id);
              topicTaskIds[topic.id] = createdTask.task.id;
              if (topicThreadId !== null && topicThreadIds[topic.id] === undefined) {
                topicThreadIds[topic.id] = topicThreadId;
              }
            }
            for (let i = 0; i < createdThreadIds.length; i += 1) {
              for (let j = i + 1; j < createdThreadIds.length; j += 1) {
                const siblingEdge = linkTopGitThreads({
                  root,
                  sourceThreadId: createdThreadIds[i]!,
                  targetThreadId: createdThreadIds[j]!,
                  kind: "related_to",
                  reason: "Co-split from the same prompt",
                  decisionId,
                  now: event.now,
                });
                createdEdgeIds.push(siblingEdge.id);
              }
            }
            // Retain every topic that was never handed to a child (including topics skipped on cancel).
            const retainedSummaries = topics
              .filter((topic) => !splitOutTopicIds.has(topic.id))
              .map((topic) => topic.title);
            if (
              splitOutSummaries.length > 0 &&
              sourceShell !== null &&
              sourceShell.archivedAt === null
            ) {
              const steerCommandId = CommandId.make(`topgit-split-steer:${event.sourceEventId}`);
              const locationNote = usedIsolatedWorktrees ? " in their own worktrees" : "";
              const steerText = [
                `[Top Git scope update] The following topic(s) were automatically split into dedicated threads${locationNote}. Do NOT work on them in this thread:`,
                ...splitOutSummaries,
                ...(retainedSummaries.length > 0
                  ? ["", "Focus this thread only on:", ...retainedSummaries.map((t) => `- ${t}`)]
                  : []),
              ].join("\n");
              await runWithServices(
                tm
                  .sendToThread({
                    projectId: sourceShell.projectId,
                    commandId: steerCommandId,
                    threadId: sourceShell.id,
                    messageId: MessageId.make(steerCommandId),
                    text: steerText,
                    attachments: [],
                    mode: "auto",
                    createdBy: "system",
                    creationSource: "server",
                  })
                  .pipe(
                    Effect.catchTags({ ThreadManagementThreadArchivedError: () => Effect.void }),
                  ),
              );
            }
            return {
              createdThreadIds,
              createdTaskIds,
              createdEdgeIds,
              topicThreadIds,
              topicTaskIds,
            };
          }
        : undefined;
    yield* Effect.forkDetach(
      Effect.tryPromise({
        try: async (signal) => {
          await triageTopGitEvent({
            root: topGitRoot,
            event: {
              sourceEventId: input.messageId,
              origin: "thread-message",
              text,
              projectLabel,
              owner,
              sourceMessageLink,
              sourceThreadId: input.threadId,
              now,
            },
            ask,
            options: intakeOptions,
            ...(onAutoSplit ? { onAutoSplit } : {}),
            signal,
          });
          if (listPendingTopGitIntake(topGitRoot).length > 0) {
            await replayPendingTopGitIntake({
              root: topGitRoot,
              ask,
              options: intakeOptions,
              ...(onAutoSplit ? { onAutoSplit } : {}),
              signal,
            });
          }
        },
        catch: (cause) =>
          new TopGitDecisionError({
            message: cause instanceof Error ? cause.message : String(cause),
          }),
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Top Git background intake failed", {
            threadId: input.threadId,
            messageId: input.messageId,
            error,
          }),
        ),
      ),
    );
  },
);

const releaseUnusedClaims = Effect.fn("ThreadMessageIntake.releaseUnusedClaims")(function* (
  claimedPaths: ReadonlyArray<string>,
  accepted: ReadonlyArray<ChatAttachment>,
) {
  if (claimedPaths.length === 0) return;
  const config = yield* ServerConfig.ServerConfig;
  const retained = new Set(
    accepted.flatMap((attachment) => {
      const path = resolveAttachmentPath({
        attachmentsDir: config.attachmentsDir,
        attachment,
      });
      return path ? [path, `${path}.txt`] : [];
    }),
  );
  yield* AttachmentClaims.releaseClaimedAttachments(
    claimedPaths.filter((path) => !retained.has(path)),
  );
});

/**
 * A guest message goes out with the files the guest attached, never ones a client names. They
 * are already the thread's attachments. A message no longer waiting gets none; the orchestrator
 * then refuses or replays the send.
 */
const withGuestAttachments = Effect.fn("ThreadMessageIntake.withGuestAttachments")(function* (
  command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
) {
  if (command.guestMessageId === undefined) return command;
  const threads = yield* ThreadManagement.ThreadManagementService;
  // Only the thread record is needed; the window keeps the read small.
  const { projection } = yield* threads
    .getThreadSnapshotWindow(command.threadId, { rowLimit: 1 })
    .pipe(
      Effect.mapError(
        (cause) =>
          new AttachmentClaims.AttachmentClaimError({
            message: "Failed to read the guest message.",
            cause,
          }),
      ),
    );
  const message = projection.thread.guestShare?.messages.find(
    (candidate) => candidate.id === command.guestMessageId && candidate.status === "pending",
  );
  return { ...command, attachments: message?.attachments ?? [] };
});

/**
 * For a caller without `providers:manage`. An edit that omits `attachments` keeps the queued
 * ones, so `/logout` signs out only when the queued message has none. The edit goes on with
 * the files read here, so an edit racing this one cannot strip them afterwards.
 */
export const withQueuedAttachmentsOnSignOutText = Effect.fn(
  "ThreadMessageIntake.withQueuedAttachmentsOnSignOutText",
)(function* (command: Extract<OrchestrationV2Command, { readonly type: "queued-run.edit" }>) {
  if (
    command.attachments !== undefined ||
    !isProviderSignOutPrompt({ text: command.text, attachments: [] })
  ) {
    return command;
  }
  const threads = yield* ThreadManagement.ThreadManagementService;
  // A retry of an accepted edit replays its receipt, even after its run left the queue.
  if (yield* threads.hasReceipt(command.commandId)) return command;
  const { runs } = yield* threads.getThreadRecords(command.threadId, ["runs"], {
    runIds: [command.runId],
  });
  const queuedRun = runs.find((run) => run.id === command.runId && run.status === "queued");
  const attachments =
    queuedRun === undefined
      ? []
      : ((yield* threads.getMessagesById(command.threadId, [queuedRun.userMessageId])).get(
          queuedRun.userMessageId,
        )?.attachments ?? []);
  if (attachments.length === 0) return yield* rpcAuthorizationError(AuthProvidersManageScope);
  return { ...command, attachments };
});

/**
 * `sender.managesProviders` is whether the caller holds `providers:manage`. RPC authorization
 * has already checked every command whose payload shows a provider sign-out; a queued edit
 * that keeps its attachments is the one case decided here.
 */
export const dispatchCommand = Effect.fn("ThreadMessageIntake.dispatchCommand")(function* (
  incoming: OrchestrationV2Command,
  sender: { readonly managesProviders: boolean },
) {
  const command =
    incoming.type === "message.dispatch"
      ? yield* withGuestAttachments(incoming)
      : incoming.type === "queued-run.edit" && !sender.managesProviders
        ? yield* withQueuedAttachmentsOnSignOutText(incoming)
        : incoming;
  const threads = yield* ThreadManagement.ThreadManagementService;
  if (command.type === "runtime-request.respond" && command.attachmentsByQuestionId) {
    const config = yield* ServerConfig.ServerConfig;
    const incomingByQuestionId = command.attachmentsByQuestionId;
    yield* AttachmentClaims.validateAttachmentLimits(Object.values(incomingByQuestionId).flat());
    const claimedPaths: string[] = [];
    const prepared = yield* Effect.gen(function* () {
      const attachmentsByQuestionId: import("@t3tools/contracts").UserInputAttachments = {};
      for (const [questionId, attachments] of Object.entries(incomingByQuestionId)) {
        const claimed = yield* AttachmentClaims.claimPendingAttachments({
          threadId: command.threadId,
          attachments,
        });
        claimedPaths.push(...claimed.claimedPaths);
        Object.defineProperty(attachmentsByQuestionId, questionId, {
          value: claimed.attachments,
          enumerable: true,
        });
      }
      // An answer by message carries its files as message attachments, not paths in its text.
      const { runtimeRequests } = yield* threads
        .getThreadRecords(command.threadId, ["runtimeRequests"], {
          runtimeRequestStatuses: ["pending"],
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new AttachmentClaims.AttachmentClaimError({
                message: "Failed to read the question.",
                cause,
              }),
          ),
        );
      const answersByMessage =
        runtimeRequests.find((request) => request.id === command.requestId)?.responseCapability
          .type === "message";
      const answers = answersByMessage
        ? (command.answers ?? {})
        : yield* appendUserInputAttachmentPaths({
            answers: command.answers ?? {},
            attachmentsByQuestionId,
            attachmentsDir: config.attachmentsDir,
          }).pipe(
            Effect.mapError(
              (cause) => new AttachmentClaims.AttachmentClaimError({ message: cause.issue }),
            ),
          );
      return { answers, attachmentsByQuestionId };
    }).pipe(Effect.onError(() => AttachmentClaims.releaseClaimedAttachments(claimedPaths)));
    return yield* threads
      .dispatch({
        ...command,
        answers: prepared.answers,
        attachmentsByQuestionId: prepared.attachmentsByQuestionId,
      })
      .pipe(
        Effect.tap((result) => {
          // Replayed receipts refer to the first answer; release this attempt's unused copies only with a resolved item.
          // Missing questionAnswer means no accepted attachments; missing resolution leaves delivery ambiguous.
          const answeredItems = result.storedEvents.flatMap(({ event }) =>
            event.type === "turn-item.updated" &&
            event.payload.type === "user_input_request" &&
            event.payload.requestId === command.requestId
              ? [event.payload]
              : [],
          );
          return answeredItems.length > 0
            ? releaseUnusedClaims(
                claimedPaths,
                answeredItems.flatMap((item) =>
                  item.questionAnswer === undefined
                    ? []
                    : Object.values(item.questionAnswer.attachmentsByQuestionId).flat(),
                ),
              )
            : Effect.void;
        }),
        Effect.tapError((error) =>
          dispatchWasNotAccepted(error)
            ? AttachmentClaims.releaseClaimedAttachments(claimedPaths)
            : Effect.void,
        ),
      );
  }
  if (
    command.type !== "message.dispatch" &&
    (command.type !== "queued-run.edit" || command.attachments === undefined)
  )
    return yield* threads.dispatch(command);
  // An accepted edit's retry replays its receipt even if a later cleanup removed its files.
  if (command.type === "queued-run.edit" && !(yield* threads.hasReceipt(command.commandId))) {
    const config = yield* ServerConfig.ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    // A stale view can keep a file that another client's edit dropped and deleted.
    for (const attachment of command.attachments ?? []) {
      if (AttachmentClaims.attachmentIsPendingUpload(attachment)) continue;
      const path = resolveAttachmentPath({ attachmentsDir: config.attachmentsDir, attachment });
      if (
        path !== null &&
        !(yield* fileSystem.exists(path).pipe(Effect.orElseSucceed(() => false)))
      ) {
        return yield* new AttachmentClaims.AttachmentClaimError({
          message: `Attachment '${attachment.name}' cannot be sent: attachment not found.`,
        });
      }
    }
  }
  const claimed = yield* AttachmentClaims.claimPendingAttachments({
    threadId: command.threadId,
    attachments: command.attachments ?? [],
  });
  return yield* threads
    .dispatch({
      ...command,
      attachments: claimed.attachments,
      ...(command.context
        ? {
            context: remapComposerContextAttachments(
              command.context,
              command.attachments ?? [],
              claimed.attachments,
            ),
          }
        : {}),
    })
    .pipe(
      Effect.tap((result) =>
        Effect.all([
          releaseUnusedClaims(
            claimed.claimedPaths,
            result.storedEvents.flatMap(({ event }) =>
              event.type === "message.updated" ? event.payload.attachments : [],
            ),
          ),
          command.type === "message.dispatch" &&
          command.createdBy !== "agent" &&
          command.createdBy !== "system" &&
          command.creationSource !== "mcp" &&
          command.creationSource !== "server"
            ? (() => {
                const acceptedUserMessage = result.storedEvents.findLast(
                  ({ event }) => event.type === "message.updated" && event.payload.role === "user",
                );
                const acceptedText =
                  acceptedUserMessage?.event.type === "message.updated"
                    ? acceptedUserMessage.event.payload.text
                    : command.text;
                const acceptedMessageId =
                  acceptedUserMessage?.event.type === "message.updated"
                    ? acceptedUserMessage.event.payload.id
                    : command.messageId;
                return scheduleTopGitMessageIntake({
                  threadId: command.threadId,
                  messageId: acceptedMessageId,
                  text: acceptedText,
                });
              })()
            : Effect.void,
        ]),
      ),
      Effect.tapError((error) =>
        dispatchWasNotAccepted(error)
          ? AttachmentClaims.releaseClaimedAttachments(claimed.claimedPaths)
          : Effect.void,
      ),
    );
});

export const sendToThread = Effect.fn("ThreadMessageIntake.sendToThread")(function* (
  input: ThreadManagement.ThreadManagementSendInput,
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const claimed = yield* AttachmentClaims.claimPendingAttachments(input);
  return yield* threads.sendToThread({ ...input, attachments: claimed.attachments }).pipe(
    Effect.tap((result) =>
      Effect.all([
        releaseUnusedClaims(claimed.claimedPaths, result.message.attachments),
        input.createdBy === "user" &&
        input.creationSource !== "mcp" &&
        input.creationSource !== "server" &&
        !input.commandId.startsWith("topgit-split")
          ? scheduleTopGitMessageIntake({
              threadId: input.threadId,
              messageId: result.message.id,
              text: result.message.text || input.text,
              projectId: input.projectId,
            })
          : Effect.void,
      ]),
    ),
    Effect.tapError((error) =>
      dispatchWasNotAccepted(error)
        ? AttachmentClaims.releaseClaimedAttachments(claimed.claimedPaths)
        : Effect.void,
    ),
  );
});

export const launchThread = Effect.fn("ThreadMessageIntake.launchThread")(function* (
  input: ThreadLaunch.ThreadLaunchInput,
) {
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  yield* AttachmentClaims.validateAttachmentLimits(input.initialMessage?.attachments ?? []);
  const scheduleLaunchIntake = Effect.fn("ThreadMessageIntake.scheduleLaunchIntake")(function* (
    result: ThreadLaunch.ThreadLaunchResult,
  ) {
    if (
      input.commandId.startsWith("topgit-split:") ||
      input.createdBy !== "user" ||
      input.creationSource === "mcp" ||
      input.creationSource === "server"
    ) {
      return;
    }
    const requestedMessageId = input.initialMessage?.messageId;
    const requestedText = input.initialMessage?.text?.trim() ?? "";
    if (input.initialMessage === undefined || requestedText.length === 0) {
      return;
    }
    const userMessages = result.projection.messages.filter(
      (message) =>
        message.role === "user" &&
        (message.createdBy === undefined || message.createdBy === "user"),
    );
    const acceptedUserMessage =
      requestedMessageId !== undefined
        ? userMessages.find((message) => message.id === requestedMessageId)
        : userMessages[0]?.text.trim() === requestedText
          ? userMessages[0]
          : undefined;
    const acceptedText = (acceptedUserMessage?.text ?? "").trim();
    if (acceptedText.length === 0 || acceptedUserMessage === undefined) return;
    yield* scheduleTopGitMessageIntake({
      threadId: result.threadId,
      messageId: acceptedUserMessage.id,
      text: acceptedText,
      projectId: input.projectId,
    });
  });
  if (!input.initialMessage?.attachments.some(AttachmentClaims.attachmentIsPendingUpload)) {
    return yield* launches.launch(input).pipe(Effect.tap(scheduleLaunchIntake));
  }
  if (input.threadId === undefined) {
    return yield* new AttachmentClaims.AttachmentClaimError({
      message: "Uploaded attachments need a thread id at launch.",
    });
  }
  const claimed = yield* AttachmentClaims.claimPendingAttachments({
    threadId: input.threadId,
    attachments: input.initialMessage.attachments,
  });
  return yield* launches
    .launch({
      ...input,
      initialMessage: {
        ...input.initialMessage,
        attachments: claimed.attachments,
        ...(input.initialMessage.context
          ? {
              context: remapComposerContextAttachments(
                input.initialMessage.context,
                input.initialMessage.attachments,
                claimed.attachments,
              ),
            }
          : {}),
      },
    })
    .pipe(
      Effect.tap((result) =>
        Effect.all([
          releaseUnusedClaims(
            claimed.claimedPaths,
            result.projection.messages.flatMap((message) => message.attachments),
          ),
          scheduleLaunchIntake(result),
        ]),
      ),
      Effect.tapError((error) => {
        if (error._tag === "ThreadManagementProviderInstanceDisabledError") {
          return AttachmentClaims.releaseClaimedAttachments(claimed.claimedPaths);
        }
        // Project/receipt reads precede dispatch; create-thread errors can wrap post-message reads and prove nothing alone.
        const notAccepted =
          error.operation === "resolve-project" ||
          error.operation === "read-receipt" ||
          ((error.operation === "create-thread" || error.operation === "dispatch-message") &&
            (isOrchestratorError(error.cause) || isThreadManagementError(error.cause)) &&
            // Projection errors under create-thread can occur after the message commit.
            (error.operation !== "create-thread" ||
              error.cause._tag !== "OrchestratorProjectionError") &&
            dispatchWasNotAccepted(error.cause));
        return notAccepted
          ? AttachmentClaims.releaseClaimedAttachments(claimed.claimedPaths)
          : Effect.void;
      }),
    );
});

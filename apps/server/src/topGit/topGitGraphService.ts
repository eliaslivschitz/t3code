import {
  CommandId,
  MessageId,
  ThreadId,
  threadTagText,
  TopGitGraphOperationError,
  type OrchestrationV2ThreadShell,
  type TopGitClearIntakeHistoryResult,
  type TopGitConfirmSplitInput,
  type TopGitConfirmSplitResult,
  type TopGitDryRunIntakeInput,
  type TopGitDryRunIntakeResult,
  type TopGitGraphInput,
  type TopGitGraphSnapshot,
  type TopGitIntakeHistoryInput,
  type TopGitIntakeHistoryResult,
  type TopGitIntakePreviewEvent,
  type TopGitIntakeSplitTopic,
  type TopGitLinkThreadsInput,
  type TopGitSubscribeIntakePreviewInput,
  type TopGitThreadEdge,
  type TopGitUnlinkThreadsInput,
} from "@t3tools/contracts";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { gitOptional } from "./git.ts";
import {
  buildTopGitThreadGraph,
  linkTopGitThreads,
  unlinkTopGitThreads,
  type TopGitGraphThreadInput,
} from "./topGitGraph.ts";
import {
  cancelActiveTopGitIntakePreview,
  claimPendingTopGitSplit,
  listActiveTopGitIntakePreviews,
  markTopGitIntakePreviewCancelled,
  peekActiveTopGitIntakePreview,
  publishTopGitIntakePreview,
  releasePendingTopGitSplit,
  restorePendingTopGitSplit,
  subscribeTopGitIntakePreviews,
  unmarkTopGitIntakePreviewCancelled,
} from "./topGitPreviewHub.ts";
import {
  createTopGitDecisionClient,
  readTopGitDecisionKeysFromEnv,
} from "./topGitDecisionClient.ts";
import {
  clearTopGitIntakeHistory,
  dryRunTopGitIntake,
  extractSourceEventIdFromPreviewId,
  listTopGitIntakeHistory,
  markTopGitIntakeEventDone,
  restorePendingTopGitConfirmations,
} from "./topGitIntake.ts";
import { appendTopGitOutcome, createTopGitTask } from "./topGitTasks.ts";

const isGraphOperationError = Schema.is(TopGitGraphOperationError);

function toGraphError(cause: unknown, fallback: string): TopGitGraphOperationError {
  if (isGraphOperationError(cause)) return cause;
  return new TopGitGraphOperationError({
    message: cause instanceof Error && cause.message.trim().length > 0 ? cause.message : fallback,
  });
}

function shellToGraphThread(
  shell: OrchestrationV2ThreadShell,
  projectTitles: ReadonlyMap<string, string>,
): TopGitGraphThreadInput {
  const parentThreadId =
    shell.lineage.relationshipToParent === "subagent"
      ? shell.lineage.parentThreadId
      : (shell.delegatedFrom?.threadId ?? null);
  const forkedFromThreadId =
    shell.lineage.relationshipToParent === "fork"
      ? shell.lineage.parentThreadId
      : shell.forkedFrom?.type === "run"
        ? shell.forkedFrom.threadId
        : null;
  const prUrl =
    shell.linkedPullRequest?.url ??
    shell.branchPullRequest?.url ??
    shell.pullRequests?.[0]?.url ??
    null;
  const summary = shell.latestVisibleMessage?.text?.trim().slice(0, 220) ?? null;
  // A topic tag counts by its name, so threads that merely have topics do not look related.
  const tags = shell.tags?.map((tag) => threadTagText(String(tag))) ?? [];
  return {
    id: shell.id,
    projectId: shell.projectId,
    projectTitle: projectTitles.get(shell.projectId) ?? shell.projectId,
    title: shell.title,
    summary: summary && summary.length > 0 ? summary : null,
    status: shell.status,
    model: shell.modelSelection.model,
    tags,
    archived: shell.archivedAt !== null,
    parentThreadId,
    forkedFromThreadId,
    branch: shell.branch,
    worktreePath: shell.worktreePath,
    prUrl,
    updatedAt: DateTime.formatIso(shell.updatedAt),
  };
}

const ensureThreadGraphEnabled: Effect.Effect<
  void,
  TopGitGraphOperationError,
  FeatureFlags.FeatureFlags
> = Effect.flatMap(FeatureFlags.FeatureFlags, (flags) =>
  flags.threadGraph
    ? Effect.void
    : Effect.fail(new TopGitGraphOperationError({ message: "Thread graph is disabled." })),
);

export const getTopGitGraph = Effect.fn("TopGitGraphService.getGraph")(function* (
  input: TopGitGraphInput,
): Effect.fn.Return<
  TopGitGraphSnapshot,
  TopGitGraphOperationError,
  | FeatureFlags.FeatureFlags
  | ServerSettings.ServerSettingsService
  | ProjectStore.ProjectStoreV2
  | ThreadManagement.ThreadManagementService
> {
  yield* ensureThreadGraphEnabled;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;

  const settings = yield* settingsService.getSettings.pipe(
    Effect.mapError((cause) => toGraphError(cause, "Failed to read Top Git settings.")),
  );
  const projectShells = yield* projects
    .listShells()
    .pipe(Effect.mapError((cause) => toGraphError(cause, "Failed to list projects.")));
  const projectTitles = new Map(projectShells.map((project) => [project.id, project.title]));

  const activeSnapshot = yield* threads
    .getShellSnapshot({ location: "active" })
    .pipe(Effect.mapError((cause) => toGraphError(cause, "Failed to read active threads.")));
  const archiveSnapshot = yield* threads
    .getShellSnapshot({ location: "archive" })
    .pipe(Effect.mapError((cause) => toGraphError(cause, "Failed to read archived threads.")));

  const includedShells: OrchestrationV2ThreadShell[] = [];
  const excludedThreadIds = new Set<string>();
  const includeArchived = input.includeArchived === true;
  const seenShellIds = new Set<string>();

  for (const shell of [
    ...archiveSnapshot.archivedThreads,
    ...archiveSnapshot.threads,
    ...activeSnapshot.threads,
  ]) {
    if (seenShellIds.has(shell.id)) continue;
    seenShellIds.add(shell.id);
    const isArchived = shell.archivedAt !== null;
    const excluded =
      shell.deletedAt !== null ||
      (isArchived && !includeArchived) ||
      (input.projectId !== undefined && shell.projectId !== input.projectId);
    if (excluded) {
      excludedThreadIds.add(shell.id);
    } else {
      includedShells.push(shell);
    }
  }
  const graphThreads = includedShells.map((shell) => shellToGraphThread(shell, projectTitles));
  const now = DateTime.formatIso(yield* DateTime.now);
  return yield* Effect.try({
    try: () =>
      buildTopGitThreadGraph({
        root: settings.topGit.path,
        threads: graphThreads,
        excludedThreadIds,
        projectFilterActive: input.projectId !== undefined,
        knownOnly: true,
        now,
      }),
    catch: (cause) => toGraphError(cause, "Failed to build Top Git thread graph."),
  });
});

export const linkTopGitGraphThreads = Effect.fn("TopGitGraphService.linkThreads")(function* (
  input: TopGitLinkThreadsInput,
): Effect.fn.Return<
  TopGitThreadEdge,
  TopGitGraphOperationError,
  FeatureFlags.FeatureFlags | ServerSettings.ServerSettingsService
> {
  yield* ensureThreadGraphEnabled;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const settings = yield* settingsService.getSettings.pipe(
    Effect.mapError((cause) => toGraphError(cause, "Failed to read Top Git settings.")),
  );
  const root = settings.topGit.path.trim();
  if (root.length === 0) {
    return yield* new TopGitGraphOperationError({
      message: "Top Git repository path is not configured.",
    });
  }
  const now = DateTime.formatIso(yield* DateTime.now);
  return yield* Effect.try({
    try: () =>
      linkTopGitThreads({
        root,
        sourceThreadId: input.sourceThreadId,
        targetThreadId: input.targetThreadId,
        kind: input.kind,
        ...(input.reason ? { reason: input.reason } : {}),
        ...(input.decisionId ? { decisionId: input.decisionId } : {}),
        now,
      }),
    catch: (cause) => toGraphError(cause, "Failed to link threads in Top Git."),
  });
});

export const unlinkTopGitGraphThreads = Effect.fn("TopGitGraphService.unlinkThreads")(function* (
  input: TopGitUnlinkThreadsInput,
): Effect.fn.Return<
  { readonly removed: boolean },
  TopGitGraphOperationError,
  FeatureFlags.FeatureFlags | ServerSettings.ServerSettingsService
> {
  yield* ensureThreadGraphEnabled;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const settings = yield* settingsService.getSettings.pipe(
    Effect.mapError((cause) => toGraphError(cause, "Failed to read Top Git settings.")),
  );
  const root = settings.topGit.path.trim();
  if (root.length === 0) {
    return { removed: false };
  }
  const now = DateTime.formatIso(yield* DateTime.now);
  return yield* Effect.try({
    try: () => unlinkTopGitThreads({ root, edgeId: input.edgeId, now }),
    catch: (cause) => toGraphError(cause, "Failed to unlink threads in Top Git."),
  });
});

export const confirmTopGitIntakeSplit = Effect.fn("TopGitGraphService.confirmSplit")(function* (
  input: TopGitConfirmSplitInput,
): Effect.fn.Return<
  TopGitConfirmSplitResult,
  TopGitGraphOperationError,
  ThreadManagement.ThreadManagementService | ThreadLaunch.ThreadLaunchService
> {
  const now = DateTime.formatIso(yield* DateTime.now);
  if (
    input.action === "confirm" &&
    input.selectedTopicIds !== undefined &&
    input.selectedTopicIds.length === 0
  ) {
    return yield* new TopGitGraphOperationError({
      message: "Select at least one topic to split.",
    });
  }

  const claim = claimPendingTopGitSplit(input.previewId, input.threadId);
  if (claim.status === "thread-mismatch") {
    return yield* new TopGitGraphOperationError({
      message: "Routing preview does not belong to this thread.",
    });
  }
  if (claim.status === "busy") {
    return yield* new TopGitGraphOperationError({
      message: "Routing preview is already being processed.",
    });
  }
  if (claim.status === "missing") {
    if (input.action === "dismiss") {
      const peeked = peekActiveTopGitIntakePreview(input.previewId, input.threadId);
      if (peeked.status === "thread-mismatch") {
        return yield* new TopGitGraphOperationError({
          message: "Routing preview does not belong to this thread.",
        });
      }
      if (peeked.status === "active") {
        // Completed routing cards are informational only; dismissing clears the card without touching the queue.
        if (peeked.phase === "done") {
          publishTopGitIntakePreview({
            previewId: input.previewId,
            threadId: input.threadId,
            sourceEventId: peeked.sourceEventId,
            phase: "dismissed",
            requiresConfirm: false,
            questions: [],
            topics: [],
            summary: null,
            updatedAt: now,
          });
          return {
            previewId: input.previewId,
            action: input.action,
            createdThreadIds: [],
            createdTaskIds: [],
            createdEdgeIds: [],
          };
        }
        // Set the lock-free cancellation flag immediately so in-flight routing observes it right away.
        markTopGitIntakePreviewCancelled(input.previewId);
        // Only mark terminal chat-only immediately during pre-routing triage; during active
        // routing a child launch may already be committed, so let triage finish or replay reconcile it.
        if (peeked.phase !== "routing") {
          let topGitRoot = peeked.root?.trim() ?? "";
          if (topGitRoot.length === 0) {
            const settingsOpt = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
            if (Option.isSome(settingsOpt)) {
              const settings = yield* settingsOpt.value.getSettings.pipe(
                Effect.tapError(() =>
                  Effect.sync(() => unmarkTopGitIntakePreviewCancelled(input.previewId)),
                ),
                Effect.mapError((cause) => toGraphError(cause, "Failed to read Top Git settings.")),
              );
              topGitRoot = settings.topGit.path.trim();
            }
          }
          if (topGitRoot.length > 0) {
            yield* Effect.tryPromise({
              try: () =>
                markTopGitIntakeEventDone({
                  root: topGitRoot,
                  sourceEventId: peeked.sourceEventId,
                  outcome: { action: "chat-only", confidence: 0 },
                  userAction: "dismissed",
                  now,
                }),
              catch: (cause) => toGraphError(cause, "Failed to persist routing cancellation."),
            }).pipe(
              Effect.tapError(() =>
                Effect.sync(() => unmarkTopGitIntakePreviewCancelled(input.previewId)),
              ),
            );
          }
        }
        cancelActiveTopGitIntakePreview(input.previewId, input.threadId, now);
        return {
          previewId: input.previewId,
          action: input.action,
          createdThreadIds: [],
          createdTaskIds: [],
          createdEdgeIds: [],
        };
      }
    }
    // Stale client card from another device or reconnect: publish dismissed so the card clears.
    publishTopGitIntakePreview({
      previewId: input.previewId,
      threadId: input.threadId,
      sourceEventId: extractSourceEventIdFromPreviewId(input.previewId),
      phase: "dismissed",
      requiresConfirm: false,
      questions: [],
      topics: [],
      summary: null,
      updatedAt: now,
    });
    return {
      previewId: input.previewId,
      action: input.action,
      createdThreadIds: [],
      createdTaskIds: [],
      createdEdgeIds: [],
    };
  }

  const pending = claim.entry;
  let released = false;
  const restoreIfUnreleased = () => {
    if (!released) {
      restorePendingTopGitSplit(pending.previewId, now);
    }
  };

  return yield* Effect.gen(function* () {
    if (input.action === "dismiss") {
      yield* Effect.tryPromise({
        try: () =>
          markTopGitIntakeEventDone({
            root: pending.root,
            sourceEventId: pending.sourceEventId,
            outcome: { action: "chat-only", confidence: 0 },
            userAction: "dismissed",
            now,
          }),
        catch: (cause) => toGraphError(cause, "Failed to update intake queue."),
      });
      released = true;
      releasePendingTopGitSplit(pending.previewId);
      publishTopGitIntakePreview({
        previewId: pending.previewId,
        threadId: ThreadId.make(pending.threadId),
        sourceEventId: pending.sourceEventId,
        phase: "dismissed",
        ...(pending.decisionId ? { decisionId: pending.decisionId } : {}),
        requiresConfirm: false,
        questions: [],
        topics: [],
        summary: null,
        updatedAt: now,
      });
      return {
        previewId: pending.previewId,
        action: "dismiss" as const,
        createdThreadIds: [],
        createdTaskIds: [],
        createdEdgeIds: [],
      };
    }

    if (input.action === "keep-in-thread") {
      const normalizedOriginal = pending.originalText.trim().replace(/\s+/g, " ");
      const createdTask = yield* Effect.try({
        try: () =>
          createTopGitTask({
            root: pending.root,
            title: normalizedOriginal || pending.topics[0]?.title || "Untitled task",
            requestText: pending.originalText,
            projectLabel: pending.projectLabel,
            kind: "product-decision",
            owner: pending.owner,
            sourceMessageLink: pending.sourceMessageLink,
            sourceThreadId: pending.threadId,
            sourceEventId: pending.sourceEventId,
            ...(pending.decisionId ? { decisionId: pending.decisionId } : {}),
            executingThreadIds: [pending.threadId],
            now,
          }),
        catch: (cause) => toGraphError(cause, "Failed to keep split item in current thread."),
      });

      yield* Effect.tryPromise({
        try: () =>
          markTopGitIntakeEventDone({
            root: pending.root,
            sourceEventId: pending.sourceEventId,
            outcome: {
              action: "created",
              taskId: createdTask.task.id,
              number: createdTask.task.number,
              kind: createdTask.task.kind,
              ...(pending.decisionId ? { decisionId: pending.decisionId } : {}),
            },
            userAction: "kept-in-thread",
            now,
          }),
        catch: (cause) => toGraphError(cause, "Failed to mark intake event done."),
      });

      released = true;
      releasePendingTopGitSplit(pending.previewId);
      publishTopGitIntakePreview({
        previewId: pending.previewId,
        threadId: ThreadId.make(pending.threadId),
        sourceEventId: pending.sourceEventId,
        phase: "done",
        ...(pending.decisionId ? { decisionId: pending.decisionId } : {}),
        requiresConfirm: false,
        questions: [],
        topics: [],
        summary: null,
        updatedAt: now,
      });
      return {
        previewId: pending.previewId,
        action: "keep-in-thread" as const,
        createdThreadIds: [],
        createdTaskIds: [createdTask.task.id],
        createdEdgeIds: [],
      };
    }

    publishTopGitIntakePreview({
      previewId: pending.previewId,
      threadId: ThreadId.make(pending.threadId),
      sourceEventId: pending.sourceEventId,
      phase: "routing",
      ...(pending.decisionId ? { decisionId: pending.decisionId } : {}),
      requiresConfirm: false,
      questions: [],
      topics: [...pending.topics],
      summary: "Splitting confirmed topics into dedicated threads...",
      updatedAt: now,
    });

    const threads = yield* ThreadManagement.ThreadManagementService;
    const launcher = yield* ThreadLaunch.ThreadLaunchService;
    const projectStoreOpt = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);
    const settingsOpt = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
    const splitWorktrees = Option.isSome(settingsOpt)
      ? yield* settingsOpt.value.getSettings.pipe(
          Effect.map((settings) => settings.topGit.magicComposer.splitWorktrees),
          Effect.orElseSucceed(() => true),
        )
      : true;
    const serverEnvOpt = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
    const environmentId = Option.isSome(serverEnvOpt)
      ? yield* serverEnvOpt.value.getEnvironmentId.pipe(Effect.orElseSucceed(() => null))
      : null;
    const selectedSet =
      input.selectedTopicIds !== undefined ? new Set(input.selectedTopicIds) : null;

    const sourceShellOption = yield* threads
      .getShellSnapshot({ threadIds: [ThreadId.make(pending.threadId)] })
      .pipe(
        Effect.map((snap) => Option.fromUndefinedOr(snap.threads[0])),
        Effect.orElseSucceed(() => Option.none<OrchestrationV2ThreadShell>()),
      );

    let detachedBaseRef: string | null = null;
    if (Option.isSome(sourceShellOption)) {
      const sourceShell = sourceShellOption.value;
      let cwd = sourceShell.worktreePath;
      if (cwd === null && Option.isSome(projectStoreOpt)) {
        const shells = yield* projectStoreOpt.value
          .listShells()
          .pipe(Effect.orElseSucceed(() => []));
        cwd = shells.find((p) => p.id === sourceShell.projectId)?.workspaceRoot ?? null;
      }
      if (cwd !== null && cwd.trim().length > 0) {
        detachedBaseRef =
          gitOptional(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"])?.trim() ||
          gitOptional(cwd, ["rev-parse", "--verify", "HEAD"])?.trim() ||
          null;
      }
      if (
        detachedBaseRef === null &&
        sourceShell.branch !== null &&
        sourceShell.branch.trim().length > 0
      ) {
        detachedBaseRef = sourceShell.branch.trim();
      }
    }

    const commandKey = pending.commandKey ?? pending.previewId;
    const createdThreadIds: ThreadId[] = [];
    const createdTaskIds: string[] = [];
    const createdEdgeIds: string[] = [];
    const completedTopics: TopGitIntakeSplitTopic[] = [];
    const splitOutSummaries: string[] = [];
    const retainedSummaries: string[] = [];
    const resolvedTopicsForHistory: TopGitIntakeSplitTopic[] = [];
    let usedIsolatedWorktrees = false;

    for (const topic of pending.topics) {
      if (selectedSet !== null && !selectedSet.has(topic.id)) {
        retainedSummaries.push(topic.title);
        resolvedTopicsForHistory.push({
          ...topic,
          targetAction: "stay",
          targetThreadId: ThreadId.make(pending.threadId),
        });
        continue;
      }
      if (topic.targetAction === "attach-task" && topic.targetTaskId) {
        const attached = yield* Effect.try({
          try: () =>
            appendTopGitOutcome({
              root: pending.root,
              taskId: topic.targetTaskId!,
              turnId: `split-${pending.sourceEventId}-${topic.id}`,
              authorName: pending.owner,
              threadId: pending.threadId,
              status: "partial",
              summary: topic.excerpt,
              sourceMessageLink: pending.sourceMessageLink,
              now,
            }),
          catch: (cause) => toGraphError(cause, "Failed to attach split topic to Top Git task."),
        });
        createdTaskIds.push(attached.task.id);
        const attachedThreadId = [
          ...attached.task.executingThreadIds,
          ...(attached.task.sourceThreadId ? [attached.task.sourceThreadId] : []),
        ].find((candidate) => candidate.trim().length > 0 && candidate !== pending.threadId);
        const resolvedAttachedTopic: TopGitIntakeSplitTopic = {
          ...topic,
          targetTaskId: attached.task.id,
          targetThreadId: ThreadId.make(attachedThreadId ?? pending.threadId),
        };
        resolvedTopicsForHistory.push(resolvedAttachedTopic);
        completedTopics.push(resolvedAttachedTopic);
        continue;
      }

      let topicThreadId = pending.threadId;
      if (topic.targetAction === "new-thread") {
        if (Option.isNone(sourceShellOption)) {
          return yield* new TopGitGraphOperationError({
            message: "Source thread could not be loaded for splitting.",
          });
        }
        const sourceShell = sourceShellOption.value;
        const workspaceStrategy =
          splitWorktrees && detachedBaseRef !== null
            ? ({ type: "worktree", baseRef: detachedBaseRef } as const)
            : ({ type: "root" } as const);
        if (workspaceStrategy.type === "worktree") {
          usedIsolatedWorktrees = true;
        }
        const launched = yield* launcher
          .launch({
            commandId: CommandId.make(`topgit-split:${commandKey}:${topic.id}`),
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
          })
          .pipe(Effect.mapError((cause) => toGraphError(cause, "Failed to launch split thread.")));
        topicThreadId = launched.threadId;
        createdThreadIds.push(launched.threadId);
        splitOutSummaries.push(
          environmentId !== null
            ? `- [${topic.title}](t3-thread://v2/${environmentId}/${launched.threadId})`
            : `- ${topic.title} (thread ${launched.threadId})`,
        );
        const edge = yield* Effect.try({
          try: () =>
            linkTopGitThreads({
              root: pending.root,
              sourceThreadId: topicThreadId,
              targetThreadId: pending.threadId,
              kind: "split_from",
              reason: `Split from composer prompt (${topic.conciseTitle ?? topic.title})`,
              ...(pending.decisionId ? { decisionId: pending.decisionId } : {}),
              confidence: topic.confidence,
              now,
            }),
          catch: (cause) => toGraphError(cause, "Failed to record split_from edge."),
        });
        createdEdgeIds.push(edge.id);
      } else {
        retainedSummaries.push(topic.title);
      }
      resolvedTopicsForHistory.push({
        ...topic,
        targetThreadId: ThreadId.make(topicThreadId),
      });

      const createdTask = yield* Effect.try({
        try: () =>
          createTopGitTask({
            root: pending.root,
            title: topic.title,
            ...(topic.conciseTitle ? { conciseTitle: topic.conciseTitle } : {}),
            requestText: topic.excerpt,
            projectLabel: pending.projectLabel,
            kind: topic.kind,
            owner: pending.owner,
            sourceMessageLink: pending.sourceMessageLink,
            sourceThreadId: topicThreadId,
            sourceEventId: `${pending.sourceEventId}:${topic.id}`,
            ...(pending.decisionId ? { decisionId: pending.decisionId } : {}),
            executingThreadIds: [topicThreadId],
            now,
          }),
        catch: (cause) => toGraphError(cause, "Failed to create Top Git task for split topic."),
      });
      createdTaskIds.push(createdTask.task.id);
      completedTopics.push({
        ...topic,
        targetTaskId: createdTask.task.id,
        targetThreadId: ThreadId.make(topicThreadId),
      });
    }

    for (let i = 0; i < createdThreadIds.length; i += 1) {
      for (let j = i + 1; j < createdThreadIds.length; j += 1) {
        const siblingEdge = yield* Effect.try({
          try: () =>
            linkTopGitThreads({
              root: pending.root,
              sourceThreadId: createdThreadIds[i]!,
              targetThreadId: createdThreadIds[j]!,
              kind: "related_to",
              reason: "Co-split from the same prompt",
              ...(pending.decisionId ? { decisionId: pending.decisionId } : {}),
              now,
            }),
          catch: (cause) => toGraphError(cause, "Failed to link sibling split threads."),
        });
        createdEdgeIds.push(siblingEdge.id);
      }
    }

    // Deliver the scope update with mode "auto" when the source thread is still active.
    if (
      splitOutSummaries.length > 0 &&
      Option.isSome(sourceShellOption) &&
      sourceShellOption.value.archivedAt === null
    ) {
      const sourceShell = sourceShellOption.value;
      const steerCommandId = CommandId.make(`topgit-split-steer:${commandKey}`);
      const locationNote = usedIsolatedWorktrees ? " in their own worktrees" : "";
      const steerText = [
        `[Top Git scope update] The following topic(s) were split into dedicated threads${locationNote}. Do NOT work on them in this thread:`,
        ...splitOutSummaries,
        ...(retainedSummaries.length > 0
          ? ["", "Focus this thread only on:", ...retainedSummaries.map((t) => `- ${t}`)]
          : []),
      ].join("\n");
      yield* threads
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
          Effect.mapError((cause) =>
            toGraphError(cause, "Failed to deliver split scope update to source thread."),
          ),
        );
    }

    yield* Effect.tryPromise({
      try: () =>
        markTopGitIntakeEventDone({
          root: pending.root,
          sourceEventId: pending.sourceEventId,
          outcome: {
            action: "split",
            decisionId: pending.decisionId ?? `dec-${pending.sourceEventId}`,
            confidence: pending.topics[0]?.confidence ?? 0.75,
            createdThreadIds,
            createdTaskIds,
            createdEdgeIds,
          },
          userAction: "confirmed",
          topics: resolvedTopicsForHistory,
          now,
        }),
      catch: (cause) => toGraphError(cause, "Failed to mark split intake event done."),
    });

    released = true;
    releasePendingTopGitSplit(pending.previewId);
    const hasNavigableTarget = completedTopics.some(
      (topic) => topic.targetThreadId !== undefined && topic.targetThreadId !== pending.threadId,
    );
    publishTopGitIntakePreview({
      previewId: pending.previewId,
      threadId: ThreadId.make(pending.threadId),
      sourceEventId: pending.sourceEventId,
      phase: "done",
      ...(pending.decisionId ? { decisionId: pending.decisionId } : {}),
      requiresConfirm: false,
      questions: [],
      topics: completedTopics,
      summary: hasNavigableTarget ? "Topics routed into dedicated threads." : null,
      updatedAt: now,
    });

    return {
      previewId: pending.previewId,
      action: "confirm" as const,
      createdThreadIds,
      createdTaskIds,
      createdEdgeIds,
    };
  }).pipe(
    Effect.onExit((exit) =>
      Exit.isSuccess(exit) ? Effect.void : Effect.sync(restoreIfUnreleased),
    ),
  );
});

export function subscribeTopGitIntakePreviewStream(
  input: TopGitSubscribeIntakePreviewInput,
  topGitRoot?: string,
): Stream.Stream<TopGitIntakePreviewEvent> {
  return Stream.unwrap(
    Effect.gen(function* () {
      if (topGitRoot !== undefined && topGitRoot.trim().length > 0) {
        yield* Effect.sync(() => {
          try {
            restorePendingTopGitConfirmations(topGitRoot);
          } catch {
            // Non-fatal if Top Git repository is not initialized yet.
          }
        });
      }
      const queue = yield* Queue.unbounded<TopGitIntakePreviewEvent>();
      const unsubscribe = subscribeTopGitIntakePreviews((event) => {
        if (input.threadId !== undefined && event.threadId !== input.threadId) {
          return;
        }
        Queue.offerUnsafe(queue, event);
      });
      yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
      for (const active of listActiveTopGitIntakePreviews(input.threadId)) {
        yield* Queue.offer(queue, active);
      }
      return Stream.fromQueue(queue);
    }),
  );
}

export const getTopGitIntakeHistory = Effect.fn("TopGitGraphService.getIntakeHistory")(function* (
  input: TopGitIntakeHistoryInput,
): Effect.fn.Return<
  TopGitIntakeHistoryResult,
  TopGitGraphOperationError,
  ServerSettings.ServerSettingsService
> {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const settings = yield* settingsService.getSettings.pipe(
    Effect.mapError((cause) => toGraphError(cause, "Failed to read Top Git settings.")),
  );
  const root = settings.topGit.path.trim();
  const { jevKey, geminiKey } = readTopGitDecisionKeysFromEnv();
  const history = yield* Effect.try({
    try: () =>
      listTopGitIntakeHistory(root, {
        ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
        ...(input.action !== undefined ? { action: input.action } : {}),
        ...(input.query !== undefined ? { query: input.query } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
      }),
    catch: (cause) => toGraphError(cause, "Failed to read Magic Composer history."),
  });
  return {
    status: {
      topGitConfigured: root.length > 0,
      // Legacy Magic Composer is disconnected pending the native task-ledger redesign.
      enabled: false,
      hasJevKey: jevKey.length > 0,
      hasGeminiKey: geminiKey.length > 0,
      pendingRetryCount: history.pendingRetryCount,
      awaitingConfirmCount: history.awaitingConfirmCount,
      totalCount: history.totalCount,
    },
    entries: [...history.entries],
  };
});

export const dryRunTopGitMagicComposer = Effect.fn("TopGitGraphService.dryRunIntake")(function* (
  input: TopGitDryRunIntakeInput,
): Effect.fn.Return<
  TopGitDryRunIntakeResult,
  TopGitGraphOperationError,
  ServerSettings.ServerSettingsService
> {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const settings = yield* settingsService.getSettings.pipe(
    Effect.mapError((cause) => toGraphError(cause, "Failed to read Top Git settings.")),
  );
  const { jevKey, geminiKey } = readTopGitDecisionKeysFromEnv();
  if (jevKey.length === 0 && geminiKey.length === 0) {
    return yield* new TopGitGraphOperationError({
      message:
        "No Decision Engine API key is configured on this server (TOP_GIT_JEV_KEY or TOP_GIT_GEMINI_KEY).",
    });
  }
  const ask = createTopGitDecisionClient({ jevKey, geminiKey });
  const magicComposer = settings.topGit.magicComposer;
  return yield* Effect.tryPromise({
    try: (signal) =>
      dryRunTopGitIntake({
        root: settings.topGit.path.trim(),
        text: input.text,
        ...(input.projectLabel !== undefined ? { projectLabel: input.projectLabel } : {}),
        options: {
          splitMode: magicComposer.splitMode,
          minConfidence: magicComposer.minConfidence,
          autoSplitConfidence: magicComposer.autoSplitConfidence,
          instructions: magicComposer.instructions,
        },
        ask,
        signal,
      }),
    catch: (cause) => toGraphError(cause, "Magic Composer dry-run failed."),
  });
});

export const clearTopGitIntakeHistoryService = Effect.fn("TopGitGraphService.clearIntakeHistory")(
  function* (): Effect.fn.Return<
    TopGitClearIntakeHistoryResult,
    TopGitGraphOperationError,
    ServerSettings.ServerSettingsService
  > {
    const settingsService = yield* ServerSettings.ServerSettingsService;
    const settings = yield* settingsService.getSettings.pipe(
      Effect.mapError((cause) => toGraphError(cause, "Failed to read Top Git settings.")),
    );
    const root = settings.topGit.path.trim();
    const cleared = yield* Effect.tryPromise({
      try: () => clearTopGitIntakeHistory(root),
      catch: (cause) => toGraphError(cause, "Failed to clear Magic Composer history."),
    });
    return { cleared };
  },
);

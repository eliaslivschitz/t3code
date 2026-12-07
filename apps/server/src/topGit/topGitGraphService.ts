import {
  CommandId,
  ThreadId,
  TopGitGraphOperationError,
  type OrchestrationV2ThreadShell,
  type TopGitConfirmSplitInput,
  type TopGitConfirmSplitResult,
  type TopGitGraphInput,
  type TopGitGraphSnapshot,
  type TopGitIntakePreviewEvent,
  type TopGitLinkThreadsInput,
  type TopGitSubscribeIntakePreviewInput,
  type TopGitThreadEdge,
  type TopGitUnlinkThreadsInput,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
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
  publishTopGitIntakePreview,
  releasePendingTopGitSplit,
  restorePendingTopGitSplit,
  subscribeTopGitIntakePreviews,
} from "./topGitPreviewHub.ts";
import { markTopGitIntakeEventDone, restorePendingTopGitConfirmations } from "./topGitIntake.ts";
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
  const tags = shell.tags?.map((tag) => String(tag)) ?? [];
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

export const getTopGitGraph = Effect.fn("TopGitGraphService.getGraph")(function* (
  input: TopGitGraphInput,
): Effect.fn.Return<
  TopGitGraphSnapshot,
  TopGitGraphOperationError,
  | ServerSettings.ServerSettingsService
  | ProjectStore.ProjectStoreV2
  | ThreadManagement.ThreadManagementService
> {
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
  const archivedThreads =
    input.includeArchived === true
      ? (yield* threads
          .getShellSnapshot({ location: "archive" })
          .pipe(
            Effect.mapError((cause) => toGraphError(cause, "Failed to read archived threads.")),
          )).threads
      : [];

  const allShells = [...activeSnapshot.threads, ...archivedThreads].filter(
    (shell) =>
      shell.deletedAt === null &&
      (input.projectId === undefined || shell.projectId === input.projectId),
  );
  const graphThreads = allShells.map((shell) => shellToGraphThread(shell, projectTitles));
  const now = DateTime.formatIso(yield* DateTime.now);
  return yield* Effect.try({
    try: () =>
      buildTopGitThreadGraph({
        root: settings.topGit.path,
        threads: graphThreads,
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
  ServerSettings.ServerSettingsService
> {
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
  ServerSettings.ServerSettingsService
> {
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
      const cancelled = cancelActiveTopGitIntakePreview(input.previewId, input.threadId, now);
      if (cancelled.status === "thread-mismatch") {
        return yield* new TopGitGraphOperationError({
          message: "Routing preview does not belong to this thread.",
        });
      }
    }
    return {
      previewId: input.previewId,
      action: input.action,
      createdThreadIds: [],
      createdTaskIds: [],
      createdEdgeIds: [],
    };
  }

  const pending = claim.entry;
  const restoreOnFailure = () => {
    restorePendingTopGitSplit(pending.previewId, now);
  };

  if (input.action === "dismiss") {
    yield* Effect.tryPromise({
      try: () =>
        markTopGitIntakeEventDone({
          root: pending.root,
          sourceEventId: pending.sourceEventId,
          outcome: { action: "chat-only", confidence: 0 },
          now,
        }),
      catch: (cause) => toGraphError(cause, "Failed to update intake queue."),
    }).pipe(Effect.tapError(() => Effect.sync(restoreOnFailure)));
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
      action: "dismiss",
      createdThreadIds: [],
      createdTaskIds: [],
      createdEdgeIds: [],
    };
  }

  if (input.action === "keep-in-thread") {
    const createdTask = yield* Effect.try({
      try: () =>
        createTopGitTask({
          root: pending.root,
          title: pending.topics[0]?.title ?? pending.originalText.slice(0, 96),
          ...(pending.topics[0]?.conciseTitle
            ? { conciseTitle: pending.topics[0].conciseTitle }
            : {}),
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
    }).pipe(Effect.tapError(() => Effect.sync(restoreOnFailure)));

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
          now,
        }),
      catch: (cause) => toGraphError(cause, "Failed to mark intake event done."),
    }).pipe(Effect.tapError(() => Effect.sync(restoreOnFailure)));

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
      action: "keep-in-thread",
      createdThreadIds: [],
      createdTaskIds: [createdTask.task.id],
      createdEdgeIds: [],
    };
  }

  // Confirmed split: emit routing state, launch child threads & create/attach Top Git tasks + edges.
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
  const selectedSet = input.selectedTopicIds !== undefined ? new Set(input.selectedTopicIds) : null;

  const sourceShellOption = yield* threads
    .getShellSnapshot({ threadIds: [ThreadId.make(pending.threadId)] })
    .pipe(
      Effect.map((snap) => Option.fromUndefinedOr(snap.threads[0])),
      Effect.orElseSucceed(() => Option.none<OrchestrationV2ThreadShell>()),
    );

  const createdThreadIds: ThreadId[] = [];
  const createdTaskIds: string[] = [];
  const createdEdgeIds: string[] = [];

  yield* Effect.gen(function* () {
    for (const topic of pending.topics) {
      if (selectedSet !== null && !selectedSet.has(topic.id)) {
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
        const launched = yield* launcher
          .launch({
            commandId: CommandId.make(`topgit-split:${pending.previewId}:${topic.id}`),
            projectId: sourceShell.projectId,
            title: topic.title,
            titleRenamed: true,
            createdBy: "user",
            creationSource: "server",
            modelSelection: sourceShell.modelSelection,
            runtimeMode: sourceShell.runtimeMode,
            interactionMode: sourceShell.interactionMode,
            workspaceStrategy:
              sourceShell.worktreePath !== null
                ? {
                    type: "existing_worktree",
                    worktreePath: sourceShell.worktreePath,
                    ...(sourceShell.branch ? { branch: sourceShell.branch } : {}),
                  }
                : {
                    type: "root",
                    ...(sourceShell.branch ? { branch: sourceShell.branch } : {}),
                  },
            initialMessage: {
              text: topic.excerpt,
              attachments: [],
            },
          })
          .pipe(Effect.mapError((cause) => toGraphError(cause, "Failed to launch split thread.")));
        topicThreadId = launched.threadId;
        createdThreadIds.push(launched.threadId);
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
      }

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
    }

    // Link newly created sibling threads as related_to each other.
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
  }).pipe(Effect.tapError(() => Effect.sync(restoreOnFailure)));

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
        now,
      }),
    catch: (cause) => toGraphError(cause, "Failed to mark split intake event done."),
  }).pipe(Effect.tapError(() => Effect.sync(restoreOnFailure)));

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
    action: "confirm",
    createdThreadIds,
    createdTaskIds,
    createdEdgeIds,
  };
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

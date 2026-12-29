import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { threadTagText } from "@t3tools/contracts/threadTags";
import {
  TopGitGraphOperationError,
  type TopGitGraphInput,
  type TopGitGraphSnapshot,
  type TopGitLinkThreadsInput,
  type TopGitThreadEdge,
  type TopGitUnlinkThreadsInput,
} from "@t3tools/contracts/topGitGraph";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  buildTopGitThreadGraph,
  linkTopGitThreads,
  unlinkTopGitThreads,
  type TopGitGraphThreadInput,
} from "./topGitGraph.ts";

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

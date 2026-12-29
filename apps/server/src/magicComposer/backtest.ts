import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  MagicComposerAssessResult,
  MagicComposerBacktestResult,
  MagicComposerBacktestSample,
} from "@t3tools/contracts/magicComposer";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

/** Threads a person started, newest first: their opening message is the replayed prompt. */
export function backtestCandidates(
  shells: ReadonlyArray<OrchestrationV2ThreadShell>,
  limit: number,
): ReadonlyArray<OrchestrationV2ThreadShell> {
  return shells
    .filter(
      (shell) =>
        shell.createdBy === "user" &&
        shell.forkedFrom === null &&
        shell.lineage.relationshipToParent !== "subagent" &&
        shell.lineage.workflowStep !== true,
    )
    .toSorted((a, b) => DateTime.toEpochMillis(b.updatedAt) - DateTime.toEpochMillis(a.updatedAt))
    .slice(0, limit);
}

export function openingUserText(
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
): string | null {
  const first = messages
    .filter((message) => message.role === "user" && message.createdBy === "user")
    .toSorted((a, b) => DateTime.toEpochMillis(a.createdAt) - DateTime.toEpochMillis(b.createdAt))
    .at(0);
  const text = first?.text.trim() ?? "";
  return text.length > 0 ? text : null;
}

/**
 * The projects a replayed draft would end up in. A plain send keeps the draft in the project it
 * was written in; no plan at all (timeout, engine error) is no answer.
 */
export function routedProjectsOf(
  result: MagicComposerAssessResult,
  writtenInProjectId: ProjectId,
): ReadonlyArray<ProjectId> {
  if (result.tasks === undefined) return [];
  const applied = result.outcome === "propose" || result.reason === "draft_fill";
  if (!applied) return [writtenInProjectId];
  return [
    ...new Set(
      result.tasks.map((task) =>
        task.destination._tag === "here" ? writtenInProjectId : task.destination.projectId,
      ),
    ),
  ];
}

export function scoreSample(input: {
  readonly shell: OrchestrationV2ThreadShell;
  readonly result: MagicComposerAssessResult;
  readonly writtenInProjectId: ProjectId;
}): MagicComposerBacktestSample {
  const routedProjectIds = routedProjectsOf(input.result, input.writtenInProjectId);
  return {
    threadId: input.shell.id,
    title: "User-created thread",
    expectedProjectId: input.shell.projectId,
    routedProjectIds,
    match:
      routedProjectIds.length > 0 && routedProjectIds.every((id) => id === input.shell.projectId),
    reason: input.result.reason ?? input.result.outcome,
    ...(input.result.confidence !== undefined ? { confidence: input.result.confidence } : {}),
  };
}

export function summarizeBacktest(
  samples: ReadonlyArray<MagicComposerBacktestSample>,
): MagicComposerBacktestResult {
  return {
    replayed: samples.length,
    matched: samples.filter((sample) => sample.match).length,
    answered: samples.filter((sample) => sample.routedProjectIds.length > 0).length,
    samples,
  };
}

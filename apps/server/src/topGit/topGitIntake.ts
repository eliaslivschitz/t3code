// @effect-diagnostics nodeBuiltinImport:off - durable local intake queue for Top Git triage.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { gitOptional } from "./git.ts";
import type { TopGitApprovalKind } from "./records.ts";
import type { DecisionAskFn, DecisionQuestion } from "./topGitDecisionClient.ts";
import { ensureTopGitRepository, readTopGitTaskBranches } from "./topGitRepository.ts";
import { appendTopGitOutcome, createTopGitTask, type LoadedTopGitTask } from "./topGitTasks.ts";

/**
 * Minimum confidence required to auto-classify as `chat_only`, `attach:<id>`, or `technical`.
 * Below this threshold, intake fails closed: actionable text opens a task held as `product-decision`
 * (waiting for owner approval, never auto-merged).
 */
export const MIN_TRIAGE_CONFIDENCE = 0.7;

export type TopGitIntakeOrigin = "thread-message" | "external-task" | "user-feedback";

export interface TopGitIntakeEvent {
  readonly sourceEventId: string;
  readonly origin: TopGitIntakeOrigin;
  readonly text: string;
  readonly titleHint?: string;
  readonly projectLabel: string;
  readonly owner: string;
  readonly sourceMessageLink: string;
  readonly sourceThreadId: string | null;
  readonly isVerifierOrBookkeeping?: boolean;
  readonly touchedPaths?: readonly string[];
  readonly bottomGitRoot?: string;
  readonly now: string;
}

export type TopGitIntakeOutcome =
  | { readonly action: "ignored"; readonly reason: "verifier-or-bookkeeping" | "empty-text" }
  | { readonly action: "chat-only"; readonly confidence: number }
  | {
      readonly action: "created";
      readonly taskId: string;
      readonly number: number;
      readonly kind: TopGitApprovalKind;
    }
  | { readonly action: "attached"; readonly taskId: string; readonly number: number }
  | { readonly action: "deferred"; readonly sourceEventId: string; readonly error: string };

interface StoredIntakeEntry {
  readonly event: TopGitIntakeEvent;
  readonly status: "pending-retry" | "done";
  readonly outcome?: TopGitIntakeOutcome;
  readonly lastError?: string;
  readonly updatedAt: string;
}

function intakeQueuePath(root: string): string {
  const gitDir = gitOptional(root, ["rev-parse", "--git-dir"])?.trim() ?? ".git";
  return NodePath.resolve(root, gitDir, "top-git-intake-queue.json");
}

function readQueue(root: string): Record<string, StoredIntakeEntry> {
  const filePath = intakeQueuePath(root);
  if (!NodeFS.existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(NodeFS.readFileSync(filePath, "utf8")) as unknown;
    return parsed !== null && typeof parsed === "object"
      ? (parsed as Record<string, StoredIntakeEntry>)
      : {};
  } catch {
    return {};
  }
}

const queueLocks = new Map<string, Promise<unknown>>();

function withIntakeLock<A>(root: string, fn: () => Promise<A>): Promise<A> {
  const key = NodePath.resolve(root).toLowerCase();
  const prev = queueLocks.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  // Swallow rejection on the internal queue chain so a single failure never becomes an unhandledRejection.
  const tracked = next
    .then(
      () => undefined,
      () => undefined,
    )
    .finally(() => {
      if (queueLocks.get(key) === tracked) {
        queueLocks.delete(key);
      }
    });
  queueLocks.set(key, tracked);
  return next;
}

function isAutomatedVerifierThread(threadId: string | null): boolean {
  if (threadId === null || threadId.trim().length === 0) return false;
  return threadId.startsWith("thread:delegated-task:");
}
function writeQueue(root: string, queue: Readonly<Record<string, StoredIntakeEntry>>): void {
  ensureTopGitRepository(root);
  const filePath = intakeQueuePath(root);
  const tempPath = `${filePath}.${process.pid}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`;
  NodeFS.writeFileSync(tempPath, `${JSON.stringify(queue, null, 2)}\n`);
  NodeFS.renameSync(tempPath, filePath);
}

function deriveTitle(event: TopGitIntakeEvent): string {
  if (event.titleHint && event.titleHint.trim().length > 0) {
    return event.titleHint.trim().slice(0, 120);
  }
  const firstLine = event.text.trim().split(/\r?\n/)[0]?.trim() ?? "Untitled task";
  return firstLine.length > 96 ? `${firstLine.slice(0, 93)}...` : firstLine;
}

function buildTriagePrompt(
  event: TopGitIntakeEvent,
  openTasks: readonly {
    readonly id: string;
    readonly title: string;
    readonly projectLabel: string;
    readonly executingThreadIds: readonly string[];
    readonly touchedPaths: readonly string[];
  }[],
): { readonly state: string; readonly questions: Readonly<Record<string, DecisionQuestion>> } {
  const openLines =
    openTasks.length === 0
      ? ["(none)"]
      : openTasks.map(
          (task) =>
            `- ${task.id} [${task.projectLabel}]: ${task.title} (threads: ${task.executingThreadIds.join(", ") || "none"}; paths: ${task.touchedPaths.slice(0, 4).join(", ") || "none"})`,
        );

  const state = [
    `Origin: ${event.origin}`,
    `Project: ${event.projectLabel}`,
    `Thread: ${event.sourceThreadId ?? "external"}`,
    ...(event.touchedPaths && event.touchedPaths.length > 0
      ? [`Touched paths: ${event.touchedPaths.join(", ")}`]
      : []),
    "",
    "Incoming message:",
    event.text.trim(),
    "",
    "Currently open Top Git tasks:",
    ...openLines,
  ].join("\n");

  const routingCriteria: Record<string, string> = {
    chat_only:
      "Casual chat, thanks, greeting, pure Q&A, or private phone action that is not a trackable task.",
    new_task:
      "A new actionable task, bug fix, feature request, research request, or user feedback to track as its own PR.",
  };
  for (const task of openTasks.slice(0, 20)) {
    routingCriteria[`attach:${task.id}`] =
      `Follow-up, amendment, status update, or overlapping work that belongs to open task ${task.id} (${task.title}).`;
  }

  const questions: Record<string, DecisionQuestion> = {
    routing: {
      type: "choice",
      instructions:
        "Decide whether this incoming event stays chat-only, opens a new Top Git task PR, or attaches to an existing open task.",
      criteria: routingCriteria,
    },
    kind: {
      type: "choice",
      instructions:
        "If this is work for Top Git, classify whether a neutral judge can verify and merge it (technical) or whether it requires owner judgment (product-decision).",
      criteria: {
        technical:
          "Verifiable code change, bug fix, test, refactor, or build/tooling task that a neutral verifier can check and merge.",
        "product-decision":
          "UI/UX behavior, product design decision, visual preference, or ambiguous requirement that requires owner approval.",
      },
    },
  };
  return { state, questions };
}

/**
 * Durably persists an incoming event, triages it via the BB Decision Engine `decide` contract,
 * and creates or attaches a Top Git task branch. Safe against retries, offline failures, and verifier loops.
 */
export async function triageTopGitEvent(input: {
  readonly root: string;
  readonly event: TopGitIntakeEvent;
  readonly ask: DecisionAskFn;
  readonly signal?: AbortSignal;
}): Promise<TopGitIntakeOutcome> {
  const { root, event } = input;
  if (event.isVerifierOrBookkeeping === true || isAutomatedVerifierThread(event.sourceThreadId)) {
    return { action: "ignored", reason: "verifier-or-bookkeeping" };
  }
  if (event.text.trim().length === 0) {
    return { action: "ignored", reason: "empty-text" };
  }

  const cached = await withIntakeLock(root, async () => {
    ensureTopGitRepository(root);
    const queue = readQueue(root);
    const existing = queue[event.sourceEventId];
    if (existing !== undefined && existing.status === "done" && existing.outcome !== undefined) {
      return existing.outcome;
    }
    queue[event.sourceEventId] = {
      event,
      status: "pending-retry",
      updatedAt: event.now,
    };
    writeQueue(root, queue);
    return null;
  });
  if (cached !== null) {
    return cached;
  }

  const openTasks = readTopGitTaskBranches(root)
    .filter((snap) => snap.task.state === "open" && snap.task.kind !== "release")
    .map((snap) => snap.task);

  const request = buildTriagePrompt(event, openTasks);
  const signal = input.signal ?? new AbortController().signal;

  let decision;
  try {
    decision = await input.ask(request, signal);
  } catch (error) {
    const message = error instanceof Error ? error.message : "decision engine failed";
    await withIntakeLock(root, async () => {
      const latestQueue = readQueue(root);
      latestQueue[event.sourceEventId] = {
        event,
        status: "pending-retry",
        lastError: message,
        updatedAt: event.now,
      };
      writeQueue(root, latestQueue);
    });
    return { action: "deferred", sourceEventId: event.sourceEventId, error: message };
  }

  return withIntakeLock(root, async () => {
    const latestQueue = readQueue(root);
    const already = latestQueue[event.sourceEventId];
    if (already !== undefined && already.status === "done" && already.outcome !== undefined) {
      return already.outcome;
    }

    const routingAnswer = decision.answers.routing;
    const kindAnswer = decision.answers.kind;
    const routingChoice = routingAnswer?.type === "choice" ? routingAnswer.choice : "new_task";
    const routingConfidence = routingAnswer?.type === "choice" ? routingAnswer.confidence : 0;
    const kindChoice = kindAnswer?.type === "choice" ? kindAnswer.choice : "product-decision";
    const kindConfidence = kindAnswer?.type === "choice" ? kindAnswer.confidence : 0;

    let outcome: TopGitIntakeOutcome;
    if (routingChoice === "chat_only" && routingConfidence >= MIN_TRIAGE_CONFIDENCE) {
      outcome = { action: "chat-only", confidence: routingConfidence };
    } else if (routingChoice.startsWith("attach:") && routingConfidence >= MIN_TRIAGE_CONFIDENCE) {
      const targetTaskId = routingChoice.slice("attach:".length);
      try {
        const attached = appendTopGitOutcome({
          root,
          taskId: targetTaskId,
          turnId: `intake-${event.sourceEventId}`,
          authorName: event.owner,
          threadId: event.sourceThreadId,
          status: "partial",
          summary: event.text,
          sourceMessageLink: event.sourceMessageLink,
          ...(event.touchedPaths ? { touchedPaths: event.touchedPaths } : {}),
          ...(event.bottomGitRoot ? { bottomGitRoot: event.bottomGitRoot } : {}),
          now: event.now,
        });
        outcome = {
          action: "attached",
          taskId: attached.task.id,
          number: attached.task.number,
        };
      } catch {
        // Target task closed, merged, or disappeared: fail closed into a new owner-reviewed task.
        const fallback = createTopGitTask({
          root,
          title: deriveTitle(event),
          requestText: event.text,
          projectLabel: event.projectLabel,
          kind: "product-decision",
          owner: event.owner,
          sourceMessageLink: event.sourceMessageLink,
          sourceThreadId: event.sourceThreadId,
          sourceEventId: event.sourceEventId,
          executingThreadIds: event.sourceThreadId ? [event.sourceThreadId] : [],
          relatedTasks: [{ taskId: targetTaskId, reason: "Follow-up after task closed or merged" }],
          ...(event.touchedPaths ? { touchedPaths: event.touchedPaths } : {}),
          ...(event.bottomGitRoot ? { bottomGitRoot: event.bottomGitRoot } : {}),
          now: event.now,
        });
        outcome = {
          action: "created",
          taskId: fallback.task.id,
          number: fallback.task.number,
          kind: fallback.task.kind,
        };
      }
    } else {
      // Fail closed: technical auto-classification requires BOTH routing and kind confidence >= MIN_TRIAGE_CONFIDENCE.
      const resolvedKind: TopGitApprovalKind =
        routingChoice === "new_task" &&
        routingConfidence >= MIN_TRIAGE_CONFIDENCE &&
        kindChoice === "technical" &&
        kindConfidence >= MIN_TRIAGE_CONFIDENCE
          ? "technical"
          : "product-decision";
      const created: LoadedTopGitTask = createTopGitTask({
        root,
        title: deriveTitle(event),
        requestText: event.text,
        projectLabel: event.projectLabel,
        kind: resolvedKind,
        owner: event.owner,
        sourceMessageLink: event.sourceMessageLink,
        sourceThreadId: event.sourceThreadId,
        sourceEventId: event.sourceEventId,
        executingThreadIds: event.sourceThreadId ? [event.sourceThreadId] : [],
        ...(event.touchedPaths ? { touchedPaths: event.touchedPaths } : {}),
        ...(event.bottomGitRoot ? { bottomGitRoot: event.bottomGitRoot } : {}),
        now: event.now,
      });
      outcome = {
        action: "created",
        taskId: created.task.id,
        number: created.task.number,
        kind: created.task.kind,
      };
    }

    latestQueue[event.sourceEventId] = {
      event,
      status: "done",
      outcome,
      updatedAt: event.now,
    };
    writeQueue(root, latestQueue);
    return outcome;
  });
}

export async function replayPendingTopGitIntake(input: {
  readonly root: string;
  readonly ask: DecisionAskFn;
  readonly signal?: AbortSignal;
}): Promise<readonly { readonly sourceEventId: string; readonly outcome: TopGitIntakeOutcome }[]> {
  const queue = readQueue(input.root);
  const pending = Object.values(queue).filter((entry) => entry.status === "pending-retry");
  const results: Array<{ readonly sourceEventId: string; readonly outcome: TopGitIntakeOutcome }> =
    [];
  for (const entry of pending) {
    const outcome = await triageTopGitEvent({
      root: input.root,
      event: entry.event,
      ask: input.ask,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    results.push({ sourceEventId: entry.event.sourceEventId, outcome });
  }
  return results;
}

export function listPendingTopGitIntake(root: string): readonly TopGitIntakeEvent[] {
  return Object.values(readQueue(root))
    .filter((entry) => entry.status === "pending-retry")
    .map((entry) => entry.event);
}

// @effect-diagnostics nodeBuiltinImport:off - durable local intake queue for Top Git triage.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as DateTime from "effect/DateTime";
import {
  ThreadId,
  type TopGitDryRunIntakeResult,
  type TopGitIntakeHistoryAction,
  type TopGitIntakeHistoryEntry,
  type TopGitIntakePreviewEvent,
  type TopGitIntakePreviewQuestion,
  type TopGitIntakeSplitTopic,
  type TopGitMagicComposerSplitMode,
} from "@t3tools/contracts";

import { gitOptional } from "./git.ts";
import type { TopGitApprovalKind } from "./records.ts";
import type { DecisionEngineQuestion } from "@t3tools/contracts";
import type { DecisionAskFn } from "./topGitDecisionClient.ts";
import {
  hasActiveTopGitIntakePreview,
  isTopGitIntakePreviewCancelled,
  publishTopGitIntakePreview,
  registerPendingTopGitSplit,
  watchTopGitIntakePreviewCancel,
} from "./topGitPreviewHub.ts";
import { ensureTopGitRepository, readTopGitTaskBranches } from "./topGitRepository.ts";
import {
  appendTopGitOutcome,
  createTopGitTask,
  deriveConciseTopGitTitle,
  type LoadedTopGitTask,
} from "./topGitTasks.ts";

/**
 * Default minimum confidence required to auto-classify as `chat_only`, `attach:<id>`, `technical`,
 * or to propose a quick-confirm multi-topic split. Below this threshold, intake fails closed.
 */
const DEFAULT_MIN_TRIAGE_CONFIDENCE = 0.7;

/**
 * Default high-confidence threshold for silent automatic multi-topic splitting without waiting for confirmation.
 * Between `minConfidence` and `autoSplitConfidence`, intake shows a temporary quick-confirm preview.
 */
const DEFAULT_AUTO_SPLIT_CONFIDENCE = 0.85;
const MAX_STORED_HISTORY_PROMPT_CHARS = 2_000;

export interface TopGitIntakeOptions {
  readonly splitMode?: TopGitMagicComposerSplitMode;
  readonly minConfidence?: number;
  readonly autoSplitConfidence?: number;
  readonly instructions?: string;
}

interface ResolvedTopGitIntakeOptions {
  readonly splitMode: TopGitMagicComposerSplitMode;
  readonly minConfidence: number;
  readonly autoSplitConfidence: number;
  readonly instructions: string;
}

function clampUnit(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function resolveIntakeOptions(options?: TopGitIntakeOptions): ResolvedTopGitIntakeOptions {
  const splitMode: TopGitMagicComposerSplitMode =
    options?.splitMode === "confirm" || options?.splitMode === "off" ? options.splitMode : "auto";
  const minConfidence = clampUnit(
    options?.minConfidence ?? DEFAULT_MIN_TRIAGE_CONFIDENCE,
    0.5,
    0.95,
    DEFAULT_MIN_TRIAGE_CONFIDENCE,
  );
  const autoSplitConfidence = clampUnit(
    Math.max(options?.autoSplitConfidence ?? DEFAULT_AUTO_SPLIT_CONFIDENCE, minConfidence),
    0.5,
    1,
    DEFAULT_AUTO_SPLIT_CONFIDENCE,
  );
  const instructions = (options?.instructions ?? "").trim().slice(0, 4_000);
  return { splitMode, minConfidence, autoSplitConfidence, instructions };
}

function clipPromptText(text: string): string {
  const trimmed = text.trim();
  return trimmed.length <= MAX_STORED_HISTORY_PROMPT_CHARS
    ? trimmed
    : `${trimmed.slice(0, MAX_STORED_HISTORY_PROMPT_CHARS - 1)}…`;
}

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

export interface TopGitAutoSplitInput {
  readonly root: string;
  readonly event: TopGitIntakeEvent;
  readonly decisionId: string;
  readonly topics: readonly TopGitIntakeSplitTopic[];
  readonly isCancelled: () => boolean;
  readonly markTopicAttempted: (topicId: string) => void;
  readonly priorAttemptedTopicIds: ReadonlySet<string>;
}

export interface TopGitAutoSplitResult {
  readonly createdThreadIds: readonly string[];
  readonly createdTaskIds: readonly string[];
  readonly createdEdgeIds: readonly string[];
  readonly topicThreadIds?: Readonly<Record<string, string>>;
  readonly topicTaskIds?: Readonly<Record<string, string>>;
}

export type TopGitAutoSplitHandler = (
  input: TopGitAutoSplitInput,
) => Promise<TopGitAutoSplitResult>;

export type TopGitIntakeOutcome =
  | { readonly action: "ignored"; readonly reason: "verifier-or-bookkeeping" | "empty-text" }
  | { readonly action: "chat-only"; readonly confidence: number }
  | {
      readonly action: "created";
      readonly taskId: string;
      readonly number: number;
      readonly kind: TopGitApprovalKind;
      readonly decisionId?: string;
    }
  | {
      readonly action: "attached";
      readonly taskId: string;
      readonly number: number;
      readonly decisionId?: string;
    }
  | {
      readonly action: "split";
      readonly decisionId: string;
      readonly confidence: number;
      readonly createdThreadIds: readonly string[];
      readonly createdTaskIds: readonly string[];
      readonly createdEdgeIds: readonly string[];
    }
  | {
      readonly action: "awaiting-confirm";
      readonly previewId: string;
      readonly decisionId: string;
      readonly confidence: number;
      readonly topics: readonly TopGitIntakeSplitTopic[];
    }
  | { readonly action: "deferred"; readonly sourceEventId: string; readonly error: string };

export interface StoredIntakeHistoryMeta {
  readonly origin: TopGitIntakeOrigin;
  readonly projectLabel: string;
  readonly sourceThreadId: string | null;
  readonly promptText: string;
  readonly decisionId?: string;
  readonly engine?: "jev" | "gemini";
  readonly model?: string;
  readonly latencyMs?: number;
  readonly confidence?: number;
  readonly questions: readonly TopGitIntakePreviewQuestion[];
  readonly topics: readonly TopGitIntakeSplitTopic[];
  readonly userAction?: "confirmed" | "kept-in-thread" | "dismissed";
  readonly createdAt: string;
}

interface StoredIntakeEntry {
  readonly event?: TopGitIntakeEvent;
  readonly status: "pending-retry" | "awaiting-confirm" | "done";
  readonly outcome?: TopGitIntakeOutcome;
  readonly previewEvent?: TopGitIntakePreviewEvent;
  readonly history?: StoredIntakeHistoryMeta;
  readonly historyHidden?: boolean;
  readonly lastError?: string;
  readonly updatedAt: string;
}

const MAX_DONE_QUEUE_ENTRIES = 500;
const inFlightEventKeys = new Set<string>();

interface InterruptedRoutingPlan {
  readonly decisionId: string;
  readonly engine?: "jev" | "gemini";
  readonly model?: string;
  readonly latencyMs?: number;
  readonly splitConfidence: number;
  readonly answeredQuestions: readonly TopGitIntakePreviewQuestion[];
  readonly resolvedTopics: readonly TopGitIntakeSplitTopic[];
  readonly attemptedTopicIds: ReadonlySet<string>;
  readonly dismissed: boolean;
}

// Recovery state is intentionally unbounded and removed immediately once queue persistence succeeds.
const interruptedRoutingPlans = new Map<string, InterruptedRoutingPlan>();
const pendingRoutingOutcomes = new Map<string, TopGitIntakeOutcome>();

function normalizeRepoRootKey(root: string): string {
  const resolved = NodePath.resolve(root);
  return NodePath.sep === "\\" ? resolved.toLowerCase() : resolved;
}

function inFlightKey(root: string, sourceEventId: string): string {
  return `${normalizeRepoRootKey(root)}\0${sourceEventId}`;
}

function compareIsoTimestamps(a: string, b: string): number {
  const msA = Date.parse(a);
  const msB = Date.parse(b);
  if (!Number.isNaN(msA) && !Number.isNaN(msB) && msA !== msB) {
    return msA - msB;
  }
  return a.localeCompare(b);
}

function latestQueueTimestamp(queue: Record<string, StoredIntakeEntry>, fallback: string): string {
  let latest = fallback;
  for (const entry of Object.values(queue)) {
    if (compareIsoTimestamps(entry.updatedAt, latest) > 0) {
      latest = entry.updatedAt;
    }
  }
  const latestMs = Date.parse(latest);
  return Number.isNaN(latestMs) ? latest : DateTime.formatIso(DateTime.makeUnsafe(latestMs));
}

function pruneCompletedEntries(
  queue: Record<string, StoredIntakeEntry>,
  preserveIds?: ReadonlySet<string>,
): Record<string, StoredIntakeEntry> {
  const next: Record<string, StoredIntakeEntry> = {};
  const doneEntries: Array<readonly [string, string]> = [];
  for (const [id, entry] of Object.entries(queue)) {
    if (entry.status === "done") {
      next[id] = {
        status: "done",
        ...(entry.outcome !== undefined ? { outcome: entry.outcome } : {}),
        ...(entry.history !== undefined && entry.historyHidden !== true
          ? { history: entry.history }
          : {}),
        ...(entry.historyHidden === true ? { historyHidden: true } : {}),
        updatedAt: entry.updatedAt,
      };
      doneEntries.push([id, entry.updatedAt]);
    } else {
      next[id] = entry;
    }
  }
  if (doneEntries.length <= MAX_DONE_QUEUE_ENTRIES) {
    return next;
  }
  doneEntries.sort((a, b) => compareIsoTimestamps(a[1], b[1]));
  let toDrop = doneEntries.length - MAX_DONE_QUEUE_ENTRIES;
  for (let i = 0; i < doneEntries.length && toDrop > 0; i += 1) {
    const id = doneEntries[i]?.[0];
    if (id !== undefined && !(preserveIds?.has(id) ?? false)) {
      delete next[id];
      toDrop -= 1;
    }
  }
  return next;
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
  const key = normalizeRepoRootKey(root);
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

function writeQueue(
  root: string,
  queue: Record<string, StoredIntakeEntry>,
  preserveIds?: ReadonlySet<string>,
): void {
  ensureTopGitRepository(root);
  const compacted = pruneCompletedEntries(queue, preserveIds);
  const filePath = intakeQueuePath(root);
  const tempPath = `${filePath}.${process.pid}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`;
  NodeFS.writeFileSync(tempPath, `${JSON.stringify(compacted, null, 2)}\n`);
  NodeFS.renameSync(tempPath, filePath);
}

function normalizeOriginalWording(raw: string): string {
  const collapsed = raw.trim().replace(/\s+/g, " ");
  return collapsed.length === 0 ? "Untitled task" : collapsed;
}

function deriveTitle(event: TopGitIntakeEvent): string {
  if (event.titleHint && event.titleHint.trim().length > 0) {
    return normalizeOriginalWording(event.titleHint);
  }
  return normalizeOriginalWording(event.text);
}

function trimTopicTitle(segment: string): string {
  return normalizeOriginalWording(segment);
}

/**
 * Extracts candidate independent sub-topics from a multi-item user message while preserving
 * each item's original wording in the user's language. Returns empty when the prompt is a single topic.
 */
export function extractCandidateSplitTopics(
  text: string,
  defaultKind: TopGitApprovalKind = "product-decision",
): readonly TopGitIntakeSplitTopic[] {
  const trimmed = text.trim();
  if (trimmed.length < 32) return [];

  let segments: string[] = [];

  // 1. Numbered or bulleted list lines (`1. ...`, `- ...`, `* ...`).
  const lines = trimmed.split(/\r?\n/).map((line) => line.trim());
  const bulletLines = lines
    .filter((line) => /^(?:\d+[.)]|[-*•])\s+\S/.test(line))
    .map((line) => line.replace(/^(?:\d+[.)]|[-*•])\s+/, "").trim())
    .filter((line) => line.length >= 12);
  if (bulletLines.length >= 2) {
    segments = bulletLines;
  }

  // 2. Multi-paragraph requests separated by blank lines.
  if (segments.length < 2) {
    const paragraphs = trimmed
      .split(/\r?\n\s*\r?\n/)
      .map((part) => part.trim())
      .filter((part) => part.length >= 18);
    if (paragraphs.length >= 2) {
      segments = paragraphs;
    }
  }

  // 3. Explicit multi-topic transitions in Hebrew or English.
  if (segments.length < 2) {
    const splitByMarker = trimmed
      .split(
        /(?:^|\n|[.!?;]\s+)(?:בנוסף[,:\s]+|וגם\s+בנפרד[,:\s]+|also[,:\s]+|separately[,:\s]+|on another note[,:\s]+)/i,
      )
      .map((part) => part.trim())
      .filter((part) => part.length >= 18);
    if (splitByMarker.length >= 2) {
      segments = splitByMarker;
    }
  }

  if (segments.length < 2) return [];

  return segments.slice(0, 4).map((excerpt, index) => {
    const title = trimTopicTitle(excerpt);
    const conciseTitle = deriveConciseTopGitTitle(title);
    return {
      id: `topic-${index + 1}`,
      title,
      ...(conciseTitle ? { conciseTitle } : {}),
      excerpt,
      kind: defaultKind,
      targetAction: index === 0 ? "stay" : "new-thread",
      confidence: 0,
    };
  });
}

function buildTriagePrompt(
  event: Pick<
    TopGitIntakeEvent,
    "origin" | "projectLabel" | "sourceThreadId" | "touchedPaths" | "text"
  >,
  openTasks: readonly {
    readonly id: string;
    readonly title: string;
    readonly projectLabel: string;
    readonly executingThreadIds: readonly string[];
    readonly touchedPaths: readonly string[];
  }[],
  candidateTopics: readonly TopGitIntakeSplitTopic[],
  instructions = "",
): {
  readonly state: string;
  readonly questions: Readonly<Record<string, DecisionEngineQuestion>>;
} {
  const openLines =
    openTasks.length === 0
      ? ["(none)"]
      : openTasks.map(
          (task) =>
            `- ${task.id} [${task.projectLabel}]: ${task.title} (threads: ${task.executingThreadIds.join(", ") || "none"}; paths: ${task.touchedPaths.slice(0, 4).join(", ") || "none"})`,
        );

  const trimmedInstructions = instructions.trim();
  const state = [
    `Origin: ${event.origin}`,
    `Project: ${event.projectLabel}`,
    `Thread: ${event.sourceThreadId ?? "external"}`,
    ...(event.touchedPaths && event.touchedPaths.length > 0
      ? [`Touched paths: ${event.touchedPaths.join(", ")}`]
      : []),
    ...(trimmedInstructions.length > 0 ? ["", "Routing instructions:", trimmedInstructions] : []),
    "",
    "Incoming message:",
    event.text.trim(),
    ...(candidateTopics.length >= 2
      ? [
          "",
          "Detected candidate sub-topics:",
          ...candidateTopics.map((topic, idx) => `${idx + 1}. ${topic.title}`),
        ]
      : []),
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

  const questions: Record<string, DecisionEngineQuestion> = {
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
    ...(candidateTopics.length >= 2
      ? {
          split: {
            type: "choice" as const,
            instructions:
              "Decide whether this message contains genuinely independent workstreams that should be split into separate threads and Top Git tasks.",
            criteria: {
              single_topic:
                "All items belong to one cohesive task or sequential steps of the same workstream.",
              multi_topic_split:
                "Contains two or more independent tasks or workstreams that should run in parallel threads.",
            },
          },
        }
      : {}),
  };
  return { state, questions };
}

function makeDecisionId(sourceEventId: string): string {
  const digest = NodeCrypto.createHash("sha256").update(sourceEventId).digest("hex").slice(0, 12);
  return `dec-${digest}`;
}

export function makeTopGitPreviewId(root: string, sourceEventId: string): string {
  const repoTag = NodeCrypto.createHash("sha256").update(normalizeRepoRootKey(root)).digest("hex");
  return `preview-${repoTag}-${sourceEventId}`;
}

export function extractSourceEventIdFromPreviewId(previewId: string): string {
  const scopedMatch = /^preview-[0-9a-f]{64}-(.+)$/.exec(previewId);
  if (scopedMatch?.[1]) return scopedMatch[1];
  return previewId.replace(/^preview-/, "");
}

function emitThreadPreview(
  root: string,
  event: TopGitIntakeEvent,
  payload: {
    readonly previewId: string;
    readonly decisionId: string;
    readonly phase: "triaging" | "awaiting-confirm" | "routing" | "done" | "dismissed";
    readonly requiresConfirm: boolean;
    readonly confidence?: number;
    readonly questions: readonly TopGitIntakePreviewQuestion[];
    readonly topics: readonly TopGitIntakeSplitTopic[];
    readonly summary: string | null;
  },
): void {
  if (event.sourceThreadId === null || event.sourceThreadId.trim().length === 0) return;
  publishTopGitIntakePreview(
    {
      previewId: payload.previewId,
      threadId: ThreadId.make(event.sourceThreadId),
      sourceEventId: event.sourceEventId,
      phase: payload.phase,
      decisionId: payload.decisionId,
      ...(payload.confidence !== undefined ? { confidence: payload.confidence } : {}),
      requiresConfirm: payload.requiresConfirm,
      questions: [...payload.questions],
      topics: [...payload.topics],
      summary: payload.summary,
      updatedAt: event.now,
    },
    root,
  );
}

/**
 * Durably persists an incoming event, triages it via the BB Decision Engine `decide` contract,
 * emits live ephemeral routing previews (never persisted in thread transcripts), and creates,
 * attaches, or splits Top Git task branches.
 */
export async function triageTopGitEvent(input: {
  readonly root: string;
  readonly event: TopGitIntakeEvent;
  readonly ask: DecisionAskFn;
  readonly options?: TopGitIntakeOptions;
  readonly onAutoSplit?: TopGitAutoSplitHandler;
  readonly signal?: AbortSignal;
}): Promise<TopGitIntakeOutcome> {
  const { root, event } = input;
  const resolvedOptions = resolveIntakeOptions(input.options);
  if (event.isVerifierOrBookkeeping === true || isAutomatedVerifierThread(event.sourceThreadId)) {
    return { action: "ignored", reason: "verifier-or-bookkeeping" };
  }
  if (event.text.trim().length === 0) {
    return { action: "ignored", reason: "empty-text" };
  }

  const baseHistoryMeta = (extra?: {
    readonly decisionId?: string;
    readonly engine?: "jev" | "gemini";
    readonly model?: string;
    readonly latencyMs?: number;
    readonly confidence?: number;
    readonly questions?: readonly TopGitIntakePreviewQuestion[];
    readonly topics?: readonly TopGitIntakeSplitTopic[];
    readonly userAction?: "confirmed" | "kept-in-thread" | "dismissed";
  }): StoredIntakeHistoryMeta => ({
    origin: event.origin,
    projectLabel: event.projectLabel,
    sourceThreadId: event.sourceThreadId,
    promptText: clipPromptText(event.text),
    ...(extra?.decisionId ? { decisionId: extra.decisionId } : {}),
    ...(extra?.engine ? { engine: extra.engine } : {}),
    ...(extra?.model ? { model: extra.model } : {}),
    ...(extra?.latencyMs !== undefined ? { latencyMs: extra.latencyMs } : {}),
    ...(extra?.confidence !== undefined ? { confidence: extra.confidence } : {}),
    questions: [...(extra?.questions ?? [])],
    topics: [...(extra?.topics ?? [])],
    ...(extra?.userAction ? { userAction: extra.userAction } : {}),
    createdAt: event.now,
  });

  const flightKey = inFlightKey(root, event.sourceEventId);
  const cached = await withIntakeLock(root, async () => {
    ensureTopGitRepository(root);
    const queue = readQueue(root);
    const existing = queue[event.sourceEventId];
    if (existing !== undefined && existing.status === "done" && existing.outcome !== undefined) {
      return existing.outcome;
    }
    if (
      existing !== undefined &&
      existing.status === "awaiting-confirm" &&
      existing.outcome?.action === "awaiting-confirm" &&
      existing.event !== undefined &&
      existing.event.sourceThreadId !== null
    ) {
      const storedOutcome = existing.outcome;
      const scopedPreviewId = makeTopGitPreviewId(root, existing.event.sourceEventId);
      const scopedPreviewEvent =
        existing.previewEvent !== undefined
          ? { ...existing.previewEvent, previewId: scopedPreviewId }
          : undefined;
      const registered = registerPendingTopGitSplit({
        previewId: scopedPreviewId,
        commandKey: storedOutcome.previewId,
        threadId: existing.event.sourceThreadId,
        sourceEventId: existing.event.sourceEventId,
        root,
        projectLabel: existing.event.projectLabel,
        owner: existing.event.owner,
        sourceMessageLink: existing.event.sourceMessageLink,
        decisionId: storedOutcome.decisionId,
        originalText: existing.event.text,
        topics: storedOutcome.topics,
        ...(scopedPreviewEvent ? { previewEvent: scopedPreviewEvent } : {}),
        createdAt: existing.event.now,
      });
      if (registered && scopedPreviewEvent !== undefined) {
        publishTopGitIntakePreview(scopedPreviewEvent, root);
      }
      return { ...storedOutcome, previewId: scopedPreviewId };
    }
    const scopedPreviewKey = makeTopGitPreviewId(root, event.sourceEventId);
    const existingPendingOutcome = pendingRoutingOutcomes.get(scopedPreviewKey);
    if (existingPendingOutcome !== undefined) {
      queue[event.sourceEventId] = {
        status: "done",
        outcome: existingPendingOutcome,
        updatedAt: latestQueueTimestamp(queue, event.now),
      };
      writeQueue(root, queue, new Set([event.sourceEventId]));
      pendingRoutingOutcomes.delete(scopedPreviewKey);
      interruptedRoutingPlans.delete(scopedPreviewKey);
      return existingPendingOutcome;
    }
    if (inFlightEventKeys.has(flightKey)) {
      return {
        action: "deferred",
        sourceEventId: event.sourceEventId,
        error: "already-in-flight",
      } satisfies TopGitIntakeOutcome;
    }
    queue[event.sourceEventId] = {
      event,
      status: "pending-retry",
      history: baseHistoryMeta(),
      updatedAt: event.now,
    };
    writeQueue(root, queue);
    inFlightEventKeys.add(flightKey);
    return null;
  });
  if (cached !== null) {
    return cached;
  }

  const previewId = makeTopGitPreviewId(root, event.sourceEventId);
  const savedPlan = interruptedRoutingPlans.get(previewId);
  let observedDismissed =
    (savedPlan?.dismissed ?? false) || isTopGitIntakePreviewCancelled(previewId);
  const unwatchCancel = watchTopGitIntakePreviewCancel(previewId, (cancelled) => {
    observedDismissed = cancelled ? true : (savedPlan?.dismissed ?? false);
  });

  try {
    let decisionId: string;
    let decisionEngine: "jev" | "gemini" | undefined;
    let decisionModel: string | undefined;
    let decisionLatencyMs: number | undefined;
    let routingChoice: string;
    let routingConfidence: number;
    let splitChoice: string;
    let splitConfidence: number;
    let resolvedKind: TopGitApprovalKind;
    let answeredQuestions: TopGitIntakePreviewQuestion[];
    let resolvedTopics: TopGitIntakeSplitTopic[];

    if (savedPlan !== undefined) {
      decisionId = savedPlan.decisionId;
      decisionEngine = savedPlan.engine;
      decisionModel = savedPlan.model;
      decisionLatencyMs = savedPlan.latencyMs;
      routingChoice = "new_task";
      routingConfidence = savedPlan.splitConfidence;
      splitChoice = "multi_topic_split";
      splitConfidence = savedPlan.splitConfidence;
      resolvedKind = savedPlan.resolvedTopics[0]?.kind ?? "product-decision";
      answeredQuestions = [...savedPlan.answeredQuestions];
      resolvedTopics = [...savedPlan.resolvedTopics];
    } else {
      const openTasks = readTopGitTaskBranches(root)
        .filter((snap) => snap.task.state === "open" && snap.task.kind !== "release")
        .map((snap) => snap.task);

      const candidateTopics =
        resolvedOptions.splitMode === "off" ? [] : extractCandidateSplitTopics(event.text);
      const request = buildTriagePrompt(
        event,
        openTasks,
        candidateTopics,
        resolvedOptions.instructions,
      );
      const signal = input.signal ?? new AbortController().signal;
      decisionId = makeDecisionId(event.sourceEventId);

      emitThreadPreview(root, event, {
        previewId,
        decisionId,
        phase: "triaging",
        requiresConfirm: false,
        questions: [
          {
            id: "routing",
            question: "Route to new task, existing task, or chat only?",
            answer: null,
          },
          { id: "kind", question: "Technical auto-verify or owner decision?", answer: null },
          ...(candidateTopics.length >= 2
            ? [{ id: "split", question: "Split into independent threads and tasks?", answer: null }]
            : []),
        ],
        topics: candidateTopics,
        summary: "Evaluating routing and split plan...",
      });

      let decision;
      try {
        decision = await input.ask(request, signal);
      } catch (error) {
        const message = error instanceof Error ? error.message : "decision engine failed";
        const alreadySettled = await withIntakeLock(root, async () => {
          const latestQueue = readQueue(root);
          const current = latestQueue[event.sourceEventId];
          if (
            current !== undefined &&
            (current.status === "done" || current.status === "awaiting-confirm") &&
            current.outcome !== undefined
          ) {
            return current.outcome;
          }
          latestQueue[event.sourceEventId] = {
            event,
            status: "pending-retry",
            history: baseHistoryMeta({ decisionId, topics: candidateTopics }),
            lastError: message,
            updatedAt: event.now,
          };
          writeQueue(root, latestQueue);
          return null;
        });
        if (alreadySettled !== null) {
          return alreadySettled;
        }
        emitThreadPreview(root, event, {
          previewId,
          decisionId,
          phase: "dismissed",
          requiresConfirm: false,
          questions: [],
          topics: [],
          summary: null,
        });
        return { action: "deferred", sourceEventId: event.sourceEventId, error: message };
      }

      decisionEngine = decision.engine;
      decisionModel = decision.model;
      decisionLatencyMs = decision.ms;

      const preCheck = await withIntakeLock(root, async () => {
        const latestQueue = readQueue(root);
        const already = latestQueue[event.sourceEventId];
        if (already !== undefined && already.status === "done" && already.outcome !== undefined) {
          return already.outcome;
        }
        if (
          already !== undefined &&
          already.status === "awaiting-confirm" &&
          already.outcome?.action === "awaiting-confirm"
        ) {
          return already.outcome;
        }
        if (
          isTopGitIntakePreviewCancelled(previewId) &&
          !interruptedRoutingPlans.has(previewId) &&
          !pendingRoutingOutcomes.has(previewId)
        ) {
          const cancelledOutcome: TopGitIntakeOutcome = { action: "chat-only", confidence: 0 };
          latestQueue[event.sourceEventId] = {
            status: "done",
            outcome: cancelledOutcome,
            history: baseHistoryMeta({
              decisionId,
              engine: decision.engine,
              model: decision.model,
              latencyMs: decision.ms,
              userAction: "dismissed",
            }),
            updatedAt: event.now,
          };
          writeQueue(root, latestQueue);
          return cancelledOutcome;
        }
        return null;
      });
      if (preCheck !== null) {
        return preCheck;
      }

      const routingAnswer = decision.answers.routing;
      const kindAnswer = decision.answers.kind;
      const splitAnswer = decision.answers.split;

      routingChoice = routingAnswer?.type === "choice" ? routingAnswer.choice : "new_task";
      routingConfidence = routingAnswer?.type === "choice" ? routingAnswer.confidence : 0;
      const kindChoice = kindAnswer?.type === "choice" ? kindAnswer.choice : "product-decision";
      const kindConfidence = kindAnswer?.type === "choice" ? kindAnswer.confidence : 0;
      splitChoice = splitAnswer?.type === "choice" ? splitAnswer.choice : "single_topic";
      splitConfidence = splitAnswer?.type === "choice" ? splitAnswer.confidence : 0;

      resolvedKind =
        routingChoice === "new_task" &&
        routingConfidence >= resolvedOptions.minConfidence &&
        kindChoice === "technical" &&
        kindConfidence >= resolvedOptions.minConfidence
          ? "technical"
          : "product-decision";

      answeredQuestions = [
        {
          id: "routing",
          question: "Route to new task, existing task, or chat only?",
          answer: routingChoice,
          confidence: routingConfidence,
        },
        {
          id: "kind",
          question: "Technical auto-verify or owner decision?",
          answer: resolvedKind,
          confidence: kindConfidence,
        },
        ...(candidateTopics.length >= 2
          ? [
              {
                id: "split",
                question: "Split into independent threads and tasks?",
                answer: splitChoice,
                confidence: splitConfidence,
              },
            ]
          : []),
      ];

      resolvedTopics = candidateTopics.map((topic) => ({
        ...topic,
        kind: resolvedKind,
        confidence: splitConfidence,
      }));
    }

    let outcome: TopGitIntakeOutcome;
    let storedPreviewEvent: TopGitIntakePreviewEvent | undefined;
    let historyTopics: readonly TopGitIntakeSplitTopic[] = resolvedTopics;
    let historyConfidence: number = routingConfidence;
    let historyUserAction: "confirmed" | "kept-in-thread" | "dismissed" | undefined;
    let routingEntered = false;
    const priorAttemptedTopicIds = new Set<string>(savedPlan?.attemptedTopicIds);
    const attemptedTopics = new Set<string>(savedPlan?.attemptedTopicIds);
    const isCancelled = () => {
      if (isTopGitIntakePreviewCancelled(previewId)) {
        observedDismissed = true;
      }
      return observedDismissed;
    };
    const markTopicAttempted = (topicId: string) => {
      attemptedTopics.add(topicId);
    };

    // Run routing outside withIntakeLock so user dismissal can acquire the lock immediately.
    try {
      if (
        savedPlan !== undefined ||
        (resolvedOptions.splitMode === "auto" &&
          routingChoice !== "chat_only" &&
          resolvedTopics.length >= 2 &&
          splitChoice === "multi_topic_split" &&
          splitConfidence >= resolvedOptions.autoSplitConfidence)
      ) {
        routingEntered = true;
        if (!isCancelled()) {
          emitThreadPreview(root, event, {
            previewId,
            decisionId,
            phase: "routing",
            requiresConfirm: false,
            confidence: splitConfidence,
            questions: answeredQuestions,
            topics: resolvedTopics,
            summary: "High-confidence split detected. Routing topics now...",
          });
        }

        let splitResult: TopGitAutoSplitResult;
        if (input.onAutoSplit !== undefined) {
          splitResult = await input.onAutoSplit({
            root,
            event,
            decisionId,
            topics: resolvedTopics,
            isCancelled,
            markTopicAttempted,
            priorAttemptedTopicIds,
          });
        } else {
          const createdTaskIds: string[] = [];
          for (const topic of resolvedTopics) {
            if (isCancelled() && !priorAttemptedTopicIds.has(topic.id)) {
              continue;
            }
            markTopicAttempted(topic.id);
            const created = createTopGitTask({
              root,
              title: topic.title,
              ...(topic.conciseTitle ? { conciseTitle: topic.conciseTitle } : {}),
              requestText: topic.excerpt,
              projectLabel: event.projectLabel,
              kind: topic.kind,
              owner: event.owner,
              sourceMessageLink: event.sourceMessageLink,
              sourceThreadId: event.sourceThreadId,
              sourceEventId: `${event.sourceEventId}:${topic.id}`,
              decisionId,
              executingThreadIds: event.sourceThreadId ? [event.sourceThreadId] : [],
              ...(event.touchedPaths ? { touchedPaths: event.touchedPaths } : {}),
              ...(event.bottomGitRoot ? { bottomGitRoot: event.bottomGitRoot } : {}),
              now: event.now,
            });
            createdTaskIds.push(created.task.id);
          }
          splitResult = { createdThreadIds: [], createdTaskIds, createdEdgeIds: [] };
        }

        if (
          isCancelled() &&
          splitResult.createdThreadIds.length === 0 &&
          splitResult.createdTaskIds.length === 0
        ) {
          historyUserAction = "dismissed";
          historyConfidence = 0;
          outcome = { action: "chat-only", confidence: 0 };
        } else {
          const topicThreadIds = splitResult.topicThreadIds;
          let fallbackThreadIdx = 0;
          historyTopics = resolvedTopics.map((topic) => {
            const explicitThreadId = topicThreadIds?.[topic.id];
            const mappedThreadId =
              explicitThreadId ??
              (topic.targetAction === "new-thread"
                ? splitResult.createdThreadIds[fallbackThreadIdx++]
                : (event.sourceThreadId ?? undefined));
            return mappedThreadId
              ? { ...topic, targetThreadId: ThreadId.make(mappedThreadId) }
              : topic;
          });
          historyConfidence = splitConfidence;
          if (!isCancelled()) {
            let fallbackThreadIndex = 0;
            const completedTopics: TopGitIntakeSplitTopic[] = resolvedTopics.map((topic) => {
              let resolvedThreadId = splitResult.topicThreadIds?.[topic.id];
              if (
                resolvedThreadId === undefined &&
                topic.targetAction === "new-thread" &&
                fallbackThreadIndex < splitResult.createdThreadIds.length
              ) {
                resolvedThreadId = splitResult.createdThreadIds[fallbackThreadIndex];
                fallbackThreadIndex += 1;
              }
              const resolvedTaskId = splitResult.topicTaskIds?.[topic.id];
              return {
                ...topic,
                ...(resolvedThreadId !== undefined
                  ? { targetThreadId: ThreadId.make(resolvedThreadId) }
                  : {}),
                ...(resolvedTaskId !== undefined ? { targetTaskId: resolvedTaskId } : {}),
              };
            });
            const hasNavigableTarget = completedTopics.some(
              (topic) =>
                topic.targetThreadId !== undefined && topic.targetThreadId !== event.sourceThreadId,
            );
            emitThreadPreview(root, event, {
              previewId,
              decisionId,
              phase: "done",
              requiresConfirm: false,
              confidence: splitConfidence,
              questions: answeredQuestions,
              topics: completedTopics,
              summary: hasNavigableTarget ? "Topics routed into dedicated threads." : null,
            });
          }
          outcome = {
            action: "split",
            decisionId,
            confidence: splitConfidence,
            createdThreadIds: splitResult.createdThreadIds,
            createdTaskIds: splitResult.createdTaskIds,
            createdEdgeIds: splitResult.createdEdgeIds,
          };
        }
      } else if (
        resolvedOptions.splitMode !== "off" &&
        routingChoice !== "chat_only" &&
        resolvedTopics.length >= 2 &&
        splitChoice === "multi_topic_split" &&
        splitConfidence >= resolvedOptions.minConfidence &&
        event.sourceThreadId !== null
      ) {
        historyConfidence = splitConfidence;
        const awaitingPreview: TopGitIntakePreviewEvent = {
          previewId,
          threadId: ThreadId.make(event.sourceThreadId),
          sourceEventId: event.sourceEventId,
          phase: "awaiting-confirm",
          decisionId,
          confidence: splitConfidence,
          requiresConfirm: true,
          questions: answeredQuestions,
          topics: resolvedTopics,
          summary: "Multiple independent topics detected. Confirm split or keep together?",
          updatedAt: event.now,
        };
        storedPreviewEvent = awaitingPreview;
        const registered = registerPendingTopGitSplit({
          previewId,
          threadId: event.sourceThreadId,
          sourceEventId: event.sourceEventId,
          root,
          projectLabel: event.projectLabel,
          owner: event.owner,
          sourceMessageLink: event.sourceMessageLink,
          decisionId,
          originalText: event.text,
          topics: resolvedTopics,
          previewEvent: awaitingPreview,
          createdAt: event.now,
        });
        if (registered) {
          publishTopGitIntakePreview(awaitingPreview, root);
        }
        outcome = {
          action: "awaiting-confirm",
          previewId,
          decisionId,
          confidence: splitConfidence,
          topics: resolvedTopics,
        };
      } else if (
        routingChoice === "chat_only" &&
        routingConfidence >= resolvedOptions.minConfidence
      ) {
        emitThreadPreview(root, event, {
          previewId,
          decisionId,
          phase: "done",
          requiresConfirm: false,
          confidence: routingConfidence,
          questions: answeredQuestions,
          topics: [],
          summary: null,
        });
        outcome = { action: "chat-only", confidence: routingConfidence };
      } else if (
        routingChoice.startsWith("attach:") &&
        routingConfidence >= resolvedOptions.minConfidence
      ) {
        const targetTaskId = routingChoice.slice("attach:".length);
        let attachedDoneTopics: TopGitIntakeSplitTopic[] = [];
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
          const otherThreadId = [
            ...attached.task.executingThreadIds,
            ...(attached.task.sourceThreadId ? [attached.task.sourceThreadId] : []),
          ].find((candidate) => candidate.trim().length > 0 && candidate !== event.sourceThreadId);
          if (otherThreadId !== undefined) {
            attachedDoneTopics = [
              {
                id: `attach-${attached.task.id}`,
                title: attached.task.title,
                ...(attached.task.conciseTitle ? { conciseTitle: attached.task.conciseTitle } : {}),
                excerpt: event.text.trim(),
                kind: attached.task.kind,
                targetAction: "attach-task",
                targetTaskId: attached.task.id,
                targetThreadId: ThreadId.make(otherThreadId),
                confidence: routingConfidence,
              },
            ];
            historyTopics = attachedDoneTopics;
          }
          outcome = {
            action: "attached",
            taskId: attached.task.id,
            number: attached.task.number,
            decisionId,
          };
        } catch {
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
            decisionId,
            executingThreadIds: event.sourceThreadId ? [event.sourceThreadId] : [],
            relatedTasks: [
              { taskId: targetTaskId, reason: "Follow-up after task closed or merged" },
            ],
            ...(event.touchedPaths ? { touchedPaths: event.touchedPaths } : {}),
            ...(event.bottomGitRoot ? { bottomGitRoot: event.bottomGitRoot } : {}),
            now: event.now,
          });
          outcome = {
            action: "created",
            taskId: fallback.task.id,
            number: fallback.task.number,
            kind: fallback.task.kind,
            decisionId,
          };
        }
        emitThreadPreview(root, event, {
          previewId,
          decisionId,
          phase: "done",
          requiresConfirm: false,
          confidence: routingConfidence,
          questions: answeredQuestions,
          topics: attachedDoneTopics,
          summary:
            attachedDoneTopics.length > 0
              ? "Attached to an existing task in another thread."
              : null,
        });
      } else {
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
          decisionId,
          executingThreadIds: event.sourceThreadId ? [event.sourceThreadId] : [],
          ...(event.touchedPaths ? { touchedPaths: event.touchedPaths } : {}),
          ...(event.bottomGitRoot ? { bottomGitRoot: event.bottomGitRoot } : {}),
          now: event.now,
        });
        emitThreadPreview(root, event, {
          previewId,
          decisionId,
          phase: "done",
          requiresConfirm: false,
          confidence: routingConfidence,
          questions: answeredQuestions,
          topics: [],
          summary: null,
        });
        outcome = {
          action: "created",
          taskId: created.task.id,
          number: created.task.number,
          kind: created.task.kind,
          decisionId,
        };
      }
    } catch (error) {
      if (routingEntered && attemptedTopics.size > 0) {
        // Persist the original split plan and dismissal boundary in memory so same-process replay
        // resumes reconciliation without re-asking the decision engine or launching dismissed topics.
        interruptedRoutingPlans.set(previewId, {
          decisionId,
          ...(decisionEngine ? { engine: decisionEngine } : {}),
          ...(decisionModel ? { model: decisionModel } : {}),
          ...(decisionLatencyMs !== undefined ? { latencyMs: decisionLatencyMs } : {}),
          splitConfidence,
          answeredQuestions: [...answeredQuestions],
          resolvedTopics: [...resolvedTopics],
          attemptedTopicIds: new Set(attemptedTopics),
          dismissed: isCancelled(),
        });
      }
      if (hasActiveTopGitIntakePreview(previewId)) {
        emitThreadPreview(root, event, {
          previewId,
          decisionId,
          phase: "dismissed",
          requiresConfirm: false,
          questions: [],
          topics: [],
          summary: null,
        });
      }
      throw error;
    }

    const recordedHistory = baseHistoryMeta({
      decisionId,
      ...(decisionEngine ? { engine: decisionEngine } : {}),
      ...(decisionModel ? { model: decisionModel } : {}),
      ...(decisionLatencyMs !== undefined ? { latencyMs: decisionLatencyMs } : {}),
      confidence: historyConfidence,
      questions: answeredQuestions,
      topics: historyTopics,
      ...(historyUserAction ? { userAction: historyUserAction } : {}),
    });

    try {
      const persisted = await withIntakeLock(root, async () => {
        const latestQueue = readQueue(root);
        if (outcome.action === "awaiting-confirm") {
          const existingNow = latestQueue[event.sourceEventId];
          if (existingNow?.status === "done" && existingNow.outcome !== undefined) {
            return existingNow.outcome;
          }
          latestQueue[event.sourceEventId] = {
            event,
            status: "awaiting-confirm",
            outcome,
            history: recordedHistory,
            ...(storedPreviewEvent ? { previewEvent: storedPreviewEvent } : {}),
            updatedAt: event.now,
          };
        } else {
          latestQueue[event.sourceEventId] = {
            status: "done",
            outcome,
            history: recordedHistory,
            updatedAt:
              savedPlan !== undefined ? latestQueueTimestamp(latestQueue, event.now) : event.now,
          };
        }
        writeQueue(root, latestQueue, new Set([event.sourceEventId]));
        return outcome;
      });
      interruptedRoutingPlans.delete(previewId);
      pendingRoutingOutcomes.delete(previewId);
      return persisted;
    } catch (error) {
      if (routingEntered && outcome.action === "split") {
        // Preserve the completed split outcome in memory if queue persistence fails so same-process
        // replay writes the real split outcome instead of falling back to chat-only.
        pendingRoutingOutcomes.set(previewId, outcome);
      }
      throw error;
    }
  } finally {
    unwatchCancel();
    inFlightEventKeys.delete(flightKey);
  }
}

/** Rehydrates any stored `awaiting-confirm` entries into the in-memory preview hub without re-calling `ask`. */
export function restorePendingTopGitConfirmations(root: string): number {
  const queue = readQueue(root);
  let restored = 0;
  for (const entry of Object.values(queue)) {
    if (
      entry.status !== "awaiting-confirm" ||
      entry.outcome?.action !== "awaiting-confirm" ||
      entry.event === undefined ||
      entry.event.sourceThreadId === null
    ) {
      continue;
    }
    const scopedPreviewId = makeTopGitPreviewId(root, entry.event.sourceEventId);
    const scopedPreviewEvent =
      entry.previewEvent !== undefined
        ? { ...entry.previewEvent, previewId: scopedPreviewId }
        : undefined;
    const registered = registerPendingTopGitSplit({
      previewId: scopedPreviewId,
      commandKey: entry.outcome.previewId,
      threadId: entry.event.sourceThreadId,
      sourceEventId: entry.event.sourceEventId,
      root,
      projectLabel: entry.event.projectLabel,
      owner: entry.event.owner,
      sourceMessageLink: entry.event.sourceMessageLink,
      decisionId: entry.outcome.decisionId,
      originalText: entry.event.text,
      topics: entry.outcome.topics,
      ...(scopedPreviewEvent ? { previewEvent: scopedPreviewEvent } : {}),
      createdAt: entry.event.now,
    });
    if (registered) {
      if (scopedPreviewEvent !== undefined) {
        publishTopGitIntakePreview(scopedPreviewEvent, root);
      }
      restored += 1;
    }
  }
  return restored;
}

/** Marks a previously pending intake event as completed (dropping its large event payload while keeping compact history). */
export async function markTopGitIntakeEventDone(input: {
  readonly root: string;
  readonly sourceEventId: string;
  readonly outcome: TopGitIntakeOutcome;
  readonly now: string;
  readonly userAction?: "confirmed" | "kept-in-thread" | "dismissed";
  readonly topics?: readonly TopGitIntakeSplitTopic[];
}): Promise<void> {
  await withIntakeLock(input.root, async () => {
    const queue = readQueue(input.root);
    const existing = queue[input.sourceEventId];
    if (existing !== undefined && existing.status === "done") return;
    const baseHistory: StoredIntakeHistoryMeta | undefined =
      existing?.history ??
      (existing?.event !== undefined
        ? {
            origin: existing.event.origin,
            projectLabel: existing.event.projectLabel,
            sourceThreadId: existing.event.sourceThreadId,
            promptText: clipPromptText(existing.event.text),
            questions: existing.previewEvent?.questions ?? [],
            topics: existing.previewEvent?.topics ?? [],
            createdAt: existing.event.now,
          }
        : undefined);
    const nextHistory: StoredIntakeHistoryMeta | undefined =
      baseHistory !== undefined
        ? {
            ...baseHistory,
            ...(input.topics ? { topics: [...input.topics] } : {}),
            ...(input.userAction ? { userAction: input.userAction } : {}),
          }
        : undefined;
    queue[input.sourceEventId] = {
      status: "done",
      outcome: input.outcome,
      ...(nextHistory ? { history: nextHistory } : {}),
      updatedAt: input.now,
    };
    writeQueue(input.root, queue);
  });
}

export async function replayPendingTopGitIntake(input: {
  readonly root: string;
  readonly ask: DecisionAskFn;
  readonly options?: TopGitIntakeOptions;
  readonly onAutoSplit?: TopGitAutoSplitHandler;
  readonly signal?: AbortSignal;
}): Promise<readonly { readonly sourceEventId: string; readonly outcome: TopGitIntakeOutcome }[]> {
  const queue = readQueue(input.root);
  const pending = Object.values(queue).filter(
    (entry): entry is StoredIntakeEntry & { readonly event: TopGitIntakeEvent } =>
      entry.status === "pending-retry" &&
      entry.event !== undefined &&
      !inFlightEventKeys.has(inFlightKey(input.root, entry.event.sourceEventId)),
  );
  const results: Array<{ readonly sourceEventId: string; readonly outcome: TopGitIntakeOutcome }> =
    [];
  for (const entry of pending) {
    const outcome = await triageTopGitEvent({
      root: input.root,
      event: entry.event,
      ask: input.ask,
      ...(input.options ? { options: input.options } : {}),
      ...(input.onAutoSplit ? { onAutoSplit: input.onAutoSplit } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
    results.push({ sourceEventId: entry.event.sourceEventId, outcome });
  }
  return results;
}

export function listPendingTopGitIntake(root: string): readonly TopGitIntakeEvent[] {
  return Object.values(readQueue(root))
    .filter(
      (entry): entry is StoredIntakeEntry & { readonly event: TopGitIntakeEvent } =>
        entry.status === "pending-retry" &&
        entry.event !== undefined &&
        !inFlightEventKeys.has(inFlightKey(root, entry.event.sourceEventId)),
    )
    .map((entry) => entry.event);
}

/** Evaluates a prompt through the Decision Engine without writing to Top Git, threads, or the queue. */
export async function dryRunTopGitIntake(input: {
  readonly root: string;
  readonly text: string;
  readonly projectLabel?: string;
  readonly options?: TopGitIntakeOptions;
  readonly ask: DecisionAskFn;
  readonly signal?: AbortSignal;
}): Promise<TopGitDryRunIntakeResult> {
  const resolvedOptions = resolveIntakeOptions(input.options);
  const openTasks =
    input.root.trim().length > 0 && NodeFS.existsSync(input.root)
      ? readTopGitTaskBranches(input.root)
          .filter((snap) => snap.task.state === "open" && snap.task.kind !== "release")
          .map((snap) => snap.task)
      : [];
  const candidateTopics =
    resolvedOptions.splitMode === "off" ? [] : extractCandidateSplitTopics(input.text);
  const request = buildTriagePrompt(
    {
      origin: "thread-message",
      projectLabel: input.projectLabel?.trim() || "Top Git",
      sourceThreadId: null,
      text: input.text,
    },
    openTasks,
    candidateTopics,
    resolvedOptions.instructions,
  );
  const signal = input.signal ?? new AbortController().signal;
  const decision = await input.ask(request, signal);

  const routingAnswer = decision.answers.routing;
  const kindAnswer = decision.answers.kind;
  const splitAnswer = decision.answers.split;

  const routingChoice = routingAnswer?.type === "choice" ? routingAnswer.choice : "new_task";
  const routingConfidence = routingAnswer?.type === "choice" ? routingAnswer.confidence : 0;
  const kindChoice = kindAnswer?.type === "choice" ? kindAnswer.choice : "product-decision";
  const kindConfidence = kindAnswer?.type === "choice" ? kindAnswer.confidence : 0;
  const splitChoice = splitAnswer?.type === "choice" ? splitAnswer.choice : "single_topic";
  const splitConfidence = splitAnswer?.type === "choice" ? splitAnswer.confidence : 0;

  const resolvedKind: TopGitApprovalKind =
    routingChoice === "new_task" &&
    routingConfidence >= resolvedOptions.minConfidence &&
    kindChoice === "technical" &&
    kindConfidence >= resolvedOptions.minConfidence
      ? "technical"
      : "product-decision";

  const answeredQuestions: TopGitIntakePreviewQuestion[] = [
    {
      id: "routing",
      question: "Route to new task, existing task, or chat only?",
      answer: routingChoice,
      confidence: routingConfidence,
    },
    {
      id: "kind",
      question: "Technical auto-verify or owner decision?",
      answer: resolvedKind,
      confidence: kindConfidence,
    },
    ...(candidateTopics.length >= 2
      ? [
          {
            id: "split",
            question: "Split into independent threads and tasks?",
            answer: splitChoice,
            confidence: splitConfidence,
          },
        ]
      : []),
  ];

  const resolvedTopics = candidateTopics.map((topic) => ({
    ...topic,
    kind: resolvedKind,
    confidence: splitConfidence,
  }));

  let predictedAction: TopGitDryRunIntakeResult["predictedAction"];
  let confidence = routingConfidence;
  let attachedTaskId: string | undefined;

  if (
    resolvedOptions.splitMode === "auto" &&
    routingChoice !== "chat_only" &&
    resolvedTopics.length >= 2 &&
    splitChoice === "multi_topic_split" &&
    splitConfidence >= resolvedOptions.autoSplitConfidence
  ) {
    predictedAction = "split";
    confidence = splitConfidence;
  } else if (
    resolvedOptions.splitMode !== "off" &&
    routingChoice !== "chat_only" &&
    resolvedTopics.length >= 2 &&
    splitChoice === "multi_topic_split" &&
    splitConfidence >= resolvedOptions.minConfidence
  ) {
    predictedAction = "awaiting-confirm";
    confidence = splitConfidence;
  } else if (routingChoice === "chat_only" && routingConfidence >= resolvedOptions.minConfidence) {
    predictedAction = "chat-only";
  } else if (
    routingChoice.startsWith("attach:") &&
    routingConfidence >= resolvedOptions.minConfidence
  ) {
    predictedAction = "attached";
    attachedTaskId = routingChoice.slice("attach:".length);
  } else {
    predictedAction = "created";
  }

  return {
    engine: decision.engine,
    model: decision.model,
    latencyMs: decision.ms,
    predictedAction,
    kind: resolvedKind,
    confidence,
    ...(attachedTaskId ? { attachedTaskId } : {}),
    questions: answeredQuestions,
    topics: resolvedTopics,
  };
}

function resolveHistoryAction(entry: StoredIntakeEntry): TopGitIntakeHistoryAction {
  if (entry.history?.userAction === "dismissed") return "dismissed";
  if (entry.history?.userAction === "kept-in-thread") return "kept-in-thread";
  if (entry.status === "pending-retry") return "deferred";
  if (entry.status === "awaiting-confirm") return "awaiting-confirm";
  switch (entry.outcome?.action) {
    case "split":
      return "split";
    case "created":
      return "created";
    case "attached":
      return "attached";
    case "chat-only":
      return "chat-only";
    case "awaiting-confirm":
      return "awaiting-confirm";
    case "deferred":
      return "deferred";
    case "ignored":
      return "ignored";
    default:
      return "chat-only";
  }
}

export function listTopGitIntakeHistory(
  root: string,
  filter?: {
    readonly threadId?: string;
    readonly action?: TopGitIntakeHistoryAction;
    readonly query?: string;
    readonly limit?: number;
  },
): {
  readonly entries: readonly TopGitIntakeHistoryEntry[];
  readonly pendingRetryCount: number;
  readonly awaitingConfirmCount: number;
  readonly totalCount: number;
} {
  if (root.trim().length === 0 || !NodeFS.existsSync(root)) {
    return { entries: [], pendingRetryCount: 0, awaitingConfirmCount: 0, totalCount: 0 };
  }
  const queue = readQueue(root);
  const allEntries: TopGitIntakeHistoryEntry[] = [];
  let pendingRetryCount = 0;
  let awaitingConfirmCount = 0;

  for (const [sourceEventId, entry] of Object.entries(queue)) {
    if (entry.historyHidden === true) continue;
    if (entry.status === "pending-retry") pendingRetryCount += 1;
    if (entry.status === "awaiting-confirm") awaitingConfirmCount += 1;

    const history = entry.history;
    const outcome = entry.outcome;
    const action = resolveHistoryAction(entry);
    const sourceThreadId = history?.sourceThreadId ?? entry.event?.sourceThreadId ?? null;
    const createdThreadIds: ThreadId[] =
      outcome?.action === "split" ? outcome.createdThreadIds.map((id) => ThreadId.make(id)) : [];
    const createdTaskIds: string[] =
      outcome?.action === "split"
        ? [...outcome.createdTaskIds]
        : outcome?.action === "created"
          ? [outcome.taskId]
          : [];
    const attachedTaskId = outcome?.action === "attached" ? outcome.taskId : undefined;
    const decisionId =
      history?.decisionId ??
      (outcome && "decisionId" in outcome ? outcome.decisionId : undefined) ??
      entry.previewEvent?.decisionId;
    const confidence =
      history?.confidence ??
      (outcome && "confidence" in outcome ? outcome.confidence : undefined) ??
      entry.previewEvent?.confidence;
    const promptText = history?.promptText ?? (entry.event ? clipPromptText(entry.event.text) : "");
    const topics =
      history?.topics && history.topics.length > 0
        ? history.topics
        : outcome?.action === "awaiting-confirm"
          ? outcome.topics
          : (entry.previewEvent?.topics ?? []);
    const questions =
      history?.questions && history.questions.length > 0
        ? history.questions
        : (entry.previewEvent?.questions ?? []);

    allEntries.push({
      sourceEventId,
      status: entry.status,
      action,
      origin: history?.origin ?? entry.event?.origin ?? "thread-message",
      projectLabel: history?.projectLabel ?? entry.event?.projectLabel ?? "",
      sourceThreadId: sourceThreadId ? ThreadId.make(sourceThreadId) : null,
      promptText,
      ...(decisionId ? { decisionId } : {}),
      ...(history?.engine ? { engine: history.engine } : {}),
      ...(history?.model ? { model: history.model } : {}),
      ...(history?.latencyMs !== undefined ? { latencyMs: history.latencyMs } : {}),
      ...(confidence !== undefined ? { confidence } : {}),
      questions: [...questions],
      topics: [...topics],
      createdThreadIds,
      createdTaskIds,
      ...(attachedTaskId ? { attachedTaskId } : {}),
      lastError: entry.lastError ?? null,
      createdAt: history?.createdAt ?? entry.event?.now ?? entry.updatedAt,
      updatedAt: entry.updatedAt,
    });
  }

  allEntries.sort((left, right) => compareIsoTimestamps(right.updatedAt, left.updatedAt));
  const totalCount = allEntries.length;

  const query = filter?.query?.trim().toLowerCase() ?? "";
  const filtered = allEntries.filter((entry) => {
    if (filter?.threadId !== undefined) {
      const matchesSource = entry.sourceThreadId === filter.threadId;
      const matchesCreated = entry.createdThreadIds.includes(ThreadId.make(filter.threadId));
      if (!matchesSource && !matchesCreated) return false;
    }
    if (filter?.action !== undefined && entry.action !== filter.action) {
      return false;
    }
    if (query.length > 0) {
      const haystack = [
        entry.promptText,
        entry.projectLabel,
        entry.decisionId ?? "",
        entry.action,
        entry.lastError ?? "",
        ...entry.topics.map((topic) => `${topic.title} ${topic.conciseTitle ?? ""}`),
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });

  const limit = Math.min(Math.max(filter?.limit ?? 100, 1), 500);
  return {
    entries: filtered.slice(0, limit),
    pendingRetryCount,
    awaitingConfirmCount,
    totalCount,
  };
}

/**
 * Hides completed history rows and drops their display metadata while preserving `{ status: "done", outcome }`
 * so idempotency deduplication never re-triages historical events.
 */
export async function clearTopGitIntakeHistory(root: string): Promise<number> {
  if (root.trim().length === 0 || !NodeFS.existsSync(root)) {
    return 0;
  }
  return withIntakeLock(root, async () => {
    const queue = readQueue(root);
    let cleared = 0;
    for (const [id, entry] of Object.entries(queue)) {
      if (entry.status !== "done" || entry.historyHidden === true) continue;
      queue[id] = {
        status: "done",
        ...(entry.outcome !== undefined ? { outcome: entry.outcome } : {}),
        historyHidden: true,
        updatedAt: entry.updatedAt,
      };
      cleared += 1;
    }
    if (cleared > 0) {
      writeQueue(root, queue);
    }
    return cleared;
  });
}

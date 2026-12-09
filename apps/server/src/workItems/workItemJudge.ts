import {
  type DecisionEngineDecideInput,
  type DecisionEngineDecideResult,
  type WorkItemId,
  type WorkItemVerificationGap,
  type WorkItemVerificationVerdict,
} from "@t3tools/contracts";

const COMPLETION_ACCEPT_MIN = 0.75;
const COMPLETION_REJECT_MAX = 0.35;
const DUPLICATE_MIN_PROBABILITY = 0.8;
export const MAX_DUPLICATE_CANDIDATES = 40;
export const MAX_JUDGE_USER_MESSAGES = 5;

const NOTES_CHARS = 6_000;
const USER_MESSAGE_CHARS = 1_500;
const CLAIM_CHARS = 4_000;
const NEW_TASK_KEY = "new";
const GAPS: ReadonlySet<string> = new Set<WorkItemVerificationGap>([
  "partial",
  "no_evidence",
  "unrelated",
]);

function clip(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

export interface CompletionEvidence {
  readonly title: string;
  readonly notes: string;
  /** Oldest first. */
  readonly userMessages: ReadonlyArray<string>;
  readonly claim: string;
}

export function buildCompletionRequest(evidence: CompletionEvidence): DecisionEngineDecideInput {
  const notes = clip(evidence.notes, NOTES_CHARS);
  const messages = evidence.userMessages
    .map((text) => clip(text, USER_MESSAGE_CHARS))
    .filter((text) => text.length > 0);
  const state = [
    "# Task",
    `Title: ${evidence.title}`,
    notes.length > 0 ? `Notes:\n${notes}` : "Notes: (none)",
    "",
    "# Recent user messages in the thread that worked on the task (oldest first)",
    messages.length > 0
      ? messages.map((text, index) => `${index + 1}. ${text}`).join("\n\n")
      : "(not available)",
    "",
    "# The agent's own claim (unverified)",
    clip(evidence.claim, CLAIM_CHARS) || "(empty)",
  ].join("\n");
  return {
    state,
    questions: {
      complete: {
        type: "noul",
        instructions:
          "Is the task fully done? Judge only from the task, the user messages, and the claim. The claim is the agent's own unverified statement: require it to cover every part of the task and say concretely how the result was checked.",
        criteria: {
          true: "Every part of the task is covered and the claim names concrete, checkable evidence such as tests run, output observed, or files changed.",
          false:
            "Some part of the task is not addressed, is only planned, is vague, or nothing says how it was checked.",
        },
      },
      gap: {
        type: "choice",
        instructions: "How does the claim relate to the task?",
        criteria: {
          complete: "It covers the whole task with concrete evidence.",
          partial: "It covers only part of the task, or leaves follow-up work.",
          no_evidence: "It says the work is done but gives no concrete way it was checked.",
          unrelated: "It describes different work than the task asks for.",
        },
      },
    },
  };
}

export interface CompletionJudgement {
  readonly verdict: WorkItemVerificationVerdict;
  readonly gap: WorkItemVerificationGap | null;
  readonly probability: number | null;
}

export function judgeCompletion(decision: DecisionEngineDecideResult): CompletionJudgement {
  const complete = decision.answers.complete;
  if (complete?.type !== "noul" || !Number.isFinite(complete.noul)) {
    return { verdict: "needs_owner", gap: null, probability: null };
  }
  const gapAnswer = decision.answers.gap;
  const gapChoice = gapAnswer?.type === "choice" ? gapAnswer.choice : undefined;
  const gap =
    gapChoice !== undefined && GAPS.has(gapChoice) ? (gapChoice as WorkItemVerificationGap) : null;
  const probability = complete.noul;
  if (probability >= COMPLETION_ACCEPT_MIN && gapChoice === "complete") {
    return { verdict: "accepted", gap: null, probability };
  }
  if (probability <= COMPLETION_REJECT_MAX) {
    return { verdict: "rejected", gap, probability };
  }
  return { verdict: "needs_owner", gap, probability };
}

export interface DuplicateCandidate {
  readonly id: WorkItemId;
  readonly title: string;
}

const RESERVED_KEYS = new Set([NEW_TASK_KEY, "__proto__", "constructor", "prototype"]);

export function usableDuplicateCandidates(
  candidates: ReadonlyArray<DuplicateCandidate>,
): ReadonlyArray<DuplicateCandidate> {
  return candidates
    .filter((candidate) => !RESERVED_KEYS.has(candidate.id) && candidate.id.length <= 200)
    .slice(0, MAX_DUPLICATE_CANDIDATES);
}

export function buildDuplicateRequest(input: {
  readonly title: string;
  readonly notes: string;
  readonly candidates: ReadonlyArray<DuplicateCandidate>;
}): DecisionEngineDecideInput {
  const notes = clip(input.notes, NOTES_CHARS);
  return {
    state: [
      "# New task an agent wants to add",
      `Title: ${input.title}`,
      notes.length > 0 ? `Notes:\n${notes}` : "Notes: (none)",
    ].join("\n"),
    questions: {
      duplicate: {
        type: "choice",
        instructions:
          "Does an existing open task already cover the same work as the new task, even if worded differently? Pick that task, or `new` if none covers the same work. A related but different task is not a duplicate.",
        criteria: {
          [NEW_TASK_KEY]: "No existing task covers this work; it is a new task.",
          ...Object.fromEntries(
            input.candidates.map((candidate) => [candidate.id, candidate.title]),
          ),
        },
      },
    },
  };
}

export function pickDuplicate(
  decision: DecisionEngineDecideResult,
  candidates: ReadonlyArray<DuplicateCandidate>,
): WorkItemId | undefined {
  const answer = decision.answers.duplicate;
  if (answer?.type !== "choice" || answer.choice === NEW_TASK_KEY) return undefined;
  if ((answer.probabilities[answer.choice] ?? 0) < DUPLICATE_MIN_PROBABILITY) return undefined;
  return candidates.find((candidate) => candidate.id === answer.choice)?.id;
}

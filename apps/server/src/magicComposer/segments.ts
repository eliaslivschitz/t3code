import {
  DECISION_ENGINE_LIMITS,
  type DecisionEngineDecideInput,
  type DecisionEngineDecideResult,
  type MagicComposerNamedChoice,
  type MagicComposerSegment,
} from "@t3tools/contracts";

const TITLE_CHARS = 96;
const RELATIONS = ["independent", "sequence", "result", "condition", "uncertain"] as const;
const CHOICES = ["same", ...RELATIONS] as const;
const DEPENDENT = new Set<string>(["sequence", "result", "condition"]);

export interface BoundaryCandidate {
  readonly id: string;
  readonly start: number;
  readonly left: string;
  readonly right: string;
}

export interface BoundaryPlan {
  readonly request: DecisionEngineDecideInput;
  readonly candidates: ReadonlyArray<BoundaryCandidate>;
  readonly text: string;
  readonly overflow: boolean;
  readonly oversize: boolean;
  readonly sharedEligible: boolean;
  readonly sharedEnd: number | undefined;
}

export interface BoundaryOutcome {
  readonly tasks: ReadonlyArray<MagicComposerSegment>;
  readonly needsConfirmation: boolean;
  readonly confidence: number;
  readonly choices: ReadonlyArray<MagicComposerNamedChoice>;
}

function titleOf(text: string): string {
  const compact = text.replace(/\s+/gu, " ").trim();
  return compact.length <= TITLE_CHARS ? compact : `${compact.slice(0, TITLE_CHARS - 1)}…`;
}

interface SourceLine {
  readonly start: number;
  readonly end: number;
  readonly next: number;
}

function sourceLines(text: string): ReadonlyArray<SourceLine> {
  const lines: SourceLine[] = [];
  let start = 0;
  while (start < text.length) {
    let end = start;
    while (end < text.length && text[end] !== "\n" && text[end] !== "\r") end += 1;
    let next = end;
    if (text[next] === "\r" && text[next + 1] === "\n") next += 2;
    else if (text[next] === "\r" || text[next] === "\n") next += 1;
    lines.push({ start, end, next });
    start = next;
  }
  if (lines.length === 0 || /(?:\r\n|\r|\n)$/u.test(text)) {
    lines.push({ start: text.length, end: text.length, next: text.length });
  }
  return lines;
}

function sharedPrefixEnd(text: string): number | undefined {
  const lines = sourceLines(text);
  if (lines.length === 0 || text.slice(lines[0]!.start, lines[0]!.end).trim() === "") {
    return undefined;
  }
  for (let index = 1; index < lines.length; index += 1) {
    if (text.slice(lines[index]!.start, lines[index]!.end).trim() !== "") continue;
    let next = index + 1;
    while (next < lines.length && text.slice(lines[next]!.start, lines[next]!.end).trim() === "") {
      next += 1;
    }
    return next < lines.length ? lines[next]!.start : undefined;
  }
  return undefined;
}

/** A closed-choice boundary request. Offsets come from the original UTF-16 text. */
export function buildBoundaryPlan(text: string): BoundaryPlan {
  const words = Array.from(text.matchAll(/\S+/gu));
  const gapCount = Math.max(0, words.length - 1);
  const sharedEnd = sharedPrefixEnd(text);
  const reserveShared = sharedEnd !== undefined && gapCount > 0;
  const budget = Math.max(0, DECISION_ENGINE_LIMITS.questions - (reserveShared ? 1 : 0));
  const candidateCount = Math.min(gapCount, budget);
  const candidates = Array.from({ length: candidateCount }, (_, index) => {
    const wordIndex =
      candidateCount <= 1 ? 1 : 1 + Math.round((index * (gapCount - 1)) / (candidateCount - 1));
    const word = words[wordIndex];
    const previous = words[wordIndex - 1];
    return {
      id: `b${index}`,
      start: word?.index ?? 0,
      left: previous?.[0] ?? "",
      right: word?.[0] ?? "",
    };
  });
  const sharedEligible = candidates.length > 0 && sharedEnd !== undefined;
  const questions = Object.fromEntries([
    ...candidates.map((_, index) => [
      `gap_${index}`,
      {
        type: "choice" as const,
        instructions: `Boundary ${index + 1} at UTF-16 offset ${candidates[index]?.start ?? 0}. Choose how the text before this offset relates to the text after it.`,
        criteria: {
          same: "One task. Do not split here.",
          independent: "A separate task starts here and does not depend on the previous task.",
          sequence: "A separate task starts here and must wait for the previous task.",
          result: "A separate task starts here and needs the previous task's result.",
          condition: "A separate task starts here only if the previous task succeeds.",
          uncertain: "The boundary is unclear.",
        },
      },
    ]),
    ...(sharedEligible
      ? [
          [
            "shared",
            {
              type: "choice" as const,
              instructions:
                "Does a structurally separate opening apply to every following task, instead of being a task itself?",
              criteria: {
                none: "No shared opening.",
                prefix: "The opening applies to every following task.",
              },
            },
          ],
        ]
      : []),
  ]);
  return {
    request: {
      state: `Original message (${text.length} UTF-16 code units):\n\n${text}`,
      questions,
    },
    candidates,
    text,
    overflow: gapCount > candidateCount,
    oversize: text.length > 100_000,
    sharedEligible,
    sharedEnd,
  };
}

const answerChoice = (decision: DecisionEngineDecideResult, key: string): string | undefined => {
  const answer = decision.answers[key];
  return answer?.type === "choice" ? answer.choice : undefined;
};

const answerConfidence = (decision: DecisionEngineDecideResult, key: string): number => {
  const answer = decision.answers[key];
  return answer?.type === "choice" ? answer.confidence : 0;
};

const saneConfidence = (confidence: number): boolean =>
  Number.isFinite(confidence) && confidence >= 0 && confidence <= 1;

const publicChoice = (
  question: string,
  options: ReadonlyArray<string>,
  selected: string | undefined,
  confidence: number,
): MagicComposerNamedChoice | undefined => {
  if (selected === undefined || !options.includes(selected)) return undefined;
  const unique = [
    ...new Set(options.map((option) => option.trim()).filter((option) => option !== "")),
  ];
  if (!unique.includes(selected)) return undefined;
  return {
    question,
    options: unique,
    selected,
    ...(Number.isFinite(confidence) ? { confidence } : {}),
  };
};

function makeTask(text: string, start: number, end: number, index: number): MagicComposerSegment {
  const taskText = text.slice(start, end);
  return { id: `task-${index + 1}`, title: titleOf(taskText), text: taskText, start, end };
}

/** Decodes offered boundary ids. Every non-same choice splits; nothing is deleted by pattern. */
export function readBoundaryPlan(
  plan: BoundaryPlan,
  decision: DecisionEngineDecideResult,
): BoundaryOutcome {
  const selected = plan.candidates.map((_, index) => answerChoice(decision, `gap_${index}`));
  const confidences = plan.candidates.map((_, index) => answerConfidence(decision, `gap_${index}`));
  const sharedChoice = plan.sharedEligible ? answerChoice(decision, "shared") : undefined;
  const sharedConfidence = plan.sharedEligible ? answerConfidence(decision, "shared") : 1;
  const choices = [
    ...selected.flatMap((choice, index) => {
      const made = publicChoice(
        `Boundary ${index + 1}`,
        CHOICES,
        choice,
        confidences[index] ?? Number.NaN,
      );
      return made === undefined ? [] : [made];
    }),
    ...(plan.sharedEligible
      ? [
          publicChoice("Shared opening", ["none", "prefix"], sharedChoice, sharedConfidence),
        ].flatMap((choice) => (choice === undefined ? [] : [choice]))
      : []),
  ];
  const missing = selected.some(
    (choice, index) =>
      choice === undefined ||
      !(CHOICES as ReadonlyArray<string>).includes(choice) ||
      !saneConfidence(confidences[index] ?? Number.NaN),
  );
  const sharedBad =
    plan.sharedEligible &&
    ((sharedChoice !== "none" && sharedChoice !== "prefix") || !saneConfidence(sharedConfidence));
  if (missing || plan.oversize || sharedBad) {
    return {
      tasks: [makeTask(plan.text, 0, plan.text.length, 0)],
      needsConfirmation: true,
      confidence: 0,
      choices,
    };
  }

  const shared = sharedChoice === "prefix" && plan.sharedEnd !== undefined && plan.sharedEnd > 0;
  const sharedEnd = shared ? (plan.sharedEnd ?? 0) : 0;
  let removedBoundary = false;
  let boundaries = plan.candidates.flatMap((candidate, index) =>
    selected[index] !== undefined && selected[index] !== "same" ? [candidate.start] : [],
  );
  if (shared) {
    const retained = boundaries.filter((boundary) => boundary > sharedEnd);
    removedBoundary = retained.length !== boundaries.length;
    boundaries = retained;
  }
  boundaries = [...new Set(boundaries)]
    .filter((boundary) => boundary > 0 && boundary < plan.text.length)
    .sort((left, right) => left - right);
  const relationsAtStart = new Map(
    plan.candidates.map((candidate, index) => [candidate.start, selected[index]]),
  );
  const edges = [0, ...boundaries, plan.text.length];
  const tasks = edges.slice(0, -1).map((start, index) => {
    const end = edges[index + 1] ?? plan.text.length;
    const chosen = index === 0 ? "independent" : relationsAtStart.get(start);
    const relation = (RELATIONS as ReadonlyArray<string>).includes(chosen ?? "")
      ? (chosen as (typeof RELATIONS)[number])
      : ("uncertain" as const);
    const task = makeTask(plan.text, start, end, index);
    return {
      ...task,
      relation,
      ...(DEPENDENT.has(relation) ? { dependsOn: [`task-${index}`] } : {}),
    };
  });
  const decorated = tasks.map((task) =>
    shared && (task.start ?? 0) >= sharedEnd
      ? { ...task, sharedRanges: [{ start: 0, end: sharedEnd }] }
      : task,
  );
  const concatenated = decorated.map((task) => task.text).join("");
  const actionable = [...confidences, ...(plan.sharedEligible ? [sharedConfidence] : [])];
  const confidence = actionable.length > 0 ? Math.min(...actionable) : 1;
  const intact = concatenated === plan.text;
  return {
    tasks: intact ? decorated : [makeTask(plan.text, 0, plan.text.length, 0)],
    needsConfirmation:
      plan.overflow || removedBoundary || !intact || selected.includes("uncertain"),
    confidence: intact ? confidence : 0,
    choices,
  };
}

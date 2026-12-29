import {
  type DecisionChoiceQuestion,
  type DecisionEngineDecideInput,
  type DecisionEngineDecideResult,
  JEV_DECISION_LIMITS,
} from "@t3tools/contracts/decisionEngine";
import type { MagicComposerSegment } from "@t3tools/contracts/magicComposer";

const TITLE_CHARS = 96;
/** More than this many tasks are only counted, not placed. */
const MAX_TASKS = 9;
const MAX_WORDS = 2_000;
/** Jev takes the fewest options, and one of them says that the place is not among them. */
const WORDS_PER_QUESTION = JEV_DECISION_LIMITS.choiceOptions - 1;
const ELSEWHERE = "none";
/** A cut this many words off still leaves every task whole. */
const NEAR = 2;

const RELATIONS = {
  independent: 'No. Words such as "after that" that only go on to the next task do not count.',
  sequence: "Yes, the message says to start it only when the task before it is done.",
  result: "Yes, it uses what the task before it produces.",
  condition: "Yes, it is done only if the task before it succeeds.",
} as const;
type Relation = keyof typeof RELATIONS;

const COUNTS: Readonly<Record<string, string>> = Object.fromEntries(
  ["One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten or more"].map(
    (label, index) => [String(index + 1), label],
  ),
);

export interface Split {
  readonly tasks: ReadonlyArray<MagicComposerSegment>;
  /** The number of the word where each task starts, from 1. */
  readonly words: ReadonlyArray<number>;
  readonly certainty: number;
}

const wordsOf = (text: string) => Array.from(text.matchAll(/\S+/gu));
const withRule = (instructions: string, rule: string) =>
  rule.trim() === ""
    ? instructions
    : `${instructions} A rule of the person who wrote the message comes first: ${rule.trim()}`;

/**
 * Asked before the places, because the questions about places have to name the number of tasks.
 * Asked together, their answers contradict each other. Steps that build on each other stay one
 * task: delivery starts all tasks at once, so a later one would miss the result of an earlier one.
 */
export const taskCountQuestion = (rule: string): DecisionChoiceQuestion => ({
  type: "choice",
  instructions: withRule(
    "How many separate tasks does this message ask for? Separate tasks could be done by different people at the same time, because none of them needs the result of another. Investigating, fixing, testing and reporting on the same thing is one task, and so are steps that build on each other, a list of what one thing should have, and short follow-ups or applying one action to multiple items or models on the same topic. Different goals are different tasks, even without punctuation.",
    rule,
  ),
  criteria: COUNTS,
});

export const oneTask = (text: string): Split => ({
  tasks: [taskAt(text, 0, 0, text.length)],
  words: [1],
  certainty: 1,
});

/** Where each of `count` tasks starts. Nothing when there are too many tasks or words to place. */
export function buildStartsRequest(
  text: string,
  count: number,
  rule: string,
): DecisionEngineDecideInput | undefined {
  const words = wordsOf(text);
  if (count > MAX_TASKS || count > words.length || words.length > MAX_WORDS) return undefined;
  const about = `The message asks for ${count} separate tasks, one after the other.`;
  const numbers = (from: number, to: number) =>
    Object.fromEntries(Array.from({ length: to - from + 1 }, (_, index) => [from + index, ""]));
  const questions: Record<string, DecisionChoiceQuestion> = {
    start_1: {
      type: "choice",
      instructions: `${about} Task 1 starts at the first word, unless the message opens with words that apply to every task, such as where to work or what to leave alone. At which word does task 1 start?`,
      criteria: numbers(1, Math.min(words.length, WORDS_PER_QUESTION)),
    },
  };
  const parts: Array<Record<string, string>> = [];
  for (let from = 2; from <= words.length; from += WORDS_PER_QUESTION) {
    parts.push(numbers(from, Math.min(words.length, from + WORDS_PER_QUESTION - 1)));
  }
  for (let task = 2; task <= count; task += 1) {
    parts.forEach((part, index) => {
      questions[`start_${task}_${index}`] = {
        type: "choice",
        instructions: withRule(
          `${about} At which word does task ${task} start? Words that only lead into a task, such as "and also", "another thing" or "besides that", belong to the task they introduce, so choose the first of them.`,
          rule,
        ),
        criteria:
          parts.length > 1 || words.length === 2
            ? { ...part, [ELSEWHERE]: "At none of these words" }
            : part,
      };
    });
    questions[`relation_${task}`] = {
      type: "choice",
      instructions: `${about} Does task ${task} have to wait for the task before it?`,
      criteria: RELATIONS,
    };
  }
  return {
    // On one line, the engine takes the number of a word for that of its neighbour.
    state: `Message, ${words.length} words, one numbered word per line:\n\n${words
      .map(([word], index) => `${index + 1}. ${word}`)
      .join("\n")}`,
    questions,
  };
}

const choiceOf = (decision: DecisionEngineDecideResult, key: string) => {
  const answer = decision.answers[key];
  return answer?.type === "choice" ? answer : undefined;
};

/** The word a task starts at, when exactly one of the questions about it names one. */
function readStart(decision: DecisionEngineDecideResult, keys: ReadonlyArray<string>) {
  let word: number | undefined;
  let certainty = 1;
  for (const key of keys) {
    const answer = choiceOf(decision, key);
    if (answer === undefined) return undefined;
    if (answer.choice === ELSEWHERE) {
      certainty = Math.min(certainty, answer.confidence);
      continue;
    }
    if (word !== undefined) return undefined;
    const chosen = Number(answer.choice);
    word = chosen;
    let near = 0;
    for (const [option, probability] of Object.entries(answer.probabilities)) {
      if (Math.abs(Number(option) - chosen) <= NEAR) near += probability;
    }
    certainty = Math.min(certainty, Math.max(near, answer.confidence));
  }
  return word === undefined ? undefined : { word, certainty: Math.min(1, certainty) };
}

/** The tasks as slices of the exact text, or nothing when the answers contradict each other. */
export function readStarts(
  text: string,
  count: number,
  request: DecisionEngineDecideInput,
  decision: DecisionEngineDecideResult,
): Split | undefined {
  const offsets = wordsOf(text).map(({ index }) => index);
  const words: number[] = [];
  const relations: Relation[] = [];
  let certainty = 1;
  for (let task = 1; task <= count; task += 1) {
    const start = readStart(
      decision,
      Object.keys(request.questions).filter(
        (key) => key === `start_${task}` || key.startsWith(`start_${task}_`),
      ),
    );
    if (start === undefined || start.word <= (words.at(-1) ?? 0)) return undefined;
    words.push(start.word);
    certainty = Math.min(certainty, start.certainty);
    if (task === 1) {
      relations.push("independent");
      continue;
    }
    const relation = choiceOf(decision, `relation_${task}`);
    if (relation === undefined || !Object.hasOwn(RELATIONS, relation.choice)) return undefined;
    relations.push(relation.choice as Relation);
    // Which kind of waiting it is changes little, so only waiting or not has to be sure.
    certainty = Math.min(
      certainty,
      relation.choice === "independent"
        ? relation.confidence
        : 1 - (relation.probabilities.independent ?? 0),
    );
  }
  // The first task keeps the opening that all of them share, because the slices cover the text.
  const opening = offsets[words[0]! - 1]!;
  const cuts = [0, ...words.slice(1).map((word) => offsets[word - 1]!), text.length];
  return {
    tasks: relations.map((relation, index) => ({
      ...taskAt(text, index, cuts[index]!, cuts[index + 1]!),
      relation,
      ...(relation === "independent" ? {} : { dependsOn: [`task-${index}`] }),
      ...(index > 0 && words[0]! > 1 ? { sharedRanges: [{ start: 0, end: opening }] } : {}),
    })),
    words,
    certainty,
  };
}

function taskAt(text: string, index: number, start: number, end: number): MagicComposerSegment {
  const slice = text.slice(start, end);
  const title = slice.replace(/\s+/gu, " ").trim();
  return {
    id: `task-${index + 1}`,
    title: title.length <= TITLE_CHARS ? title : `${title.slice(0, TITLE_CHARS - 1)}…`,
    text: slice,
    start,
    end,
    relation: "independent",
  };
}

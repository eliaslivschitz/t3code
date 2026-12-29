import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  DecisionEngineDecideInput,
  DecisionEngineDecideResult,
} from "@t3tools/contracts/decisionEngine";
import type {
  MagicComposerAnswer,
  MagicComposerAnswerEffect,
  MagicComposerAnsweredQuestion,
  MagicComposerDestination,
  MagicComposerNamedTrace,
  MagicComposerQuestion,
  MagicComposerSettings,
} from "@t3tools/contracts/magicComposer";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { MAGIC_COMPOSER_DESTINATION_KINDS } from "@t3tools/shared/magicComposer";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  buildStartsRequest,
  oneTask,
  readStarts,
  type Split,
  taskCountQuestion,
} from "./segments.ts";

/** An answer takes under a second. The message waits for it, so a stuck engine gets this long. */
const QUESTION_WAIT = Duration.seconds(8);

/** What came back for one question. Without a certainty, nothing did. */
export interface Reply {
  readonly question: MagicComposerQuestion;
  readonly answer?: MagicComposerAnswer;
  /** Absent when the engine could not say where the tasks start. */
  readonly split?: Split;
  readonly certainty?: number;
  readonly latencyMs: number;
}
export interface Asked {
  readonly replies: ReadonlyArray<Reply>;
  /** Absent when no engine answered. */
  readonly trace?: MagicComposerNamedTrace;
}
const NOTHING_ASKED: Asked = { replies: [] };

/**
 * Asks questions that stand next to each other in one request. A split into more than one task
 * needs a second one. Never fails: a question without an answer follows its own rule for that.
 */
export const askQuestions = Effect.fn("MagicComposer.askQuestions")(function* (input: {
  readonly text: string;
  /** Where the message is written. Only the owner's own questions get to see it. */
  readonly place: string;
  readonly questions: ReadonlyArray<MagicComposerQuestion>;
  readonly decide: (
    request: DecisionEngineDecideInput,
  ) => Effect.Effect<DecisionEngineDecideResult | undefined>;
}): Effect.fn.Return<Asked> {
  const { text, questions } = input;
  if (questions.length === 0) return NOTHING_ASKED;
  const wordCount = text.trim().split(/\s+/u).length;
  const asked = questions.filter(({ _tag }) => _tag !== "split" || wordCount > 1);
  const startedAt = yield* Clock.currentTimeMillis;
  const since = Effect.map(Clock.currentTimeMillis, (now) => Math.max(0, now - startedAt));
  const decide = (request: DecisionEngineDecideInput | undefined) =>
    request === undefined
      ? Effect.undefined
      : input
          .decide(request)
          .pipe(Effect.timeoutOption(QUESTION_WAIT), Effect.map(Option.getOrUndefined));
  const request: DecisionEngineDecideInput | undefined =
    asked.length === 0
      ? undefined
      : {
          state: [
            `Original message, ${wordCount} words:`,
            text,
            ...(asked.some(({ _tag }) => _tag === "choice") ? [input.place] : []),
          ].join("\n\n"),
          questions: Object.fromEntries(
            asked.map((question, index) => [
              String(index),
              question._tag === "split"
                ? taskCountQuestion(question.rule)
                : {
                    type: "choice" as const,
                    instructions: question.ask,
                    criteria: Object.fromEntries(
                      question.answers.map((answer, index) => [String(index + 1), answer.text]),
                    ),
                  },
            ]),
          ),
        };
  const decision = yield* decide(request);
  const answeredMs = yield* since;
  const replies: Reply[] = [];
  for (const question of questions) {
    const given = decision?.answers[String(asked.indexOf(question))];
    if (question._tag === "split" && wordCount <= 1) {
      replies.push({ question, split: oneTask(text), certainty: 1, latencyMs: 0 });
    } else if (given?.type !== "choice") {
      replies.push({ question, latencyMs: answeredMs });
    } else if (question._tag === "choice") {
      const answer = question.answers[Number(given.choice) - 1];
      replies.push({
        question,
        ...(answer === undefined ? {} : { answer }),
        certainty: given.confidence,
        latencyMs: answeredMs,
      });
    } else if (given.choice === "1") {
      const split = oneTask(text);
      replies.push({ question, split, certainty: given.confidence, latencyMs: answeredMs });
    } else {
      const count = Number(given.choice);
      const starts = buildStartsRequest(text, count, question.rule);
      const placed = yield* decide(starts);
      const split =
        starts === undefined || placed === undefined
          ? undefined
          : readStarts(text, count, starts, placed);
      replies.push({
        question,
        ...(split === undefined ? {} : { split }),
        certainty: Math.min(given.confidence, split?.certainty ?? 1),
        latencyMs: yield* since,
      });
    }
  }
  if (request === undefined || decision === undefined) return { replies };
  return {
    replies,
    trace: {
      stage: "questions",
      participant: "engine",
      engine: decision.engine,
      latencyMs: yield* since,
      questionCount: asked.length,
      optionCount: Math.max(
        ...Object.values(request.questions).map((question) =>
          question.type === "choice" ? Object.keys(question.criteria).length : 0,
        ),
      ),
      choices: replies.flatMap(({ question, answer, split, certainty }, index) => {
        const confidence = certainty === undefined ? {} : { confidence: certainty };
        if (question._tag === "split") {
          const selected = String(split?.words.length ?? "");
          return selected === ""
            ? []
            : [{ question: "Tasks", options: [selected], selected, ...confidence }];
        }
        const chosen = answer === undefined ? -1 : question.answers.indexOf(answer);
        // Agents read these too, and the owner's own words are not for them.
        const options = question.answers.map((_, option) => `Answer ${option + 1}`);
        return chosen < 0
          ? []
          : [
              {
                question: `Question ${index + 1}`,
                options,
                selected: options[chosen]!,
                optionNames: question.answers.map((option) => option.text),
                ...confidence,
              },
            ];
      }),
    },
  };
});

/** What the answers so far leave to the stages after them. */
export interface Steering {
  readonly kinds?: ReadonlyArray<MagicComposerDestination["_tag"]>;
  readonly projectId?: ProjectId;
  readonly modelSelection?: ModelSelection;
  readonly told: ReadonlyArray<string>;
}
/** Limits add up. Of two projects or models, the later answer has the last word, like a stage. */
export function steered(now: Steering, effect: MagicComposerAnswerEffect): Steering {
  switch (effect._tag) {
    case "destinations":
      return { ...now, kinds: effect.kinds.filter((kind) => now.kinds?.includes(kind) ?? true) };
    case "project":
      return { ...now, projectId: ProjectId.make(effect.project) };
    case "model":
      return { ...now, modelSelection: effect.modelSelection };
    case "tell":
      return { ...now, told: [...now.told, effect.text] };
    case "nothing":
    case "confirm":
      return now;
  }
}

/** The kinds of destination that the owner's rules and the answers leave. Absent for all of them. */
export function destinationsLeft(
  allowed: MagicComposerSettings["allowedDestinations"],
  { kinds, projectId }: Steering,
  currentProjectId: ProjectId,
): MagicComposerSettings["allowedDestinations"] {
  // What stays near the current conversation stays in its project too.
  const away = projectId !== undefined && projectId !== currentProjectId;
  if (kinds === undefined && !away) return allowed;
  return (allowed ?? MAGIC_COMPOSER_DESTINATION_KINDS).filter(
    (kind) => (kinds?.includes(kind) ?? true) && (!away || kind === "new" || kind === "thread"),
  );
}

export const answeredQuestion = (
  { question, answer, split, certainty, latencyMs }: Reply,
  outcome: MagicComposerAnsweredQuestion["outcome"],
): MagicComposerAnsweredQuestion => {
  const effect = question._tag === "split" ? "split" : answer?.effect._tag;
  return {
    id: question.id,
    ...(answer === undefined ? {} : { answer: answer.text }),
    ...(split === undefined ? {} : { words: split.words }),
    ...(certainty === undefined ? {} : { certainty }),
    ...(effect === undefined ? {} : { effect }),
    outcome,
    latencyMs,
  };
};

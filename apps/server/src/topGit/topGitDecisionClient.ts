import {
  DECISION_ENGINE_FORBIDDEN_KEYS,
  DECISION_ENGINE_LIMITS,
  type DecisionChoiceQuestion,
  type DecisionEngineAnswer,
  type DecisionEngineDecideResult,
  type DecisionEngineName,
  type DecisionEngineQuestion,
  type DecisionNoulQuestion,
  type DecisionScoreQuestion,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

/**
 * Thin client for the Decision Engine (`decide` contract: Jev primary + 60s Gemini quota fallback).
 * Reuses the exact wire protocol from `bb-plugin-decision-engine` without copying its UI or KV store.
 */

export type { DecisionChoiceQuestion, DecisionNoulQuestion, DecisionScoreQuestion };
export type DecisionQuestion = DecisionEngineQuestion;

export interface DecisionRequest {
  readonly state: string;
  readonly questions: Readonly<Record<string, DecisionQuestion>>;
}

export type DecisionAnswer = DecisionEngineAnswer;
export type DecisionResult = DecisionEngineDecideResult;

export type DecisionAskFn = (
  request: DecisionRequest,
  signal: AbortSignal,
  options?: { readonly engine?: DecisionEngineName },
) => Promise<DecisionResult>;

export const JEV_DECISION_URL = "https://api.typesafe.ai/v1/systemone";
export const GEMINI_DECISION_URL = "https://generativelanguage.googleapis.com/v1beta/decisions";
const JEV_DECISION_MODEL = "jev-latest";
const GEMINI_DECISION_MODEL = "gemini-decision-1";

export class TopGitDecisionError extends Schema.TaggedError<TopGitDecisionError>()(
  "TopGitDecisionError",
  {
    message: Schema.String,
    status: Schema.optional(Schema.Number),
  },
) {}

const isTopGitDecisionError = Schema.is(TopGitDecisionError);

export type DecisionFetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const DEFAULT_TIMEOUT_MS = 5_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unit(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new TopGitDecisionError({ message: `${label} must be between 0 and 1` });
  }
  return value;
}

function scrub(text: string, apiKey: string): string {
  return apiKey.length > 0 ? text.split(apiKey).join("[key]") : text;
}

function validateKeyName(name: string, label: string): void {
  if (name.length === 0 || name.length > DECISION_ENGINE_LIMITS.nameChars) {
    throw new TopGitDecisionError({ message: `invalid ${label} name` });
  }
  if (DECISION_ENGINE_FORBIDDEN_KEYS.has(name)) {
    throw new TopGitDecisionError({ message: `${label} name "${name}" is reserved` });
  }
}

function validateRequest(request: DecisionRequest): void {
  if (request.state.trim().length === 0) {
    throw new TopGitDecisionError({ message: "missing state" });
  }
  if (request.state.length > DECISION_ENGINE_LIMITS.stateChars) {
    throw new TopGitDecisionError({
      message: `state exceeds ${DECISION_ENGINE_LIMITS.stateChars} characters`,
    });
  }
  const names = Object.keys(request.questions);
  if (names.length === 0) {
    throw new TopGitDecisionError({ message: "missing questions" });
  }
  if (names.length > DECISION_ENGINE_LIMITS.questions) {
    throw new TopGitDecisionError({
      message: `too many questions (max ${DECISION_ENGINE_LIMITS.questions})`,
    });
  }
  for (const name of names) {
    validateKeyName(name, "question");
    const question = request.questions[name];
    if (!question || question.instructions.trim().length === 0) {
      throw new TopGitDecisionError({ message: `missing instructions for ${name}` });
    }
    if (question.instructions.length > DECISION_ENGINE_LIMITS.instructionsChars) {
      throw new TopGitDecisionError({
        message: `instructions for ${name} exceed ${DECISION_ENGINE_LIMITS.instructionsChars} characters`,
      });
    }
    if (question.type === "noul") {
      if (
        question.criteria &&
        (question.criteria.true.length > DECISION_ENGINE_LIMITS.criterionChars ||
          question.criteria.false.length > DECISION_ENGINE_LIMITS.criterionChars)
      ) {
        throw new TopGitDecisionError({ message: `criteria for ${name} exceed limit` });
      }
    } else if (question.type === "choice") {
      const optionKeys = Object.keys(question.criteria);
      if (optionKeys.length < 2) {
        throw new TopGitDecisionError({ message: `choice ${name} needs at least two options` });
      }
      if (optionKeys.length > DECISION_ENGINE_LIMITS.choiceOptions) {
        throw new TopGitDecisionError({
          message: `choice ${name} exceeds ${DECISION_ENGINE_LIMITS.choiceOptions} options`,
        });
      }
      for (const option of optionKeys) {
        validateKeyName(option, `option in ${name}`);
        if ((question.criteria[option] ?? "").length > DECISION_ENGINE_LIMITS.criterionChars) {
          throw new TopGitDecisionError({ message: `criterion ${name}.${option} exceeds limit` });
        }
      }
    } else {
      if (question.criteria.length < 2) {
        throw new TopGitDecisionError({ message: `score ${name} needs at least two levels` });
      }
      if (question.criteria.length > DECISION_ENGINE_LIMITS.scoreLevels) {
        throw new TopGitDecisionError({
          message: `score ${name} exceeds ${DECISION_ENGINE_LIMITS.scoreLevels} levels`,
        });
      }
      for (const level of question.criteria) {
        if (level.length > DECISION_ENGINE_LIMITS.criterionChars) {
          throw new TopGitDecisionError({ message: `criterion in ${name} exceeds limit` });
        }
      }
    }
  }
}

function readAnswers(
  json: unknown,
  questions: Readonly<Record<string, DecisionQuestion>>,
): Record<string, DecisionAnswer> {
  if (!isRecord(json) || !isRecord(json.answers)) {
    throw new TopGitDecisionError({ message: "decision engine response has no answers" });
  }
  const received = json.answers;
  for (const name of Object.keys(received)) {
    if (!Object.hasOwn(questions, name)) {
      throw new TopGitDecisionError({
        message: `decision engine answered unasked question ${name}`,
      });
    }
  }
  const answers: Record<string, DecisionAnswer> = {};
  for (const [name, question] of Object.entries(questions)) {
    if (!Object.hasOwn(received, name)) {
      throw new TopGitDecisionError({ message: `decision engine omitted answer ${name}` });
    }
    const raw = received[name];
    if (!isRecord(raw) || raw.type !== question.type) {
      throw new TopGitDecisionError({ message: `unexpected answer type for ${name}` });
    }
    if (question.type === "noul") {
      const noul = unit(raw.noul, `${name}.noul`);
      const confidence =
        raw.confidence === undefined
          ? Math.max(noul, 1 - noul)
          : unit(raw.confidence, `${name}.confidence`);
      answers[name] = { type: "noul", noul, confidence };
    } else if (question.type === "choice") {
      const options = Object.keys(question.criteria);
      if (typeof raw.choice !== "string" || !options.includes(raw.choice)) {
        throw new TopGitDecisionError({ message: `answer ${name} picked an unoffered option` });
      }
      if (!isRecord(raw.probabilities)) {
        throw new TopGitDecisionError({ message: `answer ${name} missing probabilities` });
      }
      const probabilities: Record<string, number> = {};
      for (const [key, value] of Object.entries(raw.probabilities)) {
        if (!options.includes(key)) {
          throw new TopGitDecisionError({
            message: `answer ${name} rated unoffered option ${key}`,
          });
        }
        probabilities[key] = unit(value, `${name}.${key}`);
      }
      if (!Object.hasOwn(probabilities, raw.choice)) {
        throw new TopGitDecisionError({
          message: `answer ${name} omitted its own choice probability`,
        });
      }
      answers[name] = {
        type: "choice",
        choice: raw.choice,
        probabilities,
        confidence: unit(raw.confidence, `${name}.confidence`),
      };
    } else {
      const top = question.criteria.length - 1;
      if (
        typeof raw.score !== "number" ||
        !Number.isFinite(raw.score) ||
        raw.score < 0 ||
        raw.score > top
      ) {
        throw new TopGitDecisionError({
          message: `answer ${name} score must be between 0 and ${top}`,
        });
      }
      if (!isRecord(raw.probabilities)) {
        throw new TopGitDecisionError({ message: `answer ${name} missing probabilities` });
      }
      const probabilities: Record<string, number> = {};
      const entries = Object.entries(raw.probabilities);
      if (entries.length === 0) {
        throw new TopGitDecisionError({ message: `answer ${name} has empty probabilities` });
      }
      for (const [key, value] of entries) {
        const parsed = Number(key);
        if (!Number.isInteger(parsed) || String(parsed) !== key || parsed < 0 || parsed > top) {
          throw new TopGitDecisionError({
            message: `answer ${name} rated out-of-range level ${key}`,
          });
        }
        probabilities[key] = unit(value, `${name}.${key}`);
      }
      answers[name] = {
        type: "score",
        score: raw.score,
        probabilities,
        confidence: unit(raw.confidence, `${name}.confidence`),
      };
    }
  }
  return answers;
}

function geminiQuestions(questions: Readonly<Record<string, DecisionQuestion>>) {
  const out: Record<string, unknown> = {};
  for (const [name, question] of Object.entries(questions)) {
    if (question.type === "noul") {
      out[name] = {
        type: "noul",
        instructions: question.instructions,
        ...(question.criteria
          ? {
              criteria: {
                true_description: question.criteria.true,
                false_description: question.criteria.false,
              },
            }
          : {}),
      };
    } else if (question.type === "choice") {
      out[name] = {
        type: "choice",
        instructions: question.instructions,
        criteria: question.criteria,
      };
    } else {
      out[name] = {
        type: "score",
        instructions: question.instructions,
        criteria: question.criteria,
      };
    }
  }
  return out;
}

async function postDecision(input: {
  readonly engine: "jev" | "gemini";
  readonly url: string;
  readonly model: string;
  readonly apiKey: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
  readonly request: DecisionRequest;
  readonly fetchImpl: DecisionFetchLike;
  readonly timeoutMs: number;
  readonly callerSignal: AbortSignal;
  readonly now: () => number;
}): Promise<DecisionResult> {
  if (input.apiKey.trim().length === 0) {
    throw new TopGitDecisionError({ message: `missing ${input.engine} api key` });
  }
  validateRequest(input.request);
  if (input.callerSignal.aborted) {
    throw new TopGitDecisionError({ message: "decision engine request cancelled" });
  }
  const started = input.now();
  const timeoutSignal = AbortSignal.timeout(input.timeoutMs);
  const signal = AbortSignal.any([timeoutSignal, input.callerSignal]);
  try {
    const response = await input.fetchImpl(input.url, {
      method: "POST",
      headers: input.headers,
      body: JSON.stringify(input.body),
      signal,
    });
    const text = await response.text();
    if (!response.ok) {
      throw new TopGitDecisionError({
        message: `${new URL(input.url).host} returned ${response.status}: ${scrub(text, input.apiKey).slice(0, 180)}`,
        status: response.status,
      });
    }
    let json: unknown;
    try {
      json = JSON.parse(text) as unknown;
    } catch {
      throw new TopGitDecisionError({
        message: `${new URL(input.url).host} returned unreadable JSON`,
        status: response.status,
      });
    }
    return {
      engine: input.engine,
      model:
        isRecord(json) && typeof json.model === "string" && json.model.length > 0
          ? json.model
          : input.model,
      answers: readAnswers(json, input.request.questions),
      ms: Math.max(0, input.now() - started),
    };
  } catch (error) {
    if (isTopGitDecisionError(error)) throw error;
    if (input.callerSignal.aborted) {
      throw new TopGitDecisionError({ message: "decision engine request cancelled" });
    }
    if (timeoutSignal.aborted) {
      throw new TopGitDecisionError({ message: "decision engine timed out" });
    }
    throw new TopGitDecisionError({
      message:
        error instanceof Error
          ? scrub(error.message, input.apiKey)
          : "decision engine request failed",
    });
  }
}

export function readTopGitDecisionKeysFromEnv(): {
  readonly jevKey: string;
  readonly geminiKey: string;
} {
  return {
    jevKey: (process.env.TOP_GIT_JEV_KEY ?? process.env.JEV_API_KEY ?? "").trim(),
    geminiKey: (process.env.TOP_GIT_GEMINI_KEY ?? process.env.GEMINI_API_KEY ?? "").trim(),
  };
}

export function createTopGitDecisionClient(options: {
  readonly engine?: DecisionEngineName;
  readonly jevKey?: string;
  readonly geminiKey?: string;
  readonly fetchImpl?: DecisionFetchLike;
  readonly timeoutMs?: number;
  readonly now?: () => number;
}): DecisionAskFn {
  const preferredEngine: DecisionEngineName = options.engine ?? "jev";
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  let jevBlockedUntil = 0;

  const callJev = (request: DecisionRequest, signal: AbortSignal) =>
    postDecision({
      engine: "jev",
      url: JEV_DECISION_URL,
      model: JEV_DECISION_MODEL,
      apiKey: options.jevKey ?? "",
      headers: {
        authorization: `Bearer ${options.jevKey ?? ""}`,
        "content-type": "application/json",
      },
      body: { model: JEV_DECISION_MODEL, state: request.state, questions: request.questions },
      request,
      fetchImpl,
      timeoutMs,
      callerSignal: signal,
      now,
    });

  const callGemini = (request: DecisionRequest, signal: AbortSignal) =>
    postDecision({
      engine: "gemini",
      url: GEMINI_DECISION_URL,
      model: GEMINI_DECISION_MODEL,
      apiKey: options.geminiKey ?? "",
      headers: {
        "x-goog-api-key": options.geminiKey ?? "",
        "content-type": "application/json",
      },
      body: {
        model: GEMINI_DECISION_MODEL,
        input: request.state,
        questions: geminiQuestions(request.questions),
      },
      request,
      fetchImpl,
      timeoutMs,
      callerSignal: signal,
      now,
    });

  return async (request, signal, callOptions) => {
    if (callOptions?.engine === "jev") {
      return callJev(request, signal);
    }
    if (callOptions?.engine === "gemini") {
      return callGemini(request, signal);
    }
    if (preferredEngine === "gemini") {
      return callGemini(request, signal);
    }
    const hasJev = (options.jevKey ?? "").trim().length > 0;
    const hasGemini = (options.geminiKey ?? "").trim().length > 0;
    if (!hasJev && hasGemini) {
      return callGemini(request, signal);
    }
    if (now() < jevBlockedUntil && hasGemini) {
      return callGemini(request, signal);
    }
    try {
      return await callJev(request, signal);
    } catch (error) {
      if (!isTopGitDecisionError(error) || !hasGemini) throw error;
      const quotaExhausted =
        error.status === 402 ||
        error.status === 429 ||
        (error.status === 403 &&
          /quota|budget|credits?|billing|resource.exhausted/i.test(error.message));
      if (!quotaExhausted) throw error;
      jevBlockedUntil = now() + 60_000;
      return callGemini(request, signal);
    }
  };
}

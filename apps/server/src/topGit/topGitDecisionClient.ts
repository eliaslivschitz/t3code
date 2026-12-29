import {
  DecisionEngineDecideInput,
  decisionRequestNeedsGemini,
  DEFAULT_DECISION_ENGINE_SETTINGS,
  type DecisionEngineAnswer,
  type DecisionEngineDecideResult,
  type DecisionEngineMediaBlock,
  type DecisionEngineName,
  type DecisionEngineQuestion,
  type DecisionEngineUsage,
} from "@t3tools/contracts/decisionEngine";
import * as Schema from "effect/Schema";

export interface DecisionRequest {
  readonly state?: string;
  readonly media?: ReadonlyArray<DecisionEngineMediaBlock>;
  readonly questions: Readonly<Record<string, DecisionEngineQuestion>>;
}

export type DecisionAskFn = (
  request: DecisionRequest,
  signal: AbortSignal,
  options?: { readonly engine?: DecisionEngineName },
) => Promise<DecisionEngineDecideResult>;

export const JEV_DECISION_URL = "https://api.typesafe.ai/v1/systemone";
export const GEMINI_DECISION_URL = "https://generativelanguage.googleapis.com/v1beta/decisions";
const JEV_DECISION_MODEL = "jev-latest";
export const GEMINI_DECISION_MODEL = "gemini-decision-2";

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

const validateDecideInput = Schema.decodeUnknownSync(DecisionEngineDecideInput);

function validateRequest(request: DecisionRequest): void {
  try {
    validateDecideInput(request);
  } catch (error) {
    throw new TopGitDecisionError({
      message: error instanceof Error ? error.message : "invalid decision engine request",
    });
  }
}

function readAnswers(
  json: unknown,
  questions: Readonly<Record<string, DecisionEngineQuestion>>,
): Record<string, DecisionEngineAnswer> {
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
  const answers: Record<string, DecisionEngineAnswer> = {};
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
      const legend: Record<string, string> = {};
      if (isRecord(raw.legend)) {
        for (const [key, value] of Object.entries(raw.legend)) {
          if (typeof value === "string") legend[key] = value;
        }
      }
      answers[name] = {
        type: "score",
        score: raw.score,
        probabilities,
        confidence: unit(raw.confidence, `${name}.confidence`),
        ...(Object.keys(legend).length > 0 ? { legend } : {}),
      };
    }
  }
  return answers;
}

function geminiInput(request: DecisionRequest): string | ReadonlyArray<DecisionEngineMediaBlock> {
  const media = request.media ?? [];
  const state = request.state?.trim() ?? "";
  if (media.length === 0) return state;
  if (state.length === 0) return media;
  return [{ type: "text", text: state }, ...media];
}

function readUsage(json: unknown): DecisionEngineUsage | undefined {
  if (!isRecord(json) || !isRecord(json.usage)) return undefined;
  const totalInputTokens = json.usage.total_input_tokens;
  const totalOutputTokens = json.usage.total_output_tokens;
  const totalTokens = json.usage.total_tokens;
  if (
    typeof totalInputTokens !== "number" ||
    typeof totalOutputTokens !== "number" ||
    typeof totalTokens !== "number"
  ) {
    return undefined;
  }
  return { totalInputTokens, totalOutputTokens, totalTokens };
}

function geminiQuestions(questions: Readonly<Record<string, DecisionEngineQuestion>>) {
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
}): Promise<DecisionEngineDecideResult> {
  if (input.apiKey.trim().length === 0) {
    throw new TopGitDecisionError({ message: `missing ${input.engine} api key` });
  }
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
    const usage = readUsage(json);
    return {
      engine: input.engine,
      model:
        isRecord(json) && typeof json.model === "string" && json.model.length > 0
          ? json.model
          : input.model,
      answers: readAnswers(json, input.request.questions),
      ms: Math.max(0, input.now() - started),
      ...(usage === undefined ? {} : { usage }),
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

export function createTopGitDecisionClient(options: {
  readonly engine?: DecisionEngineName;
  readonly jevKey?: string;
  readonly geminiKey?: string;
  readonly fetchImpl?: DecisionFetchLike;
  readonly timeoutMs?: number;
  readonly now?: () => number;
}): DecisionAskFn {
  const preferredEngine = options.engine ?? DEFAULT_DECISION_ENGINE_SETTINGS.engine;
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
      body: {
        model: JEV_DECISION_MODEL,
        state: request.state ?? "",
        questions: request.questions,
      },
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
        input: geminiInput(request),
        questions: geminiQuestions(request.questions),
      },
      request,
      fetchImpl,
      timeoutMs,
      callerSignal: signal,
      now,
    });

  return async (request, signal, callOptions) => {
    validateRequest(request);
    const needsGemini = decisionRequestNeedsGemini(request);
    if (callOptions?.engine === "jev") {
      if (needsGemini) {
        throw new TopGitDecisionError({
          message: "this request needs Gemini Decision 2",
        });
      }
      return callJev(request, signal);
    }
    if (callOptions?.engine === "gemini") {
      return callGemini(request, signal);
    }
    if (needsGemini && (options.geminiKey ?? "").trim().length === 0) {
      throw new TopGitDecisionError({
        message: "this request needs Gemini Decision 2",
      });
    }
    if (preferredEngine === "gemini" || needsGemini) {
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

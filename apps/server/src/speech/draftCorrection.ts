import {
  type EnvironmentDraftCorrectionRequest,
  type ModelSelection,
  ProviderInstanceId,
  type ServerProvider,
  type ServerSettings as ServerSettingsData,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { resolveSpeechPostProcessingModelSelection } from "@t3tools/shared/serverSettings";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import {
  createTopGitDecisionClient,
  readTopGitDecisionKeysFromEnv,
  type DecisionAskFn,
  type DecisionRequest,
} from "../topGit/topGitDecisionClient.ts";
import { SpeechOperationError } from "./SpeechService.ts";

const DraftCorrectionModelOutput = Schema.Struct({
  edits: Schema.Array(
    Schema.Struct({
      old: Schema.String,
      new: Schema.String,
    }),
  ),
});

const DECISION_TIMEOUT_MS = 2_500;
const DRAFT_CORRECTION_DECISION_THRESHOLD = 0.45;
const DEFAULT_DRAFT_CORRECTION_MODEL: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-haiku-5-5",
};

const decodeDraftCorrectionOutput = Schema.decodeUnknownSync(DraftCorrectionModelOutput);

export function resolveDraftCorrectionModelSelection(
  settings: ServerSettingsData,
  providers?: ReadonlyArray<ServerProvider>,
): ModelSelection {
  if (settings.speechPostProcessingModelSelection) {
    const resolved = resolveSpeechPostProcessingModelSelection(settings, providers);
    if (resolved === settings.speechPostProcessingModelSelection) return resolved;
  }
  const haikuSelected = resolveSpeechPostProcessingModelSelection(
    { ...settings, speechPostProcessingModelSelection: DEFAULT_DRAFT_CORRECTION_MODEL },
    providers,
  );
  if (haikuSelected === DEFAULT_DRAFT_CORRECTION_MODEL) return DEFAULT_DRAFT_CORRECTION_MODEL;
  return resolveSpeechPostProcessingModelSelection(settings, providers);
}

function parseDraftCorrectionEdits(
  raw: string,
): ReadonlyArray<{ readonly old: string; readonly new: string }> {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return [];
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const start = unfenced.indexOf("{");
  const end = unfenced.lastIndexOf("}");
  if (start === -1 || end < start) return [];
  try {
    const decoded = decodeDraftCorrectionOutput(JSON.parse(unfenced.slice(start, end + 1)));
    return decoded.edits;
  } catch {
    return [];
  }
}

export function shouldSkipDraftCorrection(span: string): boolean {
  const trimmed = span.trim();
  if (trimmed.length === 0) return true;
  if (!/\p{L}/u.test(trimmed)) return true;
  if (trimmed.startsWith("```") && trimmed.endsWith("```")) return true;
  if (
    trimmed.length >= 2 &&
    trimmed.startsWith("`") &&
    trimmed.endsWith("`") &&
    !trimmed.slice(1, -1).includes("`")
  ) {
    return true;
  }
  if (!/\s/.test(trimmed)) {
    if (trimmed.startsWith("/")) return true;
    if (/^https?:\/\//i.test(trimmed)) return true;
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return true;
    if (/[\\/]/.test(trimmed) || /^[a-zA-Z]:\\/.test(trimmed)) return true;
    if (trimmed.includes("_") || trimmed.includes("::") || /\(\)$/.test(trimmed)) return true;
    if (/^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$/.test(trimmed)) return true;
  }
  return false;
}

function buildContextSections(input: EnvironmentDraftCorrectionRequest): string {
  const terms = input.terms.length > 0 ? `Terms:\n${input.terms.join("\n")}\n\n` : "";
  return `${terms}BEFORE:
${input.before}

SPAN:
${input.span}

AFTER:
${input.after}`;
}

function buildDraftCorrectionPrompt(input: EnvironmentDraftCorrectionRequest): string {
  return `Fix spelling and speech-to-text mistakes inside SPAN. Return JSON {"edits":[{"old":"...","new":"..."}]} or {"edits":[]}.
Each old must be copied exactly from SPAN. Change only a mistaken word. Leave code, paths, URLs, names, negations, tone, and mixed languages unchanged. Do not translate. Return no edits when unsure.

${buildContextSections(input)}`;
}

function buildDraftCorrectionDecisionRequest(
  input: EnvironmentDraftCorrectionRequest,
): DecisionRequest {
  return {
    state: buildContextSections(input),
    questions: {
      needs_correction: {
        type: "noul",
        instructions:
          "Does SPAN contain a clear spelling mistake, typo, or speech-to-text transcription error (such as a wrong homophone or garbled technical term) that should be corrected? Ignore style, grammar polish, punctuation, mixed languages (e.g. Hebrew and English), code, paths, URLs, and names.",
        criteria: {
          true: "SPAN has at least one clear typo, misspelling, or speech-to-text mistake in context.",
          false:
            "SPAN is already accurate and intelligible, or only contains code, names, mixed languages, or stylistic quirks that should be left unchanged.",
        },
      },
    },
  };
}

export class SpeechDraftCorrection extends Context.Service<
  SpeechDraftCorrection,
  {
    readonly correct: (
      input: EnvironmentDraftCorrectionRequest,
    ) => Effect.Effect<
      { readonly edits: ReadonlyArray<{ readonly old: string; readonly new: string }> },
      SpeechOperationError
    >;
  }
>()("t3/speech/draftCorrection/SpeechDraftCorrection") {}

export interface SpeechDraftCorrectionOptions {
  readonly decisionAsk?: DecisionAskFn | null;
}

const make = Effect.fn("SpeechDraftCorrection.make")(function* (
  options?: SpeechDraftCorrectionOptions,
) {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const textGenerators = yield* TextGenerators.TextGenerators;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;

  let cachedKeys: { readonly jevKey: string; readonly geminiKey: string } | null = null;
  let cachedClient: DecisionAskFn | null = null;

  const resolveDecisionAsk = (): DecisionAskFn | null => {
    if (options?.decisionAsk !== undefined) return options.decisionAsk;
    const keys = readTopGitDecisionKeysFromEnv();
    if (keys.jevKey.length === 0 && keys.geminiKey.length === 0) return null;
    if (
      cachedClient &&
      cachedKeys &&
      cachedKeys.jevKey === keys.jevKey &&
      cachedKeys.geminiKey === keys.geminiKey
    ) {
      return cachedClient;
    }
    cachedKeys = keys;
    cachedClient = createTopGitDecisionClient({
      jevKey: keys.jevKey,
      geminiKey: keys.geminiKey,
      timeoutMs: DECISION_TIMEOUT_MS,
    });
    return cachedClient;
  };

  const shouldRunCorrectionModel = (
    input: EnvironmentDraftCorrectionRequest,
  ): Effect.Effect<boolean> => {
    const ask = resolveDecisionAsk();
    if (!ask) return Effect.succeed(true);
    const request = buildDraftCorrectionDecisionRequest(input);
    return Effect.tryPromise({
      try: (signal) => ask(request, signal),
      catch: () => null,
    }).pipe(
      Effect.map((result) => {
        const answer = result.answers.needs_correction;
        if (!answer || answer.type !== "noul") return true;
        return answer.noul >= DRAFT_CORRECTION_DECISION_THRESHOLD;
      }),
      Effect.orElseSucceed(() => true),
    );
  };

  return SpeechDraftCorrection.of({
    correct: Effect.fn("SpeechDraftCorrection.correct")(function* (input) {
      if (shouldSkipDraftCorrection(input.span)) return { edits: [] };
      const needsCorrection = yield* shouldRunCorrectionModel(input);
      if (!needsCorrection) return { edits: [] };

      const settings = yield* settingsService.getSettings.pipe(
        Effect.mapError(
          (cause) => new SpeechOperationError({ operation: "draft-correction", cause }),
        ),
      );
      const providers = yield* providerRegistry.getProviders.pipe(
        Effect.mapError(
          (cause) => new SpeechOperationError({ operation: "draft-correction", cause }),
        ),
      );
      const modelSelection = resolveDraftCorrectionModelSelection(settings, providers);
      const runner = yield* textGenerators
        .runner(modelSelection.instanceId)
        .pipe(
          Effect.mapError(
            (cause) => new SpeechOperationError({ operation: "draft-correction", cause }),
          ),
        );
      const prompt = buildDraftCorrectionPrompt(input);
      const rawEdits =
        runner !== undefined
          ? (yield* runner({
              operation: "generateDraftCorrection",
              cwd: "",
              prompt,
              outputSchema: DraftCorrectionModelOutput,
              modelSelection,
              effort: "low",
            }).pipe(
              Effect.mapError(
                (cause) => new SpeechOperationError({ operation: "draft-correction", cause }),
              ),
            )).edits
          : yield* Effect.scoped(
              Effect.gen(function* () {
                const cwd = yield* fileSystem.makeTempDirectoryScoped({
                  prefix: "t3-draft-correction-",
                });
                const generated = yield* textGeneration.generateTranscriptionPostProcessing({
                  cwd,
                  prompt,
                  modelSelection,
                });
                return parseDraftCorrectionEdits(generated.transcription);
              }),
            ).pipe(
              Effect.mapError(
                (cause) => new SpeechOperationError({ operation: "draft-correction", cause }),
              ),
            );
      return {
        edits: rawEdits.slice(0, 3).flatMap((edit) => {
          const oldText = edit.old.trim();
          const newText = edit.new.trim();
          return oldText && newText && oldText !== newText ? [{ old: oldText, new: newText }] : [];
        }),
      };
    }),
  });
});

export const makeLayer = (options?: SpeechDraftCorrectionOptions) =>
  Layer.effect(SpeechDraftCorrection, make(options));

export const layer = makeLayer();

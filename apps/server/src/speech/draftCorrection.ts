import { type EnvironmentDraftCorrectionRequest, TextGenerationError } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { resolveSpeechPostProcessingModelSelection } from "@t3tools/shared/serverSettings";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import { SpeechOperationError } from "./SpeechService.ts";

const DraftCorrectionModelOutput = Schema.Struct({
  edits: Schema.Array(
    Schema.Struct({
      old: Schema.String,
      new: Schema.String,
    }),
  ),
});

function buildDraftCorrectionPrompt(input: EnvironmentDraftCorrectionRequest): string {
  const terms = input.terms.length > 0 ? `Terms:\n${input.terms.join("\n")}\n\n` : "";
  return `Fix spelling and speech-to-text mistakes inside SPAN. Return JSON {"edits":[{"old":"...","new":"..."}]} or {"edits":[]}.
Each old must be copied exactly from SPAN. Change only a mistaken word. Leave code, paths, URLs, names, negations, tone, and mixed languages unchanged. Do not translate. Return no edits when unsure.

${terms}BEFORE:
${input.before}

SPAN:
${input.span}

AFTER:
${input.after}`;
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

const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const textGenerators = yield* TextGenerators.TextGenerators;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  return SpeechDraftCorrection.of({
    correct: Effect.fn("SpeechDraftCorrection.correct")(function* (input) {
      if (input.span.trim().length === 0) return { edits: [] };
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
      const modelSelection = resolveSpeechPostProcessingModelSelection(settings, providers);
      const runner = yield* textGenerators
        .runner(modelSelection.instanceId)
        .pipe(
          Effect.mapError(
            (cause) => new SpeechOperationError({ operation: "draft-correction", cause }),
          ),
        );
      if (runner === undefined) {
        return yield* new SpeechOperationError({
          operation: "draft-correction",
          cause: new TextGenerationError({
            operation: "generateDraftCorrection",
            detail:
              "Draft correction needs a direct model API. Choose one as the cleanup model in Settings → Voice.",
          }),
        });
      }
      const generated = yield* runner({
        operation: "generateDraftCorrection",
        cwd: "",
        prompt: buildDraftCorrectionPrompt(input),
        outputSchema: DraftCorrectionModelOutput,
        modelSelection,
        effort: "low",
      }).pipe(
        Effect.mapError(
          (cause) => new SpeechOperationError({ operation: "draft-correction", cause }),
        ),
      );
      return {
        edits: generated.edits.slice(0, 3).flatMap((edit) => {
          const oldText = edit.old.trim();
          const newText = edit.new.trim();
          return oldText && newText && oldText !== newText ? [{ old: oldText, new: newText }] : [];
        }),
      };
    }),
  });
});

export const layer = Layer.effect(SpeechDraftCorrection, make);

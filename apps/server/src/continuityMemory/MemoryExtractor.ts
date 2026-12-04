import { extractJsonObject } from "@t3tools/shared/schemaJson";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import type { LocalMemoryItem, MemoryKind } from "./fusion.ts";

export const ExtractedMemoryOperation = Schema.Struct({
  op: Schema.Literals(["add", "revise", "forget"]),
  kind: Schema.Literals(["preference", "decision", "note"]),
  text: Schema.String,
  targetId: Schema.optional(Schema.String),
});
export type ExtractedMemoryOperation = typeof ExtractedMemoryOperation.Type;

export const MemoryExtractionOutput = Schema.Struct({
  ops: Schema.Array(ExtractedMemoryOperation),
});
export type MemoryExtractionOutput = typeof MemoryExtractionOutput.Type;

export class MemoryExtractionError extends Schema.TaggedError<MemoryExtractionError>()(
  "MemoryExtractionError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export interface MemoryExtractorInput {
  readonly messageText: string;
  readonly activeItems: ReadonlyArray<Pick<LocalMemoryItem, "id" | "sourceRef" | "kind" | "text">>;
  readonly cwd: string;
}

export interface MemoryExtractorShape {
  readonly extract: (
    input: MemoryExtractorInput,
  ) => Effect.Effect<ReadonlyArray<ExtractedMemoryOperation>, MemoryExtractionError>;
}

export class MemoryExtractor extends Context.Service<MemoryExtractor, MemoryExtractorShape>()(
  "t3/continuityMemory/MemoryExtractor",
) {}

const buildMemoryExtractionPrompt = (input: {
  readonly messageText: string;
  readonly activeItems: ReadonlyArray<Pick<LocalMemoryItem, "id" | "sourceRef" | "kind" | "text">>;
}): string => {
  const existingLines =
    input.activeItems.length === 0
      ? "(none)"
      : input.activeItems
          .slice(0, 40)
          .map((item) => `- id=${item.id} kind=${item.kind}: ${item.text}`)
          .join("\n");

  return [
    "You extract durable personal preferences, decisions, or factual notes from an owner's message (Hebrew or English, including free-form voice dictation).",
    "",
    "Rules:",
    "1. Extract ONLY durable standing preferences, explicit decisions, or corrections/cancellations meant to persist across future turns or threads.",
    '2. One-off single-turn instructions (for example: "רק הפעם באנגלית", "just this once", "for this reply only", temporary debugging questions) MUST produce {"ops": []}.',
    "3. If the message corrects or updates an existing item below, emit op='revise' with targetId=<that item's id> and the updated concise text.",
    "4. If the message cancels or asks to forget an existing item, emit op='forget' with targetId=<that item's id> and text=''.",
    '5. Keep extracted text concise, faithful to the owner\'s language, and free of speculation. If nothing durable is stated, return {"ops": []}.',
    "",
    "Existing active memories:",
    existingLines,
    "",
    "Owner message:",
    input.messageText,
    "",
    'Return ONLY JSON matching: {"ops": [{"op": "add"|"revise"|"forget", "kind": "preference"|"decision"|"note", "text": "...", "targetId"?: "..."}]}',
  ].join("\n");
};

const decodeMemoryExtractionOutput = Schema.decodeEffect(
  Schema.fromJsonString(MemoryExtractionOutput),
);

const decodeExtractionJson = (raw: string) =>
  decodeMemoryExtractionOutput(extractJsonObject(raw)).pipe(
    Effect.mapError(
      (cause) =>
        new MemoryExtractionError({
          message: "Memory extractor returned invalid structured JSON.",
          cause,
        }),
    ),
  );

export const layer: Layer.Layer<MemoryExtractor> = Layer.effect(
  MemoryExtractor,
  Effect.gen(function* () {
    const serverSettings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
    const textGenerators = yield* Effect.serviceOption(TextGenerators.TextGenerators);
    const textGeneration = yield* Effect.serviceOption(TextGeneration.TextGeneration);

    const extract: MemoryExtractorShape["extract"] = Effect.fn("MemoryExtractor.extract")(
      function* (input) {
        if (Option.isNone(serverSettings)) return [];
        const settings = yield* serverSettings.value.getSettings.pipe(
          Effect.mapError(
            (cause) =>
              new MemoryExtractionError({
                message: "Could not read settings for memory extraction.",
                cause,
              }),
          ),
        );
        const selection =
          settings.continuityMemoryExtractionModelSelection ??
          settings.textGenerationModelSelection;
        const prompt = buildMemoryExtractionPrompt(input);

        if (Option.isSome(textGenerators)) {
          const runner = yield* textGenerators.value.runner(selection.instanceId);
          if (runner !== undefined) {
            const output = yield* runner({
              operation: "generateThreadTitle",
              cwd: input.cwd,
              prompt,
              outputSchema: MemoryExtractionOutput,
              modelSelection: selection,
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new MemoryExtractionError({
                    message: cause.detail,
                    cause,
                  }),
              ),
            );
            return output.ops;
          }
        }

        if (Option.isSome(textGeneration)) {
          const wrappedPrompt = [
            prompt,
            'Wrap your JSON string as the value of the "transcription" field.',
          ].join("\n\n");
          const reply = yield* textGeneration.value
            .generateTranscriptionPostProcessing({
              cwd: input.cwd,
              prompt: wrappedPrompt,
              modelSelection: selection,
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new MemoryExtractionError({
                    message: cause.detail,
                    cause,
                  }),
              ),
            );
          const decoded = yield* decodeExtractionJson(reply.transcription);
          return decoded.ops;
        }

        return [];
      },
    );

    return MemoryExtractor.of({ extract });
  }),
);

export type { MemoryKind };

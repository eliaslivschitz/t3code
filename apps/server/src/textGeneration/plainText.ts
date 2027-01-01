import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type * as TextGeneration from "./TextGeneration.ts";
import type * as TextGenerators from "./TextGenerators.ts";

/** A model's answer to a prompt, as plain text; empty when no model is set up to give one. */
export const makePlainTextWriter = (deps: {
  readonly textGenerators: Option.Option<TextGenerators.TextGenerators["Service"]>;
  readonly textGeneration: Option.Option<TextGeneration.TextGeneration["Service"]>;
}) =>
  Effect.fn("TextGeneration.plainText")(function* (prompt: string, selection: ModelSelection) {
    const runner = Option.isSome(deps.textGenerators)
      ? yield* deps.textGenerators.value.runner(selection.instanceId)
      : undefined;
    if (runner !== undefined) {
      const { text } = yield* runner({
        operation: "generateTranscriptionPostProcessing",
        cwd: ".",
        prompt: `${prompt}\n\nJSON shape: {"text":"..."}`,
        outputSchema: Schema.Struct({ text: Schema.String }),
        modelSelection: selection,
      });
      return text;
    }
    if (Option.isNone(deps.textGeneration)) return "";
    const { transcription } = yield* deps.textGeneration.value.generateTranscriptionPostProcessing({
      cwd: ".",
      prompt,
      modelSelection: selection,
    });
    return transcription;
  });

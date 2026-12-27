import { SpeechSteps } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import type { LiveCallOptions } from "./geminiLive.ts";
import type { LiveProvider } from "./geminiLiveHistory.ts";
import type { StepsPageStream, StepsPageStreamInput } from "./stepsPage.ts";

export const AssistantPipeline = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  steps: SpeechSteps,
  mode: Schema.Literals(["text", "audio"]),
  instructions: Schema.String,
  speak: Schema.Boolean,
  provider: Schema.optionalKey(Schema.Literals(["gemini", "openai"])),
});
export type AssistantPipeline = typeof AssistantPipeline.Type;

const readPipeline = Schema.decodeUnknownSync(AssistantPipeline);
const key = "t3.assistant.pipeline.v1";

/** Keep an applied copy, including local voice samples. Edits or sync can't change an ongoing call. */
export function createAssistantPipelines(storage: {
  getItemSync: (key: string) => string | null;
  setItemSync: (key: string, value: string) => void;
  removeItemSync: (key: string) => void;
}) {
  const listeners = new Set<() => void>();
  function current() {
    const saved = storage.getItemSync(key);
    // Corrupt settings must block the call instead of silently bypassing a filter.
    return saved === null ? null : readPipeline(JSON.parse(saved));
  }
  return {
    current,
    select(pipeline: AssistantPipeline | null) {
      if (pipeline) storage.setItemSync(key, JSON.stringify(readPipeline(pipeline)));
      else storage.removeItemSync(key);
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type OpenAssistantInput = (input: {
  readonly pipeline: AssistantPipeline;
  readonly onAudio: (base64: string) => void;
  readonly onText: (text: string) => void;
  readonly onError: (error: Error) => void;
}) => { readonly push: (base64: string) => void; readonly close: () => void };

export function assistantInput(
  open: (
    input: Pick<StepsPageStreamInput, "steps" | "assistant" | "signal" | "onUpdate" | "onError">,
  ) => StepsPageStream,
): OpenAssistantInput {
  return ({ pipeline, onAudio, onText, onError }) => {
    const controller = new AbortController();
    const stream = open({
      steps: pipeline.steps,
      signal: controller.signal,
      assistant: { mode: pipeline.mode, onAudio },
      onUpdate: ({ add }) => {
        if (pipeline.mode === "text" && add.trim()) onText(add);
      },
      onError,
    });
    if (!stream.feedBase64) {
      controller.abort();
      throw new Error("Missing assistant input");
    }
    return { push: stream.feedBase64, close: () => controller.abort() };
  };
}

export function assistantCallOptions(
  options: LiveCallOptions,
  book: {
    provider: () => LiveProvider;
    preferences: (provider: LiveProvider) => NonNullable<LiveCallOptions["preferences"]>;
  },
  pipelines: ReturnType<typeof createAssistantPipelines>,
  openAssistantInput: OpenAssistantInput,
) {
  const pipeline = options.assistantScreen === undefined ? null : pipelines.current();
  const provider = pipeline?.provider ?? book.provider();
  const preferences = book.preferences(provider);
  return {
    ...options,
    provider,
    preferences: pipeline && !pipeline.speak ? { ...preferences, captions: true } : preferences,
    ...(pipeline && { assistantPipeline: pipeline, openAssistantInput }),
  };
}

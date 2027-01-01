import { SpeechSteps } from "@t3tools/contracts/speechSteps";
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

/** What settings say about the applied pipeline. Null is a direct call without one. */
type AssistantSelection =
  | {
      readonly broken: false;
      readonly name: string;
      readonly provider: LiveProvider | undefined;
    }
  /** The saved copy can't be read. Calls stay blocked until it is replaced or removed. */
  | { readonly broken: true }
  | null;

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
  const menuKey = key + ".options";
  const readOptions = Schema.decodeUnknownSync(
    Schema.fromJsonString(Schema.Array(AssistantPipeline)),
  );
  function options() {
    return readOptions(storage.getItemSync(menuKey) ?? "[]");
  }
  function describe(): AssistantSelection {
    try {
      const pipeline = current();
      return pipeline && { broken: false, name: pipeline.name, provider: pipeline.provider };
    } catch {
      return { broken: true };
    }
  }
  let described: { saved: string | null; selection: AssistantSelection } | undefined;
  return {
    current,
    options,
    offer(id: string, pipeline: AssistantPipeline | null) {
      const next = options().filter((item) => item.id !== id);
      if (pipeline) next.push(readPipeline(pipeline));
      storage.setItemSync(menuKey, JSON.stringify(next));
      for (const listener of listeners) listener();
    },
    /** Never throws, and is the same object until the saved copy changes. */
    selection(): AssistantSelection {
      const saved = storage.getItemSync(key);
      if (described?.saved !== saved) described = { saved, selection: describe() };
      return described!.selection;
    },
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

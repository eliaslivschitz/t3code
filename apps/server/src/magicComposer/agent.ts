import {
  type MagicComposerDestination,
  type MagicComposerRouteTask,
  type MagicComposerSegment,
  type ModelSelection,
} from "@t3tools/contracts";
import { materializeMagicComposerTasks } from "@t3tools/shared/magicComposer";
import { extractJsonObject } from "@t3tools/shared/schemaJson";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type * as TextGeneration from "../textGeneration/TextGeneration.ts";
import type * as TextGenerators from "../textGeneration/TextGenerators.ts";
import type { ExecOption } from "./routing.ts";

const TITLE_CHARS = 96;
const CHOICE_CHARS = 160;
const RELATIONS = ["independent", "sequence", "result", "condition", "uncertain"] as const;

export class MagicComposerAgentError extends Schema.TaggedError<MagicComposerAgentError>()(
  "MagicComposerAgentError",
  {
    reason: Schema.Literals(["not_configured", "timeout_or_error", "invalid_answer"]),
    message: Schema.String,
  },
) {}

export interface MagicComposerAgentDestinationChoice {
  readonly key: string;
  readonly description: string;
  readonly destination: MagicComposerDestination;
}

export interface PublicChoice {
  readonly question: string;
  readonly options: ReadonlyArray<string>;
  readonly selected: string;
}

export interface MagicComposerAgentStageInput {
  readonly originalText: string;
  readonly tasks: ReadonlyArray<MagicComposerSegment>;
  readonly destinations: ReadonlyArray<MagicComposerAgentDestinationChoice>;
  readonly execOptions: ReadonlyArray<ExecOption>;
  readonly instructions: string;
  readonly projectInstructions: string;
  readonly modelInstructions: string;
  readonly memory: string;
  readonly selection: ModelSelection;
  readonly cwd: string;
}

export interface MagicComposerAgentStageResult {
  readonly tasks: ReadonlyArray<MagicComposerRouteTask>;
  readonly confidence: number;
  readonly model: string;
  readonly latencyMs: number;
  readonly questionCount: number;
  readonly optionCount: number;
  readonly choices: ReadonlyArray<PublicChoice>;
}

export class MagicComposerAgent extends Context.Service<
  MagicComposerAgent,
  {
    readonly runStage: (
      input: MagicComposerAgentStageInput,
    ) => Effect.Effect<MagicComposerAgentStageResult, MagicComposerAgentError>;
  }
>()("t3/magicComposer/agent/MagicComposerAgent") {}

const AgentRange = Schema.Struct({
  start: Schema.Int,
  end: Schema.Int,
});
const AgentTaskOutput = Schema.Struct({
  id: Schema.String,
  title: Schema.optional(Schema.String),
  sourceRanges: Schema.optional(Schema.Array(AgentRange)),
  start: Schema.optional(Schema.Int),
  end: Schema.optional(Schema.Int),
  sharedRanges: Schema.optional(Schema.Array(AgentRange)),
  relation: Schema.optional(Schema.Literals(RELATIONS)),
  dependsOn: Schema.optional(Schema.Array(Schema.String)),
  destinationKey: Schema.String,
  modelKey: Schema.optional(Schema.String),
  workspaceMode: Schema.optional(Schema.Literals(["local", "worktree"])),
  confidence: Schema.Number,
});
const AgentChoiceOutput = Schema.Struct({
  question: Schema.String,
  options: Schema.Array(Schema.String),
  selected: Schema.String,
});
const AgentOutput = Schema.Struct({
  tasks: Schema.Array(AgentTaskOutput),
  choices: Schema.optional(Schema.Array(AgentChoiceOutput)),
});
const decodeAgentOutput = Schema.decodeEffect(Schema.fromJsonString(AgentOutput));
const isAgentError = Schema.is(MagicComposerAgentError);

const titleOf = (text: string): string => {
  const compact = text.replace(/\s+/gu, " ").trim();
  return compact.length <= TITLE_CHARS ? compact : `${compact.slice(0, TITLE_CHARS - 1)}…`;
};

const modelKeyIndex = (key: string): number | undefined => {
  const match = /^m(0|[1-9]\d*)$/.exec(key);
  if (match === null) return undefined;
  const index = Number(match[1]);
  return Number.isInteger(index) ? index : undefined;
};

const clipChoice = (value: string): string => {
  const compact = value.replace(/\s+/gu, " ").trim();
  return compact.length <= CHOICE_CHARS ? compact : compact.slice(0, CHOICE_CHARS).trimEnd();
};

const leaksPrivate = (value: string, secrets: ReadonlyArray<string>): boolean => {
  const haystack = value.toLowerCase();
  return secrets.some((secret) => {
    const needle = secret.replace(/\s+/gu, " ").trim().toLowerCase();
    return needle.length >= 8 && haystack.includes(needle);
  });
};

export function sanitizePublicChoices(
  choices: ReadonlyArray<{
    readonly question: string;
    readonly options: ReadonlyArray<string>;
    readonly selected: string;
  }>,
  secrets: ReadonlyArray<string>,
): ReadonlyArray<PublicChoice> {
  const sanitized: PublicChoice[] = [];
  for (const choice of choices) {
    const question = clipChoice(choice.question);
    if (question.length === 0 || leaksPrivate(question, secrets)) continue;
    const options: string[] = [];
    for (const option of choice.options) {
      const text = clipChoice(option);
      if (text.length === 0 || options.includes(text) || leaksPrivate(text, secrets)) continue;
      options.push(text);
    }
    const selected = clipChoice(choice.selected);
    if (!options.includes(selected) || leaksPrivate(selected, secrets)) continue;
    sanitized.push({ question, options, selected });
  }
  return sanitized;
}

const publicLabel = (key: string, used: Map<string, number>): string => {
  const base =
    key === "here"
      ? "Here"
      : key === "fork"
        ? "Fork"
        : key === "sideChat"
          ? "Side chat"
          : key === "local"
            ? "Local"
            : key === "worktree"
              ? "Worktree"
              : key.startsWith("new:")
                ? "New thread"
                : key.startsWith("thread:")
                  ? "Existing thread"
                  : key.startsWith("m")
                    ? "Model"
                    : "Choice";
  const count = (used.get(base) ?? 0) + 1;
  used.set(base, count);
  return count === 1 ? base : `${base} ${count}`;
};

const labelMap = (keys: ReadonlyArray<string>): Map<string, string> => {
  const used = new Map<string, number>();
  return new Map(keys.map((key) => [key, publicLabel(key, used)]));
};

const choiceFromKeys = (
  question: string,
  keys: ReadonlyArray<string>,
  selectedKey: string,
): PublicChoice | undefined => {
  if (keys.length === 0 || !keys.includes(selectedKey)) return undefined;
  const labels = labelMap(keys);
  const options = [...new Set(keys.map((key) => labels.get(key) ?? key))];
  const selected = labels.get(selectedKey);
  if (selected === undefined || !options.includes(selected)) return undefined;
  return { question, options, selected };
};

const workspaceStrategyFor = (
  mode: "local" | "worktree" | undefined,
  destination: MagicComposerDestination,
): MagicComposerRouteTask["workspaceStrategy"] => {
  if (
    destination._tag !== "new" &&
    destination._tag !== "fork" &&
    destination._tag !== "sideChat"
  ) {
    return undefined;
  }
  if (mode === "worktree") return { type: "worktree", baseRef: "HEAD" };
  if (mode === "local") return { type: "root" };
  return undefined;
};

const invalid = (message: string) =>
  new MagicComposerAgentError({ reason: "invalid_answer", message });

const interpretTasks = (
  input: MagicComposerAgentStageInput,
  output: typeof AgentOutput.Type,
): MagicComposerAgentStageResult | MagicComposerAgentError => {
  if (output.tasks.length === 0) return invalid("The composer agent returned no tasks.");
  const destinationByKey = new Map(input.destinations.map((choice) => [choice.key, choice]));
  const seen = new Set<string>();
  const tasks: MagicComposerRouteTask[] = [];
  for (const raw of output.tasks) {
    const id = raw.id.trim();
    if (id.length === 0 || id.length > 64 || seen.has(id)) {
      return invalid("The composer agent returned an invalid task id.");
    }
    seen.add(id);
    if (!Number.isFinite(raw.confidence) || raw.confidence < 0 || raw.confidence > 1) {
      return invalid("The composer agent returned an invalid confidence.");
    }
    const explicit = raw.sourceRanges;
    if (explicit !== undefined && (raw.start !== undefined || raw.end !== undefined)) {
      return invalid("The composer agent mixed range forms.");
    }
    const ranges =
      explicit !== undefined && explicit.length > 0
        ? explicit
        : raw.start !== undefined && raw.end !== undefined
          ? [{ start: raw.start, end: raw.end }]
          : undefined;
    if (ranges === undefined) return invalid("The composer agent omitted source ranges.");
    let text = "";
    for (const range of ranges) text += input.originalText.slice(range.start, range.end);
    const destination = destinationByKey.get(raw.destinationKey)?.destination;
    if (destination === undefined)
      return invalid("The composer agent chose an unknown destination.");
    const startsThread =
      destination._tag === "new" || destination._tag === "fork" || destination._tag === "sideChat";
    const modelIndex = raw.modelKey === undefined ? undefined : modelKeyIndex(raw.modelKey);
    if (raw.modelKey !== undefined && modelIndex === undefined) {
      return invalid("The composer agent chose an unknown model.");
    }
    const exec = modelIndex === undefined ? undefined : input.execOptions[modelIndex];
    if (startsThread && input.execOptions.length >= 2 && exec === undefined) {
      return invalid("The composer agent did not choose a model for a new thread.");
    }
    const onlyExec = input.execOptions.length === 1 ? input.execOptions[0] : undefined;
    const selection = startsThread ? (exec?.selection ?? onlyExec?.selection) : undefined;
    if (startsThread && input.execOptions.length > 0 && selection === undefined) {
      return invalid("The composer agent did not choose a model for a new thread.");
    }
    const workspaceStrategy = workspaceStrategyFor(raw.workspaceMode, destination);
    const title = raw.title?.trim() ? titleOf(raw.title) : titleOf(text);
    tasks.push({
      id,
      title,
      text,
      ...(explicit !== undefined
        ? { sourceRanges: explicit }
        : raw.start !== undefined && raw.end !== undefined
          ? { start: raw.start, end: raw.end }
          : {}),
      ...(raw.sharedRanges !== undefined && raw.sharedRanges.length > 0
        ? { sharedRanges: raw.sharedRanges }
        : {}),
      ...(raw.relation !== undefined ? { relation: raw.relation } : {}),
      ...(raw.dependsOn !== undefined
        ? (() => {
            const cleaned = raw.dependsOn
              .map((dependency) => dependency.trim())
              .filter((dependency) => dependency.length > 0);
            return cleaned.length > 0 ? { dependsOn: cleaned } : {};
          })()
        : {}),
      destination,
      ...(selection !== undefined ? { modelSelection: selection } : {}),
      ...(workspaceStrategy !== undefined ? { workspaceStrategy } : {}),
      confidence: raw.confidence,
    });
  }
  if (materializeMagicComposerTasks(input.originalText, tasks) === undefined) {
    return invalid("The composer agent did not cover the original text.");
  }
  const destinationKeys = input.destinations.map((choice) => choice.key);
  const modelKeys = input.execOptions.map((_, index) => `m${index}`);
  const choices = tasks.flatMap((task, index): PublicChoice[] => {
    const raw = output.tasks[index];
    const destinationChoice =
      raw === undefined
        ? undefined
        : choiceFromKeys(`Destination ${index + 1}`, destinationKeys, raw.destinationKey);
    const modelChoice =
      raw?.modelKey !== undefined && modelKeyIndex(raw.modelKey) !== undefined
        ? choiceFromKeys(`Model ${index + 1}`, modelKeys, raw.modelKey)
        : undefined;
    const workspaceKey = raw?.workspaceMode;
    const workspaceChoice =
      workspaceKey === undefined
        ? undefined
        : choiceFromKeys(`Workspace ${index + 1}`, ["local", "worktree"], workspaceKey);
    return [destinationChoice, modelChoice, workspaceChoice].filter(
      (choice): choice is PublicChoice => choice !== undefined,
    );
  });
  const confidence = Math.min(...tasks.map((task) => task.confidence));
  return {
    tasks,
    confidence,
    model: `${input.selection.instanceId}/${input.selection.model}`.slice(0, 200),
    latencyMs: 0,
    questionCount: choices.length,
    optionCount: choices.reduce((total, choice) => total + choice.options.length, 0),
    choices,
  };
};

const buildPrompt = (input: MagicComposerAgentStageInput): string => {
  const lines = [
    "Split and route the original message. Return JSON only.",
    `Original message (${input.originalText.length} UTF-16 code units):`,
    input.originalText,
    "",
    "Allowed destinations:",
    ...input.destinations.map(
      (choice) => `- ${choice.key}: ${choice.description.replace(/\s+/gu, " ").trim()}`,
    ),
    "",
    "Allowed models:",
    ...(input.execOptions.length === 0
      ? ["(none)"]
      : input.execOptions.map((option, index) => `- m${index}: ${option.label}`)),
    "",
    "Allowed workspace modes for a new or forked thread: local, worktree.",
    "Use sourceRanges or start/end for every task so the slices cover the original message exactly once.",
    "Task count is however many separate requests the message contains.",
    "Set dependsOn to earlier task ids when a task waits on another.",
    "Do not copy memory, instructions, or secrets into choices.",
  ];
  if (input.tasks.length > 0) {
    lines.push(
      "",
      "Prior stage tasks (refine or keep if already accurate):",
      ...input.tasks.map((task, index) => {
        const routed = task as Partial<MagicComposerRouteTask>;
        const rangeText =
          task.sourceRanges !== undefined
            ? task.sourceRanges.map((range) => `[${range.start},${range.end})`).join("+")
            : task.start !== undefined && task.end !== undefined
              ? `[${task.start},${task.end})`
              : "";
        const destinationText =
          routed.destination === undefined
            ? ""
            : routed.destination._tag === "here"
              ? " destination=here"
              : routed.destination._tag === "fork"
                ? " destination=fork"
                : routed.destination._tag === "sideChat"
                  ? " destination=sideChat"
                  : routed.destination._tag === "thread"
                    ? ` destination=thread:${routed.destination.threadId}`
                    : ` destination=new:${routed.destination.projectId}`;
        const modelText =
          routed.modelSelection === undefined
            ? ""
            : ` model=${routed.modelSelection.instanceId}/${routed.modelSelection.model}`;
        const workspaceText =
          routed.workspaceStrategy === undefined
            ? ""
            : ` workspace=${routed.workspaceStrategy.type}`;
        const relationText = task.relation === undefined ? "" : ` relation=${task.relation}`;
        const dependsText =
          task.dependsOn !== undefined && task.dependsOn.length > 0
            ? ` dependsOn=${task.dependsOn.join(",")}`
            : "";
        return `${index + 1}. ${task.id} ${rangeText}${relationText}${dependsText}${destinationText}${modelText}${workspaceText}: ${task.text.slice(0, 200)}`;
      }),
    );
  }
  const notes: Array<[string, string]> = [
    ["Instructions", input.instructions],
    ["Project instructions", input.projectInstructions],
    ["Model instructions", input.modelInstructions],
  ];
  if (input.memory.trim() !== "") notes.push(["Memory", input.memory]);
  for (const [title, body] of notes) {
    if (body.trim() !== "") lines.push("", `${title}:`, body.trim());
  }
  lines.push(
    "",
    'JSON shape: {"tasks":[{"id":"task-1","title":"...","sourceRanges":[{"start":0,"end":1}],"relation":"independent","dependsOn":[],"destinationKey":"here","modelKey":"m0","workspaceMode":"local","confidence":0.9}],"choices":[{"question":"...","options":["..."],"selected":"..."}]}',
  );
  return lines.join("\n");
};

export const makeDefaultAgentRunner = (deps: {
  readonly textGenerators: Option.Option<TextGenerators.TextGenerators["Service"]>;
  readonly textGeneration: Option.Option<TextGeneration.TextGeneration["Service"]>;
}): MagicComposerAgent["Service"] => {
  const runStage = Effect.fn("MagicComposerAgent.runStage")(function* (
    input: MagicComposerAgentStageInput,
  ) {
    if (input.selection.instanceId.length === 0 || input.selection.model.length === 0) {
      return yield* new MagicComposerAgentError({
        reason: "not_configured",
        message: "Magic Composer has no agent model selected.",
      });
    }
    const startedAt = yield* Clock.currentTimeMillis;
    const prompt = buildPrompt(input);
    const generated = yield* Effect.gen(function* () {
      if (Option.isSome(deps.textGenerators)) {
        const runner = yield* deps.textGenerators.value.runner(input.selection.instanceId);
        if (runner !== undefined) {
          return yield* runner({
            operation: "generateThreadTitle",
            cwd: input.cwd,
            prompt,
            outputSchema: AgentOutput,
            modelSelection: input.selection,
          });
        }
      }
      if (Option.isSome(deps.textGeneration)) {
        const reply = yield* deps.textGeneration.value.generateTranscriptionPostProcessing({
          cwd: input.cwd,
          prompt: `${prompt}\n\nWrap your JSON string as the value of the "transcription" field.`,
          modelSelection: input.selection,
        });
        return yield* decodeAgentOutput(extractJsonObject(reply.transcription));
      }
      return yield* new MagicComposerAgentError({
        reason: "not_configured",
        message: "No text generator is available for the selected Magic Composer agent model.",
      });
    }).pipe(
      Effect.mapError((cause) =>
        isAgentError(cause)
          ? cause
          : new MagicComposerAgentError({
              reason: cause._tag === "SchemaError" ? "invalid_answer" : "timeout_or_error",
              message:
                cause._tag === "SchemaError"
                  ? "The composer agent returned invalid JSON."
                  : "The composer agent failed before returning a plan.",
            }),
      ),
    );
    const interpreted = interpretTasks(input, generated);
    if (isAgentError(interpreted)) return yield* interpreted;
    const finishedAt = yield* Clock.currentTimeMillis;
    return { ...interpreted, latencyMs: Math.max(0, finishedAt - startedAt) };
  });
  return MagicComposerAgent.of({ runStage });
};

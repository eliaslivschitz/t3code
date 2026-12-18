import {
  DECISION_ENGINE_LIMITS,
  MAGIC_COMPOSER_MODEL_RANKING_LIMIT,
  type DecisionChoiceAnswer,
  type DecisionChoiceQuestion,
  type DecisionEngineDecideInput,
  type DecisionEngineDecideResult,
  type MagicComposerDestination,
  type MagicComposerModelRecommendation,
  type MagicComposerRotationEntry,
  type MagicComposerRouteTask,
  type MagicComposerSegment,
  type ModelSelection,
  type ProjectId,
  type ProviderOptionDescriptor,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";

const MAX_CHOICE_OPTIONS = 100;
const MAX_THREADS_PER_PROJECT = 40;
const PREVIEW_CHARS = 200;
const CRITERION_CHARS = DECISION_ENGINE_LIMITS.criterionChars;
const STATE_CHARS = DECISION_ENGINE_LIMITS.stateChars;

/** Option ids providers use for their reasoning control, besides a select marked `role: "reasoning"`. */
const REASONING_OPTION_IDS: ReadonlySet<string> = new Set([
  "reasoningEffort",
  "effort",
  "reasoning",
  "variant",
  "reasoning_effort",
  "thinking_level",
  "thought_level",
]);

export interface RouteThread {
  readonly id: ThreadId;
  readonly title: string;
  readonly preview: string;
}

export interface RouteProject {
  readonly id: ProjectId;
  readonly title: string;
  readonly isSystem: boolean;
  readonly threads: ReadonlyArray<RouteThread>;
}

export interface ExecOption {
  readonly label: string;
  readonly note: string;
  readonly selection: ModelSelection;
}

export interface RouteContext {
  /** Null when routing a new-thread draft, which has no "here" or "fork". */
  readonly currentThread: RouteThread | null;
  readonly currentProjectId: ProjectId;
  /** The current project first, then system projects. */
  readonly projects: ReadonlyArray<RouteProject>;
  readonly memory: string;
  readonly instructions: string;
  readonly projectInstructions: string;
  readonly modelInstructions: string;
  readonly execOptions: ReadonlyArray<ExecOption>;
}

export interface RoutePlan {
  readonly request: DecisionEngineDecideInput;
  readonly destinations: ReadonlyMap<string, MagicComposerDestination>;
}

function clip(text: string, max: number): string {
  const single = text.replace(/\s+/g, " ").trim();
  return single.length <= max ? single : `${single.slice(0, max - 1).trimEnd()}…`;
}

function reasoningSelect(
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | undefined,
): Extract<ProviderOptionDescriptor, { type: "select" }> | undefined {
  const selects = (descriptors ?? []).filter(
    (descriptor): descriptor is Extract<ProviderOptionDescriptor, { type: "select" }> =>
      descriptor.type === "select",
  );
  return (
    selects.find((descriptor) => descriptor.role === "reasoning") ??
    selects.find((descriptor) => REASONING_OPTION_IDS.has(descriptor.id))
  );
}

/** Each rotation model paired with each effort it offers that the user allows. */
export function buildExecOptions(input: {
  readonly rotation: ReadonlyArray<MagicComposerRotationEntry>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly allowedEfforts: ReadonlyArray<string>;
}): ReadonlyArray<ExecOption> {
  const allowed = new Set(input.allowedEfforts);
  const out: ExecOption[] = [];
  for (const entry of input.rotation) {
    const provider = input.providers.find(
      (candidate) =>
        candidate.instanceId === entry.instanceId &&
        candidate.enabled &&
        candidate.installed &&
        candidate.status !== "error",
    );
    const model = provider?.models.find((candidate) => candidate.slug === entry.model);
    if (provider === undefined || model === undefined) continue;
    const label = `${provider.displayName ?? provider.instanceId} · ${model.name}`;
    const base = { instanceId: provider.instanceId, model: model.slug };
    const descriptor = reasoningSelect(model.capabilities?.optionDescriptors);
    const offered = descriptor?.options.map((option) => option.id) ?? [];
    let efforts = offered.filter((effort) => allowed.has(effort));
    if (efforts.length === 0 && entry.effort !== null && offered.includes(entry.effort)) {
      efforts = [entry.effort];
    }
    if (descriptor === undefined || efforts.length === 0) {
      out.push({ label, note: entry.note, selection: base });
      continue;
    }
    for (const effort of efforts) {
      out.push({
        label: `${label} · ${effort}`,
        note: entry.note,
        selection: { ...base, options: [{ id: descriptor.id, value: effort }] },
      });
    }
  }
  return out.slice(0, MAX_CHOICE_OPTIONS);
}

function destinationOptions(ctx: RouteContext): Map<string, MagicComposerDestination> {
  const options = new Map<string, MagicComposerDestination>();
  if (ctx.currentThread !== null) {
    options.set("here", { _tag: "here" });
    options.set("fork", { _tag: "fork", projectId: ctx.currentProjectId });
  }
  for (const project of ctx.projects) {
    options.set(`new:${project.id}`, { _tag: "new", projectId: project.id });
  }
  for (const project of ctx.projects) {
    for (const thread of project.threads.slice(0, MAX_THREADS_PER_PROJECT)) {
      if (thread.id === ctx.currentThread?.id || options.size >= MAX_CHOICE_OPTIONS) continue;
      options.set(`thread:${thread.id}`, {
        _tag: "thread",
        threadId: thread.id,
        projectId: project.id,
        title: thread.title,
      });
    }
  }
  return options;
}

function describeDestination(
  ctx: RouteContext,
  destination: MagicComposerDestination,
  projectTitle: (projectId: ProjectId) => string,
): string {
  switch (destination._tag) {
    case "here":
      return `Keep it in the current thread "${ctx.currentThread?.title ?? ""}": the task continues the work happening there.`;
    case "fork":
      return `Fork the current thread into a new thread in ${projectTitle(destination.projectId)} that starts with this thread's context: the task branches off this work and needs what was done here.`;
    case "new": {
      const project = ctx.projects.find((candidate) => candidate.id === destination.projectId);
      return project?.isSystem === true && destination.projectId !== ctx.currentProjectId
        ? `Start a new thread in ${project.title}, a system project: the task is about ${project.title} itself (for example a bug or idea in it noticed while working elsewhere) and no open thread there covers it.`
        : `Start a new clean thread in ${projectTitle(destination.projectId)}: a new topic in this project that needs none of the current thread's context and no open thread covers.`;
    }
    case "thread": {
      const thread = ctx.projects
        .flatMap((project) => project.threads)
        .find((candidate) => candidate.id === destination.threadId);
      const preview = thread?.preview ? ` Latest message: ${thread.preview}` : "";
      return clip(
        `Send it to the open thread "${destination.title}" in ${projectTitle(destination.projectId)}: that thread already works on this.${preview}`,
        CRITERION_CHARS,
      );
    }
  }
}

function buildState(text: string, tasks: ReadonlyArray<MagicComposerSegment>, ctx: RouteContext) {
  const lines: string[] = [];
  const current = ctx.projects.find((project) => project.id === ctx.currentProjectId);
  lines.push("The user is sending this prompt to a coding agent:", text.trim(), "");
  if (tasks.length > 1) {
    lines.push(
      "Tasks found in it:",
      ...tasks.map((task, index) => `${index + 1}. ${task.text}`),
      "",
    );
  }
  if (ctx.currentThread !== null) {
    lines.push(
      `It is being sent from the thread "${ctx.currentThread.title}" in project ${current?.title ?? ""}.`,
      ctx.currentThread.preview ? `That thread's latest message: ${ctx.currentThread.preview}` : "",
      "",
    );
  } else {
    lines.push(`It is a new thread draft in project ${current?.title ?? ""}.`, "");
  }
  for (const project of ctx.projects) {
    const role = project.id === ctx.currentProjectId ? "current project" : "system project";
    lines.push(`Open threads in ${project.title} (${role}):`);
    const threads = project.threads.slice(0, MAX_THREADS_PER_PROJECT);
    lines.push(
      ...(threads.length === 0
        ? ["(none)"]
        : threads.map(
            (thread) => `- ${thread.title}${thread.preview ? `: ${thread.preview}` : ""}`,
          )),
      "",
    );
  }
  const sections: Array<[string, string]> = [
    ["What memory knows about the user and their projects", ctx.memory],
    ["User routing instructions", ctx.instructions],
    ["Project instructions", ctx.projectInstructions],
    ["Model and effort instructions", ctx.modelInstructions],
  ];
  for (const [title, body] of sections) {
    if (body.trim() !== "") lines.push(`${title}:`, body.trim(), "");
  }
  return lines.join("\n").slice(0, STATE_CHARS);
}

export function buildRoutePlan(
  text: string,
  tasks: ReadonlyArray<MagicComposerSegment>,
  ctx: RouteContext,
): RoutePlan {
  const destinations = destinationOptions(ctx);
  const projectTitle = (projectId: ProjectId) =>
    ctx.projects.find((project) => project.id === projectId)?.title ?? "this project";
  const destinationCriteria = Object.fromEntries(
    [...destinations].map(([key, destination]) => [
      key,
      describeDestination(ctx, destination, projectTitle),
    ]),
  );
  const execCriteria = Object.fromEntries(
    ctx.execOptions.map((option, index) => [
      `m${index}`,
      clip(option.note ? `${option.label}: ${option.note}` : option.label, CRITERION_CHARS),
    ]),
  );

  const questions: Record<string, DecisionChoiceQuestion> = {};
  tasks.forEach((task, index) => {
    const about = tasks.length > 1 ? `task ${index + 1} ("${clip(task.text, 300)}")` : "the prompt";
    // One destination leaves nothing to choose, and a choice needs at least two options.
    if (destinations.size >= 2) {
      questions[`destination_${index}`] = {
        type: "choice",
        instructions: `Where should ${about} go? Keep it where it is unless it clearly belongs elsewhere.`,
        criteria: destinationCriteria,
      };
    }
    if (ctx.execOptions.length >= 2) {
      questions[`model_${index}`] = {
        type: "choice",
        instructions: `If ${about} starts a new thread, which model and effort should run it? Pick for the deliverable, not the prompt length.`,
        criteria: execCriteria,
      };
    }
  });

  return { request: { state: buildState(text, tasks, ctx), questions }, destinations };
}

export interface RouteOutcome {
  readonly tasks: ReadonlyArray<MagicComposerRouteTask>;
  /** The lowest destination confidence: a plan is only as sure as its least sure task. */
  readonly confidence: number;
}

export function readRouteAnswers(
  plan: RoutePlan,
  tasks: ReadonlyArray<MagicComposerSegment>,
  ctx: RouteContext,
  decision: DecisionEngineDecideResult,
): RouteOutcome | null {
  const routed: MagicComposerRouteTask[] = [];
  let confidence = 1;
  for (const [index, task] of tasks.entries()) {
    const answer = decision.answers[`destination_${index}`];
    const only = plan.destinations.size === 1 ? [...plan.destinations.values()][0] : undefined;
    const destination = answer?.type === "choice" ? plan.destinations.get(answer.choice) : only;
    if (destination === undefined) return null;
    const taskConfidence = answer?.type === "choice" ? answer.confidence : 1;
    confidence = Math.min(confidence, taskConfidence);
    const startsThread = destination._tag === "new" || destination._tag === "fork";
    const execAnswer = decision.answers[`model_${index}`];
    const exec =
      execAnswer?.type === "choice"
        ? execOptionFor(ctx.execOptions, execAnswer.choice)
        : ctx.execOptions.length === 1
          ? ctx.execOptions[0]
          : undefined;
    routed.push({
      ...task,
      destination,
      confidence: taskConfidence,
      ...(startsThread && exec !== undefined ? { modelSelection: exec.selection } : {}),
    });
  }
  return { tasks: routed, confidence };
}

function execOptionFor(
  execOptions: ReadonlyArray<ExecOption>,
  choice: string,
): ExecOption | undefined {
  const match = /^m(\d+)$/.exec(choice);
  return match === null ? undefined : execOptions[Number(match[1])];
}

const modelKey = (selection: ModelSelection) => `${selection.instanceId}\0${selection.model}`;

/**
 * Rotation models ranked by the first task's model answer. The engine's pick leads, since the
 * plan applies it; the rest follow by the summed probability of their effort variants, each
 * offered at the variant the engine rated highest.
 */
export function rankExecModels(
  tasks: ReadonlyArray<MagicComposerSegment>,
  execOptions: ReadonlyArray<ExecOption>,
  decision: DecisionEngineDecideResult,
): ReadonlyArray<MagicComposerModelRecommendation> {
  const answer = tasks
    .map((_, index) => decision.answers[`model_${index}`])
    .find((candidate): candidate is DecisionChoiceAnswer => candidate?.type === "choice");
  if (answer === undefined) {
    const [only] = execOptions;
    return execOptions.length === 1 && only !== undefined
      ? [{ modelSelection: only.selection, probability: 1 }]
      : [];
  }
  const models = new Map<string, { selection: ModelSelection; best: number; total: number }>();
  execOptions.forEach((option, index) => {
    const probability = answer.probabilities[`m${index}`];
    if (probability === undefined || !Number.isFinite(probability) || probability <= 0) return;
    const key = modelKey(option.selection);
    const model = models.get(key);
    if (model === undefined) {
      models.set(key, { selection: option.selection, best: probability, total: probability });
      return;
    }
    model.total += probability;
    if (probability > model.best) {
      model.best = probability;
      model.selection = option.selection;
    }
  });
  const ranked = [...models.values()]
    .toSorted((a, b) => b.total - a.total)
    .map((model) => ({ modelSelection: model.selection, probability: model.total }));
  const chosen = execOptionFor(execOptions, answer.choice);
  if (chosen === undefined) return ranked.slice(0, MAGIC_COMPOSER_MODEL_RANKING_LIMIT);
  const chosenKey = modelKey(chosen.selection);
  return [
    {
      modelSelection: chosen.selection,
      probability: models.get(chosenKey)?.total ?? answer.confidence,
    },
    ...ranked.filter((entry) => modelKey(entry.modelSelection) !== chosenKey),
  ].slice(0, MAGIC_COMPOSER_MODEL_RANKING_LIMIT);
}

export function previewOf(text: string | null | undefined): string {
  return text ? clip(text, PREVIEW_CHARS) : "";
}

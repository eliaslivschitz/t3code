import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  DECISION_ENGINE_LIMITS,
  type DecisionChoiceAnswer,
  type DecisionChoiceQuestion,
  type DecisionEngineDecideInput,
  type DecisionEngineDecideResult,
} from "@t3tools/contracts/decisionEngine";
import {
  MAGIC_COMPOSER_MODEL_RANKING_LIMIT,
  type MagicComposerDestination,
  type MagicComposerEntryPoint,
  type MagicComposerModelRecommendation,
  type MagicComposerNamedChoice,
  type MagicComposerRotationEntry,
  type MagicComposerRouteTask,
  type MagicComposerSegment,
} from "@t3tools/contracts/magicComposer";
import type { ProviderOptionDescriptor } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2ThreadLaunchWorkspaceStrategy } from "@t3tools/contracts/orchestrationV2";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as Equal from "effect/Equal";

const MAX_CHOICE_OPTIONS = Math.min(100, DECISION_ENGINE_LIMITS.choiceOptions);
const PREVIEW_CHARS = 200;
const CRITERION_CHARS = DECISION_ENGINE_LIMITS.criterionChars;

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

export interface RouteBead {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly assigneeThreadId?: ThreadId | null;
  readonly assigneeThreadTitle?: string | null;
}

export interface RouteProject {
  readonly id: ProjectId;
  readonly title: string;
  readonly isSystem: boolean;
  readonly threads: ReadonlyArray<RouteThread>;
  readonly beads?: ReadonlyArray<RouteBead>;
}

export interface ExecOption {
  readonly label: string;
  readonly note: string;
  readonly selection: ModelSelection;
}

/** A task on its way, of which some steps may have decided only a part. */
export type DraftTask = MagicComposerSegment &
  Partial<
    Pick<
      MagicComposerRouteTask,
      "destination" | "modelSelection" | "workspaceStrategy" | "confidence"
    >
  > & {
    /** Of a step that picks only the model, before it is known whether the task starts a thread. */
    readonly pickedModel?: ModelSelection;
  };
export type RoutePicks = "both" | "where" | "model";

export interface RouteContext {
  /** Null when routing a new-thread draft, which has no "here" or "fork". */
  readonly currentThread: RouteThread | null;
  readonly currentProjectId: ProjectId;
  /** The current project first, then system projects. */
  readonly projects: ReadonlyArray<RouteProject>;
  /** Whether `projects` have their open threads. */
  readonly threadsKnown?: boolean;
  readonly memory: string;
  readonly instructions: string;
  readonly projectInstructions: string;
  readonly modelInstructions: string;
  readonly execOptions: ReadonlyArray<ExecOption>;
  readonly availableNewProjectIds?: ReadonlySet<ProjectId>;
  readonly allowFork?: boolean;
  readonly allowSideChat?: boolean;
  /** Empty allows no destination. Absence means every destination the context can offer. */
  readonly allowedDestinations?: ReadonlyArray<MagicComposerDestination["_tag"]>;
  readonly includeWorkspaceChoice?: boolean;
  readonly requestKind?: "new" | "continuation" | "known-target" | "parent-report";
  readonly entryPoint?: MagicComposerEntryPoint;
  readonly messageSource?: string;
  readonly hasAttachments?: boolean;
}

export interface RoutePlan {
  readonly request: DecisionEngineDecideInput;
  readonly destinations: ReadonlyMap<string, MagicComposerDestination>;
  /** What the owner calls each destination and model key: a thread or project title, or a model. */
  readonly optionNames: ReadonlyMap<string, string>;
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
  readonly now: number;
}): ReadonlyArray<ExecOption> {
  const allowed = new Set(input.allowedEfforts);
  const out: ExecOption[] = [];
  for (const entry of input.rotation) {
    const provider = input.providers.find(
      (candidate) =>
        candidate.instanceId === entry.instanceId &&
        candidate.enabled &&
        candidate.installed &&
        candidate.status !== "error" &&
        candidate.auth.status !== "unauthenticated" &&
        isProviderAvailable(candidate),
    );
    const model = provider?.models.find(
      (candidate) => candidate.slug === entry.model || candidate.aliases?.includes(entry.model),
    );
    if (
      provider === undefined ||
      model === undefined ||
      exhaustedUsageWindow(provider, input.now, model.slug) !== undefined
    )
      continue;
    const label = `${provider.displayName ?? provider.instanceId} · ${model.name}`;
    // An unmarked model keeps its note exactly as written.
    const note =
      entry.tier === undefined
        ? entry.note
        : [`[tier: ${entry.tier}]`, entry.note.trim()].filter(Boolean).join(" ");
    const base = { instanceId: provider.instanceId, model: model.slug };
    const descriptor = reasoningSelect(model.capabilities?.optionDescriptors);
    const offered = descriptor?.options.map((option) => option.id) ?? [];
    let efforts = offered.filter((effort) => allowed.has(effort));
    if (descriptor === undefined || efforts.length === 0) {
      out.push({ label, note, selection: base });
      continue;
    }
    for (const effort of efforts) {
      out.push({
        label: `${label} · ${effort}`,
        note,
        selection: { ...base, options: [{ id: descriptor.id, value: effort }] },
      });
    }
  }
  return out.slice(0, MAX_CHOICE_OPTIONS);
}

/**
 * Picks an available `"strong"` model from Magic Composer's rotation to verify work before `main`.
 * Prefers a different model than `sourceModel` when multiple strong models are available.
 */
export function pickStrongVerifierSelection(input: {
  readonly rotation: ReadonlyArray<MagicComposerRotationEntry>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly allowedEfforts: ReadonlyArray<string>;
  readonly now: number;
  readonly sourceModel?: Pick<ModelSelection, "instanceId" | "model"> | null | undefined;
}): ModelSelection | undefined {
  const strongRotation = input.rotation.filter((entry) => entry.tier === "strong");
  if (strongRotation.length === 0) return undefined;
  const options = buildExecOptions({
    rotation: strongRotation,
    providers: input.providers,
    allowedEfforts: input.allowedEfforts,
    now: input.now,
  });
  if (options.length === 0) return undefined;
  const distinct =
    input.sourceModel == null
      ? undefined
      : options.find(
          (option) =>
            option.selection.instanceId !== input.sourceModel?.instanceId ||
            option.selection.model !== input.sourceModel?.model,
        );
  return (distinct ?? options[0])?.selection;
}

/** One chosen model: the way it was chosen, or at every allowed effort when that was left open. */
export function execOptionsFor(
  selection: ModelSelection,
  input: {
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly allowedEfforts: ReadonlyArray<string>;
    readonly now: number;
  },
): ReadonlyArray<ExecOption> {
  const { instanceId, model, options = [] } = selection;
  if (options.length === 0) {
    return buildExecOptions({
      ...input,
      rotation: [{ instanceId, model, note: "", effort: null }],
    });
  }
  return isExecSelectionAvailable(input.providers, selection, input.now, input.allowedEfforts)
    ? [{ label: [model, ...options.map(({ value }) => value)].join(" · "), note: "", selection }]
    : [];
}

export function isExecSelectionAvailable(
  providers: ReadonlyArray<ServerProvider>,
  selection: ModelSelection,
  now: number,
  allowedEfforts?: ReadonlyArray<string>,
): boolean {
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  const model = provider?.models.find(
    (candidate) =>
      candidate.slug === selection.model || candidate.aliases?.includes(selection.model),
  );
  if (
    provider === undefined ||
    model === undefined ||
    !provider.enabled ||
    !provider.installed ||
    provider.status === "error" ||
    provider.auth.status === "unauthenticated" ||
    !isProviderAvailable(provider) ||
    exhaustedUsageWindow(provider, now, model.slug) !== undefined
  ) {
    return false;
  }
  const descriptors = model.capabilities?.optionDescriptors;
  const reasoningIds = new Set(
    (descriptors ?? [])
      .filter(
        (descriptor) =>
          descriptor.type === "select" &&
          (descriptor.role === "reasoning" || REASONING_OPTION_IDS.has(descriptor.id)),
      )
      .map(({ id }) => id),
  );
  const allowed = allowedEfforts === undefined ? undefined : new Set(allowedEfforts);
  return (selection.options ?? []).every((selected) => {
    const descriptor = descriptors?.find(({ id }) => id === selected.id);
    if (
      descriptor === undefined ||
      !(descriptor.type === "boolean"
        ? typeof selected.value === "boolean"
        : descriptor.options.some((option) => option.id === String(selected.value)))
    ) {
      return false;
    }
    return (
      !reasoningIds.has(descriptor.id) ||
      allowed === undefined ||
      allowed.has(String(selected.value))
    );
  });
}

export function execSelectionWithEffort(
  providers: ReadonlyArray<ServerProvider>,
  selection: ModelSelection,
  effort: string,
): ModelSelection | undefined {
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  const model = provider?.models.find(
    (candidate) =>
      candidate.slug === selection.model || candidate.aliases?.includes(selection.model),
  );
  const descriptor = reasoningSelect(model?.capabilities?.optionDescriptors);
  if (!descriptor?.options.some((option) => option.id === effort)) return undefined;
  return {
    ...selection,
    options: [
      ...(selection.options ?? []).filter((option) => option.id !== descriptor.id),
      { id: descriptor.id, value: effort },
    ],
  };
}

const destinationAllowed = (ctx: RouteContext, tag: MagicComposerDestination["_tag"]): boolean =>
  ctx.allowedDestinations === undefined || ctx.allowedDestinations.includes(tag);

function destinationOptions(ctx: RouteContext): Map<string, MagicComposerDestination> {
  const options = new Map<string, MagicComposerDestination>();
  const canBranchFromCurrent =
    ctx.currentThread !== null &&
    ctx.allowFork !== false &&
    (ctx.availableNewProjectIds === undefined ||
      ctx.availableNewProjectIds.has(ctx.currentProjectId));
  if (ctx.currentThread !== null && destinationAllowed(ctx, "here")) {
    options.set("here", { _tag: "here" });
  }
  if (canBranchFromCurrent && destinationAllowed(ctx, "fork")) {
    options.set("fork", { _tag: "fork", projectId: ctx.currentProjectId });
  }
  if (canBranchFromCurrent && ctx.allowSideChat !== false && destinationAllowed(ctx, "sideChat")) {
    options.set("sideChat", { _tag: "sideChat", projectId: ctx.currentProjectId });
  }
  for (const project of ctx.projects) {
    if (!destinationAllowed(ctx, "new")) break;
    if (ctx.availableNewProjectIds !== undefined && !ctx.availableNewProjectIds.has(project.id)) {
      continue;
    }
    if (options.size >= MAX_CHOICE_OPTIONS) break;
    options.set(`new:${project.id}`, { _tag: "new", projectId: project.id });
  }
  const threadsByProject = ctx.projects.map((project) =>
    project.threads.filter((thread) => thread.id !== ctx.currentThread?.id),
  );
  for (
    let index = 0;
    destinationAllowed(ctx, "thread") && options.size < MAX_CHOICE_OPTIONS;
    index += 1
  ) {
    let added = false;
    for (const [projectIndex, project] of ctx.projects.entries()) {
      const thread = threadsByProject[projectIndex]?.[index];
      if (thread === undefined || options.size >= MAX_CHOICE_OPTIONS) continue;
      added = true;
      options.set(`thread:${thread.id}`, {
        _tag: "thread",
        threadId: thread.id,
        projectId: project.id,
        title: thread.title,
      });
    }
    if (!added) break;
  }
  return options;
}

/** How much there was to choose from. A model at several efforts counts once. */
export function offeredCounts(ctx: RouteContext) {
  return {
    threadCount: [...destinationOptions(ctx).values()].filter(({ _tag }) => _tag === "thread")
      .length,
    modelCount: new Set(ctx.execOptions.map(({ selection }) => modelKey(selection))).size,
  };
}

function describeDestination(
  ctx: RouteContext,
  destination: MagicComposerDestination,
  projectTitle: (projectId: ProjectId) => string,
): string {
  switch (destination._tag) {
    case "here":
      return clip(
        `Keep in current thread "${ctx.currentThread?.title ?? ""}" (DEFAULT unless the prompt explicitly switches to an unrelated topic or project).`,
        CRITERION_CHARS,
      );
    case "fork":
      return `Fork of the current thread in ${projectTitle(destination.projectId)}.`;
    case "sideChat":
      return `Side chat of the current thread in ${projectTitle(destination.projectId)}. Use for a quick side question or focused tangent that does not need a full new thread.`;
    case "new":
      return `New thread in ${projectTitle(destination.projectId)}.`;
    case "thread":
      return clip(
        `Open thread "${destination.title}" in ${projectTitle(destination.projectId)}.`,
        CRITERION_CHARS,
      );
  }
}

export function describeRouteDestination(
  ctx: RouteContext,
  destination: MagicComposerDestination,
): string {
  const projectTitle = (projectId: ProjectId) =>
    ctx.projects.find((project) => project.id === projectId)?.title ?? projectId;
  return describeDestination(ctx, destination, projectTitle);
}

function buildState(text: string, tasks: ReadonlyArray<DraftTask>, ctx: RouteContext) {
  const lines: string[] = [];
  const current = ctx.projects.find((project) => project.id === ctx.currentProjectId);
  lines.push("The user is sending this prompt to a coding agent:", text.trim(), "");
  const priorRouteLines = tasks.flatMap((task, index) => {
    const model = task.modelSelection ?? task.pickedModel;
    if (task.destination === undefined && model === undefined) return [];
    const destinationText =
      task.destination === undefined
        ? ""
        : ` destination=${describeRouteDestination(ctx, task.destination)}`;
    const modelText = model === undefined ? "" : ` model=${model.instanceId}/${model.model}`;
    const workspaceText =
      task.workspaceStrategy === undefined ? "" : ` workspace=${task.workspaceStrategy.type}`;
    return [`${index + 1}. ${task.id}:${destinationText}${modelText}${workspaceText}`];
  });
  if (tasks.length > 1) {
    lines.push(
      "Tasks found in it:",
      ...tasks.map((task, index) => `${index + 1}. ${task.text}`),
      "",
    );
  }
  if (priorRouteLines.length > 0) {
    lines.push("Prior stage routing suggestions:", ...priorRouteLines, "");
  }
  if (ctx.currentThread !== null) {
    lines.push(
      `It is a reply inside the open thread "${ctx.currentThread.title}" in project ${current?.title ?? ""}. Messages sent inside an open thread belong in "here" by default unless clearly switching to an unrelated topic, another open thread, or another project.`,
      ctx.currentThread.preview ? `That thread's latest message: ${ctx.currentThread.preview}` : "",
      "",
    );
  } else {
    lines.push(`It is a new thread draft in project ${current?.title ?? ""}.`, "");
  }
  for (const project of ctx.threadsKnown === false ? [] : ctx.projects) {
    const role = project.id === ctx.currentProjectId ? "current project" : "system project";
    lines.push(`Open threads in ${project.title} (${role}):`);
    lines.push(
      ...(project.threads.length === 0
        ? ["(none)"]
        : project.threads.map(
            (thread) => `- ${thread.title}${thread.preview ? `: ${thread.preview}` : ""}`,
          )),
      "",
    );
    if (project.beads !== undefined && project.beads.length > 0) {
      lines.push(
        `Open Beads tasks in ${project.title} (if the prompt matches a Bead already owned by an active open thread, route to that thread to avoid duplicate work):`,
        ...project.beads.map((bead) => {
          const owner =
            bead.assigneeThreadTitle != null && bead.assigneeThreadTitle !== ""
              ? ` [active thread: "${bead.assigneeThreadTitle}"]`
              : bead.assigneeThreadId != null
                ? ` [assigned: ${bead.assigneeThreadId}]`
                : " [unassigned]";
          return `- ${bead.id} (${bead.status})${owner}: ${bead.title}`;
        }),
        "",
      );
    }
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
  if (ctx.messageSource) lines.push(ctx.messageSource, "");
  if (ctx.entryPoint !== undefined) lines.push(`Entry point: ${ctx.entryPoint}.`, "");
  if (ctx.requestKind !== undefined) lines.push(`Request kind: ${ctx.requestKind}.`, "");
  if (ctx.hasAttachments === true) lines.push("The draft includes attachments.", "");
  return lines.join("\n");
}

export function buildRoutePlan(
  text: string,
  tasks: ReadonlyArray<DraftTask>,
  ctx: RouteContext,
  picks: RoutePicks = "both",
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
    const about = tasks.length > 1 ? `task ${index + 1}` : "the prompt";
    // One destination leaves nothing to choose, and a choice needs at least two options.
    if (picks !== "model" && destinations.size >= 2) {
      questions[`destination_${index}`] = {
        type: "choice",
        instructions:
          ctx.currentThread !== null
            ? `Where should ${about} go? Keep in "here" unless it clearly asks for an unrelated thread or project.`
            : `Where should ${about} go?`,
        criteria: destinationCriteria,
      };
    }
    if (picks !== "where" && ctx.execOptions.length >= 2) {
      questions[`model_${index}`] = {
        type: "choice",
        instructions: `Which model and effort should run ${about} when it starts a new thread?`,
        criteria: execCriteria,
      };
    }
    if (
      ctx.includeWorkspaceChoice === true &&
      [...destinations.values()].some(
        (destination) =>
          destination._tag === "new" ||
          destination._tag === "fork" ||
          destination._tag === "sideChat",
      )
    ) {
      questions[`workspace_${index}`] = {
        type: "choice",
        instructions: `Which workspace should ${about} use when it starts a new thread?`,
        criteria: {
          local: "The project checkout.",
          worktree: "A separate worktree.",
        },
      };
    }
  });

  const optionNames = new Map([
    ...[...destinations].map(([key, destination]): [string, string] => [
      key,
      destination._tag === "thread"
        ? destination.title
        : destination._tag === "here"
          ? (ctx.currentThread?.title ?? "")
          : projectTitle(destination.projectId),
    ]),
    ...ctx.execOptions.map((option, index): [string, string] => [`m${index}`, option.label]),
  ]);
  return { request: { state: buildState(text, tasks, ctx), questions }, destinations, optionNames };
}

export interface RouteOutcome {
  readonly tasks: ReadonlyArray<MagicComposerRouteTask>;
  /** The lowest destination confidence: a plan is only as sure as its least sure task. */
  readonly confidence: number;
}

export function readRouteAnswers(
  plan: RoutePlan,
  tasks: ReadonlyArray<DraftTask>,
  ctx: RouteContext,
  decision?: DecisionEngineDecideResult,
): RouteOutcome | null {
  const routed: MagicComposerRouteTask[] = [];
  let confidence = 1;
  for (const [index, { pickedModel: _picked, ...task }] of tasks.entries()) {
    const answer = decision?.answers[`destination_${index}`];
    const only = plan.destinations.size === 1 ? [...plan.destinations.values()][0] : undefined;
    const destination = answer?.type === "choice" ? plan.destinations.get(answer.choice) : only;
    if (destination === undefined) return null;
    const taskConfidence = answer?.type === "choice" ? answer.confidence : 1;
    confidence = Math.min(confidence, taskConfidence);
    const startsThread = startsNewThread(destination);
    const workspaceKey = `workspace_${index}`;
    const workspaceQuestion = plan.request.questions[workspaceKey];
    const workspaceAnswer = decision?.answers[workspaceKey];
    let workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy | undefined;
    if (startsThread && workspaceQuestion !== undefined) {
      if (
        workspaceAnswer?.type !== "choice" ||
        (workspaceAnswer.choice !== "local" && workspaceAnswer.choice !== "worktree")
      ) {
        return null;
      }
      workspaceStrategy =
        workspaceAnswer.choice === "worktree"
          ? { type: "worktree", baseRef: "HEAD" }
          : { type: "root" };
      confidence = Math.min(confidence, workspaceAnswer.confidence);
    }
    const execAnswer = decision?.answers[`model_${index}`];
    const exec =
      execAnswer?.type === "choice"
        ? execOptionFor(ctx.execOptions, execAnswer.choice)
        : ctx.execOptions.length === 1
          ? ctx.execOptions[0]
          : undefined;
    if (
      startsThread &&
      ctx.execOptions.length >= 2 &&
      (execAnswer?.type !== "choice" || exec === undefined)
    ) {
      return null;
    }
    routed.push({
      ...task,
      destination,
      confidence: taskConfidence,
      ...(startsThread && exec !== undefined ? { modelSelection: exec.selection } : {}),
      ...(workspaceStrategy !== undefined ? { workspaceStrategy } : {}),
    });
  }
  return { tasks: routed, confidence };
}

const startsNewThread = ({ _tag }: MagicComposerDestination): boolean =>
  _tag === "new" || _tag === "fork" || _tag === "sideChat";

/** The answers of a step that picks one of the two. The other one stays as it was. */
export function readPickedAnswers(
  picks: "where" | "model",
  plan: RoutePlan,
  tasks: ReadonlyArray<DraftTask>,
  ctx: RouteContext,
  decision?: DecisionEngineDecideResult,
): { readonly tasks: ReadonlyArray<DraftTask>; readonly confidence: number } | null {
  const picked: DraftTask[] = [];
  let confidence = 1;
  for (const [index, task] of tasks.entries()) {
    if (picks === "where") {
      const answer = decision?.answers[`destination_${index}`];
      const [only] = plan.destinations.values();
      const destination =
        plan.destinations.size === 1
          ? only
          : answer?.type === "choice"
            ? plan.destinations.get(answer.choice)
            : undefined;
      if (destination === undefined) return null;
      const sure = answer?.type === "choice" ? answer.confidence : 1;
      confidence = Math.min(confidence, sure);
      const { workspaceStrategy: _before, ...rest } = task;
      picked.push({ ...rest, destination, confidence: sure });
      continue;
    }
    const answer = decision?.answers[`model_${index}`];
    const exec =
      ctx.execOptions.length === 1
        ? ctx.execOptions[0]
        : answer?.type === "choice"
          ? execOptionFor(ctx.execOptions, answer.choice)
          : undefined;
    if (ctx.execOptions.length > 0 && exec === undefined) return null;
    const { modelSelection: _before, ...rest } = task;
    picked.push(exec === undefined ? task : { ...rest, pickedModel: exec.selection });
  }
  return { tasks: picked, confidence };
}

const destinationKey = (destination: MagicComposerDestination): string =>
  destination._tag === "new"
    ? `new:${destination.projectId}`
    : destination._tag === "thread"
      ? `thread:${destination.threadId}`
      : destination._tag;

/**
 * Completes what no step decided, or decided before a later step ruled it out: the only destination
 * that is left, or here, or a new thread, with the first model that is left. `isGuess` is a task
 * that could as well go to another one, which is not for the server to say.
 */
export function settleTasks(
  tasks: ReadonlyArray<DraftTask>,
  plan: RoutePlan,
  ctx: RouteContext,
  /** An earlier step may have chosen what the steps after it were never offered. */
  stands: {
    readonly away: (destination: {
      readonly _tag: "new" | "thread";
      projectId: ProjectId;
    }) => boolean;
    readonly model: boolean;
  },
): { readonly tasks: ReadonlyArray<MagicComposerRouteTask>; readonly isGuess: boolean } | null {
  const left = [...plan.destinations.values()];
  const usual =
    plan.destinations.get("here") ??
    plan.destinations.get(`new:${ctx.currentProjectId}`) ??
    left.find(({ _tag }) => _tag === "new");
  const fallback = usual ?? left[0];
  let isGuess = false;
  const settled: MagicComposerRouteTask[] = [];
  for (const { pickedModel, modelSelection, workspaceStrategy, ...task } of tasks) {
    const { destination: decided } = task;
    const kept =
      decided !== undefined &&
      (plan.destinations.has(destinationKey(decided)) ||
        ((decided._tag === "new" || decided._tag === "thread") && stands.away(decided)));
    const destination = kept ? decided : fallback;
    if (destination === undefined) return null;
    if (!kept && left.length > 1 && usual === undefined) isGuess = true;
    const chosen = pickedModel ?? modelSelection;
    const model =
      chosen !== undefined &&
      (stands.model || ctx.execOptions.some(({ selection }) => Equal.equals(selection, chosen)))
        ? chosen
        : ctx.execOptions[0]?.selection;
    settled.push({
      ...task,
      destination,
      confidence: kept ? (task.confidence ?? 1) : 1,
      ...(startsNewThread(destination) && model !== undefined ? { modelSelection: model } : {}),
      ...(kept && workspaceStrategy !== undefined ? { workspaceStrategy } : {}),
    });
  }
  return { tasks: settled, isGuess };
}

function execOptionFor(
  execOptions: ReadonlyArray<ExecOption>,
  choice: string,
): ExecOption | undefined {
  const match = /^m(0|[1-9]\d*)$/.exec(choice);
  return match === null ? undefined : execOptions[Number(match[1])];
}

const modelKey = (selection: ModelSelection) => `${selection.instanceId}\0${selection.model}`;

/** Ranks the current draft's model; each routed task keeps its own model choice. */
export function rankExecModels(
  tasks: ReadonlyArray<MagicComposerSegment>,
  execOptions: ReadonlyArray<ExecOption>,
  decision?: DecisionEngineDecideResult,
): ReadonlyArray<MagicComposerModelRecommendation> {
  if (decision === undefined) {
    const [only] = execOptions;
    return execOptions.length === 1 && only !== undefined
      ? [{ modelSelection: only.selection, probability: 1 }]
      : [];
  }
  const answer = tasks
    .map((_, index) => decision.answers[`model_${index}`])
    .find((candidate): candidate is DecisionChoiceAnswer => candidate?.type === "choice");
  if (answer === undefined) {
    const [only] = execOptions;
    return execOptions.length === 1 && only !== undefined
      ? [{ modelSelection: only.selection, probability: 1 }]
      : [];
  }
  const models = new Map<
    string,
    { selection: ModelSelection; best: number; probability: number }
  >();
  execOptions.forEach((option, index) => {
    const probability = answer.probabilities[`m${index}`];
    if (probability === undefined || !Number.isFinite(probability) || probability <= 0) return;
    const key = modelKey(option.selection);
    const current = models.get(key);
    models.set(key, {
      selection:
        current === undefined || probability > current.best ? option.selection : current.selection,
      best: Math.max(current?.best ?? 0, probability),
      probability: (current?.probability ?? 0) + probability,
    });
  });
  const ranked = [...models.values()]
    .toSorted((a, b) => b.probability - a.probability)
    .map(({ selection, probability }) => ({ modelSelection: selection, probability }));
  const chosen = execOptions.find((option, index) => answer.choice === `m${index}`);
  if (chosen === undefined) return ranked.slice(0, MAGIC_COMPOSER_MODEL_RANKING_LIMIT);
  const chosenKey = modelKey(chosen.selection);
  const chosenProbability = models.get(chosenKey)?.probability ?? answer.confidence;
  return [
    { modelSelection: chosen.selection, probability: chosenProbability },
    ...ranked.filter((entry) => modelKey(entry.modelSelection) !== chosenKey),
  ].slice(0, MAGIC_COMPOSER_MODEL_RANKING_LIMIT);
}

export function previewOf(text: string | null | undefined): string {
  return text ? clip(text, PREVIEW_CHARS) : "";
}

const publicBaseLabel = (key: string): string =>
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

const uniqueLabels = (keys: ReadonlyArray<string>): Map<string, string> => {
  const used = new Map<string, number>();
  const labels = new Map<string, string>();
  for (const key of keys) {
    const base = publicBaseLabel(key);
    const count = (used.get(base) ?? 0) + 1;
    used.set(base, count);
    labels.set(key, count === 1 ? base : `${base} ${count}`);
  }
  return labels;
};

/** `optionNames` stays out when an option has no name of its own, like a workspace. */
export function publicChoice(input: {
  readonly question: string;
  readonly keys: ReadonlyArray<string>;
  readonly selectedKey: string;
  readonly optionNames: ReadonlyMap<string, string>;
  readonly confidence: number;
}): MagicComposerNamedChoice | undefined {
  const labels = uniqueLabels(input.keys);
  const selected = labels.get(input.selectedKey);
  if (selected === undefined) return undefined;
  const optionNames = input.keys.flatMap((key) => input.optionNames.get(key) ?? []);
  return {
    question: input.question,
    options: [...labels.values()],
    selected,
    ...(optionNames.length === input.keys.length ? { optionNames } : {}),
    ...(Number.isFinite(input.confidence) ? { confidence: input.confidence } : {}),
  };
}

/** Public explanation of a route decision. Labels are destination and model names, not the prompt. */
export function publicRouteChoices(
  plan: RoutePlan,
  decision?: DecisionEngineDecideResult,
): ReadonlyArray<MagicComposerNamedChoice> {
  if (decision === undefined) return [];
  const choices: MagicComposerNamedChoice[] = [];
  for (const [key, question] of Object.entries(plan.request.questions)) {
    if (question.type !== "choice") continue;
    const answer = decision.answers[key];
    if (answer?.type !== "choice") continue;
    const kind = key.startsWith("destination_")
      ? "Destination"
      : key.startsWith("model_")
        ? "Model"
        : key.startsWith("workspace_")
          ? "Workspace"
          : "Choice";
    const index = /(\d+)$/.exec(key)?.[1];
    const choice = publicChoice({
      question: index === undefined ? kind : `${kind} ${Number(index) + 1}`,
      keys: Object.keys(question.criteria),
      selectedKey: answer.choice,
      optionNames: plan.optionNames,
      confidence: answer.confidence,
    });
    if (choice !== undefined) choices.push(choice);
  }
  return choices;
}

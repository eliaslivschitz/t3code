import {
  MAGIC_COMPOSER_MODEL_RANKING_LIMIT,
  MessageId,
  ThreadId,
  WS_METHODS,
  type EnvironmentId,
  type MagicComposerAssessInput,
  type MagicComposerAssessResult,
  type MagicComposerDraftFill,
  type MagicComposerModelRecommendation,
  type MagicComposerRouteTask,
  type MagicComposerSettings,
  type ModelSelection,
  type ProjectId,
  type ProviderInteractionMode,
  type RuntimeMode,
} from "@t3tools/contracts";
import { shouldSkipMagicAssess } from "@t3tools/shared/magicComposer";
import * as DateTime from "effect/DateTime";
import * as Hex from "effect/encoding/Hex";
import { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import type { ForkSideChatInput, StartThreadTurnInput } from "../operations/commands.ts";
import { createEnvironmentRpcCommand, type AtomCommandResult } from "./runtime.ts";

export function mergeDraftFillWithExplicitChoices(
  fill: MagicComposerDraftFill | undefined,
  explicit: {
    readonly project?: boolean;
    readonly model?: boolean;
    readonly effort?: boolean;
  },
): MagicComposerDraftFill | null {
  if (!fill) return null;
  const projectId = !explicit.project ? fill.projectId : undefined;
  const envMode = !explicit.project ? fill.envMode : undefined;
  const modelSelection = !explicit.model ? fill.modelSelection : undefined;
  const effort = !explicit.effort ? fill.effort : undefined;
  if (
    projectId === undefined &&
    envMode === undefined &&
    modelSelection === undefined &&
    effort === undefined
  ) {
    return null;
  }
  return {
    ...(projectId !== undefined ? { projectId } : {}),
    ...(envMode !== undefined ? { envMode } : {}),
    ...(modelSelection !== undefined ? { modelSelection } : {}),
    ...(effort !== undefined ? { effort } : {}),
  };
}

export { MAGIC_COMPOSER_MODEL_RANKING_LIMIT, type MagicComposerModelRecommendation };

/**
 * Models Magic Composer recommends for the assessed prompt, best first. Servers without
 * `modelRanking` yield the one model the plan or draft fill picked.
 */
export function magicModelRecommendations(
  result: MagicComposerAssessResult | null | undefined,
): ReadonlyArray<MagicComposerModelRecommendation> {
  if (!result) return [];
  const task = result.tasks?.[0];
  const picked =
    task?.modelSelection !== undefined
      ? { modelSelection: task.modelSelection, probability: task.confidence }
      : result.fill?.modelSelection !== undefined
        ? { modelSelection: result.fill.modelSelection, probability: result.confidence ?? 1 }
        : undefined;
  const ranking = result.modelRanking ?? (picked !== undefined ? [picked] : []);
  const seen = new Set<string>();
  const out: MagicComposerModelRecommendation[] = [];
  for (const entry of [...ranking].sort((a, b) => b.probability - a.probability)) {
    const key = `${entry.modelSelection.instanceId}\0${entry.modelSelection.model}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
    if (out.length === MAGIC_COMPOSER_MODEL_RANKING_LIMIT) break;
  }
  return out;
}

/**
 * True only when the Decision Engine answered. Disabled, short-text, timeout and
 * not-configured results carry no ranking, so caching them would hide a real one.
 */
export function isMagicAssessAnswer(result: MagicComposerAssessResult): boolean {
  return result.engine !== undefined;
}

/** Changes whenever settings that shape the model ranking change, for assess-cache keys. */
export function magicRotationCacheKey(
  settings: { readonly magicComposer?: MagicComposerSettings | undefined } | null | undefined,
): string {
  const mc = settings?.magicComposer;
  if (!mc) return "";
  return JSON.stringify([
    mc.modelRotation.map((entry) => [entry.instanceId, entry.model, entry.note, entry.effort]),
    mc.allowedEfforts,
    mc.modelInstructions,
  ]);
}

/** The user's "when to use this model" note from the Magic Composer rotation, if any. */
export function magicRotationNote(
  settings: { readonly magicComposer?: MagicComposerSettings | undefined } | null | undefined,
  instanceId: string,
  model: string,
): string | null {
  const note = settings?.magicComposer?.modelRotation
    .find((entry) => entry.instanceId === instanceId && entry.model === model)
    ?.note.trim();
  return note ? note : null;
}

function randomUuidV4(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Hex.encode(bytes);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** How long an automatic route waits for Undo before it runs. */
export const MAGIC_ROUTE_UNDO_MS = 6_000;

/**
 * Tasks to route away, or null when everything stays. In a new-thread draft a task headed
 * for a new thread in the draft's own project is the draft itself, so it counts as staying.
 */
export function routeTasksToApply(
  tasks: ReadonlyArray<MagicComposerRouteTask> | undefined,
  draftProjectId: ProjectId | null,
): ReadonlyArray<MagicComposerRouteTask> | null {
  if (tasks === undefined) return null;
  const mapped = tasks.map((task) =>
    draftProjectId !== null &&
    task.destination._tag === "new" &&
    task.destination.projectId === draftProjectId
      ? { ...task, destination: { _tag: "here" as const } }
      : task,
  );
  return mapped.some((task) => task.destination._tag !== "here") ? mapped : null;
}

export interface ApplyMagicRoutePlanResult {
  /** Text of the tasks that stay in the current thread, for the caller's normal send. */
  readonly hereText: string;
  readonly failedTasks: ReadonlyArray<MagicComposerRouteTask>;
  readonly launchedCount: number;
  /** The one thread that got the whole prompt, so the caller can open it. */
  readonly soleDestinationThreadId: ThreadId | null;
}

/**
 * Runs a routing plan: each task leaving the current thread is sent to an open thread,
 * a fork of the current thread, or a new thread. A failed send is returned so its text
 * goes back into the draft instead of being lost.
 */
export async function applyMagicRoutePlan<E>(input: {
  readonly environmentId: EnvironmentId;
  readonly creationSource: "web" | "mobile";
  readonly source: {
    readonly threadId: ThreadId | null;
    readonly modelSelection: ModelSelection;
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode: ProviderInteractionMode;
  };
  readonly tasks: ReadonlyArray<MagicComposerRouteTask>;
  readonly startTurn: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: StartThreadTurnInput;
  }) => Promise<AtomCommandResult<unknown, E>>;
  readonly forkThread: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: ForkSideChatInput;
  }) => Promise<AtomCommandResult<unknown, E>>;
  readonly newId?: () => string;
  readonly createdAt?: string;
}): Promise<ApplyMagicRoutePlanResult> {
  const newId = input.newId ?? randomUuidV4;
  const createdAt = input.createdAt ?? DateTime.formatIso(DateTime.nowUnsafe());
  const message = (text: string) => ({
    messageId: MessageId.make(newId()),
    role: "user" as const,
    text,
    attachments: [],
  });
  const turn = (threadId: ThreadId, task: MagicComposerRouteTask) => ({
    creationSource: input.creationSource,
    threadId,
    message: message(task.text),
    runtimeMode: input.source.runtimeMode,
    interactionMode: input.source.interactionMode,
    dispatchMode: "queue" as const,
  });

  const sendTask = async (task: MagicComposerRouteTask): Promise<ThreadId | null> => {
    const destination = task.destination;
    switch (destination._tag) {
      case "here":
        return input.source.threadId;
      case "thread": {
        const outcome = await input.startTurn({
          environmentId: input.environmentId,
          input: turn(destination.threadId, task),
        });
        return outcome._tag === "Success" ? destination.threadId : null;
      }
      case "fork": {
        if (input.source.threadId === null) return null;
        const threadId = ThreadId.make(newId());
        const forked = await input.forkThread({
          environmentId: input.environmentId,
          input: {
            creationSource: input.creationSource,
            sourceThreadId: input.source.threadId,
            targetThreadId: threadId,
            title: task.title,
          },
        });
        if (forked._tag !== "Success") return null;
        const outcome = await input.startTurn({
          environmentId: input.environmentId,
          input: {
            ...turn(threadId, task),
            ...(task.modelSelection !== undefined ? { modelSelection: task.modelSelection } : {}),
          },
        });
        return outcome._tag === "Success" ? threadId : null;
      }
      case "new": {
        const threadId = ThreadId.make(newId());
        const modelSelection = task.modelSelection ?? input.source.modelSelection;
        const outcome = await input.startTurn({
          environmentId: input.environmentId,
          input: {
            ...turn(threadId, task),
            titleSeed: task.title,
            modelSelection,
            createdAt,
            dispatchMode: "start",
            bootstrap: {
              createThread: {
                projectId: destination.projectId,
                title: task.title,
                modelSelection,
                runtimeMode: input.source.runtimeMode,
                interactionMode: input.source.interactionMode,
                branch: null,
                worktreePath: null,
                createdAt,
              },
            },
          },
        });
        return outcome._tag === "Success" ? threadId : null;
      }
    }
  };

  const outcomes = await Promise.all(
    input.tasks.map(async (task) => ({ task, threadId: await sendTask(task) })),
  );

  const failedTasks = outcomes
    .filter((outcome) => outcome.threadId === null)
    .map((outcome) => outcome.task);
  const launchedCount = outcomes.filter(
    (outcome) => outcome.threadId !== null && outcome.task.destination._tag !== "here",
  ).length;

  const hereText = input.tasks
    .filter((task) => task.destination._tag === "here")
    .map((task) => task.text)
    .join("\n\n");
  const destinations = new Set(outcomes.map((outcome) => outcome.threadId));
  const [only] = destinations;
  const soleDestinationThreadId =
    hereText.length === 0 && destinations.size === 1 && only !== undefined ? only : null;
  return { hereText, failedTasks, launchedCount, soleDestinationThreadId };
}

const MAGIC_LIVE_FILL_PAUSE_MS = 900;

export interface MagicLiveFillExplicitChoices {
  readonly project?: boolean;
  readonly model?: boolean;
  readonly effort?: boolean;
}

export interface MagicLiveFillScheduleInput<E = unknown> {
  readonly environmentId: EnvironmentId;
  readonly text: string;
  readonly projectId?: ProjectId | undefined;
  readonly explicit: MagicLiveFillExplicitChoices;
  readonly assess: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: MagicComposerAssessInput;
  }) => Promise<AtomCommandResult<MagicComposerAssessResult, E>>;
  readonly onApply: (fill: MagicComposerDraftFill) => void;
  /** Every answer for the latest text, so a send can reuse its routing plan without waiting. */
  readonly onResult?: (text: string, result: MagicComposerAssessResult) => void;
}

export interface MagicLiveFillController {
  readonly schedule: <E>(input: MagicLiveFillScheduleInput<E>) => void;
  readonly cancel: () => void;
}

/**
 * Shared pause-debounced live-fill controller for new-thread drafts across web and mobile.
 * Skips short/control prompts in 0ms, drops stale responses when newer input arrives or
 * `cancel()` runs, and never overwrites explicit user selections.
 */
export function createMagicLiveFillController(options?: {
  readonly delayMs?: number;
}): MagicLiveFillController {
  const delayMs = options?.delayMs ?? MAGIC_LIVE_FILL_PAUSE_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let seq = 0;

  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    seq += 1;
  };

  const schedule = <E>(input: MagicLiveFillScheduleInput<E>) => {
    cancel();
    if (shouldSkipMagicAssess(input.text, "new")) return;
    const currentSeq = seq;
    // oxlint-disable-next-line effecttsgo/global-timers -- Pause debounce runs in web and native clients, outside an Effect runtime.
    timer = setTimeout(() => {
      timer = null;
      void input
        .assess({
          environmentId: input.environmentId,
          input: {
            text: input.text,
            target: {
              kind: "new",
              ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
              ...(input.explicit.project ? { explicitProject: true } : {}),
              ...(input.explicit.model ? { explicitModel: true } : {}),
              ...(input.explicit.effort ? { explicitEffort: true } : {}),
            },
          },
        })
        .then((outcome) => {
          if (seq !== currentSeq) return;
          if (outcome._tag === "Success") input.onResult?.(input.text, outcome.value);
          if (outcome._tag !== "Success" || outcome.value.outcome !== "propose") return;
          const merged = mergeDraftFillWithExplicitChoices(outcome.value.fill, input.explicit);
          if (merged) {
            input.onApply(merged);
          }
        });
    }, delayMs);
  };

  return { schedule, cancel };
}

export function createMagicComposerEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    assess: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:magic-composer:assess",
      tag: WS_METHODS.magicComposerAssess,
    }),
    importBb: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:magic-composer:import-bb",
      tag: WS_METHODS.magicComposerImportBb,
    }),
  };
}

import {
  MessageId,
  ThreadId,
  WS_METHODS,
  type EnvironmentId,
  type MagicComposerAssessInput,
  type MagicComposerAssessResult,
  type MagicComposerDraftFill,
  type MagicComposerSegment,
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
import type { StartThreadTurnInput } from "../operations/commands.ts";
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

function randomUuidV4(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Hex.encode(bytes);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export interface LaunchMagicSplitSegmentsResult {
  readonly staySegment: MagicComposerSegment | null;
  readonly failedSegments: ReadonlyArray<MagicComposerSegment>;
  readonly launchedCount: number;
  readonly remainingDraftText: string;
}

/**
 * Launches each split segment after the first as a new thread via `startTurn` with
 * `bootstrap.createThread`. If any launch fails, returns those segments and keeps both
 * the stay segment and failed segments in `remainingDraftText` so the caller does not
 * auto-send or lose user text.
 */
export async function launchMagicSplitSegments<E>(input: {
  readonly environmentId: EnvironmentId;
  readonly creationSource: "web" | "mobile";
  readonly projectId: ProjectId;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly segments: ReadonlyArray<MagicComposerSegment>;
  readonly startTurn: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: StartThreadTurnInput;
  }) => Promise<AtomCommandResult<unknown, E>>;
  readonly createdAt?: string;
}): Promise<LaunchMagicSplitSegmentsResult> {
  const [first, ...rest] = input.segments;
  if (!first) {
    return { staySegment: null, failedSegments: [], launchedCount: 0, remainingDraftText: "" };
  }

  const createdAt = input.createdAt ?? DateTime.formatIso(DateTime.nowUnsafe());
  const outcomes = await Promise.all(
    rest.map(async (segment) => {
      const outcome = await input.startTurn({
        environmentId: input.environmentId,
        input: {
          creationSource: input.creationSource,
          threadId: ThreadId.make(randomUuidV4()),
          titleSeed: segment.title,
          message: {
            messageId: MessageId.make(randomUuidV4()),
            role: "user",
            text: segment.text,
            attachments: [],
          },
          modelSelection: input.modelSelection,
          runtimeMode: input.runtimeMode,
          interactionMode: input.interactionMode,
          createdAt,
          bootstrap: {
            createThread: {
              projectId: input.projectId,
              title: segment.title,
              modelSelection: input.modelSelection,
              runtimeMode: input.runtimeMode,
              interactionMode: input.interactionMode,
              branch: null,
              worktreePath: null,
              createdAt,
            },
          },
        },
      });
      return { segment, ok: outcome._tag === "Success" };
    }),
  );

  const failedSegments: MagicComposerSegment[] = [];
  let launchedCount = 0;
  for (const item of outcomes) {
    if (item.ok) launchedCount += 1;
    else failedSegments.push(item.segment);
  }

  const remainingDraftText =
    failedSegments.length === 0
      ? first.text
      : [first, ...failedSegments].map((segment) => segment.text).join("\n\n");

  return {
    staySegment: first,
    failedSegments,
    launchedCount,
    remainingDraftText,
  };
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
    // @effect-diagnostics-next-line globalTimers:off - Pause debounce runs in web and native clients, outside an Effect runtime.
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

import {
  MessageId,
  ThreadId,
  WS_METHODS,
  type EnvironmentId,
  type MagicComposerDraftFill,
  type MagicComposerSegment,
  type ModelSelection,
  type ProjectId,
  type ProviderInteractionMode,
  type RuntimeMode,
} from "@t3tools/contracts";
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

export function createMagicComposerEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    assess: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:magic-composer:assess",
      tag: WS_METHODS.magicComposerAssess,
    }),
  };
}

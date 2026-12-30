import { EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  MAGIC_COMPOSER_MODEL_RANKING_LIMIT,
  type MagicComposerAssessInput,
  type MagicComposerAssessResult,
  type MagicComposerAssessTarget,
  type MagicComposerCreationSource,
  type MagicComposerEntryPoint,
  type MagicComposerCandidateResult,
  type MagicComposerCandidateInput,
  type MagicComposerDeliverInput,
  type MagicComposerDeliverResult,
  type MagicComposerEnvMode,
  type MagicComposerDraftFill,
  type MagicComposerModelRecommendation,
  type MagicComposerOverride,
  type MagicComposerPreparedActionRef,
  type MagicComposerPrepareNewInput,
  type MagicComposerPrepareNewResult,
  type MagicComposerRouteTask,
  type MagicComposerSettings,
  MagicComposerStepParams,
} from "@t3tools/contracts/magicComposer";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2ThreadLaunchWorkspaceStrategy } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  materializeMagicComposerTasks,
  resolveEffectiveMagicComposerForScope,
} from "@t3tools/shared/magicComposer";
import * as Hex from "effect/encoding/Hex";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  type AtomCommandResult,
} from "./runtime.ts";
import { readSelectedEffortValue, REASONING_EFFORT_OPTION_IDS } from "./threadExecution.ts";
import {
  chooseVerifiedLoadBalancedEnvironment,
  isVerifiedManualLoadBalanceCandidate,
  type VerifiedLoadBalanceCandidate,
} from "../load-balancing.ts";

export interface MagicComposerDestinationProofSet {
  readonly source: MagicComposerCandidateResult;
  readonly sourceProofReceivedAt: number;
  readonly sourceAuthorized: boolean;
  readonly candidates: ReadonlyArray<VerifiedLoadBalanceCandidate>;
  readonly expectedProjectId?: ProjectId;
  readonly expectedModelSelection?: ModelSelection;
}

export interface MagicComposerDestinationPlan {
  readonly tasks: ReadonlyArray<MagicComposerRouteTask>;
  readonly destinations: ReadonlyArray<{
    readonly taskId: string;
    readonly environmentId?: EnvironmentId;
    readonly projectId?: ProjectId;
    readonly reason: "balanced" | "manual" | "disabled" | "proof-unavailable" | "kept-together";
    readonly sourceProof?: MagicComposerCandidateResult;
    readonly sourceProofReceivedAt?: number;
    readonly targetProof?: MagicComposerCandidateResult;
    readonly targetProofReceivedAt?: number;
  }>;
}

/** Plans only independent new tasks; unresolved proofs keep the server's reviewed destination. */
export function planMagicComposerDestinations(input: {
  readonly tasks: ReadonlyArray<MagicComposerRouteTask>;
  readonly proofs: Readonly<Record<string, MagicComposerDestinationProofSet | undefined>>;
  readonly automatic: boolean;
  readonly enabled: boolean;
  readonly explicitEnvironment?: boolean;
  readonly explicitWorkspace?: boolean;
  readonly now: number;
}): MagicComposerDestinationPlan {
  const hasRelations = input.tasks.some((task) => task.relation !== undefined);
  const destinations: MagicComposerDestinationPlan["destinations"][number][] = [];
  const tasks = input.tasks.map((task) => {
    if (task.destination._tag !== "new") return task;
    if (hasRelations && task.relation !== "independent") {
      destinations.push({
        taskId: task.id,
        ...(task.environmentId ? { environmentId: task.environmentId } : {}),
        reason: "kept-together",
      });
      return task;
    }
    if (!input.enabled) {
      destinations.push({
        taskId: task.id,
        ...(task.environmentId ? { environmentId: task.environmentId } : {}),
        reason: "disabled",
      });
      return task;
    }
    if (!input.automatic || input.explicitEnvironment || input.explicitWorkspace) {
      const expectedSourceProjectId = task.destination.projectId;
      const proof = input.proofs[task.id];
      const wantedModel = task.modelSelection ?? proof?.expectedModelSelection;
      const manualEnvironmentId = task.environmentId;
      const target =
        proof && manualEnvironmentId !== undefined
          ? proof.candidates.find((candidate) =>
              isVerifiedManualLoadBalanceCandidate({
                source: proof.source,
                sourceProofReceivedAt: proof.sourceProofReceivedAt,
                sourceAuthorized: proof.sourceAuthorized,
                candidate,
                environmentId: manualEnvironmentId,
                expectedProjectId: proof.expectedProjectId ?? expectedSourceProjectId,
                ...(wantedModel === undefined ? {} : { expectedModelSelection: wantedModel }),
                now: input.now,
              }),
            )
          : undefined;
      destinations.push({
        taskId: task.id,
        ...(task.environmentId ? { environmentId: task.environmentId } : {}),
        ...(target ? { projectId: target.proof.projectId } : {}),
        reason: "manual",
        ...(proof && target
          ? {
              sourceProof: proof.source,
              sourceProofReceivedAt: proof.sourceProofReceivedAt,
              targetProof: target.proof,
              targetProofReceivedAt: target.proofReceivedAt,
            }
          : {}),
      });
      return target
        ? { ...task, destination: { ...task.destination, projectId: target.proof.projectId } }
        : task;
    }
    const proof = input.proofs[task.id];
    if (!proof) {
      destinations.push({
        taskId: task.id,
        ...(task.environmentId ? { environmentId: task.environmentId } : {}),
        reason: "proof-unavailable",
      });
      return task;
    }
    if (
      (proof.expectedProjectId !== undefined &&
        proof.expectedProjectId !== proof.source.projectId) ||
      proof.source.projectId !== task.destination.projectId
    ) {
      destinations.push({
        taskId: task.id,
        ...(task.environmentId ? { environmentId: task.environmentId } : {}),
        reason: "proof-unavailable",
      });
      return task;
    }
    const wantedModel = task.modelSelection ?? proof.expectedModelSelection;
    if (
      wantedModel !== undefined &&
      !sameModelSelection(proof.source.modelSelection, wantedModel)
    ) {
      destinations.push({
        taskId: task.id,
        ...(task.environmentId ? { environmentId: task.environmentId } : {}),
        reason: "proof-unavailable",
      });
      return task;
    }
    const environmentId = chooseVerifiedLoadBalancedEnvironment(
      {
        automatic: input.automatic,
        enabled: input.enabled,
        sourceAuthorized: proof.sourceAuthorized,
        source: proof.source,
        sourceProofReceivedAt: proof.sourceProofReceivedAt,
        candidates: proof.candidates,
      },
      input.now,
    );
    if (!environmentId) {
      destinations.push({
        taskId: task.id,
        ...(task.environmentId ? { environmentId: task.environmentId } : {}),
        reason: "proof-unavailable",
      });
      return task;
    }
    const target = proof.candidates.find(
      (candidate) => candidate.proof.environmentId === environmentId,
    );
    if (!target) {
      destinations.push({
        taskId: task.id,
        ...(task.environmentId ? { environmentId: task.environmentId } : {}),
        reason: "proof-unavailable",
      });
      return task;
    }
    destinations.push({
      taskId: task.id,
      environmentId: EnvironmentId.make(environmentId),
      projectId: target.proof.projectId,
      reason: "balanced",
      sourceProof: proof.source,
      sourceProofReceivedAt: proof.sourceProofReceivedAt,
      targetProof: target.proof,
      targetProofReceivedAt: target.proofReceivedAt,
    });
    return {
      ...task,
      environmentId: EnvironmentId.make(environmentId),
      destination: { ...task.destination, projectId: target.proof.projectId },
    };
  });
  return { tasks, destinations };
}

export function mergeDraftFillWithExplicitChoices(
  fill: MagicComposerDraftFill | undefined,
  explicit: {
    readonly project?: boolean;
    readonly envMode?: boolean;
    readonly model?: boolean;
    readonly effort?: boolean;
    readonly effortValue?: string;
  },
): MagicComposerDraftFill | null {
  if (!fill) return null;
  const projectId = !explicit.project ? fill.projectId : undefined;
  const envMode = !explicit.envMode ? fill.envMode : undefined;
  const modelSelectionFromFill = fill.modelSelection;
  const modelOptionsFromFill = modelSelectionFromFill?.options;
  const modelEffortOptionId = modelOptionsFromFill?.find((option) =>
    REASONING_EFFORT_OPTION_IDS.includes(option.id),
  )?.id;
  const pinnedEffortValue = explicit.effortValue;
  const modelSelection = explicit.model
    ? undefined
    : !explicit.effort
      ? modelSelectionFromFill
      : pinnedEffortValue !== undefined &&
          modelSelectionFromFill !== undefined &&
          modelOptionsFromFill !== undefined &&
          modelEffortOptionId !== undefined
        ? {
            ...modelSelectionFromFill,
            options: modelOptionsFromFill.map((option) =>
              option.id === modelEffortOptionId ? { ...option, value: pinnedEffortValue } : option,
            ),
          }
        : undefined;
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

export type { MagicComposerModelRecommendation };

/**
 * Models Magic Composer recommends for the assessed prompt, best first. Servers without
 * `modelRanking` yield the one model the plan or draft fill picked.
 */
export function magicModelRecommendations(
  result:
    | Pick<MagicComposerAssessResult, "tasks" | "fill" | "confidence" | "modelRanking">
    | null
    | undefined,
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

/**
 * The settings with the Magic Composer rules that hold for one chat, or for a draft in one project.
 * The same object comes back where neither has rules of its own.
 */
export function magicComposerSettingsFor<
  Settings extends Parameters<typeof resolveEffectiveMagicComposerForScope>[0],
>(
  config:
    | {
        readonly settings: Settings;
        readonly managedPolicy?: { readonly lockedSettings: ReadonlyArray<string> } | undefined;
      }
    | null
    | undefined,
  scope: {
    readonly projectId?: ProjectId | null | undefined;
    readonly threadOverride?: MagicComposerOverride | null | undefined;
  },
): Settings | undefined {
  if (!config) return undefined;
  const { settings, managedPolicy } = config;
  const {
    hasProjectOverride,
    hasThreadOverride,
    settings: magicComposer,
  } = resolveEffectiveMagicComposerForScope(settings, {
    ...scope,
    lockedPaths: managedPolicy?.lockedSettings,
  });
  return hasProjectOverride || hasThreadOverride ? { ...settings, magicComposer } : settings;
}

/** Changes whenever settings that shape routing or enforcement change, for assess-cache keys. */
export function magicRotationCacheKey(
  settings: { readonly magicComposer?: MagicComposerSettings | undefined } | null | undefined,
): string {
  const mc = settings?.magicComposer;
  if (!mc) return "";
  return JSON.stringify([
    mc.enabled,
    mc.newThreadEnabled,
    mc.autoConfidence,
    mc.pipeline ?? null,
    mc.flow ?? null,
    mc.questions ?? null,
    mc.agentModelSelection ?? null,
    mc.requireConfirmation ?? null,
    mc.undoMs ?? null,
    mc.undoAction ?? null,
    mc.useMemory ?? null,
    mc.recordTasks ?? null,
    mc.openDestination ?? null,
    mc.allowedDestinations ?? null,
    mc.onNoDecision ?? null,
    mc.onDependency ?? null,
    mc.modelRotation.map((entry) => [
      entry.instanceId,
      entry.model,
      entry.note,
      entry.effort,
      entry.tier ?? null,
    ]),
    mc.allowedEfforts,
    mc.instructions,
    mc.projectInstructions,
    mc.modelInstructions,
    mc.systemProjectIds,
  ]);
}

const readModels = Schema.decodeUnknownOption(MagicComposerStepParams.models);

/** The user's "when to use this model" note from the Magic Composer rotation, if any. */
export function magicRotationNote(
  settings: { readonly magicComposer?: MagicComposerSettings | undefined } | null | undefined,
  instanceId: string,
  model: string,
): string | null {
  const mc = settings?.magicComposer;
  // A drawn way has models of its own, on as many cards as its owner likes.
  const rotation =
    mc?.flow === undefined
      ? mc?.modelRotation
      : mc.flow.nodes.flatMap(({ type, params }) =>
          type === "models" ? (Option.getOrUndefined(readModels(params))?.list ?? []) : [],
        );
  const note = rotation
    ?.find((entry) => entry.instanceId === instanceId && entry.model === model)
    ?.note.trim();
  return note ? note : null;
}

const REASONS: Readonly<Record<string, string>> = {
  straight: msg("The way you drew sends this message right where you wrote it."),
  kept: msg("The way you drew keeps this message in the composer."),
  dead_end: msg("The way you drew ends before anything sends this message."),
  not_configured: msg("The step that decides has no key or model yet."),
  timeout_or_error: msg("The step that decides did not answer."),
  invalid_answer: msg("The step that decides gave an answer that cannot be used."),
  no_viable_destination: msg("Your rules leave no place for this message."),
  rule_violation: msg("Your rules do not allow the place that was chosen."),
  not_rewritten: msg("No model could write this message anew, so these are still your own words."),
};
/** What a server's reason for a decision means, or the reason itself when it is not a known one. */
export const magicComposerReason = (reason: string, resolve: M = mSource): string => {
  const told = Object.hasOwn(REASONS, reason) ? REASONS[reason] : undefined;
  return told === undefined ? reason : resolve(told);
};

/** What a review says about a message that a step wrote anew, or should have. */
export const magicRewriteNote = (
  assessment: Pick<MagicComposerAssessResult, "text" | "reason"> | undefined,
  resolve: M = mSource,
): { readonly label: string; readonly text?: string } | undefined =>
  assessment?.text !== undefined
    ? {
        label: resolve(msg("Written anew. Your own words stay in the composer until it is sent.")),
        text: assessment.text,
      }
    : assessment?.reason === "not_rewritten"
      ? { label: magicComposerReason(assessment.reason, resolve) }
      : undefined;

function randomUuidV4(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Hex.encode(bytes);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** How long an automatic route waits for Undo before it runs. */
export const MAGIC_ROUTE_UNDO_MS = 6_000;

export type MagicComposerDisposition = NonNullable<MagicComposerAssessResult["disposition"]>;

type MagicComposerDirectiveSource = Pick<
  MagicComposerAssessResult,
  "rulesRevision" | "disposition" | "undoMs" | "undoAction" | "allowSendHere" | "openDestination"
>;

export function magicComposerServerDirectives(
  result: MagicComposerDirectiveSource | null | undefined,
): {
  readonly rulesRevision?: string;
  readonly disposition?: MagicComposerDisposition;
  readonly undoMs?: number;
  readonly undoAction?: MagicComposerAssessResult["undoAction"];
  readonly allowSendHere?: boolean;
  readonly openDestination?: boolean;
} {
  if (!result) return {};
  const undoMs =
    result.undoMs !== undefined && Number.isFinite(result.undoMs) && result.undoMs >= 0
      ? result.undoMs
      : undefined;
  const rulesRevision =
    result.rulesRevision !== undefined && result.rulesRevision.length > 0
      ? result.rulesRevision
      : undefined;
  return {
    ...(rulesRevision !== undefined ? { rulesRevision } : {}),
    ...(result.disposition !== undefined ? { disposition: result.disposition } : {}),
    ...(undoMs !== undefined ? { undoMs } : {}),
    ...(result.undoAction !== undefined ? { undoAction: result.undoAction } : {}),
    ...(result.allowSendHere !== undefined ? { allowSendHere: result.allowSendHere } : {}),
    ...(result.openDestination !== undefined ? { openDestination: result.openDestination } : {}),
  };
}

export function magicComposerTaskDependsOn(
  task: Pick<MagicComposerRouteTask, "dependsOn">,
): readonly string[] {
  return task.dependsOn ?? [];
}

export function magicComposerFastBypass(text: string): "command" | "short" | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return "short";
  if (trimmed.startsWith("/") || trimmed.startsWith("!")) return "command";
  return null;
}

export type MagicComposerFinalSendState =
  | { readonly _tag: "idle" }
  | { readonly _tag: "assessing"; readonly draftKey: string; readonly revision: number }
  | { readonly _tag: "retry"; readonly draftKey: string; readonly revision: number }
  | { readonly _tag: "review"; readonly draftKey: string; readonly revision: number };

export type MagicComposerFinalSendOutcome =
  | {
      readonly _tag: "bypass";
      readonly text: string;
      readonly reason:
        | "invalid-context"
        | "unsupported-target"
        | "guest"
        | "attachments"
        | "disabled"
        | "permission"
        | "command"
        | "short";
    }
  | {
      readonly _tag: "send-here";
      readonly text: string;
      readonly reason: "engine-send" | "cancelled";
      readonly assessment?: MagicComposerAssessResult;
    }
  | {
      readonly _tag: "review";
      readonly draftKey: string;
      readonly revision: number;
      readonly actionId: string;
      readonly environmentId: EnvironmentId;
      readonly text: string;
      readonly tasks: ReadonlyArray<MagicComposerRouteTask>;
      /** Unmodified server plan; delivery binds these task IDs to its prepared reference. */
      readonly rawTasks: ReadonlyArray<MagicComposerRouteTask>;
      readonly destinationPlan?: MagicComposerDestinationPlan;
      readonly launchContext: {
        readonly projectId?: ProjectId;
        readonly modelSelection?: ModelSelection;
        readonly runtimeMode?: RuntimeMode;
        readonly interactionMode?: ProviderInteractionMode;
        readonly workspaceStrategy?: OrchestrationV2ThreadLaunchWorkspaceStrategy;
        readonly creationSource?: MagicComposerCreationSource;
        readonly entryPoint?: MagicComposerEntryPoint;
        readonly explicitProject?: boolean;
        readonly explicitModel?: boolean;
        readonly explicitEffort?: boolean;
        readonly explicitEnvironment?: boolean;
        readonly explicitWorkspace?: boolean;
      };
      readonly assessment?: MagicComposerAssessResult;
      readonly needsConfirmation: boolean;
      readonly autoApply: boolean;
      readonly undoMs: number;
      readonly disposition?: MagicComposerDisposition;
      readonly undoAction?: MagicComposerAssessResult["undoAction"];
      readonly allowSendHere?: boolean;
      readonly rulesRevision?: string;
      readonly openDestination?: boolean;
    }
  | {
      readonly _tag: "retry";
      readonly text: string;
      readonly reason: "assess-failed" | "incompatible-server" | "hold";
      readonly allowSendHere?: boolean;
      readonly assessment?: MagicComposerAssessResult;
    }
  | { readonly _tag: "ignored" }
  | { readonly _tag: "stale" };

/** What the tasks of a review are parts of. `text` of the review itself is what the person wrote. */
export const magicComposerSentText = (
  review: Pick<
    Extract<MagicComposerFinalSendOutcome, { readonly _tag: "review" }>,
    "text" | "assessment"
  >,
) => review.assessment?.text ?? review.text;

export interface MagicComposerFinalSendInput<E = unknown> {
  readonly draftKey: string;
  readonly revision: number;
  readonly text: string;
  readonly environmentId: EnvironmentId;
  readonly target: MagicComposerAssessTarget;
  readonly settingsKey: string;
  /** The effective existing/new-thread setting toggle. `wandOverride` opts in once. */
  readonly enabled: boolean;
  readonly wandOverride?: boolean;
  readonly canAssess: boolean;
  readonly source: "user" | "agent";
  readonly hasAttachments?: boolean;
  readonly requestKind?: NonNullable<MagicComposerAssessInput["intent"]>["requestKind"];
  readonly entryPoint?: MagicComposerEntryPoint;
  readonly guest?: boolean;
  readonly unsupportedTarget?: boolean;
  readonly projectId?: ProjectId;
  readonly envMode?: MagicComposerEnvMode;
  readonly modelSelection?: ModelSelection;
  /** The model that the composer shows, where nobody chose one. Default: `modelSelection`. */
  readonly composerModel?: ModelSelection;
  readonly effort?: string;
  readonly explicitProject?: boolean;
  readonly explicitModel?: boolean;
  readonly explicitEffort?: boolean;
  readonly explicitEnvironment?: boolean;
  readonly explicitWorkspace?: boolean;
  readonly runtimeMode?: RuntimeMode;
  readonly interactionMode?: ProviderInteractionMode;
  readonly workspaceStrategy?: OrchestrationV2ThreadLaunchWorkspaceStrategy;
  readonly creationSource?: MagicComposerCreationSource;
  readonly automaticEnvironmentSelection?: boolean;
  readonly destinationProofs?: Readonly<
    Record<string, MagicComposerDestinationProofSet | undefined>
  >;
  readonly selectionNow?: number;
  readonly selectionKey?: string;
  /** Runs after the final assessment and before review; receives no task text. */
  readonly planDestinations?: (
    tasks: ReadonlyArray<
      Pick<MagicComposerRouteTask, "id" | "destination" | "modelSelection" | "relation">
    >,
    context: {
      readonly signal: AbortSignal;
      readonly environmentId: EnvironmentId;
      readonly enabled: boolean;
      readonly explicitProject: boolean;
      readonly explicitModel: boolean;
      readonly explicitEffort: boolean;
      readonly explicitEnvironment: boolean;
      readonly explicitWorkspace: boolean;
    },
  ) => Promise<MagicComposerDestinationPlan["destinations"]>;
  readonly assess: (
    request: { readonly environmentId: EnvironmentId; readonly input: MagicComposerAssessInput },
    options?: { readonly signal?: AbortSignal },
  ) => Promise<AtomCommandResult<MagicComposerAssessResult, E>>;
}

export interface MagicComposerFinalSendController {
  readonly submit: <E>(
    input: MagicComposerFinalSendInput<E>,
  ) => Promise<MagicComposerFinalSendOutcome>;
  /** Sync this without assessing when draft, target, eligibility, or settings change. */
  readonly sync: (input: MagicComposerFinalSendInput<unknown>) => void;
  /** Call on draft edits or thread, target, environment, or settings changes. */
  readonly invalidate: () => void;
  readonly cancelAndSendHere: () => MagicComposerFinalSendOutcome;
  readonly getState: () => MagicComposerFinalSendState;
}

/** Stable identity for syncing a composer context across UI surfaces. */
export function magicComposerFinalSendContextKey(input: MagicComposerFinalSendInput<unknown>) {
  return JSON.stringify([
    input.draftKey,
    input.revision,
    input.text,
    input.environmentId,
    input.target,
    input.settingsKey,
    input.enabled,
    input.wandOverride,
    input.canAssess,
    input.hasAttachments,
    input.requestKind,
    input.entryPoint,
    input.guest,
    input.unsupportedTarget,
    input.source,
    input.projectId,
    input.envMode,
    input.modelSelection,
    input.effort,
    input.explicitProject,
    input.explicitModel,
    input.explicitEffort,
    input.explicitEnvironment,
    input.explicitWorkspace,
    input.runtimeMode,
    input.interactionMode,
    input.workspaceStrategy,
    input.creationSource,
    input.automaticEnvironmentSelection,
    input.selectionKey,
  ]);
}

export interface MagicComposerPreparedDeliveryGroup {
  readonly reference: MagicComposerPreparedActionRef;
  readonly taskIds: ReadonlyArray<string>;
}

export interface MagicComposerDeliveryReceipt {
  readonly taskId: string;
  readonly status: "accepted" | "not-sent" | "unresolved";
  readonly reason?: string;
  readonly delivery?: MagicComposerDeliverResult["tasks"][number];
}

export interface MagicComposerDeliveryInput {
  readonly review: Extract<MagicComposerFinalSendOutcome, { readonly _tag: "review" }>;
  readonly groups?: ReadonlyArray<MagicComposerPreparedDeliveryGroup>;
  readonly retryMode?: boolean;
  readonly confirmed?: boolean;
  readonly previousOutcome?: MagicComposerDeliveryOutcome;
  readonly isCurrent: () => boolean;
  readonly candidate?: (
    environmentId: EnvironmentId,
    input: MagicComposerCandidateInput,
  ) => Promise<MagicComposerCandidateResult>;
  readonly prepareNew?: (
    environmentId: EnvironmentId,
    input: MagicComposerPrepareNewInput,
  ) => Promise<MagicComposerPrepareNewResult>;
  readonly deliver: (
    environmentId: EnvironmentId,
    input: MagicComposerDeliverInput,
  ) => Promise<MagicComposerDeliverResult>;
}

export interface MagicComposerDeliveryOutcome {
  readonly review: Extract<MagicComposerFinalSendOutcome, { readonly _tag: "review" }>;
  readonly receipts: ReadonlyArray<MagicComposerDeliveryReceipt>;
  readonly unsentText: ReadonlyArray<string>;
  readonly unresolvedText: ReadonlyArray<string>;
  readonly preparedGroups: ReadonlyArray<MagicComposerPreparedDeliveryGroup>;
  readonly preflightRefusal?: { readonly reason?: string };
}

/** Validates every approved group before dispatching any one of them. */
export function createMagicComposerDeliveryController() {
  let active = false;
  const deliver = async (
    input: MagicComposerDeliveryInput,
  ): Promise<MagicComposerDeliveryOutcome> => {
    const tasks = input.review.tasks;
    const previous =
      input.previousOutcome?.review === input.review ? input.previousOutcome : undefined;
    const previousReceipts = new Map(
      previous?.receipts.map((receipt) => [receipt.taskId, receipt]),
    );
    const canMarkPreflightRefusal = !active && !input.retryMode && previous === undefined;
    const rejected = (
      reason?: string,
      preparedGroups = previous?.preparedGroups ?? [],
      taskReasons: ReadonlyMap<string, string> = new Map(),
    ) =>
      makeDeliveryOutcome(
        input.review,
        tasks.map(({ id }) => {
          const previousReceipt = previousReceipts.get(id);
          if (previousReceipt) return previousReceipt;
          const taskReason = taskReasons.get(id) ?? reason;
          return {
            taskId: id,
            status: "not-sent" as const,
            ...(taskReason ? { reason: taskReason } : {}),
          };
        }),
        preparedGroups,
        canMarkPreflightRefusal ? (reason === undefined ? {} : { reason }) : undefined,
      );
    const ids = input.groups?.flatMap((group) => group.taskIds) ?? [];
    const prepared = input.review.assessment?.prepared;
    if (
      active ||
      !prepared ||
      prepared.actionId !== input.review.actionId ||
      prepared.revision !== input.review.revision ||
      new Set(tasks.map((task) => task.id)).size !== tasks.length ||
      (!input.retryMode &&
        input.groups !== undefined &&
        (ids.length !== tasks.length ||
          new Set(ids).size !== ids.length ||
          tasks.some((task) => !ids.includes(task.id)))) ||
      (!input.retryMode &&
        input.groups?.some(
          ({ reference }) =>
            reference.environmentId !== input.review.environmentId &&
            !input.review.rawTasks.some(
              (task) =>
                task.environmentId === reference.environmentId ||
                input.review.destinationPlan?.destinations.some(
                  (destination) =>
                    destination.taskId === task.id &&
                    destination.environmentId === reference.environmentId,
                ),
            ),
        ))
    ) {
      return rejected();
    }
    active = true;
    const results = new Map(previousReceipts);
    let groups = input.groups;
    try {
      if (!input.isCurrent()) return rejected();
      if (!groups) {
        let materializedText: ReadonlyMap<string, string> | undefined;
        const sourceReference = input.review.assessment.prepared;
        const sourceTaskIds: string[] = [];
        const newGroups: MagicComposerPreparedDeliveryGroup[] = [];
        for (const task of tasks) {
          if (task.destination._tag !== "new") {
            sourceTaskIds.push(task.id);
            continue;
          }
          const projectId = task.destination.projectId;
          const modelSelection = task.modelSelection ?? input.review.launchContext.modelSelection;
          const launch = input.review.launchContext;
          const decision = input.review.destinationPlan?.destinations.find(
            ({ taskId }) => taskId === task.id,
          );
          const environmentId = decision?.environmentId ?? task.environmentId;
          const prepareRemote =
            decision?.reason === "balanced" ||
            (decision?.reason === "manual" &&
              environmentId !== undefined &&
              environmentId !== sourceReference.environmentId);
          if (!prepareRemote || environmentId === sourceReference.environmentId) {
            sourceTaskIds.push(task.id);
            continue;
          }
          if (
            !input.candidate ||
            !input.prepareNew ||
            !environmentId ||
            !decision ||
            !decision.sourceProof ||
            !decision.targetProof ||
            decision.targetProof.projectId !== projectId ||
            !modelSelection ||
            !launch.runtimeMode ||
            !launch.interactionMode ||
            !launch.workspaceStrategy ||
            !launch.creationSource
          )
            return rejected();
          if (!materializedText) {
            const materialized = materializeMagicComposerTasks(
              magicComposerSentText(input.review),
              input.review.rawTasks,
            );
            if (!materialized) return rejected();
            materializedText = new Map(materialized.map(({ task, text }) => [task.id, text]));
          }
          const sourceProof = await input.candidate(sourceReference.environmentId, {
            projectId: decision.sourceProof.projectId,
            modelSelection,
            ...(launch.explicitEffort === true ? { explicitEffort: true } : {}),
          });
          if (
            !input.isCurrent() ||
            sourceProof.environmentId !== sourceReference.environmentId ||
            sourceProof.projectId !== decision.sourceProof.projectId ||
            !sameRepositoryProof(sourceProof, decision.sourceProof)
          )
            return rejected();
          const targetProof =
            environmentId === sourceReference.environmentId
              ? sourceProof
              : await input.candidate(environmentId, {
                  projectId: decision.targetProof.projectId,
                  modelSelection,
                  ...(launch.explicitEffort === true ? { explicitEffort: true } : {}),
                });
          if (
            !input.isCurrent() ||
            targetProof.environmentId !== environmentId ||
            !targetProof.available ||
            targetProof.reason !== undefined ||
            targetProof.quotaState !== "available" ||
            targetProof.projectId !== decision.targetProof.projectId ||
            !sameRepositoryProof(sourceProof, targetProof) ||
            !sameRepositoryProof(targetProof, decision.targetProof)
          )
            return rejected();
          const prepared = await input.prepareNew(environmentId, {
            candidateId: targetProof.candidateId,
            sourceActionId: input.review.actionId,
            sourceRevision: input.review.revision,
            sourceEnvironmentId: sourceReference.environmentId,
            taskId: task.id,
            text: materializedText.get(task.id)!,
            projectId,
            modelSelection,
            ...(launch.explicitEffort === true ? { explicitEffort: true } : {}),
            runtimeMode: launch.runtimeMode,
            interactionMode: launch.interactionMode,
            workspaceStrategy: launch.workspaceStrategy,
            creationSource: launch.creationSource,
            ...(launch.entryPoint ? { entryPoint: launch.entryPoint } : {}),
          });
          if (
            !input.isCurrent() ||
            prepared.sourceActionId !== input.review.actionId ||
            prepared.sourceRevision !== input.review.revision ||
            prepared.sourceEnvironmentId !== sourceReference.environmentId ||
            prepared.taskId !== task.id ||
            prepared.projectId !== projectId ||
            prepared.prepared.environmentId !== environmentId ||
            prepared.repositoryKeyHash !== targetProof.repositoryKeyHash ||
            prepared.branch !== targetProof.branch ||
            prepared.head !== targetProof.head
          )
            return rejected();
          newGroups.push({ reference: prepared.prepared, taskIds: [task.id] });
        }
        groups = [
          ...(sourceTaskIds.length ? [{ reference: sourceReference, taskIds: sourceTaskIds }] : []),
          ...newGroups,
        ];
      }
      const finalIds = groups.flatMap((group) => group.taskIds);
      if (
        new Set(finalIds).size !== finalIds.length ||
        finalIds.some((id) => !tasks.some((task) => task.id === id)) ||
        (!input.retryMode &&
          (finalIds.length !== tasks.length || tasks.some((task) => !finalIds.includes(task.id))))
      )
        return rejected();
      const pending = groups.filter((group) => group.taskIds.length > 0);
      const taskById = new Map(tasks.map((task) => [task.id, task]));
      if (!routeDependenciesAreOrdered(pending, taskById)) return rejected();
      const confirmed = input.confirmed === true ? { confirmed: true as const } : {};
      const receiptStatus = (id: string) =>
        results.get(id)?.status ?? previousReceipts.get(id)?.status;
      for (const group of input.retryMode ? [] : pending) {
        const checked = await input.deliver(group.reference.environmentId, {
          operation: "validate",
          reference: group.reference,
          taskIds: [...group.taskIds],
          ...confirmed,
        });
        const failedTask = checked.tasks.find(
          (task) => group.taskIds.includes(task.taskId) && task.reason !== undefined,
        );
        const validationFailed =
          checked.operation !== "validate" ||
          checked.status !== "valid" ||
          !samePreparedReference(checked.reference, group.reference) ||
          checked.tasks.length !== group.taskIds.length ||
          group.taskIds.some(
            (id) => !checked.tasks.some((task) => task.taskId === id && task.status === "not-sent"),
          ) ||
          !input.isCurrent();
        if (validationFailed)
          return rejected(
            checked.reason ?? failedTask?.reason,
            groups,
            new Map(
              checked.tasks.flatMap((task) =>
                task.reason ? [[task.taskId, task.reason] as const] : [],
              ),
            ),
          );
      }
      for (const group of pending) {
        if (!input.isCurrent()) break;
        if (
          !input.retryMode &&
          group.taskIds.some((id) => previousReceipts.get(id)?.status === "unresolved")
        )
          continue;
        const ids = [...group.taskIds];
        for (const id of ids) {
          if (previousReceipts.get(id)?.status !== "accepted") {
            results.set(id, { taskId: id, status: "unresolved" });
          }
        }
        try {
          const committed = await input.deliver(group.reference.environmentId, {
            operation: "commit",
            reference: group.reference,
            taskIds: ids,
            ...confirmed,
          });
          if (
            committed.operation !== "commit" ||
            !samePreparedReference(committed.reference, group.reference)
          ) {
            for (const id of ids) {
              if (receiptStatus(id) !== "accepted")
                results.set(id, { taskId: id, status: "unresolved" });
            }
          } else {
            for (const item of committed.tasks) {
              if (!ids.includes(item.taskId)) continue;
              if (previousReceipts.get(item.taskId)?.status === "accepted") continue;
              results.set(item.taskId, {
                taskId: item.taskId,
                status:
                  item.status === "accepted"
                    ? "accepted"
                    : item.status === "uncertain"
                      ? "unresolved"
                      : "not-sent",
                ...(item.reason ? { reason: item.reason } : {}),
                delivery: item,
              });
            }
          }
        } catch {
          try {
            const status = await input.deliver(group.reference.environmentId, {
              operation: "status",
              reference: group.reference,
              taskIds: ids,
            });
            if (
              status.operation !== "status" ||
              !samePreparedReference(status.reference, group.reference)
            )
              throw new Error("Delivery status reference changed");
            for (const item of status.tasks) {
              if (!ids.includes(item.taskId)) continue;
              if (previousReceipts.get(item.taskId)?.status === "accepted") continue;
              results.set(item.taskId, {
                taskId: item.taskId,
                status:
                  item.status === "accepted"
                    ? "accepted"
                    : item.status === "not-sent" || item.status === "refused"
                      ? "not-sent"
                      : "unresolved",
                ...(item.reason ? { reason: item.reason } : {}),
                delivery: item,
              });
            }
            for (const id of ids) {
              if (!results.has(id)) results.set(id, { taskId: id, status: "unresolved" });
            }
          } catch {
            for (const id of ids) {
              if (receiptStatus(id) !== "accepted")
                results.set(id, { taskId: id, status: "unresolved" });
            }
          }
        }
      }
      const receipts = tasks.map(
        ({ id }) => results.get(id) ?? { taskId: id, status: "not-sent" as const },
      );
      return makeDeliveryOutcome(input.review, receipts, groups);
    } finally {
      active = false;
    }
  };
  const retry = async (
    input: MagicComposerDeliveryInput,
    previous: MagicComposerDeliveryOutcome,
  ): Promise<MagicComposerDeliveryOutcome> => {
    if (
      active ||
      !input.isCurrent() ||
      previous.review !== input.review ||
      previous.preflightRefusal !== undefined ||
      (input.groups !== undefined && !sameDeliveryGroups(input.groups, previous.preparedGroups)) ||
      !groupsCoverTasks(previous.preparedGroups, input.review.tasks)
    )
      return previous;
    const statuses = new Map(previous.receipts.map(({ taskId, status }) => [taskId, status]));
    const groups = previous.preparedGroups.filter((group) => {
      const groupStatuses = group.taskIds.map((id) => statuses.get(id));
      return groupStatuses.includes("not-sent") && !groupStatuses.includes("unresolved");
    });
    if (groups.length === 0) return previous;
    const retried = await deliver({ ...input, groups, retryMode: true, previousOutcome: previous });
    const retriedIds = new Set(groups.flatMap(({ taskIds }) => taskIds));
    const byId = new Map(retried.receipts.map((receipt) => [receipt.taskId, receipt]));
    const receipts = previous.receipts.map((receipt) =>
      retriedIds.has(receipt.taskId) ? (byId.get(receipt.taskId) ?? receipt) : receipt,
    );
    return makeDeliveryOutcome(input.review, receipts, previous.preparedGroups);
  };
  const status = async (
    input: MagicComposerDeliveryInput,
    previous: MagicComposerDeliveryOutcome,
  ): Promise<MagicComposerDeliveryOutcome> => {
    if (
      active ||
      !input.isCurrent() ||
      previous.review !== input.review ||
      !groupsCoverTasks(previous.preparedGroups, input.review.tasks)
    )
      return previous;
    const known = new Map(previous.receipts.map(({ taskId, status }) => [taskId, status]));
    const groups = previous.preparedGroups.filter(({ taskIds }) =>
      taskIds.some((id) => known.get(id) === "unresolved"),
    );
    if (!groups.length) return previous;
    active = true;
    try {
      const next = new Map(previous.receipts.map((receipt) => [receipt.taskId, receipt]));
      for (const group of groups) {
        if (!input.isCurrent()) break;
        try {
          const result = await input.deliver(group.reference.environmentId, {
            operation: "status",
            reference: group.reference,
            taskIds: [...group.taskIds],
          });
          if (
            result.operation !== "status" ||
            !samePreparedReference(result.reference, group.reference)
          )
            continue;
          for (const item of result.tasks) {
            if (!group.taskIds.includes(item.taskId)) continue;
            if (known.get(item.taskId) !== "unresolved") continue;
            next.set(item.taskId, {
              taskId: item.taskId,
              status:
                item.status === "accepted"
                  ? "accepted"
                  : item.status === "not-sent" || item.status === "refused"
                    ? "not-sent"
                    : "unresolved",
              ...(item.reason ? { reason: item.reason } : {}),
              delivery: item,
            });
          }
        } catch {
          // Keep unresolved receipts until an explicit later status request succeeds.
        }
      }
      return makeDeliveryOutcome(
        input.review,
        input.review.tasks.flatMap(({ id }) => {
          const receipt = next.get(id);
          return receipt ? [receipt] : [];
        }),
        previous.preparedGroups,
      );
    } finally {
      active = false;
    }
  };
  return { deliver, retry, status };
}

function sameDeliveryGroups(
  left: ReadonlyArray<MagicComposerPreparedDeliveryGroup>,
  right: ReadonlyArray<MagicComposerPreparedDeliveryGroup>,
): boolean {
  return (
    left.length === right.length &&
    left.every((group, index) => {
      const other = right[index];
      return (
        other !== undefined &&
        samePreparedReference(group.reference, other.reference) &&
        group.taskIds.length === other.taskIds.length &&
        group.taskIds.every((id, taskIndex) => id === other.taskIds[taskIndex])
      );
    })
  );
}

function routeDependenciesAreOrdered(
  groups: ReadonlyArray<{ readonly taskIds: ReadonlyArray<string> }>,
  taskById: ReadonlyMap<string, Pick<MagicComposerRouteTask, "dependsOn">>,
): boolean {
  const earlier = new Set<string>();
  for (const group of groups) {
    const seen = new Set<string>();
    for (const id of group.taskIds) {
      const task = taskById.get(id);
      if (!task) return false;
      const unique = new Set<string>();
      for (const dependencyId of magicComposerTaskDependsOn(task)) {
        if (
          unique.has(dependencyId) ||
          dependencyId === id ||
          !taskById.has(dependencyId) ||
          (!seen.has(dependencyId) && !earlier.has(dependencyId))
        ) {
          return false;
        }
        unique.add(dependencyId);
      }
      seen.add(id);
    }
    for (const id of group.taskIds) earlier.add(id);
  }
  return true;
}

function groupsCoverTasks(
  groups: ReadonlyArray<MagicComposerPreparedDeliveryGroup>,
  tasks: ReadonlyArray<MagicComposerRouteTask>,
): boolean {
  const ids = groups.flatMap(({ taskIds }) => taskIds);
  return (
    ids.length === tasks.length &&
    new Set(ids).size === ids.length &&
    tasks.every(({ id }) => ids.includes(id))
  );
}

function makeDeliveryOutcome(
  review: MagicComposerDeliveryInput["review"],
  receipts: ReadonlyArray<MagicComposerDeliveryReceipt>,
  preparedGroups: ReadonlyArray<MagicComposerPreparedDeliveryGroup>,
  preflightRefusal?: { readonly reason?: string },
): MagicComposerDeliveryOutcome {
  const ordered = review.tasks.flatMap(({ id }) => {
    const receipt = receipts.find((candidate) => candidate.taskId === id);
    return receipt ? [receipt] : [];
  });
  const failed = ordered.filter(({ status }) => status === "not-sent");
  const unresolved = ordered.filter(({ status }) => status === "unresolved");
  const failedText = (subset: ReadonlyArray<MagicComposerDeliveryReceipt>) => {
    if (subset.length === 0) return [];
    if (
      subset.length === review.tasks.length &&
      review.tasks.length === review.rawTasks.length &&
      review.tasks.every((task, index) => task.id === review.rawTasks[index]?.id)
    )
      return [magicComposerSentText(review)];
    const materialized = materializeMagicComposerTasks(
      magicComposerSentText(review),
      review.rawTasks,
    );
    const textById = new Map(materialized?.map(({ task, text }) => [task.id, text]));
    return subset.flatMap(({ taskId }) => {
      const source = review.rawTasks.find(({ id }) => id === taskId);
      const text = textById.get(taskId) ?? source?.text;
      return text === undefined ? [] : [text];
    });
  };
  return {
    review,
    receipts: ordered,
    unsentText: failedText(failed),
    unresolvedText: failedText(unresolved),
    preparedGroups,
    ...(preflightRefusal ? { preflightRefusal } : {}),
  };
}

function sameRepositoryProof(
  left: MagicComposerCandidateResult,
  right: MagicComposerCandidateResult | undefined,
): boolean {
  return (
    right !== undefined &&
    left.repositoryKeyHash !== undefined &&
    left.repositoryKeyHash === right.repositoryKeyHash &&
    left.branch !== undefined &&
    left.branch === right.branch &&
    left.head !== undefined &&
    left.head === right.head &&
    sameModelSelection(left.modelSelection, right.modelSelection)
  );
}

function sameModelSelection(left: ModelSelection, right: ModelSelection): boolean {
  return (
    left.instanceId === right.instanceId &&
    left.model === right.model &&
    JSON.stringify([...(left.options ?? [])].sort((a, b) => a.id.localeCompare(b.id))) ===
      JSON.stringify([...(right.options ?? [])].sort((a, b) => a.id.localeCompare(b.id)))
  );
}

function samePreparedReference(
  left: MagicComposerPreparedActionRef,
  right: MagicComposerPreparedActionRef,
): boolean {
  return (
    left.actionId === right.actionId &&
    left.revision === right.revision &&
    left.environmentId === right.environmentId &&
    left.preparedId === right.preparedId
  );
}

/** Owns one final-text assessment; cached picker/live-fill answers are never final routing authority. */
export function createMagicComposerFinalSendController(): MagicComposerFinalSendController {
  let active: {
    readonly key: string;
    readonly input: MagicComposerFinalSendInput<unknown>;
    readonly actionId: string;
    abort: AbortController;
    status: "assessing" | "retry" | "review" | "complete";
    claimed: boolean;
  } | null = null;
  let state: MagicComposerFinalSendState = { _tag: "idle" };

  const contextKey = magicComposerFinalSendContextKey;

  const invalidate = () => {
    if (active) {
      active.abort.abort();
      active.claimed = true;
      active = null;
    }
    state = { _tag: "idle" };
  };

  const cancelAndSendHere = (): MagicComposerFinalSendOutcome => {
    const current = active;
    if (!current || current.claimed) return { _tag: "ignored" };
    current.claimed = true;
    current.abort.abort();
    state = { _tag: "idle" };
    return { _tag: "send-here", text: current.input.text, reason: "cancelled" };
  };

  const sync = (input: MagicComposerFinalSendInput<unknown>) => {
    if (active && active.key !== contextKey(input)) invalidate();
  };

  const submit = async <E>(input: MagicComposerFinalSendInput<E>) => {
    if (!input.draftKey.trim() || !Number.isSafeInteger(input.revision) || input.revision < 0) {
      invalidate();
      return { _tag: "bypass", text: input.text, reason: "invalid-context" } as const;
    }
    const fastBypass = magicComposerFastBypass(input.text);
    const bypassReason = input.unsupportedTarget
      ? "unsupported-target"
      : input.guest
        ? "guest"
        : input.hasAttachments
          ? "attachments"
          : !(input.wandOverride ?? input.enabled)
            ? "disabled"
            : !input.canAssess
              ? "permission"
              : fastBypass;
    if (bypassReason !== null) {
      invalidate();
      return { _tag: "bypass", text: input.text, reason: bypassReason } as const;
    }

    const key = contextKey(input);
    const retrying =
      active?.key === key && active.status === "retry" && !active.claimed ? active : null;
    if (active?.key === key && retrying === null) return { _tag: "ignored" } as const;
    if (retrying === null) invalidate();

    const actionId = retrying?.actionId ?? randomUuidV4();
    const abort = new AbortController();
    const current = retrying ?? {
      key,
      input: input as MagicComposerFinalSendInput<unknown>,
      actionId,
      abort,
      status: "assessing" as const,
      claimed: false,
    };
    current.abort = abort;
    current.status = "assessing";
    current.claimed = false;
    active = current;
    state = { _tag: "assessing", draftKey: input.draftKey, revision: input.revision };

    const effectiveProjectId =
      input.target.kind === "new" ? (input.projectId ?? input.target.projectId) : undefined;
    const explicitEffortValue = input.explicitEffort
      ? input.effort?.trim() ||
        readSelectedEffortValue(input.modelSelection ?? undefined) ||
        undefined
      : undefined;
    const target =
      input.target.kind === "new"
        ? {
            ...input.target,
            ...(effectiveProjectId !== undefined ? { projectId: effectiveProjectId } : {}),
            ...(input.envMode !== undefined ? { envMode: input.envMode } : {}),
            ...(input.explicitProject ? { explicitProject: true } : {}),
            ...(input.explicitModel ? { explicitModel: true } : {}),
            ...(input.explicitEffort ? { explicitEffort: true } : {}),
          }
        : input.target;
    const composerModel = input.composerModel ?? input.modelSelection;
    const request: MagicComposerAssessInput = {
      text: input.text,
      target,
      rewrites: true,
      intent: {
        actionId,
        revision: input.revision,
        environmentId: input.environmentId,
        source: input.source,
        ...(input.wandOverride && input.source === "user" ? { wandOverride: true } : {}),
        ...(input.explicitProject && effectiveProjectId !== undefined
          ? { projectId: effectiveProjectId }
          : {}),
        ...(input.envMode !== undefined ? { envMode: input.envMode } : {}),
        ...(input.explicitModel && input.modelSelection !== undefined
          ? { modelSelection: input.modelSelection }
          : // A draft that has no model yet holds a blank one, which no server takes.
            composerModel?.model.trim()
            ? { composerModel }
            : {}),
        ...(explicitEffortValue !== undefined ? { effort: explicitEffortValue } : {}),
        ...(input.explicitEnvironment !== undefined
          ? { explicitEnvironment: input.explicitEnvironment }
          : {}),
        ...(input.runtimeMode !== undefined ? { runtimeMode: input.runtimeMode } : {}),
        ...(input.interactionMode !== undefined ? { interactionMode: input.interactionMode } : {}),
        ...(input.workspaceStrategy !== undefined
          ? { workspaceStrategy: input.workspaceStrategy }
          : {}),
        ...(input.creationSource !== undefined ? { creationSource: input.creationSource } : {}),
        ...(input.hasAttachments !== undefined ? { hasAttachments: input.hasAttachments } : {}),
        ...(input.requestKind !== undefined ? { requestKind: input.requestKind } : {}),
        ...(input.entryPoint !== undefined ? { entryPoint: input.entryPoint } : {}),
      },
    };

    try {
      const outcome = await input.assess(
        { environmentId: input.environmentId, input: request },
        { signal: abort.signal },
      );
      if (active !== current || current.claimed) return { _tag: "stale" } as const;
      if (outcome._tag !== "Success") {
        current.status = "retry";
        state = { _tag: "retry", draftKey: input.draftKey, revision: input.revision };
        return { _tag: "retry", text: input.text, reason: "assess-failed" } as const;
      }
      const result = outcome.value;
      if (
        result.actionId !== actionId ||
        result.revision !== input.revision ||
        result.environmentId !== input.environmentId
      ) {
        current.status = "retry";
        state = { _tag: "retry", draftKey: input.draftKey, revision: input.revision };
        return { _tag: "retry", text: input.text, reason: "incompatible-server" } as const;
      }
      const fill = mergeDraftFillWithExplicitChoices(result.fill, {
        ...(input.explicitProject ? { project: true } : {}),
        envMode: input.envMode !== undefined,
        ...(input.explicitModel ? { model: true } : {}),
        ...(input.explicitEffort
          ? {
              effort: true,
              ...(explicitEffortValue !== undefined ? { effortValue: explicitEffortValue } : {}),
            }
          : {}),
      });
      const assessment =
        result.fill === undefined
          ? result
          : fill === null
            ? (({ fill: _fill, ...withoutFill }) => withoutFill)(result)
            : { ...result, fill };
      const directives = magicComposerServerDirectives(result);
      const needsConfirmation = result.needsConfirmation === true;
      if (directives.disposition === "hold") {
        current.status = "retry";
        current.claimed = true;
        state = { _tag: "retry", draftKey: input.draftKey, revision: input.revision };
        return {
          _tag: "retry",
          text: input.text,
          reason: "hold",
          allowSendHere: directives.allowSendHere === true,
          assessment,
        } as const;
      }
      if (
        directives.disposition === undefined &&
        !needsConfirmation &&
        result.outcome !== "propose"
      ) {
        current.status = "complete";
        current.claimed = true;
        state = { _tag: "idle" };
        return {
          _tag: "send-here",
          text: input.text,
          reason: "engine-send",
          assessment,
        } as const;
      }
      let destinationPlan: MagicComposerDestinationPlan | undefined;
      if (result.tasks !== undefined) {
        if (input.planDestinations) {
          const destinations = await input.planDestinations(
            result.tasks.map(({ id, destination, modelSelection, relation }) => ({
              id,
              destination,
              ...(modelSelection ? { modelSelection } : {}),
              ...(relation ? { relation } : {}),
            })),
            {
              signal: current.abort.signal,
              environmentId: input.environmentId,
              enabled: input.enabled || input.wandOverride === true,
              explicitProject: input.explicitProject === true,
              explicitModel: input.explicitModel === true,
              explicitEffort: input.explicitEffort === true,
              explicitEnvironment: input.explicitEnvironment === true,
              explicitWorkspace: input.explicitWorkspace === true,
            },
          );
          const byId = new Map(
            destinations.map((destination) => [destination.taskId, destination]),
          );
          const plannedTasks = result.tasks.map((task) => {
            const selected = byId.get(task.id);
            if (!selected) return task;
            return {
              ...task,
              ...(selected.environmentId ? { environmentId: selected.environmentId } : {}),
              ...(selected.projectId && task.destination._tag === "new"
                ? { destination: { ...task.destination, projectId: selected.projectId } }
                : {}),
            };
          });
          destinationPlan = { tasks: plannedTasks, destinations };
        } else {
          destinationPlan = planMagicComposerDestinations({
            tasks: result.tasks,
            proofs: input.destinationProofs ?? {},
            automatic: input.automaticEnvironmentSelection === true,
            enabled: input.enabled || input.wandOverride === true,
            ...(input.explicitEnvironment !== undefined
              ? { explicitEnvironment: input.explicitEnvironment }
              : {}),
            ...(input.explicitWorkspace !== undefined
              ? { explicitWorkspace: input.explicitWorkspace }
              : {}),
            // Tests inject a fixed selection time; clients use current proof freshness by default.
            // oxlint-disable-next-line effecttsgo/global-date -- This synchronous client plan uses wall-clock freshness.
            now: input.selectionNow ?? Date.now(),
          });
        }
      }
      if (active !== current || current.claimed) return { _tag: "stale" } as const;
      const selectedTasks = destinationPlan?.tasks ?? result.tasks ?? [];
      const draftTasks = selectedTasks;
      const hasRoutedTask = draftTasks.some((task) => task.destination._tag !== "here");
      const sendInPlace =
        !needsConfirmation &&
        ((directives.disposition === undefined && !hasRoutedTask) ||
          (directives.disposition === "send" && !hasRoutedTask && result.prepared === undefined));
      if (sendInPlace) {
        current.status = "complete";
        current.claimed = true;
        state = { _tag: "idle" };
        return {
          _tag: "send-here",
          text: input.text,
          reason: "engine-send",
          assessment,
        } as const;
      }
      const autoApply =
        needsConfirmation || directives.disposition === "review"
          ? false
          : directives.disposition === "send"
            ? true
            : result.autoApply === true;
      current.status = "review";
      state = { _tag: "review", draftKey: input.draftKey, revision: input.revision };
      return {
        _tag: "review",
        draftKey: input.draftKey,
        revision: input.revision,
        actionId,
        environmentId: input.environmentId,
        text: input.text,
        tasks: draftTasks,
        rawTasks: result.tasks ?? [],
        ...(destinationPlan ? { destinationPlan } : {}),
        launchContext: {
          ...(input.projectId ? { projectId: input.projectId } : {}),
          ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
          ...(input.runtimeMode ? { runtimeMode: input.runtimeMode } : {}),
          ...(input.interactionMode ? { interactionMode: input.interactionMode } : {}),
          ...(input.workspaceStrategy ? { workspaceStrategy: input.workspaceStrategy } : {}),
          ...(input.creationSource ? { creationSource: input.creationSource } : {}),
          ...(input.entryPoint ? { entryPoint: input.entryPoint } : {}),
          ...(input.explicitProject !== undefined
            ? { explicitProject: input.explicitProject }
            : {}),
          ...(input.explicitModel !== undefined ? { explicitModel: input.explicitModel } : {}),
          ...(input.explicitEffort !== undefined ? { explicitEffort: input.explicitEffort } : {}),
          ...(input.explicitEnvironment !== undefined
            ? { explicitEnvironment: input.explicitEnvironment }
            : {}),
          ...(input.explicitWorkspace !== undefined
            ? { explicitWorkspace: input.explicitWorkspace }
            : {}),
        },
        assessment,
        needsConfirmation,
        autoApply,
        undoMs: directives.undoMs ?? MAGIC_ROUTE_UNDO_MS,
        ...(directives.disposition !== undefined ? { disposition: directives.disposition } : {}),
        ...(directives.undoAction !== undefined ? { undoAction: directives.undoAction } : {}),
        ...(directives.allowSendHere !== undefined
          ? { allowSendHere: directives.allowSendHere }
          : {}),
        ...(directives.rulesRevision !== undefined
          ? { rulesRevision: directives.rulesRevision }
          : {}),
        ...(directives.openDestination !== undefined
          ? { openDestination: directives.openDestination }
          : {}),
      } as const;
    } catch {
      if (active !== current || current.claimed) return { _tag: "stale" } as const;
      current.status = "retry";
      state = { _tag: "retry", draftKey: input.draftKey, revision: input.revision };
      return { _tag: "retry", text: input.text, reason: "assess-failed" } as const;
    }
  };

  return { submit, sync, invalidate, cancelAndSendHere, getState: () => state };
}

export const MAGIC_LIVE_FILL_PAUSE_MS = 900;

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
  readonly wandOverride?: boolean;
  readonly assess: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: MagicComposerAssessInput;
  }) => Promise<AtomCommandResult<MagicComposerAssessResult, E>>;
  readonly onApply: (fill: MagicComposerDraftFill) => void;
  /** Every answer for the latest text, for status and suggestions only. */
  readonly onResult?: (text: string, result: MagicComposerAssessResult) => void;
}

export interface MagicLiveFillController {
  readonly schedule: <E>(input: MagicLiveFillScheduleInput<E>) => void;
  readonly cancel: () => void;
}

/**
 * Shared pause-debounced live-fill controller for new-thread drafts across web and mobile.
 * Skips empty text and slash or bang commands in 0ms, drops stale responses when newer
 * input arrives or `cancel()` runs, and never overwrites explicit user selections.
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
    if (magicComposerFastBypass(input.text) !== null) return;
    const currentSeq = seq;
    // oxlint-disable-next-line effecttsgo/global-timers -- Pause debounce runs in web and native clients, outside an Effect runtime.
    timer = setTimeout(() => {
      timer = null;
      void input
        .assess({
          environmentId: input.environmentId,
          input: {
            text: input.text,
            ...(input.wandOverride === true ? { dryRun: true } : {}),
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
    candidate: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:magic-composer:candidate",
      tag: WS_METHODS.magicComposerCandidate,
    }),
    prepareNew: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:magic-composer:prepare-new",
      tag: WS_METHODS.magicComposerPrepareNew,
    }),
    deliver: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:magic-composer:deliver",
      tag: WS_METHODS.magicComposerDeliver,
    }),
    backtest: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:magic-composer:backtest",
      tag: WS_METHODS.magicComposerBacktest,
    }),
    history: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:magic-composer:history",
      tag: WS_METHODS.magicComposerHistory,
    }),
    /** The message being decided right now, or the last one. */
    runs: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:magic-composer:runs",
      tag: WS_METHODS.magicComposerSubscribeRuns,
      // Every preview sends snapshots, so stop as soon as nobody looks.
      idleTtlMs: 0,
    }),
  };
}

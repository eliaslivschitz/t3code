import {
  CommandId,
  MessageId,
  ThreadId,
  type EnvironmentId,
  type ProjectId,
  type RunId,
} from "@t3tools/contracts/baseSchemas";
import {
  type MagicComposerAssessInput,
  type MagicComposerAssessResult,
  MagicComposerOperationError,
  type MagicComposerDeliveryReason,
  type MagicComposerDeliverInput,
  type MagicComposerDeliverResult,
  type MagicComposerDeliveryTaskResult,
  type MagicComposerEntryPoint,
  type MagicComposerPreparedActionRef,
  type MagicComposerRouteTask,
} from "@t3tools/contracts/magicComposer";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2CreationSource,
  OrchestrationV2ThreadLaunchWorkspaceStrategy,
} from "@t3tools/contracts/orchestrationV2";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  isRuntimeModeAbove,
  type ProviderInteractionMode,
  type RuntimeMode,
} from "@t3tools/contracts/providerPolicy";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import {
  QUICK_DICTATION_SOURCE_TAG,
  quickDictationRequestSnippet,
} from "@t3tools/contracts/threadTags";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- command ids need deterministic UUIDs before the intake call
import * as NodeCrypto from "node:crypto";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as FileSystem from "effect/FileSystem";
import * as ServerConfig from "../config.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadMessageIntake from "../orchestration-v2/ThreadMessageIntake.ts";
import {
  DispatchModeLimit,
  exceededDispatchModeLimit,
} from "../orchestration-v2/DispatchModeLimit.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ServerRuntimeStartup from "../serverRuntimeStartup.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import { isExecSelectionAvailable } from "./routing.ts";
import { allowedEffortsOf } from "./way.ts";
import { computeMagicComposerRulesRevision, isDestinationAllowed } from "./rules.ts";
import { stableStringify } from "@t3tools/shared/relaySigning";
import {
  materializeMagicComposerTasks,
  resolveEffectiveMagicComposerForScope,
} from "@t3tools/shared/magicComposer";
import { isAlwaysConfirmed, isMagicComposerOn } from "@t3tools/shared/magicComposerFlow";

const PLAN_TTL_MS = 5 * 60_000;
const PLAN_STATUS_GRACE_MS = 60_000;
const MAX_PLANS = 64;

export type DeliveryCaller =
  | {
      readonly _tag: "user";
      /** The server's authenticated WebSocket session id. */
      readonly sessionId: string;
      readonly environmentId: EnvironmentId;
      readonly managesProviders: boolean;
      readonly creationSource: "web" | "mobile";
    }
  | {
      readonly _tag: "agent";
      /** Provider session + run + thread identity, assembled by the authenticated MCP caller. */
      readonly providerSessionId: string;
      readonly runId: string;
      readonly threadId: ThreadId;
      readonly providerInstanceId: string;
      readonly environmentId: EnvironmentId;
      readonly runtimeMode: RuntimeMode;
      readonly interactionMode: ProviderInteractionMode;
      readonly managesProviders: boolean;
    };

export interface DeliveryTaskInput {
  readonly task: MagicComposerRouteTask;
  readonly text: string;
  readonly commandId: CommandId;
  readonly forkCommandId?: CommandId;
  readonly forkRunId?: RunId;
  readonly messageId: MessageId;
  readonly targetThreadId?: ThreadId;
  readonly sourceThreadId?: ThreadId;
  readonly projectId?: ProjectId;
  readonly expectedProjectId?: ProjectId;
  readonly sourceProjectId?: ProjectId;
  readonly sourceKind: "existing" | "new";
  readonly creationSource: OrchestrationV2CreationSource;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly intentModelSelection?: ModelSelection;
  readonly explicitEffort: boolean;
  readonly workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy;
  readonly wandOverride: boolean;
  readonly caller: DeliveryCaller;
}

export type DeliveryAttempt =
  | { readonly status: "accepted"; readonly threadId: ThreadId; readonly replayed?: boolean }
  | { readonly status: "not-sent"; readonly reason?: MagicComposerDeliveryReason }
  | { readonly status: "uncertain"; readonly reason?: MagicComposerDeliveryReason }
  | { readonly status: "refused"; readonly reason: MagicComposerDeliveryReason };

export type OnFirstAccepted = (input: {
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly title: string;
}) => Effect.Effect<MagicComposerDeliveryTaskResult["beadsOutcome"], Error>;

export interface MagicComposerDelivery {
  readonly reuseAssessment: (
    input: MagicComposerAssessInput,
    caller: DeliveryCaller,
  ) => Effect.Effect<PreparedAssessment | undefined, MagicComposerOperationError>;
  readonly prepare: (
    input: MagicComposerAssessInput,
    assessment: MagicComposerAssessResult,
    caller: DeliveryCaller,
    revalidate?: Effect.Effect<boolean>,
    onFirstAccepted?: OnFirstAccepted,
  ) => Effect.Effect<PreparedAssessment, MagicComposerOperationError>;
  readonly deliver: (
    input: MagicComposerDeliverInput,
    caller: DeliveryCaller,
  ) => Effect.Effect<MagicComposerDeliverResult>;
  readonly readAgentProposal: (
    reference: MagicComposerPreparedActionRef,
    caller: DeliveryCaller,
    originalText: string,
  ) => Effect.Effect<MagicComposerAssessResult | undefined>;
}

interface PreparedTask {
  readonly task: MagicComposerRouteTask;
  readonly text: string;
  commandId: CommandId;
  forkCommandId?: CommandId;
  readonly forkRunId?: RunId;
  messageId: MessageId;
  readonly seed: string;
  readonly agent: boolean;
  attempt: number;
  readonly targetThreadId?: ThreadId;
  readonly sourceThreadId?: ThreadId;
  readonly projectId?: ProjectId;
  readonly expectedProjectId?: ProjectId;
  readonly sourceProjectId?: ProjectId;
  readonly sourceKind: "existing" | "new";
  readonly creationSource: OrchestrationV2CreationSource;
  readonly wandOverride: boolean;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly intentModelSelection?: ModelSelection;
  readonly explicitEffort: boolean;
  readonly workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy;
  phase:
    | "pending"
    | "launch-started"
    | "fork-started"
    | "fork-accepted"
    | "message-started"
    | "done";
  status: MagicComposerDeliveryTaskResult["status"];
  threadId?: ThreadId;
  replayed: boolean;
  beadsOutcome?: MagicComposerDeliveryTaskResult["beadsOutcome"];
  beadsAttempted: boolean;
}

interface PreparedAssessment {
  readonly assessment: MagicComposerAssessResult;
  readonly reference: MagicComposerPreparedActionRef;
}

interface PreparedPlan {
  readonly reference: MagicComposerPreparedActionRef;
  readonly callerKey: string;
  readonly originalText: string;
  readonly requestFingerprint: string;
  readonly input: MagicComposerAssessInput;
  readonly assessment: MagicComposerAssessResult;
  readonly tasks: ReadonlyArray<PreparedTask>;
  readonly expiresAt: number;
  readonly revalidate?: Effect.Effect<boolean>;
  readonly onFirstAccepted?: OnFirstAccepted;
  readonly recordTasks?: boolean;
  selectedTaskIds?: ReadonlyArray<string>;
  validationPassed: boolean;
  commitStarted: boolean;
  activeOperations: number;
  lastUsedAt: number;
  readonly lock: <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<A, E>;
}

type PlanInsertion =
  | ({ readonly _tag: "existing" } & PreparedAssessment)
  | { readonly _tag: "changed" }
  | { readonly _tag: "stale" }
  | { readonly _tag: "full" }
  | ({ readonly _tag: "inserted" } & PreparedAssessment);

const operationError = (message: string) => new MagicComposerOperationError({ message });

const uncertainDelivery: DeliveryAttempt = {
  status: "uncertain",
  reason: "delivery_uncertain",
};

const callerAuthorized = (caller: DeliveryCaller) =>
  caller._tag === "user"
    ? caller.sessionId.length > 0
    : caller.providerSessionId.length > 0 &&
      caller.runId.length > 0 &&
      caller.providerInstanceId.length > 0;

const samePreparedAction = (
  candidate: PreparedPlan,
  key: string,
  actionId: PreparedPlan["reference"]["actionId"],
  revision: PreparedPlan["reference"]["revision"],
) =>
  candidate.callerKey === key &&
  candidate.reference.actionId === actionId &&
  candidate.reference.revision === revision;

const threadClosed = (shell: {
  readonly archivedAt: unknown;
  readonly deletedAt: unknown;
  readonly lineage: {
    readonly relationshipToParent: "fork" | "subagent" | null;
    readonly workflowStep?: boolean | undefined;
  };
}) =>
  shell.archivedAt !== null ||
  shell.deletedAt !== null ||
  shell.lineage.relationshipToParent === "subagent" ||
  shell.lineage.workflowStep === true;

const threadSettled = (shell: { readonly settledAt: unknown; readonly settledOverride: unknown }) =>
  shell.settledAt !== null || shell.settledOverride === "settled";

function stableUuid(seed: string): string {
  const bytes = NodeCrypto.createHash("sha256").update(seed).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const value = bytes.toString("hex");
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

const callerKey = (caller: DeliveryCaller): string =>
  caller._tag === "user"
    ? `user\0${caller.environmentId}\0${caller.sessionId}`
    : `agent\0${caller.environmentId}\0${caller.providerSessionId}\0${caller.runId}\0${caller.threadId}`;

const creationFields = (
  input: DeliveryTaskInput,
): {
  readonly createdBy: "user" | "agent";
  readonly creationSource: OrchestrationV2CreationSource;
} =>
  input.caller._tag === "user"
    ? { createdBy: "user", creationSource: input.creationSource }
    : { createdBy: "agent", creationSource: "mcp" };

const sameIds = (left: ReadonlyArray<string> | undefined, right: ReadonlyArray<string>) =>
  left !== undefined &&
  left.length === right.length &&
  left.every((id, index) => id === right[index]);

const destinationThread = (
  task: MagicComposerRouteTask,
  input: MagicComposerAssessInput,
  sourceProjectId?: ProjectId,
): {
  readonly sourceThreadId?: ThreadId;
  readonly threadId?: ThreadId;
  readonly projectId?: ProjectId;
} => {
  switch (task.destination._tag) {
    case "here":
      return input.target.kind === "existing"
        ? {
            threadId: input.target.threadId,
            ...(sourceProjectId === undefined ? {} : { projectId: sourceProjectId }),
          }
        : {};
    case "thread":
      return { threadId: task.destination.threadId, projectId: task.destination.projectId };
    case "fork":
    case "sideChat":
      return input.target.kind === "existing"
        ? { sourceThreadId: input.target.threadId, projectId: task.destination.projectId }
        : { projectId: task.destination.projectId };
    case "new":
      return { projectId: task.destination.projectId };
  }
};

const resultTask = (task: PreparedTask): MagicComposerDeliveryTaskResult => ({
  taskId: task.task.id,
  status: task.status,
  commandId: task.commandId,
  messageId: task.messageId,
  replayed: task.replayed,
  ...(task.threadId === undefined ? {} : { threadId: task.threadId }),
  ...(task.task.environmentId === undefined ? {} : { environmentId: task.task.environmentId }),
  ...(task.beadsOutcome === undefined ? {} : { beadsOutcome: task.beadsOutcome }),
});

const deliveryRollup = (
  tasks: ReadonlyArray<{ readonly status: MagicComposerDeliveryTaskResult["status"] }>,
  idle: "valid" | "invalid",
) =>
  tasks.every(({ status }) => status === "accepted")
    ? ("committed" as const)
    : tasks.some(({ status }) => status === "accepted")
      ? ("partial" as const)
      : tasks.some(({ status }) => status === "uncertain")
        ? ("unavailable" as const)
        : idle;

const makeReference = (
  input: MagicComposerAssessInput,
  now: number,
): MagicComposerPreparedActionRef | undefined => {
  const intent = input.intent;
  if (intent === undefined) return undefined;
  return {
    actionId: intent.actionId,
    revision: intent.revision,
    environmentId: intent.environmentId,
    preparedId: NodeCrypto.randomUUID(),
    expiresAt: now + PLAN_TTL_MS,
  };
};

/** Builds one bounded, process-local proposal store; all writes remain behind service adapters. */
export const makeDelivery = Effect.gen(function* () {
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const documentText = yield* DocumentText.DocumentText;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const launches = yield* ThreadLaunchService.ThreadLaunchService;
  const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
  const startup = yield* ServerRuntimeStartup.ServerRuntimeStartup;
  const plans = yield* Ref.make(new Map<string, PreparedPlan>());
  const readShell = (threadId: ThreadId) =>
    threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
  const resolveRules = Effect.fnUntraced(function* (
    settings: Parameters<typeof resolveEffectiveMagicComposerForScope>[0],
    scope: {
      readonly target?: MagicComposerAssessInput["target"];
      readonly projectId?: ProjectId | undefined;
      readonly threadId?: ThreadId | undefined;
    },
  ) {
    const threadId =
      scope.threadId ?? (scope.target?.kind === "existing" ? scope.target.threadId : undefined);
    const sourceShell = threadId === undefined ? null : yield* readShell(threadId);
    const projectId =
      sourceShell?.projectId ??
      scope.projectId ??
      (scope.target?.kind === "new" ? scope.target.projectId : undefined);
    return resolveEffectiveMagicComposerForScope(settings, {
      projectId,
      threadOverride: sourceShell?.magicComposerOverride,
      lockedPaths: settingsService.managedPolicy?.lockedSettings,
    }).settings;
  });

  const withIntakeServices = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(
      Effect.provideService(
        Effect.provideService(
          Effect.provideService(
            Effect.provideService(effect, ThreadManagementService.ThreadManagementService, threads),
            ThreadLaunchService.ThreadLaunchService,
            launches,
          ),
          FileSystem.FileSystem,
          fileSystem,
        ),
        ServerConfig.ServerConfig,
        serverConfig,
      ),
      DocumentText.DocumentText,
      documentText,
    );

  const validateAgentSource = Effect.fn("MagicComposerDelivery.validateAgentSource")(function* (
    caller: Extract<DeliveryCaller, { readonly _tag: "agent" }>,
  ): Effect.fn.Return<MagicComposerDeliveryReason | undefined> {
    const source = yield* readShell(caller.threadId);
    if (
      source === null ||
      source.activeRunId !== caller.runId ||
      threadClosed(source) ||
      threadSettled(source) ||
      source.workflowRun !== undefined ||
      source.linkOrigin !== undefined ||
      source.providerInstanceId !== caller.providerInstanceId ||
      source.runtimeMode !== caller.runtimeMode ||
      source.interactionMode !== caller.interactionMode
    ) {
      return "permission_denied";
    }
    return undefined;
  });

  const validateTask = Effect.fn("MagicComposerDelivery.validateTask")(function* (
    input: DeliveryTaskInput,
  ): Effect.fn.Return<MagicComposerDeliveryReason | undefined> {
    const localEnvironment = yield* environment.getEnvironmentId;
    if (localEnvironment !== input.caller.environmentId) return "environment_changed";
    if (input.task.environmentId !== undefined && input.task.environmentId !== localEnvironment) {
      return "environment_changed";
    }
    const settings = yield* settingsService.getSettings.pipe(Effect.orElseSucceed(() => null));
    if (settings === null) return "target_unavailable";
    const composer = yield* resolveRules(settings, {
      projectId: input.sourceProjectId ?? input.projectId,
      threadId: input.sourceThreadId,
    });
    if (
      !isMagicComposerOn(composer, input.sourceKind) &&
      !(input.caller._tag === "user" && input.wandOverride)
    ) {
      return "permission_denied";
    }
    const destination = input.task.destination;
    if (destination._tag === "here" || destination._tag === "thread") {
      const threadId = destination._tag === "here" ? input.targetThreadId : destination.threadId;
      if (threadId === undefined) return "target_unavailable";
      const shell = yield* readShell(threadId);
      if (
        shell === null ||
        threadClosed(shell) ||
        (destination._tag === "thread" && threadSettled(shell)) ||
        shell.projectId !== input.expectedProjectId ||
        (destination._tag === "thread" && shell.projectId !== destination.projectId)
      ) {
        return "target_unavailable";
      }
      if (input.caller._tag === "agent") {
        const exceeded = exceededDispatchModeLimit(input.caller, shell);
        if (exceeded !== undefined) return "permission_denied";
      }
      return input.caller._tag === "agent" ? yield* validateAgentSource(input.caller) : undefined;
    }
    if (destination._tag === "fork" || destination._tag === "sideChat") {
      const isSideChat = destination._tag === "sideChat";
      if (input.sourceThreadId === undefined || (!isSideChat && input.forkRunId === undefined)) {
        return "target_unavailable";
      }
      const source = yield* readShell(input.sourceThreadId);
      if (
        source === null ||
        threadClosed(source) ||
        source.projectId !== input.sourceProjectId ||
        source.projectId !== destination.projectId
      ) {
        return "target_unavailable";
      }
      if (input.forkRunId !== undefined) {
        const runRecords = yield* threads
          .getThreadRecords(input.sourceThreadId, ["runs"], { runIds: [input.forkRunId] })
          .pipe(Effect.orElseSucceed(() => ({ runs: [] })));
        const run = runRecords.runs.find(({ id }) => id === input.forkRunId);
        if (run?.status !== "completed" || run.checkpointId === null) {
          return "target_unavailable";
        }
      }
    }
    if (input.projectId === undefined) return "target_unavailable";
    const project = yield* projectStore
      .getShell(input.projectId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(project)) return "target_unavailable";
    const selection = input.task.modelSelection;
    if (selection === undefined) return "model_unavailable";
    if (!resolveProjectProviderInstanceEnabled(settings, input.projectId, selection.instanceId)) {
      return "model_unavailable";
    }
    const providerList = yield* providers.getProviders.pipe(Effect.orElseSucceed(() => []));
    const now = yield* Clock.currentTimeMillis;
    if (
      !isExecSelectionAvailable(
        providerList,
        selection,
        now,
        input.explicitEffort ? undefined : allowedEffortsOf(composer),
      )
    ) {
      return "model_unavailable";
    }
    if (input.caller._tag === "agent") {
      if (
        isRuntimeModeAbove(input.runtimeMode, input.caller.runtimeMode) ||
        (input.interactionMode === "default" && input.caller.interactionMode === "plan")
      ) {
        return "permission_denied";
      }
    }
    if (input.workspaceStrategy.type === "worktree") {
      const checked = yield* launches
        .checkWorktreeBase({
          projectId: input.projectId,
          workspaceStrategy: input.workspaceStrategy,
        })
        .pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
      if (!checked) return "workspace_failed";
    }
    return input.caller._tag === "agent" ? yield* validateAgentSource(input.caller) : undefined;
  });

  const reconcile = Effect.fn("MagicComposerDelivery.reconcile")(function* (
    input: DeliveryTaskInput,
    phase: "launch" | "fork" | "message",
  ): Effect.fn.Return<DeliveryAttempt | undefined> {
    const commandId = phase === "fork" ? input.forkCommandId : input.commandId;
    if (commandId === undefined) return uncertainDelivery;
    const receiptExit = yield* Effect.exit(receipts.getByCommandId(commandId));
    if (receiptExit._tag === "Failure") return uncertainDelivery;
    const receipt = Option.getOrUndefined(receiptExit.value);
    if (receipt === undefined) return undefined;
    if (receipt.status === "rejected") return { status: "not-sent", reason: "launch_failed" };
    if (phase === "fork") {
      if (
        receipt.commandType !== "thread.fork" ||
        input.targetThreadId === undefined ||
        receipt.threadId !== input.targetThreadId
      ) {
        return uncertainDelivery;
      }
      const shell = yield* readShell(receipt.threadId);
      const isSideChat = input.task.destination._tag === "sideChat";
      const validSource =
        isSideChat && input.forkRunId === undefined
          ? shell?.lineage.sideChat === true &&
            shell.lineage.parentThreadId === input.sourceThreadId
          : shell?.forkedFrom?.type === "run" &&
            shell.forkedFrom.threadId === input.sourceThreadId &&
            shell.forkedFrom.runId === input.forkRunId;
      return shell === null ||
        shell.deletedAt !== null ||
        shell.archivedAt !== null ||
        shell.projectId !== input.projectId ||
        !validSource
        ? uncertainDelivery
        : { status: "accepted", threadId: receipt.threadId, replayed: true };
    }
    const expectedThreadId = phase === "launch" ? receipt.threadId : input.targetThreadId;
    if (
      expectedThreadId === undefined ||
      receipt.threadId !== expectedThreadId ||
      receipt.commandType !== (phase === "launch" ? "thread.create" : "message.dispatch")
    ) {
      return uncertainDelivery;
    }
    const shell = yield* readShell(receipt.threadId);
    if (shell === null || shell.projectId !== input.expectedProjectId) return uncertainDelivery;
    const records = yield* threads
      .getThreadRecords(receipt.threadId, ["messages"], { messageIds: [input.messageId] })
      .pipe(
        Effect.map((value) => value.messages),
        Effect.orElseSucceed(() => []),
      );
    const message = records.find((candidate) => candidate.id === input.messageId);
    return message?.text === input.text
      ? { status: "accepted", threadId: receipt.threadId, replayed: true }
      : uncertainDelivery;
  });

  // Launch, fork, and message already have spans; settlement is the shared receipt read.
  const settleDispatched = Effect.fnUntraced(function* <A, E, R>(
    input: DeliveryTaskInput,
    phase: "launch" | "fork" | "message",
    dispatched: Effect.Effect<A, E, R>,
  ) {
    const attempt = yield* Effect.exit(withIntakeServices(dispatched));
    const reconciled = yield* reconcile(input, phase);
    if (reconciled === undefined) return uncertainDelivery;
    return attempt._tag === "Success" && reconciled.status === "accepted"
      ? { ...reconciled, replayed: false as const }
      : reconciled;
  });

  const dispatchMessage = Effect.fn("MagicComposerDelivery.dispatchMessage")(function* (
    input: DeliveryTaskInput & { readonly threadId: ThreadId },
  ): Effect.fn.Return<DeliveryAttempt> {
    return yield* settleDispatched(
      input,
      "message",
      ThreadMessageIntake.dispatchCommand(
        {
          type: "message.dispatch",
          ...creationFields(input),
          commandId: input.commandId,
          threadId: input.threadId,
          messageId: input.messageId,
          text: input.text,
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          ...(input.task.destination._tag === "fork" || input.task.destination._tag === "sideChat"
            ? { modelSelection: input.task.modelSelection }
            : input.task.destination._tag === "here" &&
                (input.task.modelSelection ?? input.intentModelSelection) !== undefined
              ? { modelSelection: input.task.modelSelection ?? input.intentModelSelection }
              : {}),
          ...(input.caller._tag === "agent" ? { senderThreadId: input.caller.threadId } : {}),
        },
        { managesProviders: input.caller.managesProviders },
      ),
    );
  });

  const forkTask = Effect.fn("MagicComposerDelivery.forkTask")(function* (
    input: DeliveryTaskInput,
  ): Effect.fn.Return<DeliveryAttempt> {
    const isSideChat = input.task.destination._tag === "sideChat";
    if (
      input.sourceThreadId === undefined ||
      input.targetThreadId === undefined ||
      input.forkCommandId === undefined ||
      (!isSideChat && input.forkRunId === undefined)
    ) {
      return { status: "refused", reason: "target_unavailable" };
    }
    return yield* settleDispatched(
      input,
      "fork",
      ThreadMessageIntake.dispatchCommand(
        {
          type: "thread.fork",
          ...creationFields(input),
          commandId: input.forkCommandId,
          sourceThreadId: input.sourceThreadId,
          targetThreadId: input.targetThreadId,
          sourcePoint:
            input.forkRunId === undefined
              ? { type: "latest_stable" }
              : { type: "run", runId: input.forkRunId },
          ...(isSideChat ? { sideChat: true } : {}),
          title: input.task.title,
        },
        { managesProviders: input.caller.managesProviders },
      ),
    );
  });

  const launchNew = Effect.fn("MagicComposerDelivery.launchNew")(function* (
    input: DeliveryTaskInput,
    entryPoint: MagicComposerEntryPoint | undefined,
  ): Effect.fn.Return<DeliveryAttempt> {
    if (input.projectId === undefined || input.task.modelSelection === undefined) {
      return { status: "refused", reason: "model_unavailable" };
    }
    return yield* settleDispatched(
      input,
      "launch",
      ThreadMessageIntake.launchThread({
        commandId: input.commandId,
        projectId: input.projectId,
        title: input.task.title,
        modelSelection: input.task.modelSelection,
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode,
        workspaceStrategy: input.workspaceStrategy,
        initialMessage: { messageId: input.messageId, text: input.text, attachments: [] },
        ...(entryPoint === "quick-new-thread"
          ? {
              tags: [QUICK_DICTATION_SOURCE_TAG],
              requestSummary: quickDictationRequestSnippet(input.text) || null,
            }
          : {}),
        ...creationFields(input),
      }),
    );
  });

  const lookup = (reference: MagicComposerPreparedActionRef, caller: DeliveryCaller) =>
    Ref.get(plans).pipe(
      Effect.map((current) => {
        const plan = current.get(reference.preparedId);
        if (
          plan === undefined ||
          plan.callerKey !== callerKey(caller) ||
          plan.reference.actionId !== reference.actionId ||
          plan.reference.revision !== reference.revision ||
          plan.reference.environmentId !== reference.environmentId
        ) {
          return undefined;
        }
        return plan;
      }),
    );

  const liveRulesRevision = Effect.fn("MagicComposerDelivery.liveRulesRevision")(function* (
    input: MagicComposerAssessInput,
  ) {
    const settings = yield* settingsService.getSettings.pipe(Effect.orElseSucceed(() => null));
    if (settings === null) return undefined;
    const composer = yield* resolveRules(settings, {
      target: input.target,
      projectId: input.intent?.projectId,
    });
    return computeMagicComposerRulesRevision(composer);
  });

  const requestFingerprintFor = (
    input: MagicComposerAssessInput,
    caller: DeliveryCaller,
    rulesRevision: string | undefined,
  ) => stableStringify({ input, caller, rulesRevision: rulesRevision ?? null });

  const reuseAssessment: MagicComposerDelivery["reuseAssessment"] = Effect.fn(
    "MagicComposerDelivery.reuseAssessment",
  )(function* (input, caller) {
    const intent = input.intent;
    if (intent === undefined || input.dryRun === true) return undefined;
    const rulesRevision = yield* liveRulesRevision(input);
    const requestFingerprint = requestFingerprintFor(input, caller, rulesRevision);
    const current = yield* Ref.get(plans);
    const plan = [...current.values()].find((candidate) =>
      samePreparedAction(candidate, callerKey(caller), intent.actionId, intent.revision),
    );
    if (plan === undefined) return undefined;
    if (
      plan.assessment.rulesRevision !== undefined &&
      plan.assessment.rulesRevision !== rulesRevision
    ) {
      return undefined;
    }
    if (plan.requestFingerprint !== requestFingerprint) {
      return yield* operationError(
        "This action version was already prepared with different content.",
      );
    }
    plan.activeOperations += 1;
    const reusable = yield* plan
      .lock(
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          if (plan.commitStarted) return { _tag: "stale" as const };
          if (plan.expiresAt <= now) return { _tag: "expired" as const };
          plan.lastUsedAt = now;
          return {
            _tag: "ready" as const,
            assessment: plan.assessment,
            reference: plan.reference,
          };
        }),
      )
      .pipe(Effect.ensuring(Effect.sync(() => (plan.activeOperations -= 1))));
    if (reusable._tag === "stale") {
      return yield* operationError("This action version has already started delivery.");
    }
    if (reusable._tag === "expired") return undefined;
    if (caller._tag === "agent" && (yield* validateAgentSource(caller)) !== undefined) {
      return yield* operationError("The agent proposal caller is no longer authorized.");
    }
    return reusable;
  });

  const prepare: MagicComposerDelivery["prepare"] = Effect.fn("MagicComposerDelivery.prepare")(
    function* (input, assessment, caller, revalidate, onFirstAccepted) {
      const environmentId = yield* environment.getEnvironmentId;
      const authorized = callerAuthorized(caller);
      const intent = input.intent;
      if (
        !authorized ||
        intent === undefined ||
        input.dryRun === true ||
        assessment.tasks === undefined ||
        assessment.tasks.length === 0 ||
        assessment.actionId !== intent.actionId ||
        assessment.revision !== intent.revision ||
        assessment.environmentId !== environmentId ||
        intent.environmentId !== environmentId ||
        caller.environmentId !== environmentId ||
        (caller._tag === "agent") !== (intent.source === "agent")
      ) {
        return yield* operationError(
          "This Magic Composer proposal is not authorized for delivery.",
        );
      }
      if (assessment.disposition === "hold") {
        return yield* operationError("A held Magic Composer plan cannot be delivered.");
      }
      if (assessment.outcome !== "propose" && assessment.disposition !== "send") {
        return yield* operationError(
          "This Magic Composer proposal is not authorized for delivery.",
        );
      }
      if (
        caller._tag === "agent" &&
        (input.target.kind !== "existing" || input.target.threadId !== caller.threadId)
      ) {
        return yield* operationError("Agent proposals must target their active thread.");
      }
      const materialized = materializeMagicComposerTasks(
        assessment.text ?? input.text,
        assessment.tasks,
      );
      if (materialized === undefined) {
        return yield* operationError("This task plan cannot be delivered safely.");
      }
      if (
        assessment.tasks.some(
          (task) => task.environmentId !== undefined && task.environmentId !== environmentId,
        )
      ) {
        return yield* operationError("This task plan belongs to a different environment.");
      }
      if (
        caller._tag === "agent" &&
        materialized.some(({ task }) => {
          if (task.destination._tag === "here") return false;
          const target = destinationThread(task, input);
          return target.threadId === caller.threadId || target.sourceThreadId === caller.threadId;
        })
      ) {
        return yield* operationError("An agent cannot route a proposal back into its own thread.");
      }
      const now = yield* Clock.currentTimeMillis;
      const preparedSettings = yield* settingsService.getSettings.pipe(
        Effect.orElseSucceed(() => null),
      );
      const preparedComposer =
        preparedSettings === null
          ? undefined
          : yield* resolveRules(preparedSettings, {
              target: input.target,
              projectId: intent.projectId,
            });
      const liveRevision =
        preparedComposer === undefined
          ? undefined
          : computeMagicComposerRulesRevision(preparedComposer);
      if (
        assessment.rulesRevision !== undefined &&
        liveRevision !== undefined &&
        assessment.rulesRevision !== liveRevision
      ) {
        return yield* operationError(
          "Magic Composer rules changed before this plan could be prepared.",
        );
      }
      const rulesRevision = assessment.rulesRevision ?? liveRevision;
      const storedAssessment: MagicComposerAssessResult = {
        ...assessment,
        needsConfirmation: assessment.needsConfirmation === true,
        ...(rulesRevision === undefined ? {} : { rulesRevision }),
      };
      const requestFingerprint = requestFingerprintFor(input, caller, rulesRevision);
      const previous = [...(yield* Ref.get(plans)).values()].find((candidate) =>
        samePreparedAction(candidate, callerKey(caller), intent.actionId, intent.revision),
      );
      if (previous !== undefined) {
        if (previous.requestFingerprint !== requestFingerprint) {
          return yield* operationError(
            "This action version was already prepared with different content.",
          );
        }
        if (previous.commitStarted) {
          return yield* operationError("This action version has already started delivery.");
        }
        if (previous.expiresAt > now) {
          if (revalidate !== undefined && !(yield* revalidate)) {
            return yield* operationError("The remote destination is no longer eligible.");
          }
          return { assessment: previous.assessment, reference: previous.reference };
        }
        if (previous.activeOperations > 0) {
          return yield* operationError("This expired action is still in use; retry shortly.");
        }
      }
      const reference = makeReference(input, now);
      if (reference === undefined) {
        return yield* operationError("A versioned action is required before delivery.");
      }
      const semaphore = yield* Semaphore.make(1);
      const sourceShell =
        input.target.kind === "existing" ? yield* readShell(input.target.threadId) : null;
      const runtimeMode =
        intent.runtimeMode ??
        (caller._tag === "agent"
          ? caller.runtimeMode
          : (sourceShell?.runtimeMode ?? DEFAULT_RUNTIME_MODE));
      const interactionMode =
        intent.interactionMode ??
        (caller._tag === "agent"
          ? caller.interactionMode
          : (sourceShell?.interactionMode ?? DEFAULT_PROVIDER_INTERACTION_MODE));
      const explicitEffort =
        // A message that goes straight keeps the model of its composer, with any effort.
        assessment.reason === "straight" ||
        intent.effort !== undefined ||
        (input.target.kind === "new" && input.target.explicitEffort === true);
      const fallbackWorkspace = intent.workspaceStrategy ?? { type: "root" as const };
      const creationSource: OrchestrationV2CreationSource =
        caller._tag === "agent" ? "mcp" : (intent.creationSource ?? caller.creationSource);
      const forkRunIds = new Map<string, RunId>();
      for (const { task } of materialized) {
        if (task.destination._tag !== "fork" && task.destination._tag !== "sideChat") continue;
        const isSideChat = task.destination._tag === "sideChat";
        const forkSourceId = destinationThread(task, input, sourceShell?.projectId).sourceThreadId;
        if (forkSourceId === undefined) {
          return yield* operationError("A fork source is required before delivery.");
        }
        const sourceRecords = yield* Effect.exit(threads.getThreadRecords(forkSourceId, ["runs"]));
        if (sourceRecords._tag === "Failure") {
          return yield* operationError("The fork source history is unavailable.");
        }
        const latestStableRun = sourceRecords.value.runs
          .filter((run) => run.status === "completed" && run.checkpointId !== null)
          .toSorted((left, right) => right.ordinal - left.ordinal)[0];
        if (latestStableRun === undefined) {
          if (isSideChat) continue;
          return yield* operationError("The fork source has no completed checkpointed run.");
        }
        forkRunIds.set(task.id, latestStableRun.id);
      }
      const preparedTasks: PreparedTask[] = materialized.map(({ task, text }) => {
        const destination = destinationThread(task, input, sourceShell?.projectId);
        const seed = stableStringify([
          callerKey(caller),
          intent.actionId,
          intent.revision,
          task.id,
        ]);
        const prefix = caller._tag === "agent" ? "mcp:" : "";
        const commandId = CommandId.make(`${prefix}${stableUuid(`${seed}:message-command:0`)}`);
        const isBranch = task.destination._tag === "fork" || task.destination._tag === "sideChat";
        const forkCommandId = isBranch
          ? CommandId.make(`${prefix}${stableUuid(`${seed}:fork-command:0`)}`)
          : undefined;
        const forkRunId = forkRunIds.get(task.id);
        return {
          task: { ...task, environmentId: task.environmentId ?? environmentId },
          text,
          commandId,
          ...(forkCommandId === undefined ? {} : { forkCommandId }),
          ...(forkRunId === undefined ? {} : { forkRunId }),
          seed,
          agent: caller._tag === "agent",
          attempt: 0,
          messageId: MessageId.make(stableUuid(`${seed}:message-id`)),
          ...(isBranch
            ? { targetThreadId: ThreadId.make(stableUuid(`${seed}:fork-thread`)) }
            : destination.threadId === undefined
              ? {}
              : { targetThreadId: destination.threadId }),
          ...(destination.sourceThreadId === undefined
            ? {}
            : { sourceThreadId: destination.sourceThreadId }),
          ...(destination.projectId === undefined ? {} : { projectId: destination.projectId }),
          ...(destination.projectId === undefined
            ? {}
            : { expectedProjectId: destination.projectId }),
          ...(sourceShell === null ? {} : { sourceProjectId: sourceShell.projectId }),
          sourceKind: input.target.kind,
          creationSource,
          runtimeMode,
          interactionMode,
          ...(intent.modelSelection === undefined
            ? {}
            : { intentModelSelection: intent.modelSelection }),
          explicitEffort,
          workspaceStrategy: task.workspaceStrategy ?? fallbackWorkspace,
          wandOverride: intent.wandOverride === true,
          phase: "pending",
          status: "not-sent",
          replayed: false,
          beadsAttempted: false,
        };
      });
      const plan: PreparedPlan = {
        reference,
        callerKey: callerKey(caller),
        originalText: input.text,
        requestFingerprint,
        input,
        assessment: storedAssessment,
        tasks: preparedTasks,
        expiresAt: now + PLAN_TTL_MS,
        ...(revalidate === undefined ? {} : { revalidate }),
        ...(onFirstAccepted === undefined ? {} : { onFirstAccepted }),
        ...(preparedComposer?.recordTasks !== undefined
          ? { recordTasks: preparedComposer.recordTasks }
          : {}),
        validationPassed: false,
        commitStarted: false,
        activeOperations: 0,
        lastUsedAt: now,
        lock: semaphore.withPermit,
      };
      for (const task of preparedTasks) {
        for (const commandId of [
          task.commandId,
          ...(task.forkCommandId ? [task.forkCommandId] : []),
        ]) {
          const receiptExit = yield* Effect.exit(receipts.getByCommandId(commandId));
          if (receiptExit._tag === "Failure") {
            return yield* operationError(
              "Command receipts are unavailable; this action cannot be prepared safely.",
            );
          }
          if (Option.isSome(receiptExit.value)) {
            return yield* operationError(
              "This action version has an existing command receipt and cannot be prepared again.",
            );
          }
        }
      }
      const insertion = yield* Ref.modify(
        plans,
        (current): readonly [PlanInsertion, Map<string, PreparedPlan>] => {
          const duplicate = [...current.values()].find((candidate) =>
            samePreparedAction(candidate, plan.callerKey, intent.actionId, intent.revision),
          );
          const next = new Map(current);
          if (duplicate !== undefined) {
            if (duplicate.requestFingerprint !== requestFingerprint) {
              return [{ _tag: "changed" as const }, current];
            }
            if (duplicate.commitStarted) return [{ _tag: "stale" as const }, current];
            if (duplicate.expiresAt > now) {
              return [
                {
                  _tag: "existing" as const,
                  assessment: duplicate.assessment,
                  reference: duplicate.reference,
                },
                current,
              ];
            }
            if (duplicate.activeOperations > 0) return [{ _tag: "full" as const }, current];
            next.delete(duplicate.reference.preparedId);
          }
          for (const [id, active] of next) {
            const retentionUntil = active.commitStarted
              ? active.expiresAt + PLAN_STATUS_GRACE_MS
              : active.expiresAt;
            if (retentionUntil <= now && active.activeOperations === 0) next.delete(id);
          }
          if (next.size >= MAX_PLANS) {
            const evictable = [...next.entries()]
              .filter(
                ([, candidate]) =>
                  candidate.activeOperations === 0 &&
                  (!candidate.commitStarted ||
                    candidate.tasks.every(({ status }) => status === "accepted") ||
                    candidate.expiresAt + PLAN_STATUS_GRACE_MS <= now),
              )
              .toSorted((left, right) => left[1].lastUsedAt - right[1].lastUsedAt)[0];
            if (evictable === undefined) return [{ _tag: "full" as const }, current];
            next.delete(evictable[0]);
          }
          next.set(reference.preparedId, plan);
          return [{ _tag: "inserted" as const, assessment: storedAssessment, reference }, next];
        },
      );
      if (insertion._tag === "changed") {
        return yield* operationError(
          "This action version was already prepared with different content.",
        );
      }
      if (insertion._tag === "full") {
        return yield* operationError("Delivery is busy; retry with a fresh action version.");
      }
      if (insertion._tag === "stale") {
        return yield* operationError("This action version has already started delivery.");
      }
      if (insertion._tag === "inserted") {
        return { assessment: insertion.assessment, reference: insertion.reference };
      }
      if (insertion._tag === "existing") {
        if (revalidate !== undefined && !(yield* revalidate)) {
          return yield* operationError("The remote destination is no longer eligible.");
        }
        return { assessment: insertion.assessment, reference: insertion.reference };
      }
      return yield* operationError("Delivery plan could not be stored safely.");
    },
  );

  // Status and commit share this pass under the deliver span.
  const reconcileUncertain = Effect.fnUntraced(function* (
    tasks: ReadonlyArray<PreparedTask>,
    caller: DeliveryCaller,
  ) {
    for (const task of tasks) {
      if (task.status !== "uncertain") continue;
      const phase =
        task.phase === "fork-started"
          ? "fork"
          : task.phase === "message-started"
            ? "message"
            : "launch";
      const reconciled = yield* reconcile(toInput(task, caller), phase);
      if (reconciled !== undefined) applyReconcile(task, phase, reconciled);
    }
  });

  const deliver: MagicComposerDelivery["deliver"] = Effect.fn("MagicComposerDelivery.deliver")(
    function* (input, caller) {
      const plan = yield* lookup(input.reference, caller);
      if (plan === undefined) {
        const unknown = input.operation === "status" ? (input.taskIds ?? []) : input.taskIds;
        const tasks = unknown.map((taskId) => ({
          taskId,
          status: "uncertain" as const,
          replayed: false,
          reason: "not_prepared" as const,
        }));
        return {
          reference: input.reference,
          operation: input.operation,
          status: "unavailable",
          replayed: false,
          tasks,
          reason: "not_prepared",
        };
      }
      plan.activeOperations += 1;
      const execute = plan
        .lock(
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            plan.lastUsedAt = now;
            const selectedIds = input.taskIds;
            const selected =
              selectedIds === undefined
                ? [...plan.tasks]
                : selectedIds
                    .map((id) => plan.tasks.find(({ task }) => task.id === id))
                    .filter((task): task is PreparedTask => task !== undefined);
            if (
              selected.length === 0 ||
              selected.length !== (selectedIds?.length ?? selected.length)
            ) {
              return {
                reference: plan.reference,
                operation: input.operation,
                status: "invalid" as const,
                replayed: false,
                tasks: [],
                reason: "invalid_reference" as const,
              };
            }
            const authorized = callerAuthorized(caller);
            const environmentId = yield* environment.getEnvironmentId;
            if (!authorized || environmentId !== caller.environmentId) {
              return {
                reference: plan.reference,
                operation: input.operation,
                status: "invalid" as const,
                replayed: false,
                tasks: selected.map((task) => ({
                  ...resultTask(task),
                  status: "refused" as const,
                })),
                reason: "permission_denied" as const,
              };
            }
            if (
              caller._tag === "agent" &&
              input.operation !== "status" &&
              selected.some(({ task }) => task.destination._tag === "here")
            ) {
              return {
                reference: plan.reference,
                operation: input.operation,
                status: "invalid" as const,
                replayed: false,
                tasks: selected.map((task) => ({
                  ...resultTask(task),
                  status: "refused" as const,
                  reason: "permission_denied" as const,
                })),
                reason: "permission_denied" as const,
              };
            }
            const statusGraceOpen =
              input.operation === "status" &&
              plan.commitStarted &&
              now < plan.expiresAt + PLAN_STATUS_GRACE_MS;
            if (plan.expiresAt <= now && !statusGraceOpen) {
              return {
                reference: plan.reference,
                operation: input.operation,
                status: "expired" as const,
                replayed: selected.every(({ status }) => status === "accepted"),
                tasks: selected.map(resultTask),
                reason: "expired" as const,
              };
            }
            if (input.operation === "status") {
              yield* reconcileUncertain(selected, caller);
              return {
                reference: plan.reference,
                operation: "status" as const,
                status: deliveryRollup(selected, "valid"),
                replayed: selected.some(({ status }) => status === "accepted"),
                tasks: selected.map(resultTask),
              };
            }
            if (
              input.operation === "commit" &&
              plan.validationPassed &&
              sameIds(plan.selectedTaskIds, input.taskIds)
            ) {
              yield* reconcileUncertain(selected, caller);
              if (selected.every(({ status }) => status === "accepted")) {
                return {
                  reference: plan.reference,
                  operation: "commit" as const,
                  status: "committed" as const,
                  replayed: true,
                  tasks: selected.map(resultTask),
                };
              }
            }
            if (input.operation === "validate" || input.operation === "commit") {
              const settings = yield* settingsService.getSettings.pipe(
                Effect.orElseSucceed(() => null),
              );
              const liveComposer =
                settings === null
                  ? undefined
                  : yield* resolveRules(settings, {
                      target: plan.input.target,
                      projectId: plan.input.intent?.projectId,
                    });
              const liveRevision =
                liveComposer === undefined
                  ? undefined
                  : computeMagicComposerRulesRevision(liveComposer);
              if (
                plan.assessment.rulesRevision !== undefined &&
                plan.assessment.rulesRevision !== liveRevision
              ) {
                return invalid(plan, input.operation, selected, "stale_action");
              }
              if (
                liveComposer !== undefined &&
                selected.some(
                  ({ task }) => !isDestinationAllowed(liveComposer, task.destination._tag),
                )
              ) {
                return invalid(plan, input.operation, selected, "stale_action");
              }
              if (
                (plan.assessment.needsConfirmation === true ||
                  (liveComposer !== undefined && isAlwaysConfirmed(liveComposer))) &&
                input.confirmed !== true
              ) {
                return invalid(plan, input.operation, selected, "permission_denied");
              }
            }
            if (input.operation === "validate") {
              if (
                plan.commitStarted ||
                (plan.selectedTaskIds !== undefined &&
                  !sameIds(plan.selectedTaskIds, input.taskIds))
              ) {
                return invalid(plan, input.operation, selected, "stale_action");
              }
              const reason = yield* validateAll(plan, selected, caller);
              if (reason !== undefined) return invalid(plan, input.operation, selected, reason);
              plan.selectedTaskIds = [...input.taskIds];
              plan.validationPassed = true;
              return {
                reference: plan.reference,
                operation: "validate" as const,
                status: "valid" as const,
                replayed: false,
                tasks: selected.map(resultTask),
              };
            }
            if (!plan.validationPassed || !sameIds(plan.selectedTaskIds, input.taskIds)) {
              return invalid(plan, input.operation, selected, "not_prepared");
            }
            if (selected.some(({ status }) => status === "uncertain" || status === "refused")) {
              return invalid(plan, input.operation, selected, "delivery_uncertain");
            }
            const commitEffect = Effect.gen(function* () {
              const preflight = yield* validateAll(
                plan,
                selected.filter(({ status }) => status !== "accepted"),
                caller,
              );
              if (preflight !== undefined) return { _tag: "invalid" as const, reason: preflight };
              plan.commitStarted = true;
              let hasInterveningWrite = false;
              for (const task of selected) {
                if (task.status === "accepted") {
                  hasInterveningWrite = true;
                  continue;
                }
                const attempt = yield* commitTask(task, caller, plan, hasInterveningWrite);
                applyAttempt(task, attempt);
                hasInterveningWrite = true;
                if (attempt.status !== "accepted") break;
              }
              return { _tag: "committed" as const, tasks: selected };
            });
            const commitCommand =
              caller._tag === "agent"
                ? Effect.provideService(startup.enqueueCommand(commitEffect), DispatchModeLimit, {
                    runtimeMode: caller.runtimeMode,
                    interactionMode: caller.interactionMode,
                  })
                : startup.enqueueCommand(commitEffect);
            const result = yield* commitCommand;
            if (result._tag === "invalid")
              return invalid(plan, input.operation, selected, result.reason);
            const committed = result.tasks;
            const status = deliveryRollup(committed, "invalid");
            return {
              reference: plan.reference,
              operation: "commit" as const,
              status,
              replayed: committed.some(({ replayed }) => replayed),
              tasks: committed.map(resultTask),
              ...(status === "committed"
                ? {}
                : {
                    reason: committed.some((task) => task.status === "uncertain")
                      ? ("delivery_uncertain" as const)
                      : ("launch_failed" as const),
                  }),
            };
          }),
        )
        .pipe(
          Effect.orElseSucceed(() => ({
            reference: input.reference,
            operation: input.operation,
            status: "unavailable" as const,
            replayed: false,
            tasks: (input.taskIds ?? []).map((taskId) => ({
              taskId,
              status: "uncertain" as const,
              replayed: false,
              reason: "delivery_uncertain" as const,
            })),
            reason: "delivery_uncertain" as const,
          })),
          Effect.ensuring(Effect.sync(() => (plan.activeOperations -= 1))),
        );
      return yield* execute;
    },
  );

  const readAgentProposal: MagicComposerDelivery["readAgentProposal"] = Effect.fn(
    "MagicComposerDelivery.readAgentProposal",
  )(function* (reference, caller, originalText) {
    if (caller._tag !== "agent") return undefined;
    const plan = yield* lookup(reference, caller);
    if (
      plan === undefined ||
      plan.originalText !== originalText ||
      plan.commitStarted ||
      plan.expiresAt <= (yield* Clock.currentTimeMillis)
    ) {
      return undefined;
    }
    return plan.assessment;
  });

  function toInput(task: PreparedTask, caller: DeliveryCaller): DeliveryTaskInput {
    return {
      task: task.task,
      text: task.text,
      commandId: task.commandId,
      ...(task.forkCommandId === undefined ? {} : { forkCommandId: task.forkCommandId }),
      ...(task.forkRunId === undefined ? {} : { forkRunId: task.forkRunId }),
      messageId: task.messageId,
      ...(task.targetThreadId === undefined ? {} : { targetThreadId: task.targetThreadId }),
      ...(task.sourceThreadId === undefined ? {} : { sourceThreadId: task.sourceThreadId }),
      ...(task.projectId === undefined ? {} : { projectId: task.projectId }),
      ...(task.expectedProjectId === undefined
        ? {}
        : { expectedProjectId: task.expectedProjectId }),
      ...(task.sourceProjectId === undefined ? {} : { sourceProjectId: task.sourceProjectId }),
      sourceKind: task.sourceKind,
      creationSource: task.creationSource,
      runtimeMode: task.runtimeMode,
      interactionMode: task.interactionMode,
      ...(task.intentModelSelection === undefined
        ? {}
        : { intentModelSelection: task.intentModelSelection }),
      explicitEffort: task.explicitEffort,
      workspaceStrategy: task.workspaceStrategy,
      wandOverride: task.wandOverride,
      caller,
    };
  }

  function applyAttempt(task: PreparedTask, attempt: DeliveryAttempt): void {
    task.status = attempt.status === "accepted" ? "accepted" : attempt.status;
    if (attempt.status === "not-sent") rotateCommandIds(task);
    if (attempt.status === "accepted") {
      task.threadId = attempt.threadId;
      task.replayed ||= attempt.replayed === true;
      task.phase = task.phase === "fork-started" ? "fork-accepted" : "done";
    }
  }

  function rotateCommandIds(task: PreparedTask): void {
    task.attempt += 1;
    const prefix = task.agent ? "mcp:" : "";
    if (task.phase === "fork-started" && task.forkCommandId !== undefined) {
      task.forkCommandId = CommandId.make(
        `${prefix}${stableUuid(`${task.seed}:fork-command:${task.attempt}`)}`,
      );
      return;
    }
    task.commandId = CommandId.make(
      `${prefix}${stableUuid(`${task.seed}:message-command:${task.attempt}`)}`,
    );
    task.messageId = MessageId.make(stableUuid(`${task.seed}:message-id:${task.attempt}`));
  }

  function applyReconcile(
    task: PreparedTask,
    phase: "launch" | "fork" | "message",
    attempt: DeliveryAttempt,
  ): void {
    if (phase === "fork" && attempt.status === "accepted") {
      task.phase = "fork-accepted";
      task.status = "not-sent";
      task.threadId = attempt.threadId;
      task.replayed = true;
      return;
    }
    applyAttempt(task, attempt);
  }

  function invalid(
    plan: PreparedPlan,
    operation: MagicComposerDeliverInput["operation"],
    tasks: ReadonlyArray<PreparedTask>,
    reason: MagicComposerDeliveryReason,
  ): MagicComposerDeliverResult {
    return {
      reference: plan.reference,
      operation,
      status: "invalid",
      replayed: false,
      tasks: tasks.map((task) => ({ ...resultTask(task), reason })),
      reason,
    };
  }

  const validateAll = Effect.fn("MagicComposerDelivery.validateAll")(function* (
    plan: PreparedPlan,
    tasks: ReadonlyArray<PreparedTask>,
    caller: DeliveryCaller,
  ): Effect.fn.Return<MagicComposerDeliveryReason | undefined> {
    if (plan.revalidate !== undefined && !(yield* plan.revalidate)) return "environment_changed";
    for (const task of tasks) {
      const reason = yield* validateTask(toInput(task, caller));
      if (reason !== undefined) return reason;
    }
    return undefined;
  });

  // Launch and message spans already cover the attempt; this marks the phase and records Beads.
  const finishPrepared = Effect.fnUntraced(function* <E, R>(
    task: PreparedTask,
    caller: DeliveryCaller,
    plan: PreparedPlan,
    phase: "launch-started" | "message-started",
    attempt: Effect.Effect<DeliveryAttempt, E, R>,
  ) {
    task.phase = phase;
    task.status = "uncertain";
    const result = yield* attempt;
    yield* afterFirstAccepted(task, caller, plan, result);
    return result;
  });

  const commitTask = Effect.fn("MagicComposerDelivery.commitTask")(function* (
    task: PreparedTask,
    caller: DeliveryCaller,
    plan: PreparedPlan,
    validateBeforeWrite: boolean,
  ): Effect.fn.Return<DeliveryAttempt> {
    const input = toInput(task, caller);
    if (validateBeforeWrite) {
      const validation = yield* validateTask(input);
      if (validation !== undefined) return { status: "refused", reason: validation };
    }
    if (task.task.destination._tag === "new") {
      return yield* finishPrepared(
        task,
        caller,
        plan,
        "launch-started",
        launchNew(input, plan.input.intent?.entryPoint),
      );
    }
    if (task.task.destination._tag === "fork" || task.task.destination._tag === "sideChat") {
      if (task.phase !== "fork-accepted" && task.phase !== "message-started") {
        task.phase = "fork-started";
        task.status = "uncertain";
        const fork = yield* forkTask(input);
        if (fork.status !== "accepted") return fork;
        task.phase = "fork-accepted";
        task.threadId = fork.threadId;
        task.replayed ||= fork.replayed === true;
      }
      if (task.threadId === undefined) return uncertainDelivery;
      const messageValidation = yield* validateTask(input);
      if (messageValidation !== undefined) {
        return { status: "refused", reason: messageValidation };
      }
      return yield* finishPrepared(
        task,
        caller,
        plan,
        "message-started",
        dispatchMessage({ ...input, threadId: task.threadId }),
      );
    }
    if (task.targetThreadId === undefined)
      return { status: "refused", reason: "target_unavailable" };
    return yield* finishPrepared(
      task,
      caller,
      plan,
      "message-started",
      dispatchMessage({ ...input, threadId: task.targetThreadId }),
    );
  });

  function afterFirstAccepted(
    task: PreparedTask,
    caller: DeliveryCaller,
    plan: PreparedPlan,
    attempt: DeliveryAttempt,
  ): Effect.Effect<void> {
    if (
      attempt.status !== "accepted" ||
      task.beadsAttempted ||
      task.projectId === undefined ||
      attempt.replayed === true ||
      plan.onFirstAccepted === undefined
    ) {
      return Effect.void;
    }
    const threadId = attempt.threadId;
    const projectId = task.projectId;
    const record = plan.onFirstAccepted;
    return Effect.gen(function* () {
      const settings = yield* settingsService.getSettings.pipe(Effect.orElseSucceed(() => null));
      const recordTasks =
        settings === null
          ? plan.recordTasks
          : (yield* resolveRules(settings, {
              target: plan.input.target,
              projectId: plan.input.intent?.projectId,
            })).recordTasks;
      if (recordTasks === false) return;
      const destination = task.task.destination._tag;
      const legacy =
        recordTasks === undefined &&
        caller._tag === "user" &&
        (destination === "new" ||
          destination === "fork" ||
          destination === "sideChat" ||
          destination === "thread" ||
          destination === "here");
      if (recordTasks !== true && !legacy) return;
      task.beadsAttempted = true;
      yield* record({
        projectId,
        threadId,
        messageId: task.messageId,
        title: task.task.title,
      }).pipe(
        Effect.map((outcome) => {
          task.beadsOutcome = outcome;
        }),
        Effect.catch(() => Effect.sync(() => (task.beadsOutcome = { status: "uncertain" }))),
      );
    });
  }

  return { reuseAssessment, prepare, deliver, readAgentProposal } satisfies MagicComposerDelivery;
});

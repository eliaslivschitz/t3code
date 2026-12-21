import {
  DECISION_ENGINE_LIMITS,
  DecisionEngineError,
  MAGIC_COMPOSER_HISTORY_MAX_ENTRIES,
  MagicComposerHistoryEntry,
  type DecisionEngineDecideInput,
  type DecisionEngineDecideResult,
  type MagicComposerBacktestInput,
  type MagicComposerBacktestResult,
  type MagicComposerCandidateInput,
  type MagicComposerCandidateResult,
  type MagicComposerAssessInput,
  type MagicComposerAssessResult,
  type MagicComposerDeliverInput,
  type MagicComposerDeliverResult,
  type MagicComposerDraftFill,
  type MagicComposerHistoryInput,
  type MagicComposerHistoryResult,
  MagicComposerOperationError,
  type MagicComposerPrepareNewInput,
  type MagicComposerPrepareNewResult,
  type MagicComposerPreparedActionRef,
  type MagicComposerRouteTask,
  type MagicComposerSegment,
  type MagicComposerSettings,
  type ModelSelection,
  type MessageId,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ThreadId,
  resolveProjectProviderInstanceEnabled,
} from "@t3tools/contracts";
import { shouldSkipMagicAssess } from "@t3tools/shared/magicComposer";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import { makeDefaultAgentRunner, MagicComposerAgent } from "./agent.ts";
import {
  decisionChoosesForbiddenDestination,
  enforceAssessmentRules,
  enforceNoDecisionPolicy,
  computeMagicComposerRulesRevision,
  resolveActivePipeline,
} from "./rules.ts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { hashTelemetryId } from "@t3tools/shared/telemetryId";

import { ContinuityMemoryService } from "../continuityMemory/ContinuityMemoryService.ts";
import * as BeadsService from "../beads/BeadsService.ts";
import * as ServerConfig from "../config.ts";
import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { backtestCandidates, openingUserText, scoreSample, summarizeBacktest } from "./backtest.ts";
import {
  buildExecOptions,
  buildRoutePlan,
  describeRouteDestination,
  execSelectionWithEffort,
  isExecSelectionAvailable,
  previewOf,
  publicRouteChoices,
  rankExecModels,
  readRouteAnswers,
  type RouteContext,
  type RoutePlan,
  type RouteProject,
  type RouteThread,
} from "./routing.ts";
import { buildBoundaryPlan, readBoundaryPlan } from "./segments.ts";
import * as MagicComposerDelivery from "./delivery.ts";
import * as MagicComposerCandidates from "./candidates.ts";

type DeliveryCaller = MagicComposerDelivery.DeliveryCaller;

const isT3CodeRepository = (project: {
  readonly repositoryIdentity?: { readonly canonicalKey: string } | null | undefined;
}): boolean => project.repositoryIdentity?.canonicalKey.endsWith("/t3code") === true;

/** Memory gets this long; the recall keeps running and fills its cache for the next send. */
const MEMORY_WAIT_MS = 1_200;
const BACKTEST_DEFAULT_SAMPLES = 10;
const isDecisionEngineError = Schema.is(DecisionEngineError);

function sendResult(
  startedAt: number,
  nowMs: number,
  reason: string,
  extra?: Partial<
    Pick<MagicComposerAssessResult, "confidence" | "engine" | "tasks" | "modelRanking">
  >,
): MagicComposerAssessResult {
  return {
    outcome: "send",
    segments: [],
    latencyMs: Math.max(0, nowMs - startedAt),
    reason,
    ...(extra?.confidence !== undefined ? { confidence: extra.confidence } : {}),
    ...(extra?.engine !== undefined ? { engine: extra.engine } : {}),
    ...(extra?.tasks !== undefined ? { tasks: extra.tasks } : {}),
    ...(extra?.modelRanking !== undefined ? { modelRanking: extra.modelRanking } : {}),
  };
}

function isRoutableThread(shell: OrchestrationV2ThreadShell): boolean {
  return (
    shell.archivedAt === null &&
    shell.lineage.relationshipToParent !== "subagent" &&
    shell.lineage.workflowStep !== true
  );
}

function toRouteThread(shell: OrchestrationV2ThreadShell): RouteThread {
  return { id: shell.id, title: shell.title, preview: previewOf(shell.latestVisibleMessage?.text) };
}

/** A new-thread draft fills only what the user has not picked by hand. */
function draftFillFor(
  tasks: ReadonlyArray<MagicComposerRouteTask>,
  target: Extract<MagicComposerAssessInput["target"], { readonly kind: "new" }>,
): MagicComposerDraftFill | undefined {
  const [only] = tasks;
  if (tasks.length !== 1 || only === undefined || only.destination._tag !== "new") {
    return undefined;
  }
  const fill: MagicComposerDraftFill = {
    ...(!target.explicitProject && only.destination.projectId !== target.projectId
      ? { projectId: only.destination.projectId }
      : {}),
    ...(!target.explicitModel && only.modelSelection !== undefined
      ? { modelSelection: only.modelSelection }
      : {}),
  };
  return Object.keys(fill).length > 0 ? fill : undefined;
}

export class MagicComposer extends Context.Service<
  MagicComposer,
  {
    readonly assess: (
      input: MagicComposerAssessInput,
      caller?: DeliveryCaller,
    ) => Effect.Effect<MagicComposerAssessResult, MagicComposerOperationError>;
    readonly deliver: (
      input: MagicComposerDeliverInput,
      caller: DeliveryCaller,
    ) => Effect.Effect<MagicComposerDeliverResult>;
    readonly candidate: (
      input: MagicComposerCandidateInput,
      caller: DeliveryCaller,
    ) => Effect.Effect<MagicComposerCandidateResult, MagicComposerOperationError>;
    readonly prepareNew: (
      input: MagicComposerPrepareNewInput,
      caller: DeliveryCaller,
    ) => Effect.Effect<MagicComposerPrepareNewResult, MagicComposerOperationError>;
    readonly readAgentProposal: (
      reference: MagicComposerPreparedActionRef,
      caller: DeliveryCaller,
      originalText: string,
    ) => Effect.Effect<MagicComposerAssessResult | undefined>;
    readonly suggestAgentModel: (input: {
      readonly projectId: ProjectId;
      readonly text: string;
      readonly providerInstanceId?: ProviderInstanceId;
      readonly driverKind?: ProviderDriverKind;
    }) => Effect.Effect<ModelSelection | undefined>;
    /**
     * Replays the opening message of recent user-started threads in `projectId` and its system
     * projects as a draft written in `projectId`, and checks each lands in its real project.
     */
    readonly backtest: (
      input: MagicComposerBacktestInput & { readonly projectId: ProjectId },
    ) => Effect.Effect<MagicComposerBacktestResult, MagicComposerOperationError>;
    readonly history: (
      input: MagicComposerHistoryInput,
    ) => Effect.Effect<MagicComposerHistoryResult, MagicComposerOperationError>;
  }
>()("t3/magicComposer/MagicComposer") {}

const HISTORY_FILENAME = "magic-composer-history.json";
const HistoryFileJson = Schema.fromJsonString(Schema.Array(MagicComposerHistoryEntry));
const decodeHistoryFile = Schema.decodeUnknownOption(HistoryFileJson);
const encodeHistoryFile = Schema.encodeSync(HistoryFileJson);

const make = Effect.fn("MagicComposer.make")(function* () {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
  const decisionEngine = yield* DecisionEngine.DecisionEngine;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const memory = yield* Effect.serviceOption(ContinuityMemoryService);
  const beads = yield* Effect.serviceOption(BeadsService.BeadsService);
  const providedAgent = yield* Effect.serviceOption(MagicComposerAgent);
  const textGenerators = yield* Effect.serviceOption(TextGenerators.TextGenerators);
  const textGeneration = yield* Effect.serviceOption(TextGeneration.TextGeneration);
  const serverConfig = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const fileSystem = yield* Effect.serviceOption(FileSystem.FileSystem);
  const pathService = yield* Effect.serviceOption(Path.Path);
  const historyStorage =
    Option.isSome(serverConfig) &&
    serverConfig.value.stateDir.length > 0 &&
    Option.isSome(fileSystem) &&
    Option.isSome(pathService)
      ? {
          fs: fileSystem.value,
          dir: serverConfig.value.stateDir,
          filePath: pathService.value.join(serverConfig.value.stateDir, HISTORY_FILENAME),
          tmpPath: pathService.value.join(serverConfig.value.stateDir, `${HISTORY_FILENAME}.tmp`),
          writeLock: Semaphore.makeUnsafe(1),
        }
      : null;
  const initialHistory =
    historyStorage === null
      ? []
      : yield* historyStorage.fs.readFileString(historyStorage.filePath).pipe(
          Effect.map((raw) =>
            Option.getOrElse(decodeHistoryFile(raw), () => []).slice(
              0,
              MAGIC_COMPOSER_HISTORY_MAX_ENTRIES,
            ),
          ),
          Effect.orElseSucceed(() => []),
        );
  const persistHistory = (entries: ReadonlyArray<MagicComposerHistoryEntry>) =>
    historyStorage === null
      ? Effect.void
      : historyStorage.writeLock.withPermits(1)(
          historyStorage.fs.makeDirectory(historyStorage.dir, { recursive: true }).pipe(
            Effect.andThen(
              historyStorage.fs.writeFileString(historyStorage.tmpPath, encodeHistoryFile(entries)),
            ),
            Effect.andThen(
              historyStorage.fs.rename(historyStorage.tmpPath, historyStorage.filePath),
            ),
            Effect.catchCause((cause) =>
              Effect.logWarning("MagicComposer: failed to persist history", cause),
            ),
          ),
        );
  const agentRunner = Option.match(providedAgent, {
    onNone: () => makeDefaultAgentRunner({ textGenerators, textGeneration }),
    onSome: (agent) => agent,
  });
  const delivery = yield* MagicComposerDelivery.makeDelivery;
  const candidates = yield* MagicComposerCandidates.makeCandidates();
  const historyEntries = yield* Ref.make<ReadonlyArray<MagicComposerHistoryEntry>>(initialHistory);
  let historySequence = initialHistory.reduce((max, entry) => {
    const suffix = Number.parseInt(entry.id.slice(entry.id.lastIndexOf("-") + 1), 10);
    return Number.isFinite(suffix) && suffix > max ? suffix : max;
  }, 0);
  const recordHistory = (
    input: MagicComposerAssessInput,
    result: MagicComposerAssessResult,
  ): Effect.Effect<void> => {
    if (
      input.intent === undefined ||
      input.dryRun === true ||
      result.reason === "disabled" ||
      result.reason === "short_text"
    ) {
      return Effect.void;
    }
    return Clock.currentTimeMillis.pipe(
      Effect.flatMap((nowMs) => {
        historySequence += 1;
        const entry: MagicComposerHistoryEntry = {
          id: `${nowMs}-${historySequence}`,
          recordedAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs)),
          targetKind: input.target.kind,
          ...(input.intent?.source !== undefined ? { source: input.intent.source } : {}),
          outcome: result.outcome,
          ...(result.disposition !== undefined ? { disposition: result.disposition } : {}),
          ...(result.reason !== undefined ? { reason: result.reason } : {}),
          ...(result.confidence !== undefined ? { confidence: result.confidence } : {}),
          latencyMs: Math.max(0, Math.round(result.latencyMs)),
          ...(result.rulesRevision !== undefined ? { rulesRevision: result.rulesRevision } : {}),
          taskCount: result.tasks?.length ?? result.segments.length,
          tasks: (result.tasks ?? []).map((task) => ({
            id: task.id,
            destination: task.destination,
            ...(task.relation !== undefined ? { relation: task.relation } : {}),
            ...(task.dependsOn !== undefined ? { dependsOn: task.dependsOn } : {}),
            ...(task.modelSelection !== undefined ? { modelSelection: task.modelSelection } : {}),
            ...(task.workspaceStrategy !== undefined
              ? { workspaceStrategy: task.workspaceStrategy }
              : {}),
            confidence: task.confidence,
          })),
          ...(result.decisions !== undefined ? { decisions: result.decisions } : {}),
        };
        return Ref.updateAndGet(historyEntries, (entries) =>
          [entry, ...entries].slice(0, MAGIC_COMPOSER_HISTORY_MAX_ENTRIES),
        ).pipe(Effect.flatMap(persistHistory));
      }),
    );
  };
  const environmentId = yield* serverEnvironment.getEnvironmentId;
  const operationError = (message: string) => new MagicComposerOperationError({ message });
  const requireLocalUser = (caller: DeliveryCaller) =>
    caller._tag === "user" && caller.environmentId === environmentId
      ? Effect.void
      : Effect.fail(operationError("This Magic Composer action is not authorized here."));
  const callerKey = (caller: DeliveryCaller) =>
    caller._tag === "user"
      ? caller.sessionId
      : `${caller.providerSessionId}:${caller.runId}:${caller.threadId}`;
  const onFirstAccepted = () => {
    return (input: {
      readonly projectId: ProjectId;
      readonly threadId: ThreadId;
      readonly messageId: MessageId;
      readonly title: string;
    }) => {
      const createTask = Option.isSome(beads) ? beads.value.createMagicComposerTask : undefined;
      return createTask === undefined
        ? Effect.succeed({ status: "not-created" as const })
        : createTask(input);
    };
  };

  /** Settings with no system project picked route to T3 Code when it is a project here. */
  const withSystemProjects = Effect.fn("MagicComposer.withSystemProjects")(function* (
    settings: MagicComposerSettings,
  ) {
    if (
      settings.systemProjectIds.length > 0 ||
      (settings.allowedDestinations !== undefined &&
        !settings.allowedDestinations.includes("new") &&
        !settings.allowedDestinations.includes("thread"))
    ) {
      return settings;
    }
    const shells = yield* projectStore.listShells().pipe(Effect.orElseSucceed(() => []));
    const t3 = shells.find(isT3CodeRepository);
    return t3 === undefined ? settings : { ...settings, systemProjectIds: [t3.id] };
  });

  const decide = (request: DecisionEngineDecideInput) =>
    decisionEngine.decide(request).pipe(
      Effect.match({
        onFailure: (error) => ({
          ok: false as const,
          reason:
            isDecisionEngineError(error) && error.reason === "not_configured"
              ? ("not_configured" as const)
              : ("timeout_or_error" as const),
        }),
        onSuccess: (decision) => ({ ok: true as const, decision }),
      }),
    );

  const gatherContext = Effect.fn("MagicComposer.gatherContext")(function* (input: {
    readonly text: string;
    readonly currentProjectId: ProjectId;
    readonly currentThreadId: ThreadId | null;
    readonly settings: MagicComposerSettings;
    readonly excludeThreadId: ThreadId | null;
  }) {
    const projectIds = [
      input.currentProjectId,
      ...input.settings.systemProjectIds.filter((id) => id !== input.currentProjectId),
    ];
    const memoryFiber = yield* (
      input.settings.useMemory === false || Option.isNone(memory)
        ? Effect.succeed("")
        : memory.value.recallForRouting({ text: input.text, projectId: input.currentProjectId })
    ).pipe(Effect.forkDetach);
    const [shells, threadsByProject, currentShell, providers] = yield* Effect.all(
      [
        projectStore.listShells({ projectIds }).pipe(Effect.orElseSucceed(() => [])),
        Effect.forEach(projectIds, (projectId) =>
          threadManagement
            .getShellSnapshot({ location: "active", projectId, unsettledOnly: true })
            .pipe(
              Effect.map((snapshot) =>
                snapshot.threads
                  .filter((shell) => isRoutableThread(shell) && shell.id !== input.excludeThreadId)
                  .toSorted(
                    (a, b) =>
                      DateTime.toEpochMillis(b.updatedAt) - DateTime.toEpochMillis(a.updatedAt),
                  )
                  .map(toRouteThread),
              ),
              Effect.orElseSucceed(() => [] as ReadonlyArray<RouteThread>),
            ),
        ),
        input.currentThreadId === null
          ? Effect.succeed(null)
          : threadManagement
              .getThreadShell(input.currentThreadId)
              .pipe(Effect.orElseSucceed(() => null)),
        providerRegistry.getProviders.pipe(Effect.orElseSucceed(() => [])),
      ],
      { concurrency: "unbounded" },
    );
    const now = yield* Clock.currentTimeMillis;
    const memoryText = yield* Fiber.join(memoryFiber).pipe(
      Effect.timeoutOption(Duration.millis(MEMORY_WAIT_MS)),
      Effect.map(Option.getOrElse(() => "")),
    );
    const projects: RouteProject[] = projectIds.flatMap((projectId, index) => {
      const shell = shells.find((candidate) => candidate.id === projectId);
      return shell === undefined
        ? []
        : [
            {
              id: projectId,
              title: shell.title,
              isSystem: input.settings.systemProjectIds.includes(projectId),
              threads: threadsByProject[index] ?? [],
            },
          ];
    });
    const context: RouteContext = {
      currentThread: currentShell === null ? null : toRouteThread(currentShell),
      allowSideChat:
        currentShell !== null &&
        !currentShell.lineage.sideChat &&
        currentShell.lineage.relationshipToParent !== "subagent" &&
        currentShell.delegatedFrom === undefined,
      currentProjectId: input.currentProjectId,
      projects,
      memory: memoryText,
      instructions: input.settings.instructions,
      projectInstructions: input.settings.projectInstructions,
      modelInstructions: input.settings.modelInstructions,
      execOptions: buildExecOptions({
        rotation: input.settings.modelRotation,
        providers,
        allowedEfforts: input.settings.allowedEfforts,
        now,
      }),
    };
    return { ...context, providerSnapshots: providers, now };
  });

  const route = Effect.fn("MagicComposer.route")(function* (
    input: MagicComposerAssessInput,
    startedAt: number,
    excludeThreadId: ThreadId | null = null,
    allowUserOverride = false,
    agentCallerThreadId?: ThreadId,
    modelFilter?: {
      readonly providerInstanceId?: ProviderInstanceId;
      readonly driverKind?: ProviderDriverKind;
    },
  ) {
    const target = input.target;
    const versioned = input.intent !== undefined || input.dryRun === true;
    const identity =
      input.intent === undefined
        ? {}
        : {
            actionId: input.intent.actionId,
            revision: input.intent.revision,
            environmentId: input.intent.environmentId,
          };
    const settings = yield* settingsService.getSettings.pipe(Effect.orElseSucceed(() => null));
    const mc = settings?.magicComposer;
    const enabled = target.kind === "existing" ? mc?.enabled : mc?.newThreadEnabled;
    const wandOverride =
      allowUserOverride && input.intent?.wandOverride === true && input.intent.source === "user";
    const decisions: NonNullable<MagicComposerAssessResult["decisions"]>[number][] = [];
    if (mc === undefined || (input.dryRun !== true && enabled !== true && !wandOverride)) {
      return {
        ...sendResult(startedAt, yield* Clock.currentTimeMillis, "disabled"),
        ...identity,
        ...(versioned ? { decisions } : {}),
      };
    }
    if (shouldSkipMagicAssess(input.text, target.kind)) {
      return {
        ...sendResult(startedAt, yield* Clock.currentTimeMillis, "short_text"),
        ...identity,
        ...(versioned ? { decisions } : {}),
      };
    }
    const stageStop = Effect.fn("MagicComposer.stageStop")(function* (reason: string) {
      const nowMs = yield* Clock.currentTimeMillis;
      if (!versioned && mc.onNoDecision === undefined) {
        return {
          _tag: "result" as const,
          result: { ...sendResult(startedAt, nowMs, reason), ...identity },
        };
      }
      const policy = enforceNoDecisionPolicy({
        settings: mc,
        dryRun: input.dryRun === true,
        reason,
        startedAt,
        nowMs,
        decisions: versioned ? decisions : undefined,
        identity,
      });
      return policy._tag === "fail"
        ? { _tag: "fail" as const, message: policy.message }
        : { _tag: "result" as const, result: policy.result };
    });

    const currentShell =
      target.kind === "existing"
        ? yield* threadManagement
            .getThreadShell(target.threadId)
            .pipe(Effect.orElseSucceed(() => null))
        : null;
    const currentProjectId =
      target.kind === "existing" ? currentShell?.projectId : target.projectId;
    if (currentProjectId === undefined) {
      if (versioned && !input.dryRun) {
        return yield* new MagicComposerOperationError({
          message: "The selected thread is no longer available.",
        });
      }
      return {
        ...sendResult(startedAt, yield* Clock.currentTimeMillis, "no_project"),
        ...identity,
        ...(versioned ? { decisions } : {}),
      };
    }

    type GatheredContext = Effect.Success<ReturnType<typeof gatherContext>>;
    const prepareRouteContext = (context: GatheredContext) => {
      const filteredExecOptions =
        modelFilter === undefined
          ? context.execOptions
          : context.execOptions.filter((option) => {
              const provider = context.providerSnapshots.find(
                (candidate) => candidate.instanceId === option.selection.instanceId,
              );
              return (
                (modelFilter.providerInstanceId === undefined ||
                  option.selection.instanceId === modelFilter.providerInstanceId) &&
                (modelFilter.driverKind === undefined ||
                  provider?.driver === modelFilter.driverKind)
              );
            });
      const routeBaseContext = {
        ...(target.kind === "new" && target.explicitProject === true
          ? {
              ...context,
              currentProjectId,
              projects: context.projects.filter((project) => project.id === target.projectId),
            }
          : context),
        execOptions: filteredExecOptions,
        ...(agentCallerThreadId === undefined ? {} : { allowFork: false as const }),
        ...(mc.allowedDestinations !== undefined
          ? { allowedDestinations: mc.allowedDestinations }
          : {}),
        ...(input.intent?.requestKind !== undefined
          ? { requestKind: input.intent.requestKind }
          : {}),
        ...(input.intent?.hasAttachments === true ? { hasAttachments: true as const } : {}),
      };
      if (
        target.kind === "new" &&
        target.explicitProject === true &&
        routeBaseContext.projects.length === 0
      ) {
        return { _tag: "no_project" as const };
      }
      let extraConfirmation = false;
      const explicitModel =
        (target.kind === "new" && target.explicitModel === true) ||
        (target.kind === "existing" && allowUserOverride)
          ? input.intent?.modelSelection
          : undefined;
      const manualEffort = versioned ? input.intent?.effort : undefined;
      const explicitEffort =
        manualEffort !== undefined || (target.kind === "new" && target.explicitEffort === true);
      const allowedEfforts = explicitEffort ? undefined : mc.allowedEfforts;
      const effortSelection =
        explicitModel !== undefined && input.intent?.effort !== undefined
          ? execSelectionWithEffort(context.providerSnapshots, explicitModel, input.intent.effort)
          : undefined;
      const invalidExplicitEffort =
        explicitModel !== undefined &&
        input.intent?.effort !== undefined &&
        effortSelection === undefined;
      const explicitSelection =
        explicitModel === undefined
          ? undefined
          : invalidExplicitEffort
            ? undefined
            : (effortSelection ?? explicitModel);
      if (
        versioned &&
        explicitModel !== undefined &&
        ((input.intent?.effort !== undefined && effortSelection === undefined) ||
          explicitSelection === undefined ||
          !isExecSelectionAvailable(
            context.providerSnapshots,
            explicitSelection,
            context.now,
            allowedEfforts,
          ))
      ) {
        extraConfirmation = true;
      }
      const candidateSelections =
        explicitModel === undefined
          ? routeBaseContext.execOptions
          : explicitSelection === undefined
            ? []
            : [{ selection: explicitSelection }];
      const selectionAllowedInProject = (selection: ModelSelection, projectId: ProjectId) =>
        settings !== null &&
        isExecSelectionAvailable(
          context.providerSnapshots,
          selection,
          context.now,
          allowedEfforts,
        ) &&
        resolveProjectProviderInstanceEnabled(settings, projectId, selection.instanceId);
      const eligibleProjects = routeBaseContext.projects.filter((project) =>
        candidateSelections.some(({ selection }) =>
          selectionAllowedInProject(selection, project.id),
        ),
      );
      const commonOptions =
        explicitModel !== undefined
          ? []
          : routeBaseContext.execOptions.filter((option) =>
              eligibleProjects.every((project) =>
                selectionAllowedInProject(option.selection, project.id),
              ),
            );
      const availableNewProjectIds = new Set(
        eligibleProjects.length > 0 && (explicitModel !== undefined || commonOptions.length > 0)
          ? eligibleProjects.map((project) => project.id)
          : [],
      );
      const availableExecOptions = availableNewProjectIds.size === 0 ? [] : commonOptions;
      const effortOptions =
        manualEffort === undefined || explicitModel !== undefined
          ? availableExecOptions
          : availableExecOptions.filter((option) =>
              option.selection.options?.some((selected) => selected.value === manualEffort),
            );
      if (manualEffort !== undefined && explicitModel === undefined && effortOptions.length === 0) {
        extraConfirmation = true;
      }
      const routeContext: RouteContext =
        explicitModel !== undefined
          ? { ...routeBaseContext, execOptions: [], availableNewProjectIds }
          : manualEffort === undefined
            ? { ...routeBaseContext, execOptions: availableExecOptions, availableNewProjectIds }
            : {
                ...routeBaseContext,
                execOptions: effortOptions,
                availableNewProjectIds,
              };
      return {
        _tag: "ok" as const,
        routeContext,
        explicitSelection,
        availableNewProjectIds,
        allowedEfforts,
        extraConfirmation,
      };
    };

    const finalizeTasks = (params: {
      readonly context: GatheredContext;
      readonly routeContext: RouteContext;
      readonly explicitSelection: ModelSelection | undefined;
      readonly availableNewProjectIds: ReadonlySet<ProjectId>;
      readonly allowedEfforts: MagicComposerSettings["allowedEfforts"] | undefined;
      readonly destinationIds: ReadonlyArray<string>;
      readonly rawTasks: ReadonlyArray<MagicComposerRouteTask>;
      readonly segments: ReadonlyArray<MagicComposerSegment>;
      readonly confidence: number;
      readonly needsConfirmation: boolean;
      readonly nowMs: number;
      readonly lastEngine: DecisionEngineDecideResult["engine"] | undefined;
      readonly ranking: MagicComposerAssessResult["modelRanking"];
    }) => {
      const explicitSelection = params.explicitSelection;
      const routedTasks: ReadonlyArray<MagicComposerRouteTask> =
        explicitSelection === undefined
          ? params.rawTasks
          : params.rawTasks.map((task) =>
              task.destination._tag === "new" ||
              task.destination._tag === "fork" ||
              task.destination._tag === "sideChat"
                ? { ...task, modelSelection: explicitSelection }
                : task,
            );
      let needsConfirmation = params.needsConfirmation;
      if (versioned && params.segments.length > 1 && params.availableNewProjectIds.size === 0) {
        needsConfirmation = true;
      }
      if (versioned) {
        for (const task of routedTasks) {
          if (
            (task.destination._tag !== "new" &&
              task.destination._tag !== "fork" &&
              task.destination._tag !== "sideChat") ||
            task.modelSelection === undefined
          ) {
            continue;
          }
          if (
            !isExecSelectionAvailable(
              params.context.providerSnapshots,
              task.modelSelection,
              params.context.now,
              params.allowedEfforts,
            ) ||
            settings === null ||
            !resolveProjectProviderInstanceEnabled(
              settings,
              task.destination.projectId,
              task.modelSelection.instanceId,
            )
          ) {
            needsConfirmation = true;
          }
        }
      }
      if (
        versioned &&
        routedTasks.some(
          (task) =>
            (task.destination._tag === "new" ||
              task.destination._tag === "fork" ||
              task.destination._tag === "sideChat") &&
            task.modelSelection === undefined,
        )
      ) {
        needsConfirmation = true;
      }
      const staysHere =
        target.kind === "existing" && routedTasks.every((task) => task.destination._tag === "here");
      const fill = target.kind === "new" ? draftFillFor(routedTasks, target) : undefined;
      const draftOnly =
        target.kind === "new" &&
        routedTasks.length === 1 &&
        routedTasks[0]?.destination._tag === "new" &&
        routedTasks[0].destination.projectId === currentProjectId;
      const routeSummary =
        versioned && !input.dryRun
          ? routedTasks.map((task) => ({
              taskId: task.id,
              destinationIds: [...params.destinationIds],
              modelOptions: params.routeContext.execOptions
                .slice(0, 3)
                .map(({ selection }) => selection),
              confidence: task.confidence,
            }))
          : undefined;
      return enforceAssessmentRules({
        settings: mc,
        dryRun: input.dryRun === true,
        originalText: input.text,
        target,
        tasks: routedTasks,
        segments: params.segments,
        confidence: params.confidence,
        needsConfirmation,
        startedAt,
        nowMs: params.nowMs,
        decisions: versioned ? decisions : undefined,
        identity,
        reason: staysHere ? "stays_here" : draftOnly ? "draft_fill" : "route",
        ...(params.lastEngine === undefined ? {} : { engine: params.lastEngine }),
        ...(params.ranking !== undefined && params.ranking.length > 0
          ? { modelRanking: params.ranking }
          : {}),
        ...(fill !== undefined ? { fill } : {}),
        ...(routeSummary !== undefined ? { routeSummary } : {}),
      });
    };

    const pipeline = resolveActivePipeline(mc);
    if (!(pipeline.length === 1 && pipeline[0] === "engine")) {
      const bubble = (
        stopped:
          | { readonly _tag: "fail"; readonly message: string }
          | { readonly _tag: "result"; readonly result: MagicComposerAssessResult },
      ) =>
        stopped._tag === "fail"
          ? Effect.fail(new MagicComposerOperationError({ message: stopped.message }))
          : Effect.succeed(stopped.result);
      const context = yield* gatherContext({
        text: input.text,
        currentProjectId,
        currentThreadId: target.kind === "existing" ? target.threadId : null,
        settings: yield* withSystemProjects(mc),
        excludeThreadId,
      });
      const preparedContext = prepareRouteContext(context);
      if (preparedContext._tag === "no_project") {
        if (versioned && !input.dryRun) {
          return yield* new MagicComposerOperationError({
            message: "The selected project is no longer available.",
          });
        }
        return {
          ...sendResult(startedAt, yield* Clock.currentTimeMillis, "no_project"),
          ...identity,
          ...(versioned ? { decisions } : {}),
        };
      }
      const {
        routeContext: routingContext,
        explicitSelection,
        availableNewProjectIds,
        allowedEfforts,
        extraConfirmation,
      } = preparedContext;
      let segments: ReadonlyArray<MagicComposerSegment> = [
        {
          id: "task-1",
          title: previewOf(input.text),
          text: input.text,
          start: 0,
          end: input.text.length,
        },
      ];
      let needsConfirmation = extraConfirmation;
      let confidence = 1;
      let decomposed = false;
      let lastEngine: DecisionEngineDecideResult["engine"] | undefined;
      let ranking: MagicComposerAssessResult["modelRanking"];
      let lastDestinationIds: ReadonlyArray<string> = [];
      const wordCount = Array.from(input.text.matchAll(/\S+/gu)).length;
      for (const stage of pipeline) {
        if (stage === "agent") {
          const selection = mc.agentModelSelection;
          if (selection == null) return yield* bubble(yield* stageStop("not_configured"));
          const catalog = buildRoutePlan(input.text, segments, routingContext);
          lastDestinationIds = [...catalog.destinations.keys()];
          if (
            versioned &&
            !input.dryRun &&
            target.kind === "new" &&
            catalog.destinations.size === 0
          ) {
            const nowMs = yield* Clock.currentTimeMillis;
            return {
              outcome: "propose" as const,
              disposition: "hold" as const,
              segments,
              confidence: 0,
              autoApply: false,
              latencyMs: Math.max(0, nowMs - startedAt),
              reason: "no_viable_destination",
              rulesRevision: computeMagicComposerRulesRevision(mc),
              allowSendHere:
                mc.allowedDestinations === undefined || mc.allowedDestinations.includes("here"),
              ...identity,
              needsConfirmation: true,
              decisions,
            };
          }
          const started = yield* Clock.currentTimeMillis;
          const outcome = yield* agentRunner
            .runStage({
              originalText: input.text,
              tasks: segments,
              destinations: [...catalog.destinations].map(([key, destination]) => ({
                key,
                description: describeRouteDestination(routingContext, destination),
                destination,
              })),
              execOptions: routingContext.execOptions,
              instructions: mc.instructions,
              projectInstructions: mc.projectInstructions,
              modelInstructions: mc.modelInstructions,
              memory: mc.useMemory === false ? "" : context.memory,
              selection,
              cwd: ".",
            })
            .pipe(Effect.result);
          if (outcome._tag === "Failure") {
            return yield* bubble(yield* stageStop(outcome.failure.reason));
          }
          segments = outcome.success.tasks;
          confidence = Math.min(confidence, outcome.success.confidence);
          decomposed = true;
          const finished = yield* Clock.currentTimeMillis;
          decisions.push({
            stage: "agent",
            participant: "agent",
            model: outcome.success.model,
            latencyMs: Math.max(0, finished - started),
            questionCount: outcome.success.questionCount,
            optionCount: outcome.success.optionCount,
            ...(outcome.success.choices.length > 0 ? { choices: outcome.success.choices } : {}),
          });
          continue;
        }
        if (versioned && !decomposed && wordCount > 1) {
          const boundaryPlan = buildBoundaryPlan(input.text);
          if (
            boundaryPlan.oversize ||
            (boundaryPlan.request.state?.length ?? 0) > DECISION_ENGINE_LIMITS.stateChars
          ) {
            return yield* bubble(yield* stageStop("timeout_or_error"));
          }
          if (Object.keys(boundaryPlan.request.questions).length > 0) {
            const boundaryOutcome = yield* decide(boundaryPlan.request);
            if (!boundaryOutcome.ok) return yield* bubble(yield* stageStop(boundaryOutcome.reason));
            const read = readBoundaryPlan(boundaryPlan, boundaryOutcome.decision);
            const finished = yield* Clock.currentTimeMillis;
            decisions.push({
              stage: "boundaries",
              participant: "engine",
              engine: boundaryOutcome.decision.engine,
              latencyMs: Math.max(0, finished - startedAt),
              questionCount: Object.keys(boundaryPlan.request.questions).length,
              optionCount: Math.max(
                ...Object.values(boundaryPlan.request.questions).map((question) =>
                  question.type === "choice" ? Object.keys(question.criteria).length : 0,
                ),
                0,
              ),
              ...(read.choices.length > 0 ? { choices: read.choices } : {}),
            });
            segments = read.tasks;
            needsConfirmation ||= read.needsConfirmation;
            confidence = Math.min(confidence, read.confidence);
            lastEngine = boundaryOutcome.decision.engine;
          }
          decomposed = true;
        }
        const plan: RoutePlan = buildRoutePlan(input.text, segments, routingContext);
        lastDestinationIds = [...plan.destinations.keys()];
        if ((plan.request.state?.length ?? 0) > DECISION_ENGINE_LIMITS.stateChars) {
          return yield* bubble(yield* stageStop("timeout_or_error"));
        }
        if (versioned && !input.dryRun && target.kind === "new" && plan.destinations.size === 0) {
          const nowMs = yield* Clock.currentTimeMillis;
          return {
            outcome: "propose" as const,
            disposition: "hold" as const,
            segments,
            confidence: 0,
            autoApply: false,
            latencyMs: Math.max(0, nowMs - startedAt),
            reason: "no_viable_destination",
            rulesRevision: computeMagicComposerRulesRevision(mc),
            allowSendHere:
              mc.allowedDestinations === undefined || mc.allowedDestinations.includes("here"),
            ...identity,
            needsConfirmation: true,
            decisions,
          };
        }
        let routeDecision: DecisionEngineDecideResult | undefined;
        if (Object.keys(plan.request.questions).length > 0) {
          const outcome = yield* decide(plan.request);
          if (!outcome.ok) return yield* bubble(yield* stageStop(outcome.reason));
          routeDecision = outcome.decision;
          lastEngine = routeDecision.engine;
          const choices = publicRouteChoices(plan, routeDecision);
          const finished = yield* Clock.currentTimeMillis;
          decisions.push({
            stage: "route",
            participant: "engine",
            engine: routeDecision.engine,
            latencyMs: Math.max(0, finished - startedAt),
            questionCount: Object.keys(plan.request.questions).length,
            optionCount: Math.max(
              ...Object.values(plan.request.questions).map((question) =>
                question.type === "choice" ? Object.keys(question.criteria).length : 0,
              ),
              0,
            ),
            ...(choices.length > 0 ? { choices } : {}),
          });
        }
        if (
          routeDecision !== undefined &&
          decisionChoosesForbiddenDestination(mc, routeDecision.answers)
        ) {
          const nowMs = yield* Clock.currentTimeMillis;
          return {
            outcome: "propose" as const,
            disposition: "hold" as const,
            segments,
            needsConfirmation: true,
            autoApply: false,
            latencyMs: Math.max(0, nowMs - startedAt),
            reason: "rule_violation",
            rulesRevision: computeMagicComposerRulesRevision(mc),
            allowSendHere:
              mc.allowedDestinations === undefined || mc.allowedDestinations.includes("here"),
            ...identity,
            ...(versioned ? { decisions } : {}),
          };
        }
        const routed = readRouteAnswers(plan, segments, routingContext, routeDecision);
        if (routed === null) return yield* bubble(yield* stageStop("invalid_answer"));
        segments = routed.tasks;
        confidence = Math.min(confidence, routed.confidence);
        const ranked = rankExecModels(segments, routingContext.execOptions, routeDecision);
        if (ranked.length > 0) ranking = ranked;
      }
      const routedTasks = segments.filter(
        (task): task is MagicComposerRouteTask =>
          "destination" in task && task.destination !== undefined,
      );
      if (routedTasks.length !== segments.length) {
        return yield* bubble(yield* stageStop("invalid_answer"));
      }
      const nowMs = yield* Clock.currentTimeMillis;
      const enforced = finalizeTasks({
        context,
        routeContext: routingContext,
        explicitSelection,
        availableNewProjectIds,
        allowedEfforts,
        destinationIds: lastDestinationIds,
        rawTasks: routedTasks,
        segments,
        confidence,
        needsConfirmation,
        nowMs,
        lastEngine,
        ranking,
      });
      if (enforced._tag === "fail") {
        return yield* new MagicComposerOperationError({ message: enforced.message });
      }
      return enforced.result;
    }

    let tasks: ReadonlyArray<MagicComposerSegment> = [
      {
        id: "task-1",
        title: previewOf(input.text),
        text: input.text,
        start: 0,
        end: input.text.length,
      },
    ];
    let needsConfirmation = false;
    let boundaryConfidence = 1;
    let lastEngine: DecisionEngineDecideResult["engine"] | undefined;
    if (versioned) {
      const boundaryPlan = buildBoundaryPlan(input.text);
      if (
        boundaryPlan.oversize ||
        (boundaryPlan.request.state?.length ?? 0) > DECISION_ENGINE_LIMITS.stateChars
      ) {
        const stopped = yield* stageStop("timeout_or_error");
        if (stopped._tag === "fail") {
          return yield* new MagicComposerOperationError({ message: stopped.message });
        }
        return stopped.result;
      }
      if (Object.keys(boundaryPlan.request.questions).length > 0) {
        const boundaryOutcome = yield* decide(boundaryPlan.request);
        if (!boundaryOutcome.ok) {
          const stopped = yield* stageStop(boundaryOutcome.reason);
          if (stopped._tag === "fail") {
            return yield* new MagicComposerOperationError({ message: stopped.message });
          }
          return stopped.result;
        }
        const boundaryNow = yield* Clock.currentTimeMillis;
        lastEngine = boundaryOutcome.decision.engine;
        const result = readBoundaryPlan(boundaryPlan, boundaryOutcome.decision);
        decisions.push({
          stage: "boundaries",
          participant: "engine",
          engine: boundaryOutcome.decision.engine,
          latencyMs: Math.max(0, boundaryNow - startedAt),
          questionCount: Object.keys(boundaryPlan.request.questions).length,
          optionCount: Math.max(
            ...Object.values(boundaryPlan.request.questions).map((question) =>
              question.type === "choice" ? Object.keys(question.criteria).length : 0,
            ),
            0,
          ),
          ...(result.choices.length > 0 ? { choices: result.choices } : {}),
        });
        tasks = result.tasks;
        needsConfirmation = result.needsConfirmation;
        boundaryConfidence = result.confidence;
      }
    }
    const context = yield* gatherContext({
      text: input.text,
      currentProjectId,
      currentThreadId: target.kind === "existing" ? target.threadId : null,
      settings: yield* withSystemProjects(mc),
      excludeThreadId,
    });
    const preparedContext = prepareRouteContext(context);
    if (preparedContext._tag === "no_project") {
      if (versioned && !input.dryRun) {
        return yield* new MagicComposerOperationError({
          message: "The selected project is no longer available.",
        });
      }
      return {
        ...sendResult(startedAt, yield* Clock.currentTimeMillis, "no_project"),
        ...identity,
        ...(versioned ? { decisions } : {}),
      };
    }
    const {
      routeContext,
      explicitSelection,
      availableNewProjectIds,
      allowedEfforts,
      extraConfirmation,
    } = preparedContext;
    needsConfirmation ||= extraConfirmation;
    const plan = buildRoutePlan(input.text, tasks, routeContext);
    if ((plan.request.state?.length ?? 0) > DECISION_ENGINE_LIMITS.stateChars) {
      const stopped = yield* stageStop("timeout_or_error");
      if (stopped._tag === "fail") {
        return yield* new MagicComposerOperationError({ message: stopped.message });
      }
      return stopped.result;
    }
    if (versioned && !input.dryRun && target.kind === "new" && plan.destinations.size === 0) {
      const nowMs = yield* Clock.currentTimeMillis;
      return {
        outcome: "propose" as const,
        disposition: "hold" as const,
        segments: tasks,
        confidence: 0,
        autoApply: false,
        latencyMs: Math.max(0, nowMs - startedAt),
        reason: "no_viable_destination",
        rulesRevision: computeMagicComposerRulesRevision(mc),
        allowSendHere:
          mc.allowedDestinations === undefined || mc.allowedDestinations.includes("here"),
        ...identity,
        needsConfirmation: true,
        decisions,
      };
    }
    if (Object.keys(plan.request.questions).length === 0 && !versioned) {
      const [only] = routeContext.execOptions;
      return {
        ...sendResult(
          startedAt,
          yield* Clock.currentTimeMillis,
          "single_option",
          only === undefined
            ? undefined
            : { modelRanking: [{ modelSelection: only.selection, probability: 1 }] },
        ),
        ...identity,
        ...(versioned ? { decisions, needsConfirmation } : {}),
      };
    }
    let routeDecision: DecisionEngineDecideResult | undefined;
    if (Object.keys(plan.request.questions).length > 0) {
      const outcome = yield* decide(plan.request);
      if (!outcome.ok) {
        const stopped = yield* stageStop(outcome.reason);
        if (stopped._tag === "fail") {
          return yield* new MagicComposerOperationError({ message: stopped.message });
        }
        return stopped.result;
      }
      routeDecision = outcome.decision;
      lastEngine = routeDecision.engine;
    }
    const nowMs = yield* Clock.currentTimeMillis;
    if (versioned && routeDecision !== undefined) {
      const routeChoices = publicRouteChoices(plan, routeDecision);
      decisions.push({
        stage: "route",
        participant: "engine",
        engine: routeDecision.engine,
        latencyMs: Math.max(
          0,
          nowMs - (decisions.length > 0 ? startedAt + (decisions[0]?.latencyMs ?? 0) : startedAt),
        ),
        questionCount: Object.keys(plan.request.questions).length,
        optionCount: Math.max(
          ...Object.values(plan.request.questions).map((question) =>
            question.type === "choice" ? Object.keys(question.criteria).length : 0,
          ),
          0,
        ),
        ...(routeChoices.length > 0 ? { choices: routeChoices } : {}),
      });
    }

    const ranking = rankExecModels(tasks, routeContext.execOptions, routeDecision);
    const routed = readRouteAnswers(plan, tasks, routeContext, routeDecision);
    if (
      routeDecision !== undefined &&
      decisionChoosesForbiddenDestination(mc, routeDecision.answers)
    ) {
      return {
        outcome: "propose" as const,
        disposition: "hold" as const,
        segments: tasks,
        needsConfirmation: true,
        autoApply: false,
        latencyMs: Math.max(0, nowMs - startedAt),
        reason: "rule_violation",
        rulesRevision: computeMagicComposerRulesRevision(mc),
        allowSendHere:
          mc.allowedDestinations === undefined || mc.allowedDestinations.includes("here"),
        ...identity,
        ...(versioned ? { decisions } : {}),
      };
    }
    if (routed === null) {
      const stopped = yield* stageStop("invalid_answer");
      if (stopped._tag === "fail") {
        return yield* new MagicComposerOperationError({ message: stopped.message });
      }
      return stopped.result;
    }
    let modelConfidence = 1;
    if (versioned && explicitSelection === undefined && routeDecision !== undefined) {
      for (const [index, task] of routed.tasks.entries()) {
        if (
          task.destination._tag !== "new" &&
          task.destination._tag !== "fork" &&
          task.destination._tag !== "sideChat"
        )
          continue;
        if (routeContext.execOptions.length < 2) continue;
        const answer = routeDecision.answers[`model_${index}`];
        modelConfidence = Math.min(
          modelConfidence,
          answer?.type === "choice" && Number.isFinite(answer.confidence) ? answer.confidence : 0,
        );
      }
    }
    const confidence = Math.min(routed.confidence, boundaryConfidence, modelConfidence);
    const enforced = finalizeTasks({
      context,
      routeContext,
      explicitSelection,
      availableNewProjectIds,
      allowedEfforts,
      destinationIds: [...plan.destinations.keys()],
      rawTasks: routed.tasks,
      segments: tasks,
      confidence,
      needsConfirmation,
      nowMs,
      lastEngine,
      ranking,
    });
    if (enforced._tag === "fail") {
      return yield* new MagicComposerOperationError({ message: enforced.message });
    }
    return enforced.result;
  });

  return MagicComposer.of({
    assess: Effect.fn("MagicComposer.assess")(function* (input, caller) {
      const intent = input.intent;
      if (caller !== undefined && input.dryRun !== true && intent !== undefined) {
        if (caller._tag === "user" && intent.source === "agent") {
          return yield* operationError("Agent proposals must be prepared by their calling thread.");
        }
        if (caller._tag === "agent" && intent.source !== "agent") {
          return yield* operationError("The caller cannot prepare this user draft.");
        }
        if (caller._tag === "user") yield* requireLocalUser(caller);
        if (intent.environmentId !== environmentId) {
          return yield* operationError("The selected environment is no longer available.");
        }
      }
      const finalCaller =
        caller?._tag === "user" && intent !== undefined
          ? { ...caller, creationSource: intent.creationSource ?? caller.creationSource }
          : caller;
      if (finalCaller !== undefined && intent !== undefined && input.dryRun !== true) {
        const reusable = yield* delivery.reuseAssessment(input, finalCaller);
        if (reusable !== undefined) {
          return { ...reusable.assessment, prepared: reusable.reference };
        }
      }
      const allowOverride =
        caller?._tag === "user" && intent !== undefined && input.dryRun !== true;
      const result = yield* route(
        input,
        yield* Clock.currentTimeMillis,
        null,
        allowOverride,
        caller?._tag === "agent" ? caller.threadId : undefined,
      );
      yield* recordHistory(input, result);
      if (caller === undefined || intent === undefined || input.dryRun === true) return result;
      if (result.disposition === "hold" || result.reason === "no_viable_destination") return result;
      const hasDeliverableTasks =
        result.tasks !== undefined && result.tasks.some((task) => task.destination._tag !== "here");
      if (
        finalCaller === undefined ||
        !(result.outcome === "propose" || (result.disposition === "send" && hasDeliverableTasks))
      ) {
        return result;
      }
      const prepared = yield* delivery.prepare(
        input,
        result,
        finalCaller,
        undefined,
        onFirstAccepted(),
      );
      return { ...prepared.assessment, prepared: prepared.reference };
    }),
    deliver: Effect.fn("MagicComposer.deliver")(function* (input, caller) {
      return yield* delivery.deliver(input, caller);
    }),
    candidate: Effect.fn("MagicComposer.candidate")(function* (input, caller) {
      yield* requireLocalUser(caller);
      return yield* candidates.candidate(input, callerKey(caller));
    }),
    prepareNew: Effect.fn("MagicComposer.prepareNew")(function* (input, caller) {
      if (caller._tag !== "user") return yield* operationError("Only users can prepare new work.");
      yield* requireLocalUser(caller);
      if (
        input.text.trim().length === 0 ||
        input.text.trimStart().startsWith("/") ||
        input.text.trimStart().startsWith("!")
      ) {
        return yield* operationError("This task cannot be prepared for delivery.");
      }
      caller = { ...caller, creationSource: input.creationSource };
      const candidate = yield* candidates.candidate(
        {
          projectId: input.projectId,
          modelSelection: input.modelSelection,
          explicitEffort: input.explicitEffort === true,
        },
        callerKey(caller),
      );
      if (
        candidate.candidateId !== input.candidateId ||
        !candidate.available ||
        candidate.repositoryKeyHash === undefined ||
        candidate.branch === undefined ||
        candidate.head === undefined
      ) {
        return yield* operationError("The destination candidate is no longer available.");
      }
      const actionId = hashTelemetryId(
        `${input.sourceEnvironmentId}:${input.sourceActionId}:${input.sourceRevision}:${input.taskId}`,
      );
      const task: MagicComposerRouteTask = {
        id: input.taskId,
        title: previewOf(input.text),
        text: input.text,
        start: 0,
        end: input.text.length,
        relation: "independent",
        destination: { _tag: "new", projectId: input.projectId },
        environmentId,
        modelSelection: input.modelSelection,
        confidence: 1,
      };
      const assessment: MagicComposerAssessResult = {
        outcome: "propose",
        segments: [task],
        tasks: [task],
        confidence: 1,
        autoApply: false,
        latencyMs: 0,
        reason: "route",
        actionId,
        revision: input.sourceRevision,
        environmentId,
        needsConfirmation: true,
      };
      const preparedInput: MagicComposerAssessInput = {
        text: input.text,
        target: {
          kind: "new",
          projectId: input.projectId,
          explicitProject: true,
          explicitModel: true,
          explicitEffort: input.explicitEffort === true,
        },
        intent: {
          actionId,
          revision: input.sourceRevision,
          environmentId,
          source: "user",
          wandOverride: true,
          runtimeMode: input.runtimeMode,
          interactionMode: input.interactionMode,
          workspaceStrategy: input.workspaceStrategy,
          creationSource: input.creationSource,
          projectId: input.projectId,
          modelSelection: input.modelSelection,
          explicitEnvironment: true,
        },
      };
      const revalidate = Effect.gen(function* () {
        const fresh = yield* candidates.candidate(
          {
            projectId: input.projectId,
            modelSelection: input.modelSelection,
            explicitEffort: input.explicitEffort === true,
          },
          callerKey(caller),
        );
        return fresh.candidateId === input.candidateId && fresh.available;
      });
      const prepared = yield* delivery.prepare(
        preparedInput,
        assessment,
        caller,
        revalidate,
        onFirstAccepted(),
      );
      return {
        sourceActionId: input.sourceActionId,
        sourceRevision: input.sourceRevision,
        sourceEnvironmentId: input.sourceEnvironmentId,
        taskId: input.taskId,
        projectId: input.projectId,
        prepared: prepared.reference,
        repositoryKeyHash: candidate.repositoryKeyHash,
        branch: candidate.branch,
        head: candidate.head,
      };
    }),
    readAgentProposal: Effect.fn("MagicComposer.readAgentProposal")(
      function* (reference, caller, originalText) {
        if (caller._tag !== "agent") return yield* Effect.undefined;
        return yield* delivery.readAgentProposal(reference, caller, originalText);
      },
    ),
    suggestAgentModel: Effect.fn("MagicComposer.suggestAgentModel")(function* (input) {
      const settings = yield* settingsService.getSettings.pipe(Effect.orElseSucceed(() => null));
      if (
        settings === null ||
        settings.magicComposer.newThreadEnabled !== true ||
        shouldSkipMagicAssess(input.text, "new")
      ) {
        return undefined;
      }
      const result = yield* route(
        {
          text: input.text,
          target: { kind: "new", projectId: input.projectId, explicitProject: true },
          dryRun: true,
        },
        yield* Clock.currentTimeMillis,
        null,
        false,
        undefined,
        {
          ...(input.providerInstanceId === undefined
            ? {}
            : { providerInstanceId: input.providerInstanceId }),
          ...(input.driverKind === undefined ? {} : { driverKind: input.driverKind }),
        },
      ).pipe(Effect.orElseSucceed(() => undefined));
      if (result === undefined) return undefined;
      return (
        result.tasks?.find((task) => task.modelSelection !== undefined)?.modelSelection ??
        result.modelRanking?.[0]?.modelSelection
      );
    }),
    backtest: Effect.fn("MagicComposer.backtest")(function* (input) {
      const settings = yield* settingsService.getSettings.pipe(
        Effect.tapError((cause) => Effect.logWarning("MagicComposer: replaced a failure", cause)),
        Effect.mapError(
          () => new MagicComposerOperationError({ message: "Settings are unavailable." }),
        ),
      );
      const { systemProjectIds } = yield* withSystemProjects(settings.magicComposer);
      const projectIds = [
        input.projectId,
        ...systemProjectIds.filter((id) => id !== input.projectId),
      ];
      const shells = yield* Effect.forEach(projectIds, (projectId) =>
        threadManagement.getShellSnapshot({ location: "active", projectId }).pipe(
          Effect.map((snapshot) => snapshot.threads),
          Effect.orElseSucceed(() => []),
        ),
      );
      const candidates = backtestCandidates(shells.flat(), input.limit ?? BACKTEST_DEFAULT_SAMPLES);
      const samples = yield* Effect.forEach(
        candidates,
        (shell) =>
          Effect.gen(function* () {
            const records = yield* threadManagement
              .getThreadRecords(shell.id, ["messages"], { messageRoles: ["user"] })
              .pipe(Effect.orElseSucceed(() => null));
            const text = records === null ? null : openingUserText(records.messages);
            if (text === null) return [];
            const result = yield* route(
              { text, target: { kind: "new", projectId: input.projectId }, dryRun: true },
              yield* Clock.currentTimeMillis,
              shell.id,
            );
            return [scoreSample({ shell, result, writtenInProjectId: input.projectId })];
          }),
        { concurrency: 2 },
      );
      return summarizeBacktest(samples.flat());
    }),
    history: Effect.fn("MagicComposer.history")(function* (input) {
      const entries = yield* Ref.get(historyEntries);
      const limit = input.limit ?? MAGIC_COMPOSER_HISTORY_MAX_ENTRIES;
      return { entries: entries.slice(0, limit) };
    }),
  });
});

export const layer = Layer.effect(MagicComposer, make());

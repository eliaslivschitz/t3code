import type { MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  DECISION_ENGINE_LIMITS,
  DecisionEngineError,
  type DecisionEngineDecideInput,
  type DecisionEngineDecideResult,
} from "@t3tools/contracts/decisionEngine";
import {
  MAGIC_COMPOSER_HISTORY_MAX_ENTRIES,
  MagicComposerHistoryEntry,
  type MagicComposerBacktestInput,
  type MagicComposerBacktestResult,
  type MagicComposerAnsweredQuestion,
  type MagicComposerAnswerEffect,
  type MagicComposerCandidateInput,
  type MagicComposerCandidateResult,
  type MagicComposerAssessInput,
  type MagicComposerAssessResult,
  type MagicComposerCreationSource,
  type MagicComposerDeliverInput,
  type MagicComposerDeliverResult,
  type MagicComposerDraftFill,
  type MagicComposerHistoryInput,
  type MagicComposerHistoryResult,
  type MagicComposerNamedChoice,
  type MagicComposerNamedTrace,
  type MagicComposerQuestion,
  MagicComposerOperationError,
  type MagicComposerPrepareNewInput,
  type MagicComposerPrepareNewResult,
  type MagicComposerPreparedActionRef,
  type MagicComposerRouteTask,
  type MagicComposerRun,
  type MagicComposerSegment,
  type MagicComposerSettings,
  type MagicComposerShadowComparison,
  type MagicComposerStepRules,
} from "@t3tools/contracts/magicComposer";
import { unifiedHooksActive } from "@t3tools/contracts/lifecycleHooks";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type ServerSettings as ServerSettingsValue,
  type ServerSettingsPatch,
  resolveProjectProviderInstanceEnabled,
} from "@t3tools/contracts/settings";
import {
  materializeMagicComposerTasks,
  namesMagicComposerProject,
  resolveEffectiveMagicComposerForScope,
  shouldSkipMagicAssess,
} from "@t3tools/shared/magicComposer";
import {
  isAlwaysConfirmed,
  isMagicComposerOn,
  magicComposerFlow,
} from "@t3tools/shared/magicComposerFlow";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import { makeDefaultAgentRunner, MagicComposerAgent } from "./agent.ts";
import { makeRewriter } from "./rewrite.ts";
import {
  decisionChoosesForbiddenDestination,
  enforceAssessmentRules,
  enforceNoDecisionPolicy,
  computeMagicComposerRulesRevision,
  type PolicyOutcome,
} from "./rules.ts";
import { makeRuns, type RunRecorder, unwatchedRun } from "./runs.ts";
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
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as Stream from "effect/Stream";
import { hashTelemetryId } from "@t3tools/shared/telemetryId";

import { ContinuityMemoryService } from "../continuityMemory/ContinuityMemoryService.ts";
import * as BeadsOrchestration from "../beads/BeadsOrchestration.ts";
import * as BeadsService from "../beads/BeadsService.ts";
import * as ServerConfig from "../config.ts";
import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { backtestCandidates, openingUserText, scoreSample, summarizeBacktest } from "./backtest.ts";
import {
  answeredQuestion,
  type Asked,
  askQuestions,
  destinationsLeft,
  steered,
  type Steering,
} from "./questions.ts";
import {
  buildExecOptions,
  buildRoutePlan,
  describeRouteDestination,
  type DraftTask,
  execOptionsFor,
  execSelectionWithEffort,
  isExecSelectionAvailable,
  offeredCounts,
  previewOf,
  publicRouteChoices,
  rankExecModels,
  readPickedAnswers,
  readRouteAnswers,
  type RouteContext,
  type RoutePlan,
  type RouteProject,
  type RouteThread,
  settleTasks,
} from "./routing.ts";
import {
  type AskingStep,
  type DecidingStep,
  effortsOf,
  type Knowledge,
  NOTHING_KNOWN,
  pipelineOf,
  projectIdHere,
  readMagicComposerWay,
  type WalkedStep,
} from "./way.ts";
import * as MagicComposerDelivery from "./delivery.ts";
import * as MagicComposerCandidates from "./candidates.ts";

type DeliveryCaller = MagicComposerDelivery.DeliveryCaller;

const isT3CodeRepository = (project: {
  readonly repositoryIdentity?: { readonly canonicalKey: string } | null | undefined;
}): boolean => project.repositoryIdentity?.canonicalKey.endsWith("/t3code") === true;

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

const routeTrace = (input: {
  readonly step: string;
  readonly stageIndex: number;
  readonly questions: DecisionEngineDecideInput["questions"];
  readonly engine: DecisionEngineDecideResult["engine"];
  readonly latencyMs: number;
  readonly choices: ReadonlyArray<MagicComposerNamedChoice>;
}): MagicComposerNamedTrace => ({
  stage: "route",
  participant: "engine",
  engine: input.engine,
  stageIndex: input.stageIndex,
  step: input.step,
  latencyMs: Math.max(0, input.latencyMs),
  questionCount: Object.keys(input.questions).length,
  optionCount: Math.max(
    ...Object.values(input.questions).map((question) =>
      question.type === "choice" ? Object.keys(question.criteria).length : 0,
    ),
    0,
  ),
  ...(input.choices.length > 0 ? { choices: input.choices } : {}),
});

function isRoutableThread(shell: OrchestrationV2ThreadShell): boolean {
  return (
    shell.archivedAt === null &&
    shell.lineage.relationshipToParent !== "subagent" &&
    shell.lineage.workflowStep !== true
  );
}

const toRouteThread =
  (previews: boolean) =>
  (shell: OrchestrationV2ThreadShell): RouteThread => ({
    id: shell.id,
    title: shell.title,
    preview: previews ? previewOf(shell.latestVisibleMessage?.text) : "",
  });

const asQuestion = (step: AskingStep): MagicComposerQuestion =>
  step.type === "split"
    ? { _tag: "split", id: step.id, before: null, ...step.params }
    : { _tag: "choice", id: step.id, before: null, ...step.params };
/** One without a text or a choice asks nothing. */
const isAskable = (step: AskingStep): boolean =>
  step.type === "split" || (step.params.ask.trim() !== "" && step.params.answers.length >= 2);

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

export interface MagicComposerShadowObservation {
  readonly text: string;
  readonly target:
    | {
        readonly kind: "existing";
        readonly threadId: ThreadId;
        readonly messageId: MessageId;
      }
    | {
        readonly kind: "new";
        readonly projectId: ProjectId;
        readonly threadId: ThreadId;
      };
  readonly creationSource?: MagicComposerCreationSource;
  readonly hasAttachments?: boolean;
}

const SHADOW_QUEUE_CAPACITY = 8;
const SHADOW_ERROR_REASONS: ReadonlySet<string> = new Set([
  "not_configured",
  "timeout_or_error",
  "invalid_answer",
  "no_viable_destination",
  "no_project",
  "rule_violation",
  "dead_end",
  "kept",
]);

function classifyShadowAgreement(
  target: MagicComposerShadowObservation["target"],
  result: MagicComposerAssessResult,
): MagicComposerShadowComparison["agreement"] {
  if (
    result.disposition === "hold" ||
    (result.reason !== undefined && SHADOW_ERROR_REASONS.has(result.reason))
  ) {
    return "error";
  }
  const tasks = result.tasks ?? [];
  if (target.kind === "existing") {
    if (tasks.length === 0) return "agree";
    return tasks.length === 1 && tasks[0]?.destination._tag === "here" ? "agree" : "diverge";
  }
  if (tasks.length === 0) {
    return result.fill?.projectId !== undefined && result.fill.projectId !== target.projectId
      ? "diverge"
      : "agree";
  }
  if (tasks.length !== 1) return "diverge";
  const destination = tasks[0]!.destination;
  return destination._tag === "new" && destination.projectId === target.projectId
    ? "agree"
    : "diverge";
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
    /** Enqueues a non-blocking background Shadow Mode evaluation of a real user send. */
    readonly observeShadow: (observation: MagicComposerShadowObservation) => Effect.Effect<void>;
    /** Runs one Shadow Mode observation to completion; used by the background queue and tests. */
    readonly evaluateShadow: (observation: MagicComposerShadowObservation) => Effect.Effect<void>;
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
    /** Messages being decided, starting with the one in progress or else the last one. */
    readonly runs: Stream.Stream<MagicComposerRun>;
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
  const projectService = yield* ProjectService.ProjectService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const policy = yield* ManagedPolicy.ManagedPolicy;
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
  const rewrite = makeRewriter({ textGenerators, textGeneration });
  const delivery = yield* MagicComposerDelivery.makeDelivery;
  const candidates = yield* MagicComposerCandidates.makeCandidates();
  const runs = yield* makeRuns();
  const historyEntries = yield* Ref.make<ReadonlyArray<MagicComposerHistoryEntry>>(initialHistory);
  let historySequence = initialHistory.reduce((max, entry) => {
    const suffix = Number.parseInt(entry.id.slice(entry.id.lastIndexOf("-") + 1), 10);
    return Number.isFinite(suffix) && suffix > max ? suffix : max;
  }, 0);
  const recordHistory = (
    input: MagicComposerAssessInput,
    result: MagicComposerAssessResult,
    settings: ServerSettingsValue | null,
    shadow?: MagicComposerShadowComparison,
  ): Effect.Effect<void> => {
    if (
      (shadow === undefined && (input.intent === undefined || input.dryRun === true)) ||
      result.reason === "disabled" ||
      result.reason === "short_text"
    ) {
      return Effect.void;
    }
    return Clock.currentTimeMillis.pipe(
      Effect.flatMap((nowMs) => {
        historySequence += 1;
        const source = input.intent?.source ?? (shadow === undefined ? undefined : "user");
        const entry: MagicComposerHistoryEntry = {
          id: `${nowMs}-${historySequence}`,
          recordedAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs)),
          targetKind: input.target.kind,
          ...(source !== undefined ? { source } : {}),
          outcome: result.outcome,
          ...(result.disposition !== undefined ? { disposition: result.disposition } : {}),
          ...(result.reason !== undefined ? { reason: result.reason } : {}),
          ...(result.confidence !== undefined ? { confidence: result.confidence } : {}),
          latencyMs: Math.max(0, Math.round(result.latencyMs)),
          ...(result.rulesRevision !== undefined ? { rulesRevision: result.rulesRevision } : {}),
          ...(settings !== null
            ? { pipeline: pipelineOf(settings.magicComposer, input.target.kind) }
            : {}),
          ...(result.path !== undefined ? { path: result.path } : {}),
          taskCount: result.tasks?.length ?? result.segments.length,
          ...(result.questions !== undefined ? { questions: result.questions } : {}),
          ...(shadow !== undefined ? { shadow } : {}),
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
          // The file outlives the threads it weighed, so it keeps no names of the options.
          ...(result.decisions !== undefined
            ? {
                decisions: result.decisions.map(({ choices, ...trace }) => ({
                  ...trace,
                  ...(choices === undefined
                    ? {}
                    : {
                        choices: choices.map(({ question, options, selected }) => ({
                          question,
                          options,
                          selected,
                        })),
                      }),
                })),
              }
            : {}),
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
      if (Option.isNone(beads)) {
        return Effect.succeed({ status: "not-created" as const });
      }
      const beadsService = beads.value;
      return Effect.gen(function* () {
        const settings = yield* readSettings;
        const target = yield* threadManagement
          .getThreadShell(input.threadId)
          .pipe(Effect.orElseSucceed(() => null));
        if (
          settings === null ||
          !unifiedHooksActive(settings) ||
          !settings.lifecycleHooks.unified.threadOpenedBeadSync ||
          // A private thread's title reaches no Decision Engine; it keeps the plain task record.
          target?.privacy !== undefined
        ) {
          return beadsService.createMagicComposerTask === undefined
            ? ({ status: "not-created" } as const)
            : yield* beadsService.createMagicComposerTask(input);
        }
        const reconciled = yield* BeadsOrchestration.reconcileThreadBead({
          beads: beadsService,
          decisionEngine,
          threads: threadManagement,
          settings,
          projectId: input.projectId,
          threadId: input.threadId,
          messageId: input.messageId,
          title: input.title,
          text: input.title,
          allowCreate: true,
          matchExistingMessageOnly: true,
        });
        switch (reconciled.status) {
          case "created":
          case "linked":
          case "already-linked":
            return { status: "created" as const, issueId: reconciled.issueId };
          case "duplicate":
          case "owned-elsewhere":
          case "not-created":
          case "unavailable":
            return { status: "not-created" as const };
          case "uncertain":
            return { status: "uncertain" as const };
        }
      });
    };
  };

  /** The system projects on this machine: T3 Code, when it is a project here, if none is picked. */
  const systemProjectsHere = Effect.fn("MagicComposer.systemProjectsHere")(function* (
    named: Knowledge["projects"],
    allowedDestinations: MagicComposerSettings["allowedDestinations"],
  ) {
    if (named === undefined) return [];
    const picked = named.length > 0;
    if (
      !picked &&
      allowedDestinations !== undefined &&
      !allowedDestinations.includes("new") &&
      !allowedDestinations.includes("thread")
    ) {
      return [];
    }
    // Sending does not wait for Git: a repository that is not known yet counts from the next message.
    const shells = yield* projectService.listShells().pipe(Effect.orElseSucceed(() => []));
    const system = picked
      ? shells.filter((project) => namesMagicComposerProject(named, project))
      : shells.filter(isT3CodeRepository).slice(0, 1);
    return system.map((project) => project.id);
  });

  let lastPassedOver = "";
  /** The way of the messages, with its projects as they are called on this machine. */
  const wayHere = Effect.fn("MagicComposer.wayHere")(function* (settings: MagicComposerSettings) {
    const flow = magicComposerFlow(settings);
    const way = readMagicComposerWay(flow);
    const passedOver = way.passedOver.join(", ");
    if (passedOver !== lastPassedOver) {
      lastPassedOver = passedOver;
      if (passedOver !== "") {
        yield* Effect.logWarning(
          `MagicComposer: steps that this server passes over: ${passedOver}`,
        );
      }
    }
    if (way.projects.length === 0) return way;
    const shells = yield* projectService.listShells().pipe(Effect.orElseSucceed(() => []));
    return readMagicComposerWay(flow, projectIdHere(shells));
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

  const previewBefore = Effect.fnUntraced(function* (
    shell: OrchestrationV2ThreadShell,
    previews: boolean,
    excludeMessageId: MessageId | null,
  ) {
    if (!previews) return "";
    if (excludeMessageId === null || shell.latestVisibleMessage?.id !== excludeMessageId) {
      return previewOf(shell.latestVisibleMessage?.text);
    }
    const records = yield* threadManagement
      .getThreadRecords(shell.id, ["messages"])
      .pipe(Effect.orElseSucceed(() => null));
    if (records === null) return "";
    const prior = records.messages
      .filter(
        (message) =>
          message.id !== excludeMessageId &&
          (message.role === "user" || message.role === "assistant") &&
          message.text.trim() !== "",
      )
      .toSorted((a, b) => DateTime.toEpochMillis(b.createdAt) - DateTime.toEpochMillis(a.createdAt))
      .at(0);
    return previewOf(prior?.text);
  });

  const gatherContext = Effect.fn("MagicComposer.gatherContext")(function* (input: {
    readonly text: string;
    readonly currentProjectId: ProjectId;
    readonly currentThreadId: ThreadId | null;
    readonly known: Knowledge;
    readonly allowedDestinations: MagicComposerSettings["allowedDestinations"];
    /** Offered where the way knows of no models. */
    readonly ownModel: ModelSelection | undefined;
    /** Projects that are offered only when an answer chooses them. */
    readonly alsoProjectIds: ReadonlyArray<ProjectId>;
    /** The switch for memory as a whole. Off, a recall answers with nothing. */
    readonly memoryEnabled: boolean;
    readonly excludeThreadId: ThreadId | null;
    readonly excludeMessageId: MessageId | null;
  }) {
    const { known } = input;
    const systemProjectIds = yield* systemProjectsHere(known.projects, input.allowedDestinations);
    const projectIds = [
      ...new Set([input.currentProjectId, ...systemProjectIds, ...input.alsoProjectIds]),
    ];
    const memoryFiber = yield* (
      known.memory === undefined || Option.isNone(memory)
        ? Effect.succeed("")
        : memory.value.recallForRouting({ text: input.text, projectId: input.currentProjectId })
    ).pipe(Effect.forkDetach);
    const [shells, threadsByProject, currentShell, providers, currentProjectBeads] =
      yield* Effect.all(
        [
          projectService.listShells({ projectIds }).pipe(Effect.orElseSucceed(() => [])),
          Effect.forEach(known.threads === 0 ? [] : projectIds, (projectId) =>
            threadManagement
              .getShellSnapshot({ location: "active", projectId, unsettledOnly: true })
              .pipe(
                Effect.map((snapshot) =>
                  snapshot.threads
                    .filter(
                      (shell) => isRoutableThread(shell) && shell.id !== input.excludeThreadId,
                    )
                    .toSorted(
                      (a, b) =>
                        DateTime.toEpochMillis(b.updatedAt) - DateTime.toEpochMillis(a.updatedAt),
                    )
                    .slice(0, known.threads)
                    .map(toRouteThread(known.previews)),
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
          Option.isNone(beads)
            ? Effect.succeed([] as ReadonlyArray<BeadsOrchestration.OpenProjectBeadSummary>)
            : Effect.gen(function* () {
                if (
                  typeof beads.value.canServe !== "function" ||
                  typeof beads.value.request !== "function"
                ) {
                  return [];
                }
                const saved = yield* readSettings;
                if (saved === null || !saved.beads.enabled || !unifiedHooksActive(saved)) {
                  return [];
                }
                if (!(yield* beads.value.canServe(input.currentProjectId))) return [];
                return yield* BeadsOrchestration.listOpenProjectBeads(
                  beads.value,
                  input.currentProjectId,
                  saved.beads.ownerLabel,
                  20,
                );
              }).pipe(
                Effect.timeout(Duration.millis(1_500)),
                Effect.orElseSucceed(
                  () => [] as ReadonlyArray<BeadsOrchestration.OpenProjectBeadSummary>,
                ),
              ),
        ],
        { concurrency: "unbounded" },
      );
    const now = yield* Clock.currentTimeMillis;
    // The recall keeps running and fills its cache for the next message.
    const recalled = yield* Fiber.join(memoryFiber).pipe(
      Effect.timeoutOption(Duration.seconds(known.memory ?? 0)),
    );
    const memoryText = Option.getOrElse(recalled, () => "");
    const allowedEfforts = effortsOf(known.models);
    const memoryState =
      known.memory === undefined || Option.isNone(memory) || !input.memoryEnabled
        ? ("off" as const)
        : Option.isNone(recalled)
          ? ("late" as const)
          : memoryText === ""
            ? ("empty" as const)
            : ("used" as const);
    const projects: RouteProject[] = projectIds.flatMap((projectId, index) => {
      const shell = shells.find((candidate) => candidate.id === projectId);
      const projectThreads = threadsByProject[index] ?? [];
      const threadTitlesById = new Map(projectThreads.map((t) => [t.id, t.title]));
      const projectBeads =
        projectId === input.currentProjectId && currentProjectBeads.length > 0
          ? currentProjectBeads.map((bead) => ({
              id: bead.id,
              title: bead.title,
              status: bead.status,
              assigneeThreadId: bead.assigneeThreadId,
              assigneeThreadTitle:
                bead.assigneeThreadId === null
                  ? null
                  : (threadTitlesById.get(bead.assigneeThreadId) ?? null),
            }))
          : undefined;
      return shell === undefined
        ? []
        : [
            {
              id: projectId,
              title: shell.title,
              isSystem: systemProjectIds.includes(projectId),
              threads: projectThreads,
              ...(projectBeads === undefined ? {} : { beads: projectBeads }),
            },
          ];
    });
    const currentThread: RouteThread | null =
      currentShell === null
        ? null
        : {
            id: currentShell.id,
            title: currentShell.title,
            preview: yield* previewBefore(currentShell, known.previews, input.excludeMessageId),
          };
    const context: RouteContext = {
      currentThread,
      allowSideChat:
        currentShell !== null &&
        !currentShell.lineage.sideChat &&
        currentShell.lineage.relationshipToParent !== "subagent" &&
        currentShell.delegatedFrom === undefined,
      currentProjectId: input.currentProjectId,
      projects,
      threadsKnown: known.threads > 0,
      memory: memoryText,
      instructions: known.guide?.all ?? "",
      projectInstructions: known.guide?.projects ?? "",
      modelInstructions: known.guide?.models ?? "",
      execOptions:
        known.models !== undefined
          ? buildExecOptions({ rotation: known.models.list, providers, allowedEfforts, now })
          : input.ownModel === undefined
            ? []
            : execOptionsFor(input.ownModel, { providers, allowedEfforts, now }),
    };
    return { ...context, providerSnapshots: providers, now, memoryState, allowedEfforts };
  });

  /** Where a message is written, for the owner's own questions about it. */
  const placeOf = Effect.fn("MagicComposer.placeOf")(function* (
    thread: OrchestrationV2ThreadShell | null,
    projectId: ProjectId,
    previews: boolean,
    excludeMessageId: MessageId | null = null,
  ) {
    const project = yield* projectService
      .getShell(projectId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    const inside = Option.isSome(project) ? ` in the project "${project.value.title}"` : "";
    if (thread === null) return `It opens a new conversation${inside}.`;
    const latest = yield* previewBefore(thread, previews, excludeMessageId);
    return `It is written in the conversation "${thread.title}"${inside}.${latest === "" ? "" : ` The latest message there: ${latest}`}`;
  });

  const readSettings = settingsService.getSettings.pipe(Effect.orElseSucceed(() => null));
  const resolveSettingsForScope = Effect.fnUntraced(function* (
    saved: ServerSettingsValue | null,
    scope: {
      readonly target?: MagicComposerAssessInput["target"];
      readonly projectId?: ProjectId | undefined;
    },
  ) {
    if (saved === null) return null;
    const sourceShell =
      scope.target?.kind === "existing"
        ? yield* threadManagement
            .getThreadShell(scope.target.threadId)
            .pipe(Effect.orElseSucceed(() => null))
        : null;
    const projectId =
      sourceShell?.projectId ??
      scope.projectId ??
      (scope.target?.kind === "new" ? scope.target.projectId : undefined);
    const effective = resolveEffectiveMagicComposerForScope(saved, {
      projectId,
      threadOverride: sourceShell?.magicComposerOverride,
      lockedPaths: policy.settings.lockedPaths,
    }).settings;
    return { ...saved, magicComposer: effective };
  });
  /** A try reaches no further than a save, which an administrator's policy can refuse. */
  const asIfSaved = Effect.fnUntraced(function* (
    saved: ServerSettingsValue,
    patch: ServerSettingsPatch,
  ) {
    const next = applyServerSettingsPatch(saved, patch);
    const verdict = policy.settings.vetWrite(saved, next, patch);
    return verdict._tag === "Allowed"
      ? next
      : yield* operationError(`${verdict.path} is managed by your organization.`);
  });

  const route = Effect.fn("MagicComposer.route")(function* (
    input: MagicComposerAssessInput,
    options: {
      readonly settings: ServerSettingsValue | null;
      readonly run: RunRecorder;
      readonly startedAt: number;
      readonly excludeThreadId?: ThreadId;
      readonly excludeMessageId?: MessageId;
      readonly creationSource?: MagicComposerCreationSource;
      readonly hasAttachments?: boolean;
      readonly allowUserOverride?: boolean;
      readonly agentCallerThreadId?: ThreadId;
      readonly modelFilter?: {
        readonly providerInstanceId?: ProviderInstanceId;
        readonly driverKind?: ProviderDriverKind;
      };
    },
  ) {
    const { settings, run, startedAt, agentCallerThreadId, modelFilter } = options;
    const excludeThreadId = options.excludeThreadId ?? null;
    const excludeMessageId = options.excludeMessageId ?? null;
    const allowUserOverride = options.allowUserOverride === true;
    const target = input.target;
    const origin =
      input.intent?.source === "agent"
        ? "agent"
        : (input.intent?.creationSource ?? options.creationSource);
    const messageSource = origin ? `Message source: ${origin}.` : "";
    const versioned = input.intent !== undefined || input.dryRun === true;
    const identity =
      input.intent === undefined
        ? {}
        : {
            actionId: input.intent.actionId,
            revision: input.intent.revision,
            environmentId: input.intent.environmentId,
          };
    const mc = settings?.magicComposer;
    const wandOverride =
      allowUserOverride && input.intent?.wandOverride === true && input.intent.source === "user";
    const decisions: MagicComposerNamedTrace[] = [];
    const answered: MagicComposerAnsweredQuestion[] = [];
    const trace = (made: MagicComposerNamedTrace) => {
      decisions.push(made);
      return run.trace(made);
    };
    const path: string[] = [];
    /** The message, in its new words once a step wrote it anew. */
    let text = input.text;
    const seen = () => ({
      ...(text === input.text ? {} : { text }),
      ...(versioned ? { decisions } : {}),
      ...(answered.length > 0 ? { questions: answered } : {}),
      ...(path.length > 0 ? { path } : {}),
    });
    const way = mc === undefined ? undefined : yield* wayHere(mc);
    const start = way?.start(target.kind);
    if (
      mc === undefined ||
      way === undefined ||
      start === undefined ||
      (input.dryRun !== true && !isMagicComposerOn(mc, target.kind) && !wandOverride)
    ) {
      return {
        ...sendResult(startedAt, yield* Clock.currentTimeMillis, "disabled"),
        ...identity,
        ...seen(),
      };
    }
    if (shouldSkipMagicAssess(input.text, target.kind)) {
      return {
        ...sendResult(startedAt, yield* Clock.currentTimeMillis, "short_text"),
        ...identity,
        ...seen(),
      };
    }
    /** Without a rule for it, a run that did not decide fails. History and watchers still see it. */
    const settle = (policy: PolicyOutcome) =>
      policy._tag === "result"
        ? Effect.succeed(policy.result)
        : recordHistory(input, policy.result, settings).pipe(
            Effect.andThen(run.end(policy.result)),
            Effect.andThen(Effect.fail(operationError(policy.message))),
          );
    /** Ends the way of a message that nothing decided about. */
    const undecided = Effect.fnUntraced(function* (
      reason: string,
      onNoDecision?: "hold" | "continue",
    ) {
      const nowMs = yield* Clock.currentTimeMillis;
      if (!versioned && onNoDecision === undefined) {
        return { ...sendResult(startedAt, nowMs, reason), ...identity, ...seen() };
      }
      return yield* settle(
        enforceNoDecisionPolicy({
          settings: mc,
          ...(onNoDecision === undefined ? {} : { onNoDecision }),
          dryRun: input.dryRun === true,
          reason,
          startedAt,
          nowMs,
          seen: seen(),
          identity,
        }),
      );
    });

    const stages = way.decidingAfter(start.id);
    yield* run.begin(stages.map(({ id, type }) => ({ kind: type, step: id })));
    const gone = Effect.fnUntraced(function* (message: string) {
      const result = {
        ...sendResult(startedAt, yield* Clock.currentTimeMillis, "no_project"),
        ...identity,
        ...seen(),
      };
      return versioned && !input.dryRun
        ? yield* settle({
            _tag: "fail",
            message,
            result: { ...result, outcome: "propose", disposition: "hold" },
          })
        : result;
    });
    const noDestination = Effect.fnUntraced(function* (
      segments: ReadonlyArray<MagicComposerSegment>,
    ) {
      const nowMs = yield* Clock.currentTimeMillis;
      const held: MagicComposerAssessResult = {
        outcome: "propose",
        disposition: "hold",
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
        ...seen(),
      };
      return held;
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
      return yield* gone("The selected thread is no longer available.");
    }

    // What someone picked by hand wins over every stage and every answer.
    const explicitProject = target.kind === "new" && target.explicitProject === true;
    const explicitModel =
      (target.kind === "new" && target.explicitModel === true) ||
      (target.kind === "existing" && allowUserOverride)
        ? input.intent?.modelSelection
        : undefined;

    const ownModel =
      input.intent?.modelSelection ??
      input.intent?.composerModel ??
      settings?.defaultModelSelection ??
      undefined;
    // Only for someone who sees the new words before they are sent. Not while a draft is typed.
    const rewrites = input.rewrites === true || input.settings !== undefined;

    type GatheredContext = Effect.Success<ReturnType<typeof gatherContext>>;
    const limitsOf = (steering: Steering) =>
      destinationsLeft(mc.allowedDestinations, steering, currentProjectId);
    const prepareRouteContext = (context: GatheredContext, steering: Steering) => {
      const execOptions =
        steering.modelSelection === undefined
          ? context.execOptions
          : execOptionsFor(steering.modelSelection, {
              providers: context.providerSnapshots,
              allowedEfforts: context.allowedEfforts,
              now: context.now,
            });
      const filteredExecOptions =
        modelFilter === undefined
          ? execOptions
          : execOptions.filter((option) => {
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
      const allowedDestinations = limitsOf(steering);
      const routeBaseContext = {
        ...context,
        messageSource,
        projects: context.projects.filter((project) =>
          explicitProject
            ? project.id === currentProjectId
            : steering.projectId === undefined
              ? project.isSystem || project.id === currentProjectId
              : project.id === steering.projectId,
        ),
        ...(steering.told.length > 0
          ? {
              instructions: [context.instructions, ...steering.told]
                .filter((line) => line.trim() !== "")
                .join("\n"),
            }
          : {}),
        execOptions: filteredExecOptions,
        ...(agentCallerThreadId === undefined ? {} : { allowFork: false as const }),
        ...(allowedDestinations !== undefined ? { allowedDestinations } : {}),
        ...(input.intent?.requestKind !== undefined
          ? { requestKind: input.intent.requestKind }
          : {}),
        ...(input.intent?.entryPoint !== undefined ? { entryPoint: input.intent.entryPoint } : {}),
        ...(input.intent?.hasAttachments === true || options.hasAttachments === true
          ? { hasAttachments: true as const }
          : {}),
      };
      if (explicitProject && routeBaseContext.projects.length === 0) {
        return { _tag: "no_project" as const };
      }
      let extraConfirmation = false;
      const manualEffort = versioned ? input.intent?.effort : undefined;
      const explicitEffort =
        manualEffort !== undefined || (target.kind === "new" && target.explicitEffort === true);
      const allowedEfforts = explicitEffort ? undefined : context.allowedEfforts;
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
      readonly allowedEfforts: ReadonlyArray<string> | undefined;
      readonly destinationIds: ReadonlyArray<string>;
      readonly rawTasks: ReadonlyArray<MagicComposerRouteTask>;
      readonly confidence: number;
      readonly needsConfirmation: boolean;
      readonly onDependency: MagicComposerStepRules["linked"]["onDependency"];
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
      if (versioned && params.rawTasks.length > 1 && params.availableNewProjectIds.size === 0) {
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
        target,
        tasks: routedTasks,
        segments: params.rawTasks,
        confidence: params.confidence,
        onDependency: params.onDependency,
        needsConfirmation,
        startedAt,
        nowMs: params.nowMs,
        seen: seen(),
        identity,
        reason: isUnwritten
          ? "not_rewritten"
          : staysHere
            ? "stays_here"
            : draftOnly
              ? "draft_fill"
              : "route",
        ...(params.lastEngine === undefined ? {} : { engine: params.lastEngine }),
        ...(params.ranking !== undefined && params.ranking.length > 0
          ? { modelRanking: params.ranking }
          : {}),
        ...(fill !== undefined ? { fill } : {}),
        ...(routeSummary !== undefined ? { routeSummary } : {}),
      });
    };

    /** What the way decided so far. */
    let tasks: ReadonlyArray<DraftTask> = [
      {
        id: "task-1",
        title: previewOf(text),
        text,
        start: 0,
        end: text.length,
      },
    ];
    /** Whether a step decided all of the tasks after the last limit. */
    let isDecided = false;
    let confidence = 1;
    /** How sure an engine was of the model of each task, unless another step decides it as well. */
    let sureOfModels: ReadonlyArray<number> = [];
    let modelsDecided = 0;
    /** The owner is asked before anything is sent. */
    let confirm = false;
    /** The same, for a question that was not sure. A gate can send such a message another way. */
    let doubt = false;
    /** A step should have written the message anew and could not, which is a doubt as well. */
    let isUnwritten = false;
    let onDependency: MagicComposerStepRules["linked"]["onDependency"] = null;
    let undecidedReason: string | undefined;
    let lastEngine: DecisionEngineDecideResult["engine"] | undefined;
    let ranking: MagicComposerAssessResult["modelRanking"];
    let lastDestinationIds: ReadonlyArray<string> = [];
    // Only a message on its way out is split. A draft that fills itself in stays whole.
    let decomposed = !versioned;

    let steering: Steering = { told: [] };
    let previews = NOTHING_KNOWN.previews;
    const gather = (known: Knowledge) =>
      gatherContext({
        text,
        currentProjectId,
        currentThreadId: target.kind === "existing" ? target.threadId : null,
        known,
        allowedDestinations: mc.allowedDestinations,
        ownModel,
        alsoProjectIds: way.projects,
        memoryEnabled: settings?.enableContinuityMemory === true,
        excludeThreadId,
        excludeMessageId,
      }).pipe(Effect.forkScoped({ startImmediately: true }));
    let gathering: Effect.Success<ReturnType<typeof gather>> | undefined;
    let context: GatheredContext | undefined;
    /** Waits for what the message has to know here. Without a project there is nothing to decide. */
    const prepare = Effect.fnUntraced(function* (limits: Steering) {
      gathering ??= yield* gather(NOTHING_KNOWN);
      const gathered = yield* Fiber.join(gathering);
      if (context !== gathered) {
        const offered = prepareRouteContext(gathered, steering);
        if (offered._tag === "ok") {
          context = gathered;
          yield* run.gathered({
            ...offeredCounts(offered.routeContext),
            memory: gathered.memoryState,
          });
        }
      }
      return { ...prepareRouteContext(gathered, limits), context: gathered };
    });
    const projectGone = gone("The selected project is no longer available.");

    /** Every task with its place and model, or nothing when the limits leave none. */
    const settled = (context: RouteContext) => {
      const decided = tasks.filter(
        (task): task is MagicComposerRouteTask => task.destination !== undefined,
      );
      if (isDecided && decided.length === tasks.length) return { tasks: decided, isGuess: false };
      const kinds = limitsOf(steering);
      const onlyIn = explicitProject ? currentProjectId : steering.projectId;
      return settleTasks(tasks, buildRoutePlan(text, tasks, context), context, {
        away: ({ _tag, projectId }) =>
          (kinds?.includes(_tag) ?? true) && (onlyIn === undefined || projectId === onlyIn),
        model: steering.modelSelection === undefined && modelFilter === undefined,
      });
    };
    // A second step that decides the model checks the first one. On its own, it has to be sure.
    const sureness = (routed: ReadonlyArray<MagicComposerRouteTask>) =>
      modelsDecided === 1
        ? Math.min(
            confidence,
            ...sureOfModels.filter((_, index) => routed[index]?.modelSelection !== undefined),
          )
        : confidence;

    const canDecideAfter = (id: string) =>
      way.decidingAfter(id, new Set(path.slice(0, path.indexOf(id)))).length > 0;
    /** By hand wins over every step. */
    const isPicked = ({ _tag }: MagicComposerAnswerEffect) =>
      (_tag === "project" && explicitProject) || (_tag === "model" && explicitModel !== undefined);

    /** The limits with this effect, unless they would leave nothing to choose from. */
    const limited = Effect.fnUntraced(function* (effect: MagicComposerAnswerEffect) {
      const next = steered(steering, effect);
      if (effect._tag === "tell") return next;
      const left = yield* prepare(next);
      if (left._tag !== "ok") return undefined;
      const { execOptions, projects, threadsKnown } = left.routeContext;
      if (effect._tag === "model" && execOptions.length === 0) return undefined;
      // Before a step looked, any thread of these projects can still turn up.
      const canBeThread =
        !threadsKnown && projects.length > 0 && (limitsOf(next)?.includes("thread") ?? true);
      return canBeThread || buildRoutePlan(text, tasks, left.routeContext).destinations.size > 0
        ? next
        : undefined;
    });

    /** Does what an answer says, or what its question says for one that does not count. */
    const follow = Effect.fnUntraced(function* (replies: Asked) {
      const made: MagicComposerAnsweredQuestion[] = [];
      for (const reply of replies.replies) {
        const { question, answer, split, certainty } = reply;
        const effect = answer?.effect;
        let apply: (() => void) | undefined;
        let pointless = false;
        if (question._tag === "split") {
          if (decomposed) continue;
          decomposed = true;
          if (
            split !== undefined &&
            materializeMagicComposerTasks(text, split.tasks) !== undefined
          ) {
            apply = () => {
              tasks = split.tasks;
              sureOfModels = [];
              isDecided = false;
            };
          }
        } else if (effect?._tag === "nothing") {
          apply = () => undefined;
        } else if (effect?._tag === "confirm") {
          apply = () => (confirm = true);
        } else if (effect !== undefined) {
          pointless = isPicked(effect) || (isDecided && !canDecideAfter(question.id));
          const next = yield* limited(effect);
          if (next !== undefined) {
            apply = () => {
              steering = next;
              if (effect._tag !== "tell") isDecided = false;
            };
          }
        }
        const counts = certainty !== undefined && certainty >= question.sure;
        const outcome = pointless
          ? "skipped"
          : counts && apply !== undefined
            ? "used"
            : question.unsure === "confirm"
              ? "confirm"
              : "skipped";
        if (outcome !== "skipped") apply?.();
        if (outcome === "confirm") doubt = true;
        made.push(answeredQuestion(reply, outcome));
      }
      if (made.length === 0) return;
      answered.push(...made);
      if (replies.trace !== undefined) {
        decisions.push({ ...replies.trace, step: made[0]!.id });
        lastEngine = replies.trace.engine;
      }
      yield* run.answered(made);
    });

    /** Asks a question and those right after it, and says where the message goes then. */
    const ask = Effect.fnUntraced(function* (first: AskingStep) {
      const steps = [first];
      const leads = (step: AskingStep) =>
        step.type === "question" &&
        step.params.answers.some((_, index) => way.isWired(step.id, `a${index + 1}`));
      for (let last = first; !(isAskable(last) && leads(last));) {
        const next = way.after(last.id);
        if (next?.type !== "split" && next?.type !== "question") break;
        if (path.includes(next.id)) break;
        path.push(next.id);
        steps.push(next);
        last = next;
      }
      const last = steps.at(-1)!;
      const questions = steps
        .filter(
          (step) =>
            isAskable(step) && (step.type !== "split" || (!decomposed && canDecideAfter(step.id))),
        )
        .map(asQuestion);
      if (questions.length === 0) return way.after(last.id);
      yield* run.walk(path);
      const asked = yield* askQuestions({
        text,
        place: questions.some(({ _tag }) => _tag === "choice")
          ? [
              messageSource,
              yield* placeOf(currentShell, currentProjectId, previews, excludeMessageId),
            ]
              .filter(Boolean)
              .join(" ")
          : "",
        questions,
        decide: (request) =>
          decide(request).pipe(Effect.map((made) => (made.ok ? made.decision : undefined))),
      });
      yield* follow(asked);
      const { question, answer, certainty = 0 } = asked.replies.at(-1)!;
      if (question.id === last.id && question._tag === "choice" && answer !== undefined) {
        const out = `a${question.answers.indexOf(answer) + 1}`;
        const counts = certainty >= question.sure || question.unsure === "confirm";
        if (counts && way.isWired(last.id, out)) return way.after(last.id, out);
      }
      return way.after(last.id);
    });

    /** Writes every task anew by itself, so what is decided about each of them stays. */
    const writeAnew = Effect.fnUntraced(function* (ask: string, selection: ModelSelection) {
      const parts = materializeMagicComposerTasks(text, tasks);
      if (parts === undefined) return false;
      const written = yield* Effect.forEach(
        parts,
        (part) => rewrite({ text: part.text, ask, selection, messageSource }),
        { concurrency: 4 },
      );
      if (written.includes(undefined)) return false;
      let message = "";
      tasks = parts.map(({ task }, index) => {
        const { sourceRanges: _source, sharedRanges: _shared, ...kept } = task;
        const own = `${written[index]}${index === parts.length - 1 ? "" : "\n\n"}`;
        const start = message.length;
        message += own;
        return {
          ...kept,
          title: task.title === previewOf(task.text) ? previewOf(own) : task.title,
          text: own,
          start,
          end: message.length,
        };
      });
      text = message;
      return true;
    });

    const holds = (step: Extract<WalkedStep, { readonly type: "check" }>): boolean => {
      const { what, words, text: phrases, kinds, project } = step.params;
      switch (what) {
        case "short":
          return text.trim().split(/\s+/u).length <= words;
        case "has": {
          const message = text.toLowerCase();
          return phrases
            .split("\n")
            .map((line) => line.trim().toLowerCase())
            .some((line) => line !== "" && message.includes(line));
        }
        case "tasks":
          return tasks.length > 1;
        case "to":
          return tasks.every(
            ({ destination }) => destination !== undefined && kinds.includes(destination._tag),
          );
        case "project":
          return currentProjectId === project;
        case "agent":
          return input.intent?.source === "agent";
      }
    };

    /** Ends the run with a result, or says that this step gave no decision. */
    const decideWith = Effect.fnUntraced(function* (step: DecidingStep) {
      const { tell } = step.params;
      const prepared = yield* prepare(
        tell.trim() === "" ? steering : steered(steering, { _tag: "tell", text: tell }),
      );
      if (prepared._tag === "no_project") return { result: yield* projectGone };
      const { routeContext, context } = prepared;
      const stageIndex = stages.findIndex(({ id }) => id === step.id);
      yield* run.walk(path, stageIndex);
      const started = yield* Clock.currentTimeMillis;
      const picks = step.type === "engine" ? step.params.picks : "both";
      const plan: RoutePlan = buildRoutePlan(text, tasks, routeContext, picks);
      lastDestinationIds = [...plan.destinations.keys()];
      const nowhere = versioned && target.kind === "new" && plan.destinations.size === 0;
      if (step.type === "agent") {
        const { model: selection, splits } = step.params;
        if (selection === null) return { failed: "not_configured" as const };
        if (nowhere) return { result: yield* noDestination(tasks) };
        const outcome = yield* run.timed(
          agentRunner
            .runStage({
              originalText: text,
              messageSource,
              ...(input.intent?.entryPoint !== undefined
                ? { entryPoint: input.intent.entryPoint }
                : {}),
              tasks,
              splits,
              destinations: [...plan.destinations].map(([key, destination]) => ({
                key,
                description: describeRouteDestination(routeContext, destination),
                destination,
              })),
              execOptions: routeContext.execOptions,
              optionNames: plan.optionNames,
              instructions: routeContext.instructions,
              projectInstructions: routeContext.projectInstructions,
              modelInstructions: routeContext.modelInstructions,
              memory: context.memory,
              selection,
              cwd: ".",
            })
            .pipe(Effect.result),
        );
        if (outcome._tag === "Failure") return { failed: outcome.failure.reason };
        const { success } = outcome;
        const finished = yield* Clock.currentTimeMillis;
        yield* trace({
          stage: "agent",
          participant: "agent",
          step: step.id,
          stageIndex,
          model: success.model,
          latencyMs: Math.max(0, finished - started),
          questionCount: success.questionCount,
          optionCount: success.optionCount,
          ...(success.choices.length > 0 ? { choices: success.choices } : {}),
        });
        if (materializeMagicComposerTasks(text, success.tasks) === undefined) {
          return { failed: "invalid_answer" as const };
        }
        tasks = success.tasks;
        confidence = Math.min(confidence, success.confidence);
        sureOfModels = [];
        modelsDecided += 1;
        decomposed = true;
        isDecided = true;
        return {};
      }
      if ((plan.request.state?.length ?? 0) > DECISION_ENGINE_LIMITS.stateChars) {
        return { failed: "timeout_or_error" as const };
      }
      if (nowhere) return { result: yield* noDestination(tasks) };
      const nothingToChoose = Object.keys(plan.request.questions).length === 0;
      if (nothingToChoose && !versioned && stages.length === 1) {
        const [only] = routeContext.execOptions;
        const nowMs = yield* Clock.currentTimeMillis;
        const modelRanking =
          only === undefined ? undefined : [{ modelSelection: only.selection, probability: 1 }];
        return {
          result: {
            ...sendResult(startedAt, nowMs, "single_option", modelRanking && { modelRanking }),
            ...identity,
            ...seen(),
          },
        };
      }
      let decision: DecisionEngineDecideResult | undefined;
      if (!nothingToChoose) {
        const outcome = yield* run.timed(decide(plan.request));
        if (!outcome.ok) return { failed: outcome.reason };
        decision = outcome.decision;
        lastEngine = decision.engine;
        const finished = yield* Clock.currentTimeMillis;
        yield* trace(
          routeTrace({
            step: step.id,
            stageIndex,
            questions: plan.request.questions,
            engine: decision.engine,
            latencyMs: finished - started,
            choices: publicRouteChoices(plan, decision),
          }),
        );
      }
      if (decision !== undefined && decisionChoosesForbiddenDestination(mc, decision.answers)) {
        const nowMs = yield* Clock.currentTimeMillis;
        const result: MagicComposerAssessResult = {
          outcome: "propose",
          disposition: "hold",
          segments: tasks,
          needsConfirmation: true,
          autoApply: false,
          latencyMs: Math.max(0, nowMs - startedAt),
          reason: "rule_violation",
          rulesRevision: computeMagicComposerRulesRevision(mc),
          allowSendHere:
            mc.allowedDestinations === undefined || mc.allowedDestinations.includes("here"),
          ...identity,
          ...seen(),
        };
        return { result };
      }
      const routed =
        picks === "both"
          ? readRouteAnswers(plan, tasks, routeContext, decision)
          : readPickedAnswers(picks, plan, tasks, routeContext, decision);
      if (routed === null) return { failed: "invalid_answer" as const };
      tasks = routed.tasks;
      confidence = Math.min(confidence, routed.confidence);
      isDecided = picks === "both";
      if (picks === "where") return {};
      modelsDecided += 1;
      sureOfModels =
        !versioned ||
        explicitModel !== undefined ||
        decision === undefined ||
        routeContext.execOptions.length < 2
          ? []
          : tasks.map((_, index) => {
              const answer = decision.answers[`model_${index}`];
              return answer?.type === "choice" && Number.isFinite(answer.confidence)
                ? answer.confidence
                : 0;
            });
      const ranked = rankExecModels(tasks, routeContext.execOptions, decision);
      if (ranked.length > 0) ranking = ranked;
      return {};
    });

    path.push(start.id);
    let step = start.first;
    // A step that the message already went through leads nowhere, or it would go round for ever.
    while (step !== undefined && !path.includes(step.id)) {
      path.push(step.id);
      switch (step.type) {
        case "context":
          previews = step.params.previews;
          gathering = yield* gather(way.knownFrom(step));
          yield* run.walk(path);
          step = way.after(step.id);
          break;
        case "split":
        case "question":
          step = yield* ask(step);
          break;
        case "check":
          step = way.after(step.id, holds(step) ? "yes" : "no");
          break;
        case "set": {
          const { effect } = step.params;
          if (effect._tag === "confirm") confirm = true;
          else if (effect._tag !== "nothing" && !isPicked(effect)) {
            const next = yield* limited(effect);
            if (next !== undefined) {
              if (effect._tag !== "tell") isDecided = false;
              steering = next;
            }
          }
          step = way.after(step.id);
          break;
        }
        case "rewrite": {
          const { ask, model } = step.params;
          if (rewrites && ask.trim() !== "" && model !== null) {
            yield* run.walk(path);
            isUnwritten = !(yield* writeAnew(ask, model));
            if (isUnwritten) doubt = true;
          }
          step = way.after(step.id);
          break;
        }
        case "linked":
          onDependency = step.params.onDependency;
          step = way.after(step.id);
          break;
        case "trackQuestion":
          // Pass-through marker: actual persistence waits for run settlement to avoid phantom rows on cancelled drafts.
          yield* run.walk(path);
          step = way.after(step.id);
          break;
        case "gate": {
          const { always, sure } = step.params;
          if (always) confirm = true;
          const prepared = yield* prepare(steering);
          if (prepared._tag === "no_project") return yield* projectGone;
          const made = settled(prepared.routeContext);
          const isUnsure = doubt || made?.isGuess === true || sureness(made?.tasks ?? []) < sure;
          if (isUnsure && way.isWired(step.id, "unsure")) {
            confidence = 1;
            sureOfModels = [];
            doubt = false;
            isUnwritten = false;
            step = way.after(step.id, "unsure");
          } else {
            if (isUnsure) confirm = true;
            step = way.after(step.id);
          }
          break;
        }
        case "engine":
        case "agent": {
          const { result, failed } = yield* decideWith(step);
          if (result !== undefined) return result;
          undecidedReason = failed;
          if (failed !== undefined && !way.isWired(step.id, "failed")) {
            return yield* undecided(failed);
          }
          if (failed !== undefined) yield* run.failed;
          step = way.after(step.id, failed === undefined ? "out" : "failed");
          break;
        }
        case "straight": {
          if (isUnwritten) return yield* undecided("not_rewritten", "hold");
          // Who has to confirm a message also confirms one that would go as it is.
          if (confirm || isAlwaysConfirmed(mc)) {
            return yield* undecided(undecidedReason ?? "kept", "hold");
          }
          const result = yield* undecided(undecidedReason ?? "straight", "continue");
          if (text === input.text || result.disposition !== "send") return result;
          // The composer still has the old words, so the server sends the new ones.
          const task: MagicComposerRouteTask = {
            id: "task-1",
            title: previewOf(text),
            text,
            start: 0,
            end: text.length,
            confidence: 1,
            ...(target.kind === "existing"
              ? { destination: { _tag: "here" } }
              : {
                  destination: { _tag: "new", projectId: currentProjectId },
                  ...(ownModel === undefined ? {} : { modelSelection: ownModel }),
                  ...(input.intent?.envMode === "worktree"
                    ? { workspaceStrategy: { type: "worktree", baseRef: "HEAD" } }
                    : {}),
                }),
          };
          const straight: MagicComposerAssessResult = {
            ...result,
            ...(target.kind === "new" ? { outcome: "propose", openDestination: true } : {}),
            reason: "straight",
            segments: [task],
            tasks: [task],
            confidence: 1,
          };
          return straight;
        }
        case "stay":
          return yield* undecided(undecidedReason ?? "kept", "hold");
        case "send": {
          const prepared = yield* prepare(steering);
          if (prepared._tag === "no_project") return yield* projectGone;
          const made = settled(prepared.routeContext);
          if (made === null) return yield* noDestination(tasks);
          // New words that all stay here go out as one message, like those that the composer sends.
          const whole =
            text !== input.text &&
            made.tasks.length > 1 &&
            made.tasks.every(({ destination }) => destination._tag === "here");
          return yield* settle(
            finalizeTasks({
              context: prepared.context,
              routeContext: prepared.routeContext,
              explicitSelection: prepared.explicitSelection,
              availableNewProjectIds: prepared.availableNewProjectIds,
              allowedEfforts: prepared.allowedEfforts,
              destinationIds: lastDestinationIds,
              rawTasks: whole
                ? [
                    {
                      id: "task-1",
                      title: previewOf(text),
                      text,
                      start: 0,
                      end: text.length,
                      destination: { _tag: "here" },
                      confidence: Math.min(...made.tasks.map((task) => task.confidence)),
                    },
                  ]
                : made.tasks,
              confidence: sureness(made.tasks),
              needsConfirmation:
                confirm ||
                doubt ||
                made.isGuess ||
                prepared.extraConfirmation ||
                isAlwaysConfirmed(mc),
              onDependency,
              nowMs: yield* Clock.currentTimeMillis,
              lastEngine,
              ranking,
            }),
          );
        }
      }
    }
    return yield* undecided("dead_end", "hold");
  }, Effect.scoped);

  const evaluateShadow = Effect.fn("MagicComposer.evaluateShadow")(function* (
    observation: MagicComposerShadowObservation,
  ) {
    if (shouldSkipMagicAssess(observation.text, observation.target.kind)) return;
    const saved = yield* readSettings;
    const assessTarget: MagicComposerAssessInput["target"] =
      observation.target.kind === "existing"
        ? { kind: "existing", threadId: observation.target.threadId }
        : { kind: "new", projectId: observation.target.projectId };
    const settings = yield* resolveSettingsForScope(saved, {
      target: assessTarget,
      ...(observation.target.kind === "new" ? { projectId: observation.target.projectId } : {}),
    });
    if (
      settings === null ||
      settings.magicComposer.shadowMode !== true ||
      isMagicComposerOn(settings.magicComposer, observation.target.kind)
    ) {
      return;
    }
    let actualProjectId: ProjectId;
    if (observation.target.kind === "existing") {
      const shell = yield* threadManagement
        .getThreadShell(observation.target.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (shell === null || !isRoutableThread(shell)) return;
      actualProjectId = shell.projectId;
    } else {
      actualProjectId = observation.target.projectId;
    }
    const assessInput: MagicComposerAssessInput = {
      text: observation.text,
      target: assessTarget,
      dryRun: true,
    };
    const result = yield* route(assessInput, {
      settings,
      run: unwatchedRun,
      startedAt: yield* Clock.currentTimeMillis,
      ...(observation.target.kind === "new"
        ? { excludeThreadId: observation.target.threadId }
        : { excludeMessageId: observation.target.messageId }),
      ...(observation.creationSource === undefined
        ? {}
        : { creationSource: observation.creationSource }),
      ...(observation.hasAttachments === true ? { hasAttachments: true as const } : {}),
    }).pipe(Effect.orElseSucceed(() => undefined));
    if (result === undefined) return;
    const agreement = classifyShadowAgreement(observation.target, result);
    yield* recordHistory(assessInput, result, settings, {
      actualProjectId,
      actualThreadId: observation.target.threadId,
      agreement,
    });
  });

  const shadowQueue = yield* Effect.acquireRelease(
    Queue.dropping<MagicComposerShadowObservation>(SHADOW_QUEUE_CAPACITY),
    (queue) => Queue.shutdown(queue),
  );
  yield* Effect.forever(
    Queue.take(shadowQueue).pipe(
      Effect.flatMap((observation) =>
        evaluateShadow(observation).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("MagicComposer: shadow observation failed", cause),
          ),
        ),
      ),
    ),
  ).pipe(Effect.forkScoped);

  return MagicComposer.of({
    assess: Effect.fn("MagicComposer.assess")(function* (input, caller) {
      const intent = input.intent;
      if (input.settings !== undefined && input.dryRun !== true) {
        return yield* operationError("Unsaved settings can only be tried in a dry run.");
      }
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
      const saved = yield* resolveSettingsForScope(yield* readSettings, {
        target: input.target,
        projectId: intent?.projectId,
      });
      const settings =
        saved === null || input.settings === undefined
          ? saved
          : yield* asIfSaved(saved, { magicComposer: input.settings });
      const startedAt = yield* Clock.currentTimeMillis;
      const run = runs.open({
        requestedBy:
          intent?.source === "agent"
            ? "agent"
            : intent === undefined || input.dryRun === true
              ? "preview"
              : "send",
        targetKind: input.target.kind,
        startedAt,
      });
      const routed = yield* route(input, {
        settings,
        run,
        startedAt,
        allowUserOverride: allowOverride,
        ...(caller?._tag === "agent" ? { agentCallerThreadId: caller.threadId } : {}),
      }).pipe(Effect.tap(run.end), Effect.ensuring(run.end()));
      // Undo gives back the words that the person wrote, and never sends anything.
      const result: MagicComposerAssessResult =
        routed.text === undefined ? routed : { ...routed, undoAction: "keepDraft" };
      yield* recordHistory(input, result, settings);
      if (caller === undefined || intent === undefined || input.dryRun === true) return result;
      if (result.disposition === "hold" || result.reason === "no_viable_destination") return result;
      const hasDeliverableTasks =
        result.tasks !== undefined && result.tasks.some((task) => task.destination._tag !== "here");
      const hasNewWords = result.text !== undefined && result.tasks !== undefined;
      if (
        finalCaller === undefined ||
        !(
          result.outcome === "propose" ||
          (result.disposition === "send" && (hasDeliverableTasks || hasNewWords))
        )
      ) {
        return result;
      }
      // Without new words the composer would have sent it, and nothing would be recorded.
      const isOwnSend =
        result.reason === "straight" || (result.outcome === "send" && !hasDeliverableTasks);
      const prepared = yield* delivery.prepare(
        input,
        result,
        finalCaller,
        undefined,
        isOwnSend ? undefined : onFirstAccepted(),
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
          ...(input.entryPoint === undefined ? {} : { entryPoint: input.entryPoint }),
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
      const settings = yield* resolveSettingsForScope(yield* readSettings, {
        projectId: input.projectId,
      });
      if (
        settings === null ||
        !isMagicComposerOn(settings.magicComposer, "new") ||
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
        {
          settings,
          run: unwatchedRun,
          startedAt: yield* Clock.currentTimeMillis,
          modelFilter: {
            ...(input.providerInstanceId === undefined
              ? {}
              : { providerInstanceId: input.providerInstanceId }),
            ...(input.driverKind === undefined ? {} : { driverKind: input.driverKind }),
          },
        },
      ).pipe(Effect.orElseSucceed(() => undefined));
      if (result === undefined) return undefined;
      return (
        result.tasks?.find((task) => task.modelSelection !== undefined)?.modelSelection ??
        result.modelRanking?.[0]?.modelSelection
      );
    }),
    observeShadow: Effect.fn("MagicComposer.observeShadow")((observation) =>
      Queue.offer(shadowQueue, observation).pipe(Effect.asVoid),
    ),
    evaluateShadow,
    backtest: Effect.fn("MagicComposer.backtest")(function* (input) {
      const saved = yield* settingsService.getSettings.pipe(
        Effect.tapError((cause) => Effect.logWarning("MagicComposer: replaced a failure", cause)),
        Effect.mapError(
          () => new MagicComposerOperationError({ message: "Settings are unavailable." }),
        ),
      );
      const settings =
        (yield* resolveSettingsForScope(saved, { projectId: input.projectId })) ?? saved;
      const way = yield* wayHere(settings.magicComposer);
      const systemProjectIds = yield* Effect.forEach(way.contexts, (context) =>
        systemProjectsHere(
          way.knownFrom(context).projects,
          settings.magicComposer.allowedDestinations,
        ),
      );
      const projectIds = [...new Set([input.projectId, ...systemProjectIds.flat()])];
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
              {
                settings,
                run: unwatchedRun,
                startedAt: yield* Clock.currentTimeMillis,
                excludeThreadId: shell.id,
              },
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
    runs: runs.watch,
  });
});

export const layer = Layer.effect(MagicComposer, make());

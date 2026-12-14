import {
  DecisionEngineError,
  type DecisionEngineDecideInput,
  type MagicComposerBacktestInput,
  type MagicComposerBacktestResult,
  type MagicComposerAssessInput,
  type MagicComposerAssessResult,
  type MagicComposerDraftFill,
  type MagicComposerImportBbResult,
  MagicComposerOperationError,
  type MagicComposerRouteTask,
  type MagicComposerSegment,
  type MagicComposerSettings,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { shouldSkipMagicAssess } from "@t3tools/shared/magicComposer";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { ContinuityMemoryService } from "../continuityMemory/ContinuityMemoryService.ts";
import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { backtestCandidates, openingUserText, scoreSample, summarizeBacktest } from "./backtest.ts";
import {
  defaultBbDatabasePath,
  isT3CodeRepository,
  planBbImport,
  readBbMagicComposeStore,
} from "./bbImport.ts";
import {
  buildExecOptions,
  buildRoutePlan,
  previewOf,
  rankExecModels,
  readRouteAnswers,
  type RouteContext,
  type RouteProject,
  type RouteThread,
} from "./routing.ts";
import { extractCandidateSegments, segmentsCoverPrompt } from "./segments.ts";

const ASSESS_TIMEOUT_MS = 2_500;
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

/** Guesses weaker than this are not worth a card; the plain send goes through. */
const SUGGEST_FLOOR = 0.5;

export class MagicComposer extends Context.Service<
  MagicComposer,
  {
    readonly assess: (
      input: MagicComposerAssessInput,
    ) => Effect.Effect<MagicComposerAssessResult, MagicComposerOperationError>;
    /**
     * Replays the opening message of recent user-started threads in `projectId` and its system
     * projects as a draft written in `projectId`, and checks each lands in its real project.
     */
    readonly backtest: (
      input: MagicComposerBacktestInput & { readonly projectId: ProjectId },
    ) => Effect.Effect<MagicComposerBacktestResult, MagicComposerOperationError>;
    /** One-time copy of BB Magic Compose's rotation, notes and instructions into these settings. */
    readonly importFromBb: () => Effect.Effect<
      MagicComposerImportBbResult,
      MagicComposerOperationError
    >;
  }
>()("t3/magicComposer/MagicComposer") {}

const make = Effect.fn("MagicComposer.make")(function* () {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const decisionEngine = yield* DecisionEngine.DecisionEngine;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const memory = yield* Effect.serviceOption(ContinuityMemoryService);

  /** Settings with no system project picked route to T3 Code when it is a project here. */
  const withSystemProjects = Effect.fn("MagicComposer.withSystemProjects")(function* (
    settings: MagicComposerSettings,
  ) {
    if (settings.systemProjectIds.length > 0) return settings;
    const shells = yield* projectStore.listShells().pipe(Effect.orElseSucceed(() => []));
    const t3 = shells.find(isT3CodeRepository);
    return t3 === undefined ? settings : { ...settings, systemProjectIds: [t3.id] };
  });

  const decideWithTimeout = (request: DecisionEngineDecideInput) =>
    decisionEngine.decide(request).pipe(
      Effect.timeout(Duration.millis(ASSESS_TIMEOUT_MS)),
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
      Option.isSome(memory)
        ? memory.value.recallForRouting({ text: input.text, projectId: input.currentProjectId })
        : Effect.succeed("")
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
      }),
    };
    return context;
  });

  const route = Effect.fn("MagicComposer.route")(function* (
    input: MagicComposerAssessInput,
    startedAt: number,
    excludeThreadId: ThreadId | null = null,
  ) {
    const target = input.target;
    const settings = yield* settingsService.getSettings.pipe(Effect.orElseSucceed(() => null));
    const mc = settings?.magicComposer;
    const enabled = target.kind === "existing" ? mc?.enabled : mc?.newThreadEnabled;
    if (mc === undefined || (input.dryRun !== true && enabled !== true)) {
      return sendResult(startedAt, yield* Clock.currentTimeMillis, "disabled");
    }
    if (shouldSkipMagicAssess(input.text, target.kind)) {
      return sendResult(startedAt, yield* Clock.currentTimeMillis, "short_text");
    }

    const currentShell =
      target.kind === "existing"
        ? yield* threadManagement
            .getThreadShell(target.threadId)
            .pipe(Effect.orElseSucceed(() => null))
        : null;
    const currentProjectId =
      target.kind === "existing" ? currentShell?.projectId : target.projectId;
    if (currentProjectId === undefined) {
      return sendResult(startedAt, yield* Clock.currentTimeMillis, "no_project");
    }

    const segments = extractCandidateSegments(input.text);
    const tasks: ReadonlyArray<MagicComposerSegment> =
      segments.length >= 2 && segmentsCoverPrompt(input.text, segments)
        ? segments
        : [{ id: "task-1", title: previewOf(input.text), text: input.text.trim() }];
    const context = yield* gatherContext({
      text: input.text,
      currentProjectId,
      currentThreadId: target.kind === "existing" ? target.threadId : null,
      settings: yield* withSystemProjects(mc),
      excludeThreadId,
    });
    const plan = buildRoutePlan(input.text, tasks, context);
    if (Object.keys(plan.request.questions).length === 0) {
      const [only] = context.execOptions;
      return sendResult(
        startedAt,
        yield* Clock.currentTimeMillis,
        "single_option",
        only === undefined
          ? undefined
          : { modelRanking: [{ modelSelection: only.selection, probability: 1 }] },
      );
    }
    const outcome = yield* decideWithTimeout(plan.request);
    const nowMs = yield* Clock.currentTimeMillis;
    if (!outcome.ok) return sendResult(startedAt, nowMs, outcome.reason);

    const ranking = rankExecModels(tasks, context.execOptions, outcome.decision);
    const modelRanking = ranking.length > 0 ? { modelRanking: ranking } : {};
    const routed = readRouteAnswers(plan, tasks, context, outcome.decision);
    if (routed === null) {
      return sendResult(startedAt, nowMs, "invalid_answer", {
        engine: outcome.decision.engine,
        ...modelRanking,
      });
    }
    const extra = {
      confidence: routed.confidence,
      engine: outcome.decision.engine,
      tasks: routed.tasks,
      ...modelRanking,
    };
    const staysHere =
      target.kind === "existing" && routed.tasks.every((task) => task.destination._tag === "here");
    const fill = target.kind === "new" ? draftFillFor(routed.tasks, target) : undefined;
    const draftOnly =
      target.kind === "new" &&
      routed.tasks.length === 1 &&
      routed.tasks[0]?.destination._tag === "new" &&
      routed.tasks[0].destination.projectId === currentProjectId;
    if (staysHere || routed.confidence < SUGGEST_FLOOR) {
      return sendResult(startedAt, nowMs, staysHere ? "stays_here" : "low_confidence", extra);
    }
    if (draftOnly) {
      return {
        ...sendResult(startedAt, nowMs, "draft_fill", extra),
        ...(fill !== undefined ? { outcome: "propose" as const, fill } : {}),
      };
    }
    return {
      outcome: "propose" as const,
      segments: tasks,
      ...(fill !== undefined ? { fill } : {}),
      ...extra,
      autoApply: routed.confidence >= mc.autoConfidence,
      latencyMs: Math.max(0, nowMs - startedAt),
      reason: "route",
    };
  });

  return MagicComposer.of({
    assess: Effect.fn("MagicComposer.assess")(function* (input) {
      return yield* route(input, yield* Clock.currentTimeMillis);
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
    importFromBb: Effect.fn("MagicComposer.importFromBb")(function* () {
      const store = yield* Effect.try({
        try: () => readBbMagicComposeStore(defaultBbDatabasePath()),
        catch: () =>
          new MagicComposerOperationError({
            message: "BB Magic Compose settings were not found on this machine.",
          }),
      });
      const [providers, projects, settings] = yield* Effect.all(
        [
          providerRegistry.getProviders.pipe(Effect.orElseSucceed(() => [])),
          projectStore.listShells().pipe(Effect.orElseSucceed(() => [])),
          settingsService.getSettings,
        ],
        { concurrency: "unbounded" },
      ).pipe(
        Effect.tapError((cause) => Effect.logWarning("MagicComposer: replaced a failure", cause)),
        Effect.mapError(
          () => new MagicComposerOperationError({ message: "Settings are unavailable." }),
        ),
      );
      const plan = planBbImport({
        store,
        providers,
        projects,
        currentSystemProjectIds: settings.magicComposer.systemProjectIds,
      });
      if (Object.keys(plan.patch).length > 0) {
        yield* settingsService.updateSettings({ magicComposer: plan.patch }).pipe(
          Effect.tapError((cause) => Effect.logWarning("MagicComposer: replaced a failure", cause)),
          Effect.mapError(
            () => new MagicComposerOperationError({ message: "Saving the import failed." }),
          ),
        );
      }
      return {
        imported: {
          rotation: plan.importedRotation,
          instructions: plan.importedInstructions,
          systemProject: plan.systemProject,
        },
        skipped: plan.skipped,
      };
    }),
  });
});

export const layer = Layer.effect(MagicComposer, make());

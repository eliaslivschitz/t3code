import {
  DecisionEngineError,
  type DecisionChoiceQuestion,
  type DecisionEngineDecideInput,
  type MagicComposerAssessInput,
  type MagicComposerAssessResult,
  type MagicComposerDraftFill,
  type MagicComposerImportBbResult,
  MagicComposerOperationError,
  type MagicComposerSegment,
  type ModelSelection,
  type ProjectId,
  type ServerProvider,
} from "@t3tools/contracts";
import { shouldSkipMagicAssess } from "@t3tools/shared/magicComposer";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as DecisionEngine from "../decisionEngine/DecisionEngine.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { defaultBbDatabasePath, planBbImport, readBbMagicComposeStore } from "./bbImport.ts";
import { extractCandidateSegments } from "./segments.ts";

const ASSESS_TIMEOUT_MS = 2_500;
const isDecisionEngineError = Schema.is(DecisionEngineError);
const MAX_PROJECT_CANDIDATES = 12;
const MAX_MODEL_CANDIDATES = 6;

function folderBasename(workspaceRoot: string): string {
  const parts = workspaceRoot.split(/[\\/]/).filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? workspaceRoot;
}

function sendResult(
  startedAt: number,
  nowMs: number,
  reason: string,
  extra?: Partial<Pick<MagicComposerAssessResult, "confidence" | "engine">>,
): MagicComposerAssessResult {
  return {
    outcome: "send",
    segments: [],
    latencyMs: Math.max(0, nowMs - startedAt),
    reason,
    ...(extra?.confidence !== undefined ? { confidence: extra.confidence } : {}),
    ...(extra?.engine !== undefined ? { engine: extra.engine } : {}),
  };
}

function buildSplitDecisionRequest(
  text: string,
  segments: ReadonlyArray<MagicComposerSegment>,
  instructions: string,
): DecisionEngineDecideInput {
  const segmentLines = segments.map((segment, index) => `${index + 1}. ${segment.text}`).join("\n");
  const extraGuidance =
    instructions.trim().length > 0 ? `\nUser routing instructions:\n${instructions.trim()}\n` : "";
  return {
    state: `User message being sent to an existing coding-agent thread:\n${text.trim()}\n\nCandidate split segments:\n${segmentLines}${extraGuidance}`,
    questions: {
      split: {
        type: "choice",
        instructions:
          "Decide whether this message contains multiple independent tasks/topics that should be split into separate threads, or is one cohesive request that belongs in the current thread.",
        criteria: {
          multi_topic_split:
            "The message asks for 2 or more genuinely independent tasks, bugs, or features that can be executed in separate threads.",
          single_topic:
            "The message is one cohesive task, related steps of one change, a question, or a short follow-up that belongs together in one thread.",
        },
      },
    },
  };
}

interface ModelCandidate {
  readonly key: string;
  readonly label: string;
  readonly selection: ModelSelection;
}

function collectModelCandidates(
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<ModelCandidate> {
  const out: ModelCandidate[] = [];
  for (const provider of providers) {
    if (!provider.enabled || provider.status === "error") continue;
    for (const model of provider.models) {
      if (model.isCustom) continue;
      const key = `${provider.instanceId}:${model.slug}`;
      const providerLabel = provider.displayName ?? provider.driver;
      out.push({
        key,
        label: `${providerLabel} / ${model.name}`,
        selection: {
          instanceId: provider.instanceId,
          model: model.slug,
        },
      });
      if (out.length >= MAX_MODEL_CANDIDATES) return out;
    }
  }
  return out;
}

export class MagicComposer extends Context.Service<
  MagicComposer,
  {
    readonly assess: (
      input: MagicComposerAssessInput,
    ) => Effect.Effect<MagicComposerAssessResult, MagicComposerOperationError>;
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

  const assessExisting = Effect.fn("MagicComposer.assessExisting")(function* (
    text: string,
    dryRun: boolean,
    startedAt: number,
  ) {
    const settings = yield* settingsService.getSettings.pipe(Effect.orElseSucceed(() => null));
    const mc = settings?.magicComposer;
    if (!dryRun && (!mc || !mc.enabled)) {
      return sendResult(startedAt, yield* Clock.currentTimeMillis, "disabled");
    }

    const segments = extractCandidateSegments(text);
    if (segments.length < 2) {
      return sendResult(startedAt, yield* Clock.currentTimeMillis, "short_or_single");
    }

    const minConfidence = mc?.minConfidence ?? 0.7;
    const instructions = mc?.instructions ?? "";
    const request = buildSplitDecisionRequest(text, segments, instructions);

    const outcome = yield* decideWithTimeout(request);

    const nowMs = yield* Clock.currentTimeMillis;
    if (!outcome.ok) {
      return sendResult(startedAt, nowMs, outcome.reason);
    }
    const { decision } = outcome;

    const answer = decision.answers.split;
    if (!answer || answer.type !== "choice") {
      return sendResult(startedAt, nowMs, "invalid_answer", { engine: decision.engine });
    }

    if (answer.choice === "multi_topic_split" && answer.confidence >= minConfidence) {
      return {
        outcome: "propose" as const,
        segments,
        confidence: answer.confidence,
        engine: decision.engine,
        latencyMs: Math.max(0, nowMs - startedAt),
        reason: "multi_topic_split",
      };
    }

    return sendResult(startedAt, nowMs, "single_topic", {
      confidence: answer.confidence,
      engine: decision.engine,
    });
  });

  const assessNew = Effect.fn("MagicComposer.assessNew")(function* (
    text: string,
    target: Extract<MagicComposerAssessInput["target"], { readonly kind: "new" }>,
    dryRun: boolean,
    startedAt: number,
  ) {
    const settings = yield* settingsService.getSettings.pipe(Effect.orElseSucceed(() => null));
    const mc = settings?.magicComposer;
    if (!dryRun && (!mc || !mc.newThreadEnabled)) {
      return sendResult(startedAt, yield* Clock.currentTimeMillis, "disabled");
    }

    if (shouldSkipMagicAssess(text, "new")) {
      return sendResult(startedAt, yield* Clock.currentTimeMillis, "short_text");
    }

    const questions: Record<string, DecisionChoiceQuestion> = {};
    const projectIdsByKey = new Map<string, ProjectId>();
    const modelByKey = new Map<string, ModelSelection>();

    if (!target.explicitProject) {
      const projects = yield* projectStore.list().pipe(Effect.orElseSucceed(() => []));
      const candidates = projects.slice(0, MAX_PROJECT_CANDIDATES);
      if (candidates.length >= 2) {
        const criteria: Record<string, string> = {};
        for (const project of candidates) {
          const folder = folderBasename(project.workspaceRoot);
          criteria[project.projectId] = `${project.title} (${folder})`;
          projectIdsByKey.set(project.projectId, project.projectId);
        }
        questions.project = {
          type: "choice",
          instructions: "Pick the project on this machine that best matches the user's request.",
          criteria,
        };
      }
    }

    if (!target.explicitModel) {
      const providers = yield* providerRegistry.getProviders.pipe(Effect.orElseSucceed(() => []));
      const candidates = collectModelCandidates(providers);
      if (candidates.length >= 2) {
        const criteria: Record<string, string> = {};
        for (const candidate of candidates) {
          criteria[candidate.key] = candidate.label;
          modelByKey.set(candidate.key, candidate.selection);
        }
        questions.model = {
          type: "choice",
          instructions:
            "Pick the best coding model for this request (faster models for simple edits, stronger models for complex design or debugging).",
          criteria,
        };
      }
    }

    if (Object.keys(questions).length === 0) {
      return sendResult(startedAt, yield* Clock.currentTimeMillis, "nothing_to_fill");
    }

    const instructions = mc?.instructions ?? "";
    const extraGuidance =
      instructions.trim().length > 0
        ? `\nUser routing instructions:\n${instructions.trim()}\n`
        : "";
    const outcome = yield* decideWithTimeout({
      state: `New thread draft prompt:\n${text.trim()}${extraGuidance}`,
      questions,
    });

    const nowMs = yield* Clock.currentTimeMillis;
    if (!outcome.ok) {
      return sendResult(startedAt, nowMs, outcome.reason);
    }
    const { decision } = outcome;

    const minConfidence = mc?.minConfidence ?? 0.7;
    let pickedProjectId: ProjectId | undefined;
    let pickedModelSelection: ModelSelection | undefined;
    let maxConfidence = 0;

    const projectAnswer = decision.answers.project;
    if (
      projectAnswer &&
      projectAnswer.type === "choice" &&
      projectAnswer.confidence >= minConfidence
    ) {
      const matched = projectIdsByKey.get(projectAnswer.choice);
      if (matched && matched !== target.projectId) {
        pickedProjectId = matched;
        maxConfidence = Math.max(maxConfidence, projectAnswer.confidence);
      }
    }

    const modelAnswer = decision.answers.model;
    if (modelAnswer && modelAnswer.type === "choice" && modelAnswer.confidence >= minConfidence) {
      const matched = modelByKey.get(modelAnswer.choice);
      if (matched) {
        pickedModelSelection = matched;
        maxConfidence = Math.max(maxConfidence, modelAnswer.confidence);
      }
    }

    if (pickedProjectId === undefined && pickedModelSelection === undefined) {
      return sendResult(startedAt, nowMs, "low_confidence", { engine: decision.engine });
    }

    const draftFill: MagicComposerDraftFill = {
      ...(pickedProjectId !== undefined ? { projectId: pickedProjectId } : {}),
      ...(pickedModelSelection !== undefined ? { modelSelection: pickedModelSelection } : {}),
    };

    return {
      outcome: "propose" as const,
      segments: [],
      fill: draftFill,
      confidence: maxConfidence,
      engine: decision.engine,
      latencyMs: Math.max(0, nowMs - startedAt),
      reason: "draft_fill",
    };
  });

  return MagicComposer.of({
    assess: Effect.fn("MagicComposer.assess")(function* (input) {
      const startedAt = yield* Clock.currentTimeMillis;
      const dryRun = input.dryRun === true;
      if (input.target.kind === "existing") {
        return yield* assessExisting(input.text, dryRun, startedAt);
      }
      return yield* assessNew(input.text, input.target, dryRun, startedAt);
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
        yield* settingsService
          .updateSettings({ magicComposer: plan.patch })
          .pipe(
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

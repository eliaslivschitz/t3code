import { DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  isProviderAvailable,
  isProviderTextGenerationCapable,
  type ServerProvider,
} from "@t3tools/contracts/server";
import type { ServerSettings as ServerSettingsData } from "@t3tools/contracts/settings";
import { createModelSelection } from "@t3tools/shared/model";
import { extractJsonObject } from "@t3tools/shared/schemaJson";
import { resolveContinuityMemoryExtractionModelSelection } from "@t3tools/shared/serverSettings";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import type { LocalMemoryItem, MemoryKind } from "./fusion.ts";

export const ExtractedMemoryOperation = Schema.Struct({
  op: Schema.Literals(["add", "revise", "forget"]),
  kind: Schema.Literals(["preference", "decision", "note"]),
  text: Schema.String,
  targetId: Schema.optional(Schema.String),
});
export type ExtractedMemoryOperation = typeof ExtractedMemoryOperation.Type;

export const MemoryExtractionOutput = Schema.Struct({
  ops: Schema.Array(ExtractedMemoryOperation),
});
export type MemoryExtractionOutput = typeof MemoryExtractionOutput.Type;

export class MemoryExtractionError extends Schema.TaggedError<MemoryExtractionError>()(
  "MemoryExtractionError",
  {
    message: Schema.String,
    model: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export interface MemoryExtractorInput {
  readonly messageText: string;
  readonly activeItems: ReadonlyArray<Pick<LocalMemoryItem, "id" | "sourceRef" | "kind" | "text">>;
  readonly cwd: string;
  /** The kinds worth adding, and what the owner never wants kept, in their words. */
  readonly kinds: ReadonlyArray<MemoryKind>;
  readonly never: string;
}

export interface MemoryExtractionResult {
  readonly ops: ReadonlyArray<ExtractedMemoryOperation>;
  readonly model: string | null;
}

export interface MemoryExtractorShape {
  readonly extract: (
    input: MemoryExtractorInput,
  ) => Effect.Effect<MemoryExtractionResult, MemoryExtractionError>;
}

export class MemoryExtractor extends Context.Service<MemoryExtractor, MemoryExtractorShape>()(
  "t3/continuityMemory/MemoryExtractor",
) {}

const HEAVY_MODEL_RE =
  /(?<![a-z])(?:opus|ultra|max|pro|sonnet|terra|astra|sol|swe-2-high)(?![a-z])/i;
const SIMPLICITY_TIERS: ReadonlyArray<{
  readonly score: number;
  readonly match: (slug: string, driverDefault: string | undefined) => boolean;
}> = [
  {
    score: 100,
    match: (slug) => /(?<![a-z])(?:flash[-_]?lite|haiku|nano|mini)(?![a-z])/i.test(slug),
  },
  {
    score: 90,
    match: (slug) =>
      /(?<![a-z])(?:luna|flash|spark|lite|small|big-pickle|composer-2\.5)(?![a-z])/i.test(slug),
  },
  {
    score: 80,
    match: (slug, driverDefault) => driverDefault !== undefined && slug === driverDefault,
  },
  {
    score: 75,
    match: (slug) => /(?<![a-z])fast(?![a-z])/i.test(slug) && !HEAVY_MODEL_RE.test(slug),
  },
  {
    score: 50,
    match: (slug) => !HEAVY_MODEL_RE.test(slug),
  },
];
const UNKNOWN_QUOTA_SCORE = 50;
const MAX_FAILOVER_ATTEMPTS = 3;
const EXTRACTION_FAILURE_PENALTY_MS = 5 * 60_000;

export const formatTextGenerationErrorDetail = (error: {
  readonly detail: string;
  readonly cause?: unknown;
}): string => {
  const detail = error.detail.trim();
  const root = error.cause;
  if (root === undefined || root === null) return detail;
  if (typeof root === "string") {
    const trimmed = root.trim();
    return trimmed.length > 0 && !detail.includes(trimmed)
      ? `${detail} (${trimmed.slice(0, 200)})`
      : detail;
  }
  if (typeof root === "object") {
    const rec = root as { readonly code?: unknown; readonly message?: unknown };
    const code =
      typeof rec.code === "string" && rec.code.trim().length > 0 ? rec.code.trim() : null;
    const message =
      typeof rec.message === "string" && rec.message.trim().length > 0 ? rec.message.trim() : null;
    const extra = [code, message].filter((part): part is string => part !== null).join(": ");
    if (extra.length > 0 && !detail.includes(extra)) {
      return `${detail} (${extra.slice(0, 200)})`;
    }
  }
  return detail;
};

const scoreModelSimplicity = (slug: string, driverDefault: string | undefined): number =>
  SIMPLICITY_TIERS.find((tier) => tier.match(slug, driverDefault))?.score ?? 20;

export const pickSimplestModelForProvider = (provider: ServerProvider): string | null => {
  const driverDefault = DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[provider.driver];
  const eligible = provider.models.filter((model) => model.supportsTextGeneration !== false);
  if (eligible.length === 0) {
    return driverDefault ?? null;
  }
  const ranked = [...eligible].sort((a, b) => {
    const scoreDiff =
      scoreModelSimplicity(b.slug, driverDefault) - scoreModelSimplicity(a.slug, driverDefault);
    if (scoreDiff !== 0) return scoreDiff;
    return a.slug.localeCompare(b.slug);
  });
  return ranked[0]?.slug ?? driverDefault ?? null;
};

export const computeAvailableUsagePercent = (
  provider: ServerProvider,
  model: string,
  now: number,
): { readonly availablePercent: number; readonly hasTelemetry: boolean } => {
  const windows = provider.usageLimits?.windows ?? [];
  const applicable = windows.filter((window) => {
    if (window.usedPercent === undefined) return false;
    if (window.modelIds !== undefined && !window.modelIds.includes(model)) return false;
    if (
      window.providerIds !== undefined &&
      !window.providerIds.includes(model.split("/")[0] ?? "")
    ) {
      return false;
    }
    if (
      window.resetsAt &&
      Number.isFinite(Date.parse(window.resetsAt)) &&
      Date.parse(window.resetsAt) <= now
    ) {
      return false;
    }
    return true;
  });
  if (applicable.length === 0) {
    return { availablePercent: UNKNOWN_QUOTA_SCORE, hasTelemetry: false };
  }
  let maxUsed = 0;
  for (const window of applicable) {
    maxUsed = Math.max(maxUsed, window.usedPercent ?? 0);
  }
  return {
    availablePercent: Math.max(0, Math.min(100, 100 - maxUsed)),
    hasTelemetry: true,
  };
};

/**
 * Rank usable extraction model candidates across all ready providers:
 * 1. Explicit user-pinned extraction model (if healthy and not quota-exhausted) comes first.
 * 2. Otherwise (or as failover), all enabled ready text-gen providers ranked by highest remaining
 *    usage quota, selecting each provider's simplest/cheapest model.
 */
export const rankExtractionModelCandidates = (input: {
  readonly settings: ServerSettingsData;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly now: number;
  readonly recentlyFailedKeys?: ReadonlySet<string> | undefined;
}): ReadonlyArray<ModelSelection> => {
  const candidates: Array<{
    readonly selection: ModelSelection;
    readonly availablePercent: number;
    readonly simplicity: number;
    readonly pinned: boolean;
    readonly recentlyFailed: boolean;
  }> = [];
  const seen = new Set<string>();
  const failedKeys = input.recentlyFailedKeys;

  const pushCandidate = (
    selection: ModelSelection,
    availablePercent: number,
    simplicity: number,
    pinned: boolean,
  ) => {
    const key = `${selection.instanceId}:${selection.model}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({
      selection,
      availablePercent,
      simplicity,
      pinned,
      recentlyFailed: failedKeys?.has(key) === true,
    });
  };

  const pinned = input.settings.continuityMemoryExtractionModelSelection;
  if (pinned !== null) {
    const pinnedProvider = input.providers.find((p) => p.instanceId === pinned.instanceId);
    const pinnedHealthy =
      pinnedProvider === undefined ||
      (pinnedProvider.enabled &&
        pinnedProvider.installed &&
        pinnedProvider.auth.status !== "unauthenticated" &&
        pinnedProvider.status !== "error" &&
        isProviderAvailable(pinnedProvider) &&
        !exhaustedUsageWindow(pinnedProvider, input.now, pinned.model));
    if (pinnedHealthy) {
      pushCandidate(pinned, 101, 200, true);
    }
  }

  for (const provider of input.providers) {
    if (
      !provider.enabled ||
      !provider.installed ||
      provider.auth.status === "unauthenticated" ||
      provider.status === "error" ||
      !isProviderAvailable(provider) ||
      !isProviderTextGenerationCapable(provider)
    ) {
      continue;
    }
    const model = pickSimplestModelForProvider(provider);
    if (model === null) continue;
    if (exhaustedUsageWindow(provider, input.now, model)) continue;
    const quota = computeAvailableUsagePercent(provider, model, input.now);
    const driverDefault = DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[provider.driver];
    const simplicity = scoreModelSimplicity(model, driverDefault);
    const selection = createModelSelection(provider.instanceId, model);
    pushCandidate(selection, quota.availablePercent, simplicity, false);
  }

  candidates.sort((a, b) => {
    if (a.recentlyFailed !== b.recentlyFailed) return a.recentlyFailed ? 1 : -1;
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (b.availablePercent !== a.availablePercent) return b.availablePercent - a.availablePercent;
    if (b.simplicity !== a.simplicity) return b.simplicity - a.simplicity;
    return a.selection.instanceId.localeCompare(b.selection.instanceId);
  });

  if (candidates.length === 0) {
    return [resolveContinuityMemoryExtractionModelSelection(input.settings, input.providers)];
  }
  return candidates.map((entry) => entry.selection);
};

const buildMemoryExtractionPrompt = (
  input: Pick<MemoryExtractorInput, "messageText" | "activeItems" | "kinds" | "never">,
): string => {
  const never = input.never.trim();
  const choices = [
    ...(input.kinds.length === 3
      ? []
      : [
          `Emit op='add' only for these kinds: ${input.kinds.join(", ") || "none"}. Ignore the other kinds; do not relabel them.`,
        ]),
    ...(never ? [`The owner never wants these saved, so emit nothing for them: ${never}`] : []),
  ].map((rule, index) => `${index + 6}. ${rule}`);
  const existingLines =
    input.activeItems.length === 0
      ? "(none)"
      : input.activeItems
          .slice(0, 40)
          .map((item) => `- id=${item.id} kind=${item.kind}: ${item.text}`)
          .join("\n");

  return [
    "You extract durable personal preferences, decisions, or factual notes from an owner's message (Hebrew or English, including free-form voice dictation).",
    "",
    "Rules:",
    "1. Extract ONLY durable standing preferences, explicit decisions, or corrections/cancellations meant to persist across future turns or threads.",
    '2. One-off single-turn instructions (for example: "רק הפעם באנגלית", "just this once", "for this reply only", temporary debugging questions) MUST produce {"ops": []}.',
    "3. If the message corrects or updates an existing item below, emit op='revise' with targetId=<that item's id> and the updated concise text.",
    "4. If the message cancels or asks to forget an existing item, emit op='forget' with targetId=<that item's id> and text=''.",
    '5. Keep extracted text concise, faithful to the owner\'s language, and free of speculation. If nothing durable is stated, return {"ops": []}.',
    ...choices,
    "",
    "Existing active memories:",
    existingLines,
    "",
    "Owner message:",
    input.messageText,
    "",
    'Return ONLY JSON matching: {"ops": [{"op": "add"|"revise"|"forget", "kind": "preference"|"decision"|"note", "text": "...", "targetId"?: "..."}]}',
  ].join("\n");
};

const decodeMemoryExtractionOutput = Schema.decodeEffect(
  Schema.fromJsonString(MemoryExtractionOutput),
);

const decodeExtractionJson = (raw: string) =>
  decodeMemoryExtractionOutput(extractJsonObject(raw)).pipe(
    Effect.mapError(
      (cause) =>
        new MemoryExtractionError({
          message: "Memory extractor returned invalid structured JSON.",
          cause,
        }),
    ),
  );

export const layer: Layer.Layer<MemoryExtractor> = Layer.effect(
  MemoryExtractor,
  Effect.gen(function* () {
    const serverSettings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
    const textGenerators = yield* Effect.serviceOption(TextGenerators.TextGenerators);
    const textGeneration = yield* Effect.serviceOption(TextGeneration.TextGeneration);
    const providerRegistry = yield* Effect.serviceOption(
      ProviderInstanceRegistry.ProviderInstanceRegistry,
    );
    const recentFailureUntilRef = yield* Ref.make(new Map<string, number>());

    const runWithSelection = Effect.fn("MemoryExtractor.runWithSelection")(function* (
      selection: ModelSelection,
      prompt: string,
      cwd: string,
    ) {
      if (Option.isSome(textGenerators)) {
        const runner = yield* textGenerators.value.runner(selection.instanceId);
        if (runner !== undefined) {
          const output = yield* runner({
            operation: "generateThreadTitle",
            cwd,
            prompt,
            outputSchema: MemoryExtractionOutput,
            modelSelection: selection,
          }).pipe(
            Effect.mapError(
              (cause) =>
                new MemoryExtractionError({
                  message: formatTextGenerationErrorDetail(cause),
                  cause,
                }),
            ),
          );
          return output.ops;
        }
      }

      if (Option.isSome(textGeneration)) {
        const wrappedPrompt = [
          prompt,
          'Wrap your JSON string as the value of the "transcription" field.',
        ].join("\n\n");
        const reply = yield* textGeneration.value
          .generateTranscriptionPostProcessing({
            cwd,
            prompt: wrappedPrompt,
            modelSelection: selection,
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new MemoryExtractionError({
                  message: formatTextGenerationErrorDetail(cause),
                  cause,
                }),
            ),
          );
        const decoded = yield* decodeExtractionJson(reply.transcription);
        return decoded.ops;
      }

      return [] as ReadonlyArray<ExtractedMemoryOperation>;
    });

    const extract: MemoryExtractorShape["extract"] = Effect.fn("MemoryExtractor.extract")(
      function* (input) {
        if (Option.isNone(serverSettings)) return { ops: [], model: null };
        const settings = yield* serverSettings.value.getSettings.pipe(
          Effect.mapError(
            (cause) =>
              new MemoryExtractionError({
                message: "Could not read settings for memory extraction.",
                cause,
              }),
          ),
        );
        const snapshots: ReadonlyArray<ServerProvider> = Option.isSome(providerRegistry)
          ? yield* providerRegistry.value.listInstances.pipe(
              Effect.flatMap((instances) =>
                Effect.forEach(instances, (instance) => instance.snapshot.getSnapshot),
              ),
              Effect.orElseSucceed(() => []),
            )
          : [];
        const now = DateTime.toEpochMillis(yield* DateTime.now);
        const failureMap = yield* Ref.get(recentFailureUntilRef);
        const recentlyFailedKeys = new Set<string>();
        for (const [key, until] of failureMap) {
          if (until > now) recentlyFailedKeys.add(key);
        }
        const ranked = rankExtractionModelCandidates({
          settings,
          providers: snapshots,
          now,
          recentlyFailedKeys,
        });
        const prompt = buildMemoryExtractionPrompt(input);

        let lastError: MemoryExtractionError | null = null;
        const attempts = ranked.slice(0, MAX_FAILOVER_ATTEMPTS);
        for (const selection of attempts) {
          const selectionKey = `${selection.instanceId}:${selection.model}`;
          const modelLabel = `${selection.instanceId}/${selection.model}`;
          const outcome = yield* runWithSelection(selection, prompt, input.cwd).pipe(Effect.result);
          if (outcome._tag === "Success") {
            yield* Ref.update(recentFailureUntilRef, (prev) => {
              if (!prev.has(selectionKey)) return prev;
              const next = new Map(prev);
              next.delete(selectionKey);
              return next;
            });
            return {
              ops: outcome.success,
              model: modelLabel,
            };
          }
          lastError = new MemoryExtractionError({
            message: outcome.failure.message,
            model: modelLabel,
            cause: outcome.failure.cause ?? outcome.failure,
          });
          const failedAt = DateTime.toEpochMillis(yield* DateTime.now);
          yield* Ref.update(recentFailureUntilRef, (prev) => {
            const next = new Map(prev);
            next.set(selectionKey, failedAt + EXTRACTION_FAILURE_PENALTY_MS);
            return next;
          });
          yield* Effect.logWarning("MemoryExtractor candidate failed", {
            model: modelLabel,
            detail: outcome.failure.message,
          });
        }

        if (lastError !== null) {
          return yield* lastError;
        }
        return { ops: [], model: null };
      },
    );

    return MemoryExtractor.of({ extract });
  }),
);

export type { MemoryKind };

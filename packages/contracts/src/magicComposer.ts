import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

export const MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS = 4_000;
export const MAGIC_COMPOSER_NOTE_MAX_CHARS = 600;
export const MAGIC_COMPOSER_MAX_ROTATION_ENTRIES = 64;
export const MAGIC_COMPOSER_MAX_SYSTEM_PROJECTS = 8;

/** `ultra` and `ultracode` are run modes that cost far more than a reasoning level, so they are opt-in. */
export const MAGIC_COMPOSER_EFFORT_LEVELS = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "ultracode",
] as const;
const DEFAULT_MAGIC_COMPOSER_EFFORTS: ReadonlyArray<string> = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

const Instructions = Schema.String.check(Schema.isMaxLength(MAGIC_COMPOSER_INSTRUCTIONS_MAX_CHARS));
const Confidence = Schema.Finite.check(
  Schema.isGreaterThanOrEqualTo(0.5),
  Schema.isLessThanOrEqualTo(0.99),
);

export const MagicComposerRotationEntry = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
  /** The user's "when to use this model" note, sent to the Decision Engine. */
  note: Schema.String.check(Schema.isMaxLength(MAGIC_COMPOSER_NOTE_MAX_CHARS)),
  /** Used when the model offers no effort choice within `allowedEfforts`. */
  effort: Schema.NullOr(TrimmedNonEmptyString),
});
export type MagicComposerRotationEntry = typeof MagicComposerRotationEntry.Type;

const ModelRotation = Schema.Array(MagicComposerRotationEntry).check(
  Schema.isMaxLength(MAGIC_COMPOSER_MAX_ROTATION_ENTRIES),
);
const SystemProjectIds = Schema.Array(ProjectId).check(
  Schema.isMaxLength(MAGIC_COMPOSER_MAX_SYSTEM_PROJECTS),
);
const AllowedEfforts = Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(16));

export const DEFAULT_MAGIC_COMPOSER_SETTINGS = {
  enabled: false,
  newThreadEnabled: false,
  autoConfidence: 0.85,
  instructions: "",
  projectInstructions: "",
  modelInstructions: "",
  systemProjectIds: [] as ReadonlyArray<ProjectId>,
  modelRotation: [] as ReadonlyArray<MagicComposerRotationEntry>,
  allowedEfforts: DEFAULT_MAGIC_COMPOSER_EFFORTS,
};

const MagicComposerSettingsFields = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  newThreadEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** At or above this, a routing plan runs on its own behind an undo chip; below it, you confirm. */
  autoConfidence: Confidence.pipe(Schema.withDecodingDefault(Effect.succeed(0.85))),
  instructions: Instructions.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  projectInstructions: Instructions.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  modelInstructions: Instructions.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  /** Projects any thread may hand work to, such as T3 Code itself for bugs found while working elsewhere. */
  systemProjectIds: SystemProjectIds.pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  modelRotation: ModelRotation.pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  allowedEfforts: AllowedEfforts.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_MAGIC_COMPOSER_EFFORTS)),
  ),
});

const MagicComposerSettingsInput = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean),
  newThreadEnabled: Schema.optional(Schema.Boolean),
  splitMode: Schema.optional(Schema.String),
  /** Retired: one threshold now decides between confirming and routing on its own. */
  minConfidence: Schema.optional(Schema.Finite),
  autoConfidence: Schema.optional(Schema.Finite),
  instructions: Schema.optional(Schema.String),
  projectInstructions: Schema.optional(Schema.String),
  modelInstructions: Schema.optional(Schema.String),
  systemProjectIds: Schema.optional(Schema.Array(Schema.String)),
  modelRotation: Schema.optional(Schema.toEncoded(ModelRotation)),
  allowedEfforts: Schema.optional(Schema.Array(Schema.String)),
});

// Decode into the defaulted struct (not `Schema.toType(...)`) so sparse writes
// after `stripDefaultServerSettings` still encode cleanly to settings.json.
export const MagicComposerSettings = MagicComposerSettingsInput.pipe(
  Schema.decodeTo(
    MagicComposerSettingsFields,
    SchemaTransformation.transform({
      decode: ({ splitMode, minConfidence: _retired, ...rest }) => ({
        ...rest,
        ...(splitMode === "off" ? { enabled: false } : {}),
      }),
      encode: (value) => value,
    }),
  ),
);
export type MagicComposerSettings = typeof MagicComposerSettings.Type;

export const MagicComposerSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  newThreadEnabled: Schema.optionalKey(Schema.Boolean),
  autoConfidence: Schema.optionalKey(Confidence),
  instructions: Schema.optionalKey(Instructions),
  projectInstructions: Schema.optionalKey(Instructions),
  modelInstructions: Schema.optionalKey(Instructions),
  systemProjectIds: Schema.optionalKey(SystemProjectIds),
  modelRotation: Schema.optionalKey(ModelRotation),
  allowedEfforts: Schema.optionalKey(AllowedEfforts),
});
export type MagicComposerSettingsPatch = typeof MagicComposerSettingsPatch.Type;

export const MagicComposerImportBbResult = Schema.Struct({
  imported: Schema.Struct({
    rotation: Schema.Number,
    instructions: Schema.Number,
    systemProject: Schema.Boolean,
  }),
  /** BB rotation rows whose provider or model has no match on this environment. */
  skipped: Schema.Array(Schema.String),
});
export type MagicComposerImportBbResult = typeof MagicComposerImportBbResult.Type;

export const MagicComposerEnvMode = Schema.Literals(["local", "worktree"]);
export type MagicComposerEnvMode = typeof MagicComposerEnvMode.Type;

export const MagicComposerAssessTarget = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("existing"),
    threadId: ThreadId,
  }),
  Schema.Struct({
    kind: Schema.Literal("new"),
    projectId: Schema.optionalKey(ProjectId),
    envMode: Schema.optionalKey(MagicComposerEnvMode),
    explicitProject: Schema.optionalKey(Schema.Boolean),
    explicitModel: Schema.optionalKey(Schema.Boolean),
    explicitEffort: Schema.optionalKey(Schema.Boolean),
  }),
]);
export type MagicComposerAssessTarget = typeof MagicComposerAssessTarget.Type;

export const MagicComposerAssessInput = Schema.Struct({
  text: Schema.String,
  target: MagicComposerAssessTarget,
  /** Optional dry-run override used by Settings "Try it". */
  dryRun: Schema.optionalKey(Schema.Boolean),
});
export type MagicComposerAssessInput = typeof MagicComposerAssessInput.Type;

export const MagicComposerSegment = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  text: Schema.String,
});
export type MagicComposerSegment = typeof MagicComposerSegment.Type;

/** Where one task of a prompt goes. `fork` branches from the thread the prompt was written in. */
export const MagicComposerDestination = Schema.Union([
  Schema.TaggedStruct("here", {}),
  Schema.TaggedStruct("thread", { threadId: ThreadId, projectId: ProjectId, title: Schema.String }),
  Schema.TaggedStruct("fork", { projectId: ProjectId }),
  Schema.TaggedStruct("new", { projectId: ProjectId }),
]);
export type MagicComposerDestination = typeof MagicComposerDestination.Type;

export const MagicComposerRouteTask = Schema.Struct({
  ...MagicComposerSegment.fields,
  destination: MagicComposerDestination,
  /** For `new` and `fork`: the model and effort picked from the rotation. */
  modelSelection: Schema.optionalKey(ModelSelection),
  confidence: Schema.Number,
});
export type MagicComposerRouteTask = typeof MagicComposerRouteTask.Type;

export const MagicComposerDraftFill = Schema.Struct({
  projectId: Schema.optionalKey(ProjectId),
  envMode: Schema.optionalKey(MagicComposerEnvMode),
  modelSelection: Schema.optionalKey(ModelSelection),
  effort: Schema.optionalKey(Schema.String),
});
export type MagicComposerDraftFill = typeof MagicComposerDraftFill.Type;

export const MAGIC_COMPOSER_MODEL_RANKING_LIMIT = 3;

export const MagicComposerModelRecommendation = Schema.Struct({
  /** Model plus the effort that scored best for it. */
  modelSelection: ModelSelection,
  /** Share of the Decision Engine's probability mass on this model, 0..1. */
  probability: Schema.Number,
});
export type MagicComposerModelRecommendation = typeof MagicComposerModelRecommendation.Type;

export const MagicComposerAssessResult = Schema.Struct({
  outcome: Schema.Literals(["send", "propose"]),
  segments: Schema.Array(MagicComposerSegment),
  fill: Schema.optionalKey(MagicComposerDraftFill),
  /** The routing plan, one entry per task. Absent from servers before routing. */
  tasks: Schema.optionalKey(Schema.Array(MagicComposerRouteTask)),
  /** Rotation models for this prompt, best first, at most `MAGIC_COMPOSER_MODEL_RANKING_LIMIT`. */
  modelRanking: Schema.optionalKey(Schema.Array(MagicComposerModelRecommendation)),
  /** At or above `autoConfidence`: run behind an undo chip instead of asking first. */
  autoApply: Schema.optionalKey(Schema.Boolean),
  confidence: Schema.optionalKey(Schema.Number),
  engine: Schema.optionalKey(Schema.Literals(["jev", "gemini"])),
  latencyMs: Schema.Number,
  reason: Schema.optionalKey(Schema.String),
});
export type MagicComposerAssessResult = typeof MagicComposerAssessResult.Type;

export class MagicComposerOperationError extends Schema.TaggedError<MagicComposerOperationError>()(
  "MagicComposerOperationError",
  {
    message: Schema.String,
  },
) {}

const MAGIC_COMPOSER_BACKTEST_MAX_SAMPLES = 25;

/** MCP dry run: where Magic Composer would send `text`, without sending anything. */
export const MagicComposerRouteToolInput = Schema.Struct({
  text: TrimmedNonEmptyString,
  /** Route as if written in this open thread. Defaults to the calling thread. */
  threadId: Schema.optionalKey(ThreadId),
  /** Route as a new-thread draft in the calling thread's project instead of from a thread. */
  asNewThread: Schema.optionalKey(Schema.Boolean),
});
export type MagicComposerRouteToolInput = typeof MagicComposerRouteToolInput.Type;

export const MagicComposerBacktestInput = Schema.Struct({
  /** Recent user-started threads to replay, newest first. */
  limit: Schema.optionalKey(
    Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: MAGIC_COMPOSER_BACKTEST_MAX_SAMPLES }),
    ),
  ),
});
export type MagicComposerBacktestInput = typeof MagicComposerBacktestInput.Type;

export const MagicComposerBacktestSample = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  expectedProjectId: ProjectId,
  /** Projects the plan sent the opening message to; empty when it fell back to a plain send. */
  routedProjectIds: Schema.Array(ProjectId),
  match: Schema.Boolean,
  reason: Schema.String,
  confidence: Schema.optionalKey(Schema.Number),
});
export type MagicComposerBacktestSample = typeof MagicComposerBacktestSample.Type;

export const MagicComposerBacktestResult = Schema.Struct({
  replayed: Schema.Number,
  matched: Schema.Number,
  /** Replays the engine answered; timeouts and errors count as replayed but not answered. */
  answered: Schema.Number,
  samples: Schema.Array(MagicComposerBacktestSample),
});
export type MagicComposerBacktestResult = typeof MagicComposerBacktestResult.Type;
